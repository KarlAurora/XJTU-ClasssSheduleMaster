import type {
  BatchInfo,
  CampusInfo,
  CatalogSnapshot,
  CourseClass,
  CoursePoolType,
} from '../../shared/types.js';
import { classifyCourseNature } from '../../shared/courseClassification.js';
import {
  formatLocationsSummary,
  formatSessionsSummary,
  parseTeachingPlaceString,
  parseTeachingTimeList,
  type RawTeachingTimeItem,
} from '../../shared/scheduleParser.js';
import { XKFW_BASE_URL, XjtuCasSession } from '../auth/casClient.js';

interface PoolQueryConfig {
  endpoint: string;
  hasTcList: boolean;
  isPublicCourse: boolean;
}

const POOL_QUERY_CONFIGS: Record<Exclude<CoursePoolType, 'MANUAL'>, PoolQueryConfig> = {
  TJKC: { endpoint: 'recommendedCourse.do', hasTcList: true, isPublicCourse: false },
  FANKC: { endpoint: 'programCourse.do', hasTcList: true, isPublicCourse: false },
  FAWKC: { endpoint: 'programCourse.do', hasTcList: true, isPublicCourse: false },
  TYKC: { endpoint: 'programCourse.do', hasTcList: true, isPublicCourse: false },
  XGXK: { endpoint: 'publicCourse.do', hasTcList: false, isPublicCourse: true },
};

const ALL_POOLS: Array<Exclude<CoursePoolType, 'MANUAL'>> = [
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
];

