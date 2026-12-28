import {
  COURSE_POOL_META,
  type BatchInfo,
  type CampusInfo,
  type CatalogSnapshot,
  type CourseClass,
  type CoursePoolType,
} from '../../shared/types.js';
import { formatPeCourseName } from '../../shared/courseClassification.js';
import {
  extractBatchTermCodes,
  extractTermCodeFromCourses,
} from '../../shared/termCode.js';
import {
  asTrimmedString,
  mapWithConcurrency,
  pickFirstNonEmptyString,
} from '../../shared/valueParsers.js';
import { XKFW_BASE_URL, XjtuCasSession } from '../auth/casClient.js';
import type { HttpRequestOptions } from '../http/cookieJar.js';
import {
  KeyedEpochSingleflight,
  OperationInProgressError,
} from '../http/singleflight.js';
import {
  extractXkfwPagePayload,
  normalizeSelectedRecords,
  normalizeXkfwRecords,
} from './xkfwNormalizer.js';

interface PoolEndpointAttempt {
  endpoint: string;
  isMajor: string;
  /** 非专属体育回退端点需严格按课程特征校验体育课，禁止把普通公选/主修课误标为 TYKC */
  strictVerifyPe?: boolean;
}

const POOL_ENDPOINTS: Record<Exclude<CoursePoolType, 'MANUAL'>, string> = {
  TJKC: 'recommendedCourse.do',
  FANKC: 'programCourse.do',
  FAWKC: 'programCourse.do',
  TYKC: 'programCourse.do',
  XGXK: 'publicCourse.do',
};

const TYKC_ENDPOINT_ATTEMPTS: readonly PoolEndpointAttempt[] = [
  { endpoint: 'programCourse.do', isMajor: '1', strictVerifyPe: false },
  { endpoint: 'publicCourse.do', isMajor: '1', strictVerifyPe: true },
  { endpoint: 'recommendedCourse.do', isMajor: '1', strictVerifyPe: true },
  { endpoint: 'sportCourse.do', isMajor: '1', strictVerifyPe: false },
  { endpoint: 'programCourse.do', isMajor: '0', strictVerifyPe: true },
];

const ALL_POOLS: Array<Exclude<CoursePoolType, 'MANUAL'>> = [
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
];

// 体育专项置顶：若体育课同时出现在主修推荐/方案内与体育专项池，保留 TYKC 归属与 sportName
const POOL_MERGE_PRIORITY: Record<Exclude<CoursePoolType, 'MANUAL'>, number> = {
  TYKC: 0,
  TJKC: 1,
  FANKC: 2,
  XGXK: 3,
  FAWKC: 4,
};

const REQUEST_PAGE_SIZE = 50;
const MAX_FETCH_PAGES = 60;
const POOL_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_POOL_CACHE_ENTRIES = 30;
const UPSTREAM_CONCURRENCY = 3;

export interface StudentProfileHints {
  majorName?: string;
  className?: string;
  departmentName?: string;
  grade?: string;
}

function mergeDuplicateXkfwClass(existing: CourseClass, incoming: CourseClass): void {
  if (incoming.classType === 'TYKC' && existing.classType !== 'TYKC') {
    existing.classType = 'TYKC';
    existing.courseKey = incoming.courseKey;
    if (incoming.courseNature && incoming.courseNature !== 'unknown') {
      existing.courseNature = incoming.courseNature;
      existing.courseNatureSource = incoming.courseNatureSource;
    }
  }
  if (!existing.sportName && incoming.sportName) {
    existing.sportName = incoming.sportName;
    existing.courseName = formatPeCourseName(existing.courseName, incoming.sportName);
  }
  if (!existing.departmentName && incoming.departmentName) {
    existing.departmentName = incoming.departmentName;
  }
  if (existing.sessions.length === 0 && incoming.sessions.length > 0) {
    existing.sessions = incoming.sessions;
    existing.classTime = incoming.classTime;
    existing.teachingPlace = incoming.teachingPlace;
  }
  if (!existing.capacity && incoming.capacity) {
    existing.capacity = incoming.capacity;
    existing.selectedCount = incoming.selectedCount;
  }
  if (
    (!existing.courseNature || existing.courseNature === 'unknown') &&
    incoming.courseNature &&
    incoming.courseNature !== 'unknown'
  ) {
    existing.courseNature = incoming.courseNature;
    existing.courseNatureSource = incoming.courseNatureSource;
  }
}

/**
 * 严格只读的西交选课系统 (xkfw.xjtu.edu.cn) 数据查询客户端。
 * 绝不调用 volunteer.do 或 deleteVolunteer.do，保证正式选课前规划 100% 无副作用。
 */
export class XkfwReadOnlyClient {
  private campusList: CampusInfo[] = [];
  private campusMapCache = new Map<string, string>();
  private dictionaryMaps = new Map<string, Map<string, string>>();
  private batchTypeMap = new Map<string, string>();
  private batchNameMap = new Map<string, string>();
  private poolCache = new Map<string, { courses: CourseClass[]; fetchedAt: number }>();
  private readonly poolSingleflight = new KeyedEpochSingleflight<CourseClass[]>();
  private studentProfile: StudentProfileHints = {};
  private isSyncRunning = false;
  private cacheEpoch: number;

  constructor(private readonly casSession: XjtuCasSession) {
    this.cacheEpoch = casSession.currentEpoch;
  }

  private ensureCacheEpoch(): void {
    if (this.cacheEpoch === this.casSession.currentEpoch) return;
    this.cacheEpoch = this.casSession.currentEpoch;
    this.clearCache();
    this.batchTypeMap.clear();
    this.batchNameMap.clear();
    this.setCampusList([]);
  }

  public getStudentProfile(): StudentProfileHints {
    this.ensureCacheEpoch();
    return { ...this.studentProfile };
  }

  public clearCache(): void {
    this.poolCache.clear();
    this.poolSingleflight.clear();
    this.dictionaryMaps.clear();
    this.studentProfile = {};
  }

  public getCampuses(): CampusInfo[] {
    this.ensureCacheEpoch();
    return this.campusList;
  }

  public getCurrentBatchName(): string {
    this.ensureCacheEpoch();
    return this.batchNameMap.get(this.casSession.batchCode) || '';
  }

  private setCampusList(list: CampusInfo[]): void {
    this.campusList = list;
    this.campusMapCache = new Map(list.map((campus) => [campus.code, campus.name]));
  }

  private async ensureAlive(): Promise<void> {
    this.ensureCacheEpoch();
    if (!this.casSession.token) {
      throw new Error('尚未登录西交选课系统');
    }
    const isAlive = await this.casSession.isSessionAlive();
    if (!isAlive) {
      const hasRelogged = await this.casSession.reloginIfNeeded();
      if (!hasRelogged) {
        throw new Error('西交选课会话已过期，请重新登录');
      }
    }
  }