function asString(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function asNumber(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function buildCourseKey(courseNumber: string, courseName: string, classType: CoursePoolType): string {
  if (classType === 'TYKC') {
    const baseName = courseName.split('-')[0]?.trim() || courseName;
    return `${courseNumber || baseName}::TYKC`;
  }
  if (courseNumber) {
    return `${courseNumber}::NO`;
  }
  return `${courseName}::${classType}`;
}

function asBooleanFlag(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  const s = asString(v).toLowerCase();
  if (!s) return undefined;
  if (s === '1' || s === 'true' || s === 'y' || s === 'yes' || s === '是') return true;
  if (s === '0' || s === 'false' || s === 'n' || s === 'no' || s === '否') return false;
  return undefined;
}

function firstNonEmpty(...values: unknown[]): string {
  for (const v of values) {
    const s = asString(v);
    if (s) return s;
  }
  return '';
}

function lookupDictionaryName(
  dictMaps: Map<string, Map<string, string>> | undefined,
  keys: string[],
  code: string,
): string {
  if (!dictMaps || !code) return '';
  for (const k of keys) {
    const table = dictMaps.get(k);
    const hit = table?.get(code);
    if (hit) return hit;
  }
  return '';
}

function extractNatureHints(
  primary: Record<string, unknown>,
  fallback?: Record<string, unknown>,
  dictMaps?: Map<string, Map<string, string>>,
) {
  const get = (...fields: string[]) => {
    for (const f of fields) {
      const a = asString(primary[f]);
      if (a) return a;
      if (fallback) {
        const b = asString(fallback[f]);
        if (b) return b;
      }
    }
    return '';
  };

  const publicCourseTypeCode = get(
    'publicCourseType',
    'xgxklb',
    'XGXKLBDM',
    'xgxklbCode',
    'publicType',
  );
  const publicCourseTypeName =
    get(
      'publicCourseTypeName',
      'xgxklbName',
      'XGXKLBDM_DISPLAY',
      'publicTypeName',
      'generalCategoryName',
    ) ||
    lookupDictionaryName(
      dictMaps,
      ['XGXKLB', 'XGXKLBDM', 'PUBLIC_COURSE_TYPE', 'TSLB'],
      publicCourseTypeCode,
    );

  const courseNatureCode = get(
    'courseNature',
    'nature',
    'kcxz',
    'KCXZDM',
    'courseProperty',
    'courseKind',
    'KCLBDM',
  );
  const courseNatureName =
    get(
      'courseNatureName',
      'natureName',
      'kcxzmc',
      'KCXZDM_DISPLAY',
      'coursePropertyName',
      'propertyName',
      'courseKindName',
      'KCLBDM_DISPLAY',
      'moduleName',
      'programModuleName',
      'electiveTypeName',
    ) ||
    lookupDictionaryName(
      dictMaps,
      ['KCXZ', 'KCXZDM', 'KCLB', 'KCLBDM', 'COURSE_NATURE'],
      courseNatureCode,
    );

  const typeCode = get('courseType', 'type', 'teachingClassType');
  const typeName = get('courseTypeName', 'typeName', 'teachingClassTypeName');

  const isCompulsoryRaw = primary.isCompulsory ?? primary.compulsory ?? fallback?.isCompulsory ?? fallback?.compulsory;
  const sfxxRaw = primary.sfxx ?? fallback?.sfxx;
  let isCompulsory = asBooleanFlag(isCompulsoryRaw);
  if (isCompulsory === undefined) {
    const sfxx = asBooleanFlag(sfxxRaw);
    if (sfxx !== undefined) isCompulsory = !sfxx;
  }

  return {
    publicCourseTypeCode,
    publicCourseTypeName,
    courseNatureCode,
    courseNatureName,
    typeCode,
    typeName,
    isCompulsory,
  };
}

/**
 * 将 xkfw.xjtu.edu.cn 五大选课池或已选接口的原始 JSON 归一化为结构化 CourseClass 数组。
 * 导出供单元测试直接验证真实 Wisedu xsxkapp 响应结构。
 */
export function normalizeXkfwRecords(
  rawDataList: unknown,
  classType: Exclude<CoursePoolType, 'MANUAL'>,
  campusMap: Map<string, string>,
  defaultCampus: string,
  dictMaps?: Map<string, Map<string, string>>,
): CourseClass[] {
  if (!Array.isArray(rawDataList)) return [];

  const cfg = POOL_QUERY_CONFIGS[classType];
  const results: CourseClass[] = [];

  if (cfg.isPublicCourse) {
    // publicCourse.do (XGXK): 扁平教学班列表，通常带有结构化 teachingTimeList
    for (const raw of rawDataList as Array<Record<string, unknown>>) {
      const teachingClassId = asString(raw.teachingClassID ?? raw.teachingClassId);
      const courseName = asString(raw.courseName);
      if (!teachingClassId || !courseName) continue;

      const courseNumber = asString(raw.courseNumber ?? raw.courseNo ?? raw.kch);
      const teacherName = asString(raw.teacherName);
      const campus = asString(raw.campus) || defaultCampus;
      const campusName = asString(raw.campusName) || campusMap.get(campus) || campus;
      const hints = extractNatureHints(raw, undefined, dictMaps);
      const classified = classifyCourseNature({
        classType,
        courseTypeName: hints.typeName,
        courseTypeCode: hints.typeCode,
        courseNatureName: hints.courseNatureName,
        courseNatureCode: hints.courseNatureCode,
        publicCourseTypeName: hints.publicCourseTypeName,
        publicCourseTypeCode: hints.publicCourseTypeCode,
        courseNumber,
        courseName,
        isCompulsory: hints.isCompulsory,
        isPublicElective: true,
      });

      const typeName =
        firstNonEmpty(
          hints.publicCourseTypeName,
          hints.courseNatureName,
          hints.typeName,
          classified.displayLabel,
        ) || '基础通识';
      const typeCode = firstNonEmpty(
        hints.publicCourseTypeCode,
        hints.courseNatureCode,
        hints.typeCode,
      );
      const rawNatureLabel = Array.from(
        new Set([hints.publicCourseTypeName, hints.courseNatureName, hints.typeName].filter(Boolean)),
      ).join(' · ');

      const rawTimeList = raw.teachingTimeList as RawTeachingTimeItem[] | undefined;
      let sessions = parseTeachingTimeList(rawTimeList);
      const rawPlace = asString(raw.teachingPlace);
      if (sessions.length === 0 && rawPlace) {
        sessions = parseTeachingPlaceString(rawPlace);
      }

      results.push({
        teachingClassId,
        courseNumber,
        courseKey: buildCourseKey(courseNumber, courseName, classType),
        courseName,
        teacherName,
        credit: asNumber(raw.credit ?? raw.xf) ?? 0,
        hours: asNumber(raw.hours ?? raw.courseHour ?? raw.xs),
        classType,
        courseTypeName: typeName,
        courseTypeCode: typeCode || undefined,
        courseNature: classified.nature,
        courseNatureSource: classified.source,
        rawNatureLabel: rawNatureLabel || undefined,
        dataSource: 'xkfw',
        departmentName: asString(raw.departmentName ?? raw.collegeName ?? raw.kkdw) || undefined,
        campus,
        campusName,
        teachingPlace: formatLocationsSummary(sessions, rawPlace),
        classTime: formatSessionsSummary(sessions),
        sessions,
        capacity: asNumber(raw.classCapacity ?? raw.capacity),
        selectedCount: asNumber(raw.numberOfSelected ?? raw.selectedCount),
        firstVolunteerCount: asNumber(raw.numberOfFirstVolunteer),
        conflictDesc: asString(raw.conflictDesc) || undefined,
        remark: asString(raw.extInfo ?? raw.remark ?? raw.teachingLanguage) || undefined,
      });
    }
    return results;
  }

  // recommendedCourse.do / programCourse.do: 课程层嵌套 tcList 教学班数组
  for (const parent of rawDataList as Array<Record<string, unknown>>) {
    const baseCourseName = asString(parent.courseName);
    const courseNumber = asString(parent.courseNumber ?? parent.courseNo ?? parent.kch);
    const parentCredit = asNumber(parent.credit ?? parent.xf) ?? 0;
    const parentHours = asNumber(parent.hours ?? parent.courseHour ?? parent.xs);
    const parentDept = asString(parent.departmentName ?? parent.collegeName ?? parent.kkdw);

    const tcList = Array.isArray(parent.tcList)
      ? (parent.tcList as Array<Record<string, unknown>>)
      : [parent];

    for (const tc of tcList) {
      const teachingClassId = asString(tc.teachingClassID ?? tc.teachingClassId);
      if (!teachingClassId) continue;

      const sportName = asString(tc.sportName);
      const courseName =
        classType === 'TYKC' && sportName && !baseCourseName.includes(sportName)
          ? `${baseCourseName}-${sportName}`
          : baseCourseName || asString(tc.courseName);

      if (!courseName) continue;

      const resolvedCourseNumber = courseNumber || asString(tc.courseNumber);
      const campus = asString(tc.campus ?? parent.campus) || defaultCampus;
      const campusName =
        asString(tc.campusName ?? parent.campusName) || campusMap.get(campus) || campus;
      const rawPlace = asString(tc.teachingPlace);
      const rawTimeList = tc.teachingTimeList as RawTeachingTimeItem[] | undefined;

      const hints = extractNatureHints(tc, parent, dictMaps);
      const classified = classifyCourseNature({
        classType,
        courseTypeName: hints.typeName,
        courseTypeCode: hints.typeCode,
        courseNatureName: hints.courseNatureName,
        courseNatureCode: hints.courseNatureCode,
        publicCourseTypeName: hints.publicCourseTypeName,
        publicCourseTypeCode: hints.publicCourseTypeCode,
        courseNumber: resolvedCourseNumber,
        courseName,
        isCompulsory: hints.isCompulsory,
      });

      const resolvedTypeName =
        firstNonEmpty(
          hints.courseNatureName,
          hints.publicCourseTypeName,
          hints.typeName,
          classified.displayLabel,
        ) || classType;
      const resolvedTypeCode = firstNonEmpty(
        hints.courseNatureCode,
        hints.publicCourseTypeCode,
        hints.typeCode,
      );
      const rawNatureLabel = Array.from(
        new Set([hints.courseNatureName, hints.publicCourseTypeName, hints.typeName].filter(Boolean)),
      ).join(' · ');

      let sessions = parseTeachingTimeList(rawTimeList);
      if (sessions.length === 0 && rawPlace) {
        sessions = parseTeachingPlaceString(rawPlace);
      }

      results.push({
        teachingClassId,
        courseNumber: resolvedCourseNumber,
        courseKey: buildCourseKey(resolvedCourseNumber, courseName, classType),
        courseName,
        teacherName: asString(tc.teacherName),
        credit: asNumber(tc.credit) ?? parentCredit,
        hours: asNumber(tc.hours) ?? parentHours,
        classType,
        courseTypeName: resolvedTypeName,
        courseTypeCode: resolvedTypeCode || undefined,
        courseNature: classified.nature,
        courseNatureSource: classified.source,
        rawNatureLabel: rawNatureLabel || undefined,
        dataSource: 'xkfw',
        departmentName: asString(tc.departmentName) || parentDept || undefined,
        campus,
        campusName,
        sportName: sportName || undefined,
        teachingPlace: formatLocationsSummary(sessions, rawPlace),
        classTime: formatSessionsSummary(sessions),
        sessions,
        capacity: asNumber(tc.classCapacity ?? tc.capacity),
        selectedCount: asNumber(tc.numberOfSelected ?? tc.selectedCount),
        firstVolunteerCount: asNumber(tc.numberOfFirstVolunteer),
        conflictDesc: asString(tc.conflictDesc) || undefined,
        remark: asString(tc.extInfo ?? tc.remark ?? tc.teachingLanguage) || undefined,
      });
    }
  }

  return results;
}

export function normalizeSelectedRecords(
  rawDataList: unknown,
  campusMap: Map<string, string>,
  dictMaps?: Map<string, Map<string, string>>,
): CourseClass[] {
  if (!Array.isArray(rawDataList)) return [];
  const results: CourseClass[] = [];

  for (const raw of rawDataList as Array<Record<string, unknown>>) {
    const teachingClassId = asString(raw.teachingClassID ?? raw.teachingClassId);
    const courseName = asString(raw.courseName);
    if (!teachingClassId || !courseName) continue;

    const courseNumber = asString(raw.courseNumber ?? raw.courseNo ?? raw.kch);
    const campus = asString(raw.campus) || '1';
    const campusName = asString(raw.campusName) || campusMap.get(campus) || campus;
    const rawPlace = asString(raw.teachingPlace);
    const rawTimeList = raw.teachingTimeList as RawTeachingTimeItem[] | undefined;

    let sessions = parseTeachingTimeList(rawTimeList);
    if (sessions.length === 0 && rawPlace) {
      sessions = parseTeachingPlaceString(rawPlace);
    }

    const rawType = asString(raw.teachingClassType || raw.courseType).toUpperCase();
    const classType: CoursePoolType = (
      ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC'].includes(rawType) ? rawType : 'TJKC'
    ) as CoursePoolType;

    const hints = extractNatureHints(raw, undefined, dictMaps);
    const classified = classifyCourseNature({
      classType,
      courseTypeName: hints.typeName,
      courseTypeCode: hints.typeCode,
      courseNatureName: hints.courseNatureName,
      courseNatureCode: hints.courseNatureCode,
      publicCourseTypeName: hints.publicCourseTypeName,
      publicCourseTypeCode: hints.publicCourseTypeCode,
      courseNumber,
      courseName,
      isCompulsory: hints.isCompulsory,
    });

    results.push({
      teachingClassId,
      courseNumber,
      courseKey: buildCourseKey(courseNumber, courseName, classType),
      courseName,
      teacherName: asString(raw.teacherName),
      credit: asNumber(raw.credit) ?? 0,
      classType,
      courseTypeName:
        firstNonEmpty(hints.courseNatureName, hints.publicCourseTypeName, hints.typeName) ||
        '已预置/已选课程',
      courseNature: classified.nature,
      courseNatureSource: classified.source,
      rawNatureLabel: firstNonEmpty(hints.courseNatureName, hints.publicCourseTypeName, hints.typeName) || undefined,
      dataSource: 'xkfw',
      departmentName: asString(raw.departmentName) || undefined,
      campus,
      campusName,
      teachingPlace: formatLocationsSummary(sessions, rawPlace),
      classTime: formatSessionsSummary(sessions),
      sessions,
      isPreselected: true,
    });
  }

  return results;
}

/**
 * 严格只读的西交选课系统 (xkfw.xjtu.edu.cn) 数据查询客户端。
 * 绝不调用 volunteer.do 或 deleteVolunteer.do，保证正式选课前规划 100% 安全无副作用。
 */
export class XkfwReadOnlyClient {
  private campusList: CampusInfo[] = [];
  private dictionaryMaps = new Map<string, Map<string, string>>();
  private batchTypeMap = new Map<string, string>();
  private batchNameMap = new Map<string, string>();
  private poolCache = new Map<string, CourseClass[]>();

  constructor(private readonly cas: XjtuCasSession) {}

  public clearCache(): void {
    this.poolCache.clear();
    this.dictionaryMaps.clear();
  }

  public getCampuses(): CampusInfo[] {
    return this.campusList;
  }

  private getCampusMap(): Map<string, string> {
    return new Map(this.campusList.map((c) => [c.code, c.name]));
  }

  private async ensureAlive(): Promise<void> {
    if (!this.cas.token) {
      throw new Error('尚未登录西交选课系统');
    }
    const alive = await this.cas.isSessionAlive();
    if (!alive) {
      const ok = await this.cas.reloginIfNeeded();
      if (!ok) {
        throw new Error('西交选课会话已过期，请重新登录');
      }
    }
  }

  public async getBatches(): Promise<BatchInfo[]> {
    await this.ensureAlive();
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/${encodeURIComponent(
      this.cas.studentCode,
    )}.do?timestamp=${Date.now()}`;
    const resp = await this.cas.http.request(url, {
      method: 'GET',
      headers: { Token: this.cas.token },
    });

    const j = JSON.parse(resp.bodyText) as {
      data?: {
        electiveBatchList?: Array<{
          code?: string;
          name?: string;
          canSelect?: string;
          typeCode?: string;
        }>;
      };
    };

    const list = j.data?.electiveBatchList ?? [];
    return list.map((b) => {
      const code = asString(b.code);
      const name = asString(b.name);
      const typeCode = asString(b.typeCode);
      if (code) {
        this.batchTypeMap.set(code, typeCode);
        this.batchNameMap.set(code, name);
      }
      return {
        code,
        name,
        canSelect: asString(b.canSelect) || '0',
        typeCode,
      };
    });
  }

  public async enterRound(batchCode: string): Promise<{
    campus: string;
    campuses: CampusInfo[];
    batchName: string;
    batchType: string;
  }> {
    await this.ensureAlive();
    this.cas.batchCode = batchCode;
    this.cas.batchType = this.batchTypeMap.get(batchCode) || '';
    this.clearCache();

    // POST xkxf.do 进入轮次并获取学生默认校区
    const xkxfResp = await this.cas.http.request(
      `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/xkxf.do`,
      {
        method: 'POST',
        headers: { Token: this.cas.token },
        form: {
          xh: this.cas.studentCode,
          xklcdm: batchCode,
          xklclx: '01',
        },
      },
    );

    try {
      const xj = JSON.parse(xkxfResp.bodyText) as { data?: { campus?: string } };
      if (xj.data?.campus) {
        this.cas.campus = asString(xj.data.campus);
      }
    } catch {
      // 某些预览轮次可能返回空 data，继续读取字典
    }

    // GET dictionary.do 获取全校校区字典
    const dictResp = await this.cas.http.request(
      `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do?timestamp=${Date.now()}`,
      {
        method: 'GET',
        headers: { Token: this.cas.token },
      },
    );

    try {
      const dj = JSON.parse(dictResp.bodyText) as {
        data?: {
          dictionaryList?: Record<string, Array<{ code?: string; name?: string }>>;
        };
      };
      const dictList = dj.data?.dictionaryList ?? {};
      this.dictionaryMaps.clear();
      for (const [dictKey, entries] of Object.entries(dictList)) {
        if (!Array.isArray(entries)) continue;
        const map = new Map<string, string>();
        for (const item of entries) {
          const code = asString(item?.code);
          const name = asString(item?.name);
          if (code && name) map.set(code, name);
        }
        if (map.size > 0) {
          this.dictionaryMaps.set(dictKey.toUpperCase(), map);
        }
      }
      const xq = dictList.XQ ?? [];
      this.campusList = xq
        .map((item) => ({ code: asString(item.code), name: asString(item.name) }))
        .filter((item) => Boolean(item.code));
    } catch {
      this.campusList = [];
      this.dictionaryMaps.clear();
    }

    if (!this.cas.campus && this.campusList.length > 0) {
      this.cas.campus = this.campusList[0].code;
    }

    return {
      campus: this.cas.campus,
      campuses: this.campusList,
      batchName: this.batchNameMap.get(batchCode) || batchCode,
      batchType: this.cas.batchType,
    };
  }

  public async querySelected(): Promise<CourseClass[]> {
    await this.ensureAlive();
    const params = new URLSearchParams({
      timestamp: String(Date.now()),
      studentCode: this.cas.studentCode,
      electiveBatchCode: this.cas.batchCode,
    });
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/courseResult.do?${params.toString()}`;
    const resp = await this.cas.http.request(url, {
      method: 'GET',
      headers: { Token: this.cas.token },
    });

    const j = JSON.parse(resp.bodyText) as { dataList?: unknown };
    return normalizeSelectedRecords(j.dataList, this.getCampusMap(), this.dictionaryMaps);
  }

  public async queryPool(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus?: string,
    keyword = '',
    forceRefresh = false,
  ): Promise<CourseClass[]> {
    await this.ensureAlive();
    const targetCampus = campus || this.cas.campus || '1';
    const cacheKey = `${this.cas.batchCode}:${classType}:${targetCampus}`;

    let courses = !forceRefresh ? this.poolCache.get(cacheKey) : undefined;
    if (!courses) {
      courses = await this.fetchAllPages(classType, targetCampus);
      this.poolCache.set(cacheKey, courses);
    }

    if (!keyword.trim()) return courses;
    const kw = keyword.trim().toLowerCase();
    return courses.filter(
      (c) =>
        c.courseName.toLowerCase().includes(kw) ||
        c.teacherName.toLowerCase().includes(kw) ||
        c.courseNumber.toLowerCase().includes(kw) ||
        c.teachingClassId.toLowerCase().includes(kw),
    );
  }

  private async fetchAllPages(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus: string,
  ): Promise<CourseClass[]> {
    const cfg = POOL_QUERY_CONFIGS[classType];
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/${cfg.endpoint}`;
    const campusMap = this.getCampusMap();

    const makeQuerySetting = (pageNumber: number) =>
      JSON.stringify({
        data: {
          studentCode: this.cas.studentCode,
          campus,
          electiveBatchCode: this.cas.batchCode,
          isMajor: '1',
          teachingClassType: classType,
          checkConflict: '2',
          checkCapacity: '2',
          queryContent: '',
        },
        pageSize: '50',
        pageNumber: String(pageNumber),
        order: '',
      });

    const firstResp = await this.cas.http.request(url, {
      method: 'POST',
      headers: { Token: this.cas.token },
      form: { querySetting: makeQuerySetting(0) },
    });

    const firstJson = JSON.parse(firstResp.bodyText) as {
      totalCount?: number | string;
      dataList?: unknown;
    };

    const all: CourseClass[] = [
      ...normalizeXkfwRecords(firstJson.dataList, classType, campusMap, campus, this.dictionaryMaps),
    ];

    const totalCount = Number(firstJson.totalCount ?? 0);
    const totalPages = Math.min(40, Math.ceil(totalCount / 50));

    for (let page = 1; page < totalPages; page++) {
      const pageResp = await this.cas.http.request(url, {
        method: 'POST',
        headers: { Token: this.cas.token },
        form: { querySetting: makeQuerySetting(page) },
      });
      try {
        const pj = JSON.parse(pageResp.bodyText) as { dataList?: unknown };
        all.push(
          ...normalizeXkfwRecords(pj.dataList, classType, campusMap, campus, this.dictionaryMaps),
        );
      } catch {
        break;
      }
    }

    return all;
  }

  public async checkCapacity(teachingClassId: string): Promise<{
    teachingClassId: string;
    selectedCount: number;
    capacity: number;
  }> {
    await this.ensureAlive();
    const params = new URLSearchParams({
      teachingClassId,
      capacitySuffix: '',
      xh: this.cas.studentCode,
      timestamp: String(Date.now()),
    });
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/teachingclass/capacity.do?${params.toString()}`;
    const resp = await this.cas.http.request(url, {
      method: 'GET',
      headers: { Token: this.cas.token },
    });
    const j = JSON.parse(resp.bodyText) as {
      data?: { numberOfSelected?: string | number; classCapacity?: string | number };
    };
    const capacity = Number(j.data?.classCapacity ?? 0);
    const selectedCount = Number(j.data?.numberOfSelected ?? 0);
    if (!Number.isFinite(capacity) || capacity <= 0) {
      throw new Error('未能读取教学班容量（会话可能已失效或当前轮次未开放容量查询）');
    }
    return { teachingClassId, selectedCount, capacity };
  }

  /**
   * 一键同步指定校区（或默认校区 + 常见跨选校区）的完整选课池 + 已选课，返回可直接离线保存的 CatalogSnapshot
   */
  public async syncCatalog(
    campusCodes?: string[],
    pools: Array<Exclude<CoursePoolType, 'MANUAL'>> = ALL_POOLS,
  ): Promise<CatalogSnapshot> {
    await this.ensureAlive();
    const targetCampuses =
      campusCodes && campusCodes.length > 0
        ? campusCodes
        : [this.cas.campus || this.campusList[0]?.code || '1'];

    const selectedList = await this.querySelected().catch(() => [] as CourseClass[]);
    const selectedIds = selectedList.map((c) => c.teachingClassId);
    const selectedSet = new Set(selectedIds);

    const merged = new Map<string, CourseClass>();

    // 先放入五大池课程（元数据更全），再合并已选课程
    for (const campus of targetCampuses) {
      for (const pool of pools) {
        try {
          const list = await this.queryPool(pool, campus, '', true);
          for (const item of list) {
            const existing = merged.get(item.teachingClassId);
            if (!existing) {
              merged.set(item.teachingClassId, {
                ...item,
                isPreselected: selectedSet.has(item.teachingClassId),
              });
            }
          }
        } catch {
          // 某些轮次可能暂未开放某一分类（例如方案外跨选 FAWKC），跳过而不中断整体同步
        }
      }
    }

    for (const sel of selectedList) {
      const existing = merged.get(sel.teachingClassId);
      if (existing) {
        existing.isPreselected = true;
        if (!existing.credit && sel.credit) existing.credit = sel.credit;
      } else {
        merged.set(sel.teachingClassId, sel);
      }
    }

    const batchName = this.batchNameMap.get(this.cas.batchCode) || this.cas.batchCode || '当前选课轮次';
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      source: 'xkfw',
      termLabel: batchName,
      batchCode: this.cas.batchCode,
      batchName,
      studentCode: this.cas.studentCode,
      defaultCampus: this.cas.campus,
      campuses: this.campusList,
      courses: Array.from(merged.values()),
      selectedIds,
    };
  }
}