  /**
   * 带过期自动重试的 JSON 请求：若缓存期内上游失活跳转 CAS，自动续期并重试一次。
   */
  private async requestJson<T>(
    url: string,
    opts: HttpRequestOptions,
    opEpoch: number,
  ): Promise<T> {
    const exec = () =>
      this.casSession.http.request(url, {
        ...opts,
        headers: { ...(opts.headers ?? {}), Token: this.casSession.token },
      });

    let resp = await exec();
    if (this.casSession.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    const isRedirectedToCas =
      resp.finalUrl.includes('login.xjtu.edu.cn') || resp.finalUrl.includes('/cas/');
    if (isRedirectedToCas || resp.status === 401) {
      this.casSession.invalidateAliveCache();
      const hasRelogged = await this.casSession.reloginIfNeeded();
      if (!hasRelogged || this.casSession.currentEpoch !== opEpoch) {
        throw new Error('西交选课会话已过期，请重新登录');
      }
      resp = await exec();
      if (this.casSession.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，操作已取消');
      }
    }

    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`选课系统请求失败（HTTP ${resp.status}）`);
    }
    try {
      return JSON.parse(resp.bodyText) as T;
    } catch {
      throw new Error('选课系统返回了非预期响应格式（可能尚未开放或会话已失效）');
    }
  }

  /**
   * 获取当前学生账号下的全部选课轮次列表，并顺带记录学生专业/行政班线索。
   */
  public async getBatches(): Promise<BatchInfo[]> {
    await this.ensureAlive();
    const opEpoch = this.casSession.currentEpoch;
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/${encodeURIComponent(
      this.casSession.studentCode,
    )}.do?timestamp=${Date.now()}`;
    const batchesPayload = await this.requestJson<{
      data?: Record<string, unknown> & {
        student?: Record<string, unknown>;
        electiveBatchList?: Array<{
          code?: string;
          name?: string;
          canSelect?: string;
          typeCode?: string;
        }>;
      };
    }>(url, { method: 'GET' }, opEpoch);

    if (batchesPayload.data && this.casSession.currentEpoch === opEpoch) {
      const stu = (
        batchesPayload.data.student && typeof batchesPayload.data.student === 'object'
          ? batchesPayload.data.student
          : batchesPayload.data
      ) as Record<string, unknown>;
      const majorName = pickFirstNonEmptyString(
        stu.majorName,
        stu.zymc,
        batchesPayload.data.majorName,
        batchesPayload.data.zymc,
      );
      const className = pickFirstNonEmptyString(
        stu.className,
        stu.adminClass,
        stu.bjmc,
        batchesPayload.data.className,
        batchesPayload.data.bjmc,
      );
      const departmentName = pickFirstNonEmptyString(
        stu.departmentName,
        stu.collegeName,
        stu.yxmc,
        batchesPayload.data.departmentName,
        batchesPayload.data.yxmc,
      );
      const grade = pickFirstNonEmptyString(
        stu.grade,
        stu.nj,
        batchesPayload.data.grade,
        batchesPayload.data.nj,
      );
      if (majorName || className || departmentName || grade) {
        this.studentProfile = {
          ...(majorName ? { majorName } : {}),
          ...(className ? { className } : {}),
          ...(departmentName ? { departmentName } : {}),
          ...(grade ? { grade } : {}),
        };
      }
    }

    const list = batchesPayload.data?.electiveBatchList ?? [];
    return list.map((batch) => {
      const code = asTrimmedString(batch.code);
      const name = asTrimmedString(batch.name);
      const typeCode = asTrimmedString(batch.typeCode);
      if (code && this.casSession.currentEpoch === opEpoch) {
        this.batchTypeMap.set(code, typeCode);
        this.batchNameMap.set(code, name);
      }
      return { code, name, canSelect: asTrimmedString(batch.canSelect) || '0', typeCode };
    });
  }

  /**
   * 进入指定选课轮次并并行加载校区与课程性质字典。
   */
  public async enterRound(batchCode: string): Promise<{
    campus: string;
    campuses: CampusInfo[];
    batchName: string;
    batchType: string;
  }> {
    await this.ensureAlive();
    const opEpoch = this.casSession.currentEpoch;
    const [xkxfResult, dictResult] = await Promise.allSettled([
      this.requestJson<{ data?: { campus?: string } }>(
        `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/xkxf.do`,
        {
          method: 'POST',
          form: { xh: this.casSession.studentCode, xklcdm: batchCode, xklclx: '01' },
        },
        opEpoch,
      ),
      this.requestJson<{
        data?: {
          dictionaryList?: Record<string, Array<{ code?: string; name?: string }>>;
        };
      }>(
        `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do?timestamp=${Date.now()}`,
        { method: 'GET' },
        opEpoch,
      ),
    ]);

    if (this.casSession.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }
    if (xkxfResult.status === 'rejected') {
      throw new Error('进入选课轮次失败，请重试');
    }

    this.casSession.batchCode = batchCode;
    this.casSession.batchType = this.batchTypeMap.get(batchCode) || '';
    this.clearCache();
    if (xkxfResult.value.data?.campus) {
      this.casSession.campus = asTrimmedString(xkxfResult.value.data.campus);
    }

    if (dictResult.status === 'fulfilled') {
      const dictList = dictResult.value.data?.dictionaryList ?? {};
      this.dictionaryMaps.clear();
      for (const [dictKey, entries] of Object.entries(dictList)) {
        if (!Array.isArray(entries)) continue;
        const map = new Map<string, string>();
        for (const item of entries) {
          const code = asTrimmedString(item?.code);
          const name = asTrimmedString(item?.name);
          if (code && name) map.set(code, name);
        }
        if (map.size > 0) this.dictionaryMaps.set(dictKey.toUpperCase(), map);
      }
      const xqList = dictList.XQ ?? [];
      this.setCampusList(
        xqList
          .map((item) => ({
            code: asTrimmedString(item.code),
            name: asTrimmedString(item.name),
          }))
          .filter((item) => Boolean(item.code)),
      );
    } else {
      this.setCampusList([]);
      this.dictionaryMaps.clear();
    }

    if (!this.casSession.campus && this.campusList.length > 0) {
      this.casSession.campus = this.campusList[0].code;
    }

    return {
      campus: this.casSession.campus,
      campuses: this.campusList,
      batchName: this.batchNameMap.get(batchCode) || batchCode,
      batchType: this.casSession.batchType,
    };
  }

  /**
   * 查询当前轮次下系统已选/预置教学班列表。
   */
  public async querySelected(): Promise<CourseClass[]> {
    await this.ensureAlive();
    const opEpoch = this.casSession.currentEpoch;
    const params = new URLSearchParams({
      timestamp: String(Date.now()),
      studentCode: this.casSession.studentCode,
      electiveBatchCode: this.casSession.batchCode,
    });
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/courseResult.do?${params.toString()}`;
    const selectedPayload = await this.requestJson<{ dataList?: unknown }>(
      url,
      { method: 'GET' },
      opEpoch,
    );
    return normalizeSelectedRecords(selectedPayload.dataList, this.campusMapCache, this.dictionaryMaps);
  }

  /**
   * 按选课池与校区拉取完整分页课程列表（带 15 分钟软 TTL 缓存与 epoch 绑定 Singleflight 去重）。
   */
  public async queryPool(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus?: string,
    forceRefresh = false,
  ): Promise<CourseClass[]> {
    await this.ensureAlive();
    const opEpoch = this.casSession.currentEpoch;
    const targetCampus = campus || this.casSession.campus || '1';
    const cacheKey = `${this.casSession.batchCode}:${classType}:${targetCampus}`;

    const cachedEntry = !forceRefresh ? this.poolCache.get(cacheKey) : undefined;
    if (cachedEntry) {
      if (Date.now() - cachedEntry.fetchedAt < POOL_CACHE_TTL_MS) {
        return [...cachedEntry.courses];
      }
      this.poolCache.delete(cacheKey);
    }

    const courses = await this.poolSingleflight.run(cacheKey, opEpoch, () =>
      this.fetchAllPages(classType, targetCampus, opEpoch),
    );
    if (this.casSession.currentEpoch === opEpoch) {
      const now = Date.now();
      for (const [key, entry] of this.poolCache.entries()) {
        if (now - entry.fetchedAt >= POOL_CACHE_TTL_MS) this.poolCache.delete(key);
      }
      if (this.poolCache.size >= MAX_POOL_CACHE_ENTRIES && !this.poolCache.has(cacheKey)) {
        const oldestKey = this.poolCache.keys().next().value;
        if (oldestKey !== undefined) this.poolCache.delete(oldestKey);
      }
      this.poolCache.set(cacheKey, { courses, fetchedAt: now });
    }
    return [...courses];
  }

  private async fetchEndpointPages(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus: string,
    opEpoch: number,
    attempt: PoolEndpointAttempt,
  ): Promise<CourseClass[]> {
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/${attempt.endpoint}`;
    const makeQuerySetting = (pageNumber: number) =>
      JSON.stringify({
        data: {
          studentCode: this.casSession.studentCode,
          campus,
          electiveBatchCode: this.casSession.batchCode,
          isMajor: attempt.isMajor,
          teachingClassType: classType,
          checkConflict: '2',
          checkCapacity: '2',
          queryContent: '',
        },
        pageSize: String(REQUEST_PAGE_SIZE),
        pageNumber: String(pageNumber),
        order: '',
      });

    const firstPayload = await this.requestJson<unknown>(
      url,
      { method: 'POST', form: { querySetting: makeQuerySetting(0) } },
      opEpoch,
    );

    const strictVerifyPe = Boolean(attempt.strictVerifyPe);
    const { rawList: firstRawList, totalCount } = extractXkfwPagePayload(firstPayload);
    const firstNormalized = normalizeXkfwRecords(
      firstRawList,
      classType,
      this.campusMapCache,
      campus,
      this.dictionaryMaps,
      strictVerifyPe,
    );

    const merged = new Map<string, CourseClass>();
    for (const course of firstNormalized) {
      if (!merged.has(course.teachingClassId)) {
        merged.set(course.teachingClassId, course);
      }
    }

    const firstRawLen = firstRawList.length;
    if (
      firstRawLen === 0 ||
      totalCount <= firstRawLen ||
      (strictVerifyPe && firstNormalized.length === 0)
    ) {
      return Array.from(merged.values());
    }

    let effectivePageSize = firstRawLen;
    let startPage = 1;

    // 兼容服务端强制限制 pageSize 或 totalCount 统计嵌套教学班数而非父课程数的情况
    if (firstRawLen < REQUEST_PAGE_SIZE) {
      const probePayload = await this.requestJson<unknown>(
        url,
        { method: 'POST', form: { querySetting: makeQuerySetting(1) } },
        opEpoch,
      );
      const { rawList: probeRawList } = extractXkfwPagePayload(probePayload);
      const probeNormalized = normalizeXkfwRecords(
        probeRawList,
        classType,
        this.campusMapCache,
        campus,
        this.dictionaryMaps,
        strictVerifyPe,
      );
      let addedOnProbe = 0;
      for (const course of probeNormalized) {
        if (!merged.has(course.teachingClassId)) {
          merged.set(course.teachingClassId, course);
          addedOnProbe++;
        }
      }
      if (addedOnProbe === 0) return Array.from(merged.values());
      startPage = 2;
    }

    const totalPages = Math.min(MAX_FETCH_PAGES, Math.ceil(totalCount / effectivePageSize));
    if (totalPages > startPage) {
      const remainingPages = Array.from({ length: totalPages - startPage }, (_, i) => i + startPage);
      const pageLists = await mapWithConcurrency(
        remainingPages,
        UPSTREAM_CONCURRENCY,
        async (page) => {
          const pagePayload = await this.requestJson<unknown>(
            url,
            { method: 'POST', form: { querySetting: makeQuerySetting(page) } },
            opEpoch,
          );
          const { rawList } = extractXkfwPagePayload(pagePayload);
          return normalizeXkfwRecords(
            rawList,
            classType,
            this.campusMapCache,
            campus,
            this.dictionaryMaps,
            strictVerifyPe,
          );
        },
      );
      for (const pageCourses of pageLists) {
        for (const course of pageCourses) {
          if (!merged.has(course.teachingClassId)) {
            merged.set(course.teachingClassId, course);
          }
        }
      }
    }

    return Array.from(merged.values());
  }

  private async fetchAllPages(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus: string,
    opEpoch: number,
  ): Promise<CourseClass[]> {
    const attempts: readonly PoolEndpointAttempt[] =
      classType === 'TYKC'
        ? TYKC_ENDPOINT_ATTEMPTS
        : [{ endpoint: POOL_ENDPOINTS[classType], isMajor: '1' }];

    let lastErr: unknown = null;
    let primaryErr: unknown = null;
    let hadSuccessfulAttempt = false;

    for (let idx = 0; idx < attempts.length; idx++) {
      const attempt = attempts[idx];
      try {
        const list = await this.fetchEndpointPages(classType, campus, opEpoch, attempt);
        hadSuccessfulAttempt = true;
        if (list.length > 0 || attempts.length === 1) return list;
      } catch (err) {
        if (this.casSession.currentEpoch !== opEpoch) throw err;
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isNotDeployedEndpoint = /HTTP (404|405)\b/.test(msg);
        if (idx === 0 || (!isNotDeployedEndpoint && attempt.endpoint !== 'sportCourse.do')) {
          primaryErr = primaryErr ?? err;
        }
        if (attempts.length === 1) throw err;
      }
    }

    if (!hadSuccessfulAttempt && lastErr) throw lastErr;
    if (primaryErr) throw primaryErr;
    return [];
  }

  /**
   * 实时刷新单个教学班的课容量与已选人数。
   */
  public async checkCapacity(teachingClassId: string): Promise<{
    teachingClassId: string;
    selectedCount: number;
    capacity: number;
  }> {
    await this.ensureAlive();
    const opEpoch = this.casSession.currentEpoch;
    const params = new URLSearchParams({
      teachingClassId,
      capacitySuffix: '',
      xh: this.casSession.studentCode,
      timestamp: String(Date.now()),
    });
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/teachingclass/capacity.do?${params.toString()}`;
    const capacityPayload = await this.requestJson<{
      data?: { numberOfSelected?: string | number; classCapacity?: string | number };
    }>(url, { method: 'GET' }, opEpoch);

    const capacity = Number(capacityPayload.data?.classCapacity ?? 0);
    const selectedCount = Number(capacityPayload.data?.numberOfSelected ?? 0);
    if (!Number.isFinite(capacity) || capacity <= 0) {
      throw new Error('未能读取教学班容量（会话可能已失效或当前轮次未开放容量查询）');
    }
    return { teachingClassId, selectedCount, capacity };
  }

  /**
   * 受控并发同步指定校区的选课系统五大池与已选课，返回可直接离线保存的 CatalogSnapshot。
   */
  public async syncCatalog(
    campusCodes?: string[],
    pools: Array<Exclude<CoursePoolType, 'MANUAL'>> = ALL_POOLS,
    warnings: string[] = [],
  ): Promise<CatalogSnapshot> {
    if (this.isSyncRunning) {
      throw new OperationInProgressError('正在同步课程目录，请等待当前同步完成');
    }
    this.isSyncRunning = true;
    try {
      await this.ensureAlive();
      const opEpoch = this.casSession.currentEpoch;
      const targetCampuses =
        campusCodes && campusCodes.length > 0
          ? campusCodes
          : [this.casSession.campus || this.campusList[0]?.code || '1'];

      const orderedPools = [...pools].sort(
        (a, b) => POOL_MERGE_PRIORITY[a] - POOL_MERGE_PRIORITY[b],
      );
      const tasks: Array<{ campus: string; pool: Exclude<CoursePoolType, 'MANUAL'> }> = [];
      for (const pool of orderedPools) {
        for (const campus of targetCampuses) {
          tasks.push({ campus, pool });
        }
      }

      // 已选课失败直接中止，禁止静默构造空已选列表；单个不可用池则记录告警并保留其他池
      const [selectedList, poolResults] = await Promise.all([
        this.querySelected(),
        mapWithConcurrency(tasks, UPSTREAM_CONCURRENCY, async ({ campus, pool }) => {
          try {
            return await this.queryPool(pool, campus, true);
          } catch {
            const campusLabel = this.campusMapCache.get(campus) || campus;
            const poolLabel = COURSE_POOL_META[pool]?.label;
            warnings.push(`${campusLabel} · ${poolLabel ? `${poolLabel}(${pool})` : pool}`);
            return [] as CourseClass[];
          }
        }),
      ]);

      if (this.casSession.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，同步已取消');
      }

      const selectedIds = selectedList.map((course) => course.teachingClassId);
      const selectedSet = new Set(selectedIds);
      const merged = new Map<string, CourseClass>();

      for (const list of poolResults) {
        for (const item of list) {
          const existing = merged.get(item.teachingClassId);
          if (!existing) {
            merged.set(item.teachingClassId, {
              ...item,
              isPreselected: selectedSet.has(item.teachingClassId),
            });
            continue;
          }
          mergeDuplicateXkfwClass(existing, item);
        }
      }

      for (const selected of selectedList) {
        const existing = merged.get(selected.teachingClassId);
        if (!existing) {
          merged.set(selected.teachingClassId, selected);
          continue;
        }
        existing.isPreselected = true;
        if (!existing.credit && selected.credit) existing.credit = selected.credit;
        if (!existing.sportName && selected.sportName) {
          existing.sportName = selected.sportName;
          if (existing.classType === 'TYKC') {
            existing.courseName = formatPeCourseName(existing.courseName, selected.sportName);
          }
        }
      }

      const batchName =
        this.batchNameMap.get(this.casSession.batchCode) ||
        this.casSession.batchCode ||
        '当前选课轮次';
      const courses = Array.from(merged.values());
      const termCode =
        extractBatchTermCodes(batchName, this.casSession.batchCode)[0] ||
        extractTermCodeFromCourses(courses) ||
        undefined;

      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        source: 'xkfw',
        ...(termCode ? { termCode } : {}),
        termLabel: batchName,
        batchCode: this.casSession.batchCode,
        batchName,
        studentCode: this.casSession.studentCode,
        defaultCampus: this.casSession.campus,
        campuses: this.campusList,
        courses,
        selectedIds,
      };
    } finally {
      this.isSyncRunning = false;
    }
  }
}
