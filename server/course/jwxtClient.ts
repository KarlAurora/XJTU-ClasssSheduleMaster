import type {
  CampusInfo,
  CatalogSnapshot,
  CourseClass,
  CoursePoolType,
  DepartmentOption,
  ElectiveCategoryOption,
  SchoolCourseSearchParams,
  SchoolCourseSearchResult,
  TermOption,
} from '../../shared/types.js';
import { classifyCourseNature, resolveCourseNature } from '../../shared/courseClassification.js';
import {
  formatLocationsSummary,
  formatSessionsSummary,
  parseTeachingPlaceString,
} from '../../shared/scheduleParser.js';
import { JWXT_BASE_URL, XjtuCasSession } from '../auth/casClient.js';

const KCBCX_BASE = `${JWXT_BASE_URL}/jwapp/sys/kcbcx`;
const KCBCX_INDEX_URL = `${KCBCX_BASE}/*default/index.do`;
const CURRENT_TERM_URL = `${KCBCX_BASE}/modules/bjkcb/dqxnxq.do`;
const TERM_LIST_URL = `${KCBCX_BASE}/modules/bjkcb/xnxqcx.do`;
const DEPT_URL = `${JWXT_BASE_URL}/jwapp/code/44e02e19-e31b-4916-91b2-0a04380cbd3a.do`;
const SCHOOL_COURSE_QUERY_URL = `${KCBCX_BASE}/modules/qxkcb/qxfbkccx.do`;

const KCBCX_AJAX_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
  Referer: KCBCX_INDEX_URL,
};

export const JWXT_CAMPUS_OPTIONS: CampusInfo[] = [
  { code: '1', name: '兴庆校区' },
  { code: '2', name: '雁塔校区' },
  { code: '3', name: '曲江校区' },
  { code: '4', name: '苏州校区' },
  { code: '5', name: '创新港校区' },
];

export const JWXT_ELECTIVE_CATEGORIES: ElectiveCategoryOption[] = [
  { code: '07', name: '基础通识类核心课' },
  { code: '06', name: '基础通识类选修课' },
  { code: '08', name: '钱学森学院特色课' },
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

/**
 * 将本科教务系统 (jwxt.xjtu.edu.cn) qxfbkccx.do 返回的全校开课行归一化为标准 CourseClass。
 * 供前端提前规划跨选课程（绕开选课系统第一轮不开放 FAWKC 跨选的限制），导出供单元测试验证。
 */
export function normalizeJwxtSchoolCourseRows(
  rows: unknown,
  fallbackTermCode = '',
): CourseClass[] {
  if (!Array.isArray(rows)) return [];
  const results: CourseClass[] = [];

  for (const raw of rows as Array<Record<string, unknown>>) {
    const courseNumber = asString(raw.KCH);
    const courseName = asString(raw.KCM);
    if (!courseName) continue;

    const sectionNumber = asString(raw.KXH);
    const termCode = asString(raw.XNXQDM) || fallbackTermCode;
    const teachingClassId =
      asString(raw.JXBID) ||
      `JWXT-${termCode || 'TERM'}-${courseNumber || courseName}-${sectionNumber || results.length + 1}`;

    const isPublicElective = asString(raw.SFXGXK) === '1';
    const electiveCode = asString(raw.XGXKLBDM);
    const electiveDisplay = asString(raw.XGXKLBDM_DISPLAY);
    const natureDisplay = asString(raw.KCXZDM_DISPLAY ?? raw.KCLBDM_DISPLAY);
    const natureCode = asString(raw.KCXZDM ?? raw.KCLBDM);

    const isGeneral = isPublicElective || Boolean(electiveCode) || Boolean(electiveDisplay);
    const classType: CoursePoolType = isGeneral ? 'XGXK' : 'FAWKC';

    const classified = classifyCourseNature({
      classType,
      courseTypeName: electiveDisplay || natureDisplay || (isGeneral ? '基础通识' : '全校开课 · 跨选预览'),
      courseTypeCode: electiveCode || natureCode,
      courseNatureName: natureDisplay,
      courseNatureCode: natureCode,
      publicCourseTypeName: electiveDisplay,
      publicCourseTypeCode: electiveCode,
      courseNumber,
      courseName,
      isPublicElective: isGeneral,
      fromJwxt: true,
    });

    const campusCode = asString(raw.XXXQDM) || '1';
    const campusName =
      asString(raw.XXXQDM_DISPLAY) ||
      JWXT_CAMPUS_OPTIONS.find((c) => c.code === campusCode)?.name ||
      campusCode;

    const rawTimePlace = asString(raw.YPSJDD);
    const sessions = parseTeachingPlaceString(rawTimePlace);

    const classGroup = asString(raw.SKBJ);
    const remarkParts: string[] = [];
    if (classGroup) remarkParts.push(`面向班级：${classGroup}`);
    if (termCode) remarkParts.push(`学期：${termCode}`);
    remarkParts.push('来源：教务全校课表（可用于第一轮提前跨选规划）');

    results.push({
      teachingClassId,
      courseNumber,
      courseKey: courseNumber ? `${courseNumber}::NO` : `${courseName}::${classType}`,
      courseName,
      teacherName: asString(raw.SKJS),
      credit: asNumber(raw.XF) ?? 0,
      hours: asNumber(raw.XS),
      classType,
      courseTypeName:
        classified.displayLabel ||
        electiveDisplay ||
        natureDisplay ||
        (isGeneral ? '基础通识' : '全校开课 · 跨选预览'),
      courseTypeCode: electiveCode || natureCode || undefined,
      courseNature: classified.nature,
      courseNatureSource: classified.source,
      rawNatureLabel: [electiveDisplay, natureDisplay].filter(Boolean).join(' / ') || undefined,
      dataSource: 'jwxt',
      sectionNumber: sectionNumber || undefined,
      classGroup: classGroup || undefined,
      departmentName: asString(raw.KKDWDM_DISPLAY) || undefined,
      campus: campusCode,
      campusName,
      teachingPlace: formatLocationsSummary(sessions, rawTimePlace),
      classTime: sessions.length > 0 ? formatSessionsSummary(sessions) : rawTimePlace || '时间待定',
      sessions,
      capacity: asNumber(raw.KRL),
      selectedCount: asNumber(raw.XKZRS ?? raw.NSXKRS),
      remark: remarkParts.join(' · '),
    });
  }

  return results;
}

export function buildJwxtQuerySetting(params: SchoolCourseSearchParams): string {
  const parts: unknown[] = [];

  const pushStringCond = (
    name: string,
    caption: string,
    builder: 'include' | 'equal',
    value: string | undefined,
  ) => {
    const trimmed = (value || '').trim();
    if (!trimmed) return;
    parts.push({
      name,
      caption,
      linkOpt: 'AND',
      builderList: 'cbl_String',
      builder,
      value: trimmed,
    });
  };

  pushStringCond('KCM', '课程名', 'include', params.courseName);
  pushStringCond('KCH', '课程号', 'include', params.courseCode);
  pushStringCond('SKJS', '上课教师', 'include', params.teacher);
  pushStringCond('KKDWDM', '开课单位', 'equal', params.departmentCode);
  pushStringCond('SKBJ', '上课班级', 'include', params.className);
  pushStringCond('XXXQDM', '学校校区', 'equal', params.campusCode);

  if (params.isPublicElective === true || params.isPublicElective === false) {
    pushStringCond('SFXGXK', '是否校公选课', 'equal', params.isPublicElective ? '1' : '0');
  }

  const electiveCat = (params.electiveCategoryCode || '').trim();
  if (electiveCat) {
    parts.push({
      name: 'XGXKLBDM',
      caption: '校公选课类别',
      linkOpt: 'AND',
      builderList: 'cbl_m_List',
      builder: 'm_value_equal',
      value: electiveCat,
    });
  }

  // 必选：学期 + 开课任务状态
  parts.push([
    { name: 'XNXQDM', value: params.termCode.trim(), linkOpt: 'and', builder: 'equal' },
    [
      { name: 'RWZTDM', value: '1', linkOpt: 'and', builder: 'equal' },
      { name: 'RWZTDM', linkOpt: 'or', builder: 'isNull' },
    ],
  ]);

  parts.push({
    name: '*order',
    value: '+KKDWDM,+KCH,+KXH',
    linkOpt: 'AND',
    builder: 'm_value_equal',
  });

  return JSON.stringify(parts);
}

export interface UnifiedMergeStats {
  xkfwCount: number;
  jwxtAddedCount: number;
  jwxtAddedCrossCount: number;
  jwxtAddedGeneralCount: number;
  enrichedCount: number;
}

/**
 * 将选课系统 (xkfw) 校区代码/名称映射为本科教务系统 (jwxt) 的校区代码 (1兴庆/2雁塔/3曲江/4苏州/5创新港)
 */
export function mapCampusToJwxtCode(campusCode: string, campusName = ''): string {
  const name = campusName.trim();
  if (name.includes('兴庆')) return '1';
  if (name.includes('雁塔')) return '2';
  if (name.includes('曲江')) return '3';
  if (name.includes('苏州')) return '4';
  if (name.includes('创新港')) return '5';
  if (['1', '2', '3', '4', '5'].includes(campusCode.trim())) return campusCode.trim();
  return '';
}

/**
 * 根据选课轮次名称/批次号自动匹配教务系统对应的学年学期代码 (如 "2025-2026-2")
 */
export function inferTermCodeFromBatch(
  batchName: string,
  batchCode: string,
  terms: TermOption[],
  currentTerm = '',
): string {
  const candidates: string[] = [];

  // 1) 从名称提取如 "2025-2026学年第二学期" 或 "2026-2027-1"
  const mFull = batchName.match(/(20\d{2})\s*[-–]\s*(20\d{2}).*?(第?([一二三四1234])学期|-([1234]))/);
  if (mFull) {
    const semMap: Record<string, string> = { 一: '1', 二: '2', 三: '3', 四: '4' };
    const rawSem = mFull[4] || mFull[5] || '';
    const sem = semMap[rawSem] || rawSem;
    if (sem) candidates.push(`${mFull[1]}-${mFull[2]}-${sem}`);
  }

  // 2) 从批次号前缀提取如 "202520262..."
  const mCode = batchCode.match(/(20\d{2})(20\d{2})([1234])/);
  if (mCode) {
    candidates.push(`${mCode[1]}-${mCode[2]}-${mCode[3]}`);
  }

  const termCodeSet = new Set(terms.map((t) => t.code));
  for (const c of candidates) {
    if (termCodeSet.size === 0 || termCodeSet.has(c)) {
      return c;
    }
  }
  if (currentTerm) return currentTerm;
  return terms[0]?.code || candidates[0] || '';
}

/**
 * 将选课系统 (xkfw) 课程池与本科教务全校课表 (jwxt) 合并为单一统一课程目录：
 * 1) 对已在 xkfw 中的课程：按教学班号/课程号用 jwxt 元数据补强（尤其是用 XGXKLBDM 自动区分通识核心/通识选修，以及补充面向班级 SKBJ、课序号、学时）；
 * 2) 对 xkfw 中缺失的课程（如第一轮未开放的跨专业课程 FAWKC）：自动并入统一目录并标注来源为 jwxt，实现单入口排课与跨选。
 */
export function mergeXkfwAndJwxtCourses(
  xkfwCourses: CourseClass[],
  jwxtCourses: CourseClass[],
): { courses: CourseClass[]; stats: UnifiedMergeStats } {
  const jwxtById = new Map<string, CourseClass>();
  const jwxtByCourseNo = new Map<string, CourseClass>();

  for (const jc of jwxtCourses) {
    if (!jwxtById.has(jc.teachingClassId)) {
      jwxtById.set(jc.teachingClassId, jc);
    }
    if (jc.courseNumber && !jwxtByCourseNo.has(jc.courseNumber)) {
      jwxtByCourseNo.set(jc.courseNumber, jc);
    } else if (
      jc.courseNumber &&
      (jc.courseNature === 'general_core' || jc.courseNature === 'general_elective')
    ) {
      jwxtByCourseNo.set(jc.courseNumber, jc);
    }
  }

  const merged: CourseClass[] = [];
  const seenIds = new Set<string>();
  let enrichedCount = 0;

  for (const xc of xkfwCourses) {
    seenIds.add(xc.teachingClassId);
    const exactMatch = jwxtById.get(xc.teachingClassId);
    const courseMatch =
      exactMatch ?? (xc.courseNumber ? jwxtByCourseNo.get(xc.courseNumber) : undefined);

    if (!courseMatch) {
      merged.push(xc);
      continue;
    }

    const updated: CourseClass = { ...xc };
    let didEnrich = false;

    // 若 xkfw 未给出明确细分性质（尤其通识核心 vs 通识选修），用 jwxt 的权威字段补强
    const curNature = resolveCourseNature(updated);
    const jwxtNature = resolveCourseNature(courseMatch);
    const canUpgradeGeneral =
      updated.classType === 'XGXK' &&
      (jwxtNature === 'general_core' || jwxtNature === 'general_elective') &&
      (curNature === 'unknown' || updated.courseNatureSource === 'inferred');
    const canUpgradeUnknown =
      curNature === 'unknown' &&
      jwxtNature !== 'unknown' &&
      jwxtNature !== 'cross_elective';

    if (canUpgradeGeneral || canUpgradeUnknown) {
      updated.courseNature = jwxtNature;
      updated.courseNatureSource = 'jwxt';
      if (courseMatch.courseTypeName) updated.courseTypeName = courseMatch.courseTypeName;
      if (courseMatch.courseTypeCode) updated.courseTypeCode = courseMatch.courseTypeCode;
      if (courseMatch.rawNatureLabel) {
        updated.rawNatureLabel = [updated.rawNatureLabel, courseMatch.rawNatureLabel]
          .filter(Boolean)
          .join(' / ');
      }
      didEnrich = true;
    }

    if (!updated.classGroup && exactMatch?.classGroup) {
      updated.classGroup = exactMatch.classGroup;
      didEnrich = true;
    }
    if (!updated.sectionNumber && exactMatch?.sectionNumber) {
      updated.sectionNumber = exactMatch.sectionNumber;
      didEnrich = true;
    }
    if (!updated.departmentName && courseMatch.departmentName) {
      updated.departmentName = courseMatch.departmentName;
      didEnrich = true;
    }
    if (!updated.hours && courseMatch.hours) {
      updated.hours = courseMatch.hours;
      didEnrich = true;
    }
    if (updated.sessions.length === 0 && exactMatch && exactMatch.sessions.length > 0) {
      updated.sessions = exactMatch.sessions;
      updated.classTime = exactMatch.classTime;
      if (!updated.teachingPlace) updated.teachingPlace = exactMatch.teachingPlace;
      didEnrich = true;
    }

    if (didEnrich) enrichedCount++;
    merged.push(updated);
  }

  let jwxtAddedCrossCount = 0;
  let jwxtAddedGeneralCount = 0;

  for (const jc of jwxtCourses) {
    if (seenIds.has(jc.teachingClassId)) continue;
    seenIds.add(jc.teachingClassId);
    merged.push(jc);
    if (jc.classType === 'XGXK') {
      jwxtAddedGeneralCount++;
    } else {
      jwxtAddedCrossCount++;
    }
  }

  return {
    courses: merged,
    stats: {
      xkfwCount: xkfwCourses.length,
      jwxtAddedCount: jwxtAddedCrossCount + jwxtAddedGeneralCount,
      jwxtAddedCrossCount,
      jwxtAddedGeneralCount,
      enrichedCount,
    },
  };
}

/**
 * 严格只读的西交本科教务系统 (jwxt.xjtu.edu.cn) 全校课表查询客户端。
 * 复用统一身份认证 CookieJar 自动单点登录，用于合并全校开课与提前跨选规划。
 */
export class JwxtSchoolCourseClient {
  private kcbcxInitialized = false;
  private cachedTerms: TermOption[] | null = null;
  private cachedDepartments: DepartmentOption[] | null = null;
  private cachedCurrentTerm = '';
  private syncInFlight = false;

  constructor(private readonly cas: XjtuCasSession) {}

  public isSyncInFlight(): boolean {
    return this.syncInFlight;
  }

  public clearCache(): void {
    this.kcbcxInitialized = false;
    this.cachedTerms = null;
    this.cachedDepartments = null;
    this.cachedCurrentTerm = '';
  }

  private async ensureReady(): Promise<number> {
    const sso = await this.cas.ensureJwxtSso();
    if (sso.needsSafetyVerify) {
      throw new Error('本科教务系统需要完成一次短信/邮箱二次认证，请在连接窗口中完成验证');
    }
    if (!sso.ready) {
      throw new Error('尚未登录西交教务系统，请先通过统一身份认证登录');
    }
    const opEpoch = this.cas.currentEpoch;
    if (!this.kcbcxInitialized) {
      // 必须先访问 kcbcx 首页初始化应用上下文，否则后续下拉与查询接口会返回空行
      await this.cas.http.request(KCBCX_INDEX_URL, {
        method: 'GET',
        headers: { Accept: 'text/html' },
        timeoutMs: 20000,
      });
      if (this.cas.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，操作已取消');
      }
      this.kcbcxInitialized = true;
    }
    return opEpoch;
  }

  public async getMetadata(): Promise<{
    currentTerm: string;
    terms: TermOption[];
    departments: DepartmentOption[];
    campuses: CampusInfo[];
    electiveCategories: ElectiveCategoryOption[];
  }> {
    const opEpoch = await this.ensureReady();

    // 并行拉取当前学期、学期列表与开课单位字典，显著降低弹窗首开延迟
    const [curRes, termRes, deptRes] = await Promise.allSettled([
      this.cachedCurrentTerm
        ? Promise.resolve(this.cachedCurrentTerm)
        : this.cas.http
            .request(CURRENT_TERM_URL, {
              method: 'POST',
              headers: KCBCX_AJAX_HEADERS,
              form: {},
              timeoutMs: 15000,
            })
            .then((r) => {
              const cj = JSON.parse(r.bodyText) as {
                datas?: { dqxnxq?: { rows?: Array<{ DM?: string }> } };
              };
              return asString(cj.datas?.dqxnxq?.rows?.[0]?.DM);
            }),
      this.cachedTerms
        ? Promise.resolve(this.cachedTerms)
        : this.cas.http
            .request(TERM_LIST_URL, {
              method: 'POST',
              headers: KCBCX_AJAX_HEADERS,
              form: { '*order': '-DM' },
              timeoutMs: 15000,
            })
            .then((r) => {
              const tj = JSON.parse(r.bodyText) as {
                datas?: { xnxqcx?: { rows?: Array<{ DM?: string; MC?: string }> } };
              };
              return (tj.datas?.xnxqcx?.rows ?? [])
                .map((row) => ({
                  code: asString(row.DM),
                  name: asString(row.MC) || asString(row.DM),
                }))
                .filter((t) => Boolean(t.code));
            }),
      this.cachedDepartments
        ? Promise.resolve(this.cachedDepartments)
        : this.cas.http
            .request(DEPT_URL, {
              method: 'POST',
              headers: KCBCX_AJAX_HEADERS,
              form: {},
              timeoutMs: 15000,
            })
            .then((r) => {
              const dj = JSON.parse(r.bodyText) as {
                datas?: { code?: { rows?: Array<{ id?: string; name?: string }> } };
              };
              return (dj.datas?.code?.rows ?? [])
                .map((row) => ({ id: asString(row.id), name: asString(row.name) }))
                .filter((d) => Boolean(d.id && d.name))
                .map((d) => ({ code: d.id, name: d.name }))
                .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
            }),
    ]);

    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    const terms = termRes.status === 'fulfilled' ? termRes.value : [];
    const departments = deptRes.status === 'fulfilled' ? deptRes.value : [];
    let currentTerm = curRes.status === 'fulfilled' ? curRes.value : '';

    if (terms.length > 0) this.cachedTerms = terms;
    if (departments.length > 0) this.cachedDepartments = departments;
    if (!currentTerm && terms.length > 0) {
      currentTerm = terms[0].code;
    }
    if (currentTerm) this.cachedCurrentTerm = currentTerm;

    return {
      currentTerm,
      terms,
      departments,
      campuses: JWXT_CAMPUS_OPTIONS,
      electiveCategories: JWXT_ELECTIVE_CATEGORIES,
    };
  }

  public async searchCourses(params: SchoolCourseSearchParams): Promise<SchoolCourseSearchResult> {
    const opEpoch = await this.ensureReady();

    const termCode = params.termCode.trim();
    if (!termCode) {
      throw new Error('请选择要查询的学年学期');
    }

    const pageNumber = Math.max(1, Math.min(200, Math.floor(params.page ?? 1)));
    const pageSize = Math.max(1, Math.min(100, Math.floor(params.pageSize ?? 30)));
    const weekday =
      params.weekday && params.weekday >= 1 && params.weekday <= 7
        ? String(params.weekday)
        : '';
    const startSection =
      params.startSection && params.startSection >= 1 && params.startSection <= 11
        ? String(params.startSection)
        : '';
    const endSection =
      params.endSection && params.endSection >= 1 && params.endSection <= 11
        ? String(params.endSection)
        : '';

    const resp = await this.cas.http.request(SCHOOL_COURSE_QUERY_URL, {
      method: 'POST',
      headers: KCBCX_AJAX_HEADERS,
      form: {
        querySetting: buildJwxtQuerySetting({ ...params, termCode }),
        '*order': '+KKDWDM,+KCH,+KXH',
        SKXQ: weekday,
        KSJC: startSection,
        JSJC: endSection,
        pageSize: String(pageSize),
        pageNumber: String(pageNumber),
      },
      timeoutMs: 20000,
    });

    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    if (resp.finalUrl.includes('login.xjtu.edu.cn')) {
      this.kcbcxInitialized = false;
      this.cas.invalidateAliveCache();
      throw new Error('教务系统登录态已失效，请重新登录');
    }

    let parsed: {
      datas?: { qxfbkccx?: { totalSize?: number | string; rows?: unknown } };
    };
    try {
      parsed = JSON.parse(resp.bodyText) as {
        datas?: { qxfbkccx?: { totalSize?: number | string; rows?: unknown } };
      };
    } catch {
      this.kcbcxInitialized = false;
      this.cas.invalidateAliveCache();
      throw new Error('教务系统返回了非预期响应，请重新登录教务系统后再试');
    }

    const block = parsed.datas?.qxfbkccx;
    const courses = normalizeJwxtSchoolCourseRows(block?.rows, termCode);
    const totalSize = Number(block?.totalSize ?? courses.length) || courses.length;

    return {
      totalSize,
      pageNumber,
      pageSize,
      termCode,
      courses,
    };
  }

  /**
   * 批量拉取指定学期、校区与学院范围内的全校开课（分页并发限速），用于与选课系统合并为单一课程来源。
   */
  public async fetchCatalogCourses(opts: {
    termCode: string;
    campusCodes?: string[];
    departmentCodes?: string[];
    maxCourses?: number;
  }): Promise<CourseClass[]> {
    const opEpoch = await this.ensureReady();
    const maxCourses = Math.max(100, Math.min(8000, opts.maxCourses ?? 6000));
    const campuses =
      opts.campusCodes && opts.campusCodes.length > 0
        ? Array.from(new Set(opts.campusCodes.filter(Boolean)))
        : [''];
    const depts =
      opts.departmentCodes && opts.departmentCodes.length > 0
        ? Array.from(new Set(opts.departmentCodes.filter(Boolean)))
        : [''];

    const merged = new Map<string, CourseClass>();
    const pageSize = 100;

    for (const campusCode of campuses) {
      for (const departmentCode of depts) {
        if (merged.size >= maxCourses || this.cas.currentEpoch !== opEpoch) break;

        const first = await this.searchCourses({
          termCode: opts.termCode,
          campusCode: campusCode || undefined,
          departmentCode: departmentCode || undefined,
          page: 1,
          pageSize,
        });

        for (const c of first.courses) {
          if (!merged.has(c.teachingClassId)) {
            merged.set(c.teachingClassId, c);
          }
        }

        const remainingAllowed = Math.max(0, maxCourses - merged.size);
        const totalPages = Math.min(
          60,
          Math.ceil(first.totalSize / pageSize),
          1 + Math.ceil(remainingAllowed / pageSize),
        );

        // 每次 3 路轻量并发拉取分页，兼顾速度与对教务系统友好
        for (let p = 2; p <= totalPages && merged.size < maxCourses; p += 3) {
          if (this.cas.currentEpoch !== opEpoch) {
            throw new Error('会话已重置，操作已取消');
          }
          const batchPages: number[] = [];
          for (let k = p; k < p + 3 && k <= totalPages; k++) batchPages.push(k);
          const settled = await Promise.allSettled(
            batchPages.map((pg) =>
              this.searchCourses({
                termCode: opts.termCode,
                campusCode: campusCode || undefined,
                departmentCode: departmentCode || undefined,
                page: pg,
                pageSize,
              }),
            ),
          );
          for (const s of settled) {
            if (s.status !== 'fulfilled') continue;
            for (const c of s.value.courses) {
              if (!merged.has(c.teachingClassId)) {
                merged.set(c.teachingClassId, c);
              }
            }
          }
        }
      }
    }

    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    return Array.from(merged.values());
  }

  /**
   * 仅基于教务全校课表构建可直接导入排课器的 CatalogSnapshot（用于选课系统暂未开放轮次的提前规划）
   */
  public async syncStandaloneCatalog(opts: {
    termCode: string;
    campusCodes?: string[];
    departmentCodes?: string[];
  }): Promise<CatalogSnapshot> {
    if (this.syncInFlight) {
      throw new Error('正在同步教务全校课表，请等待当前任务完成');
    }
    this.syncInFlight = true;
    try {
      const meta = await this.getMetadata();
      const resolvedTerm = opts.termCode.trim() || meta.currentTerm || meta.terms[0]?.code || '';
      if (!resolvedTerm) {
        throw new Error('未能获取到可用的学年学期');
      }
      const termName = meta.terms.find((t) => t.code === resolvedTerm)?.name || resolvedTerm;
      const courses = await this.fetchCatalogCourses({
        termCode: resolvedTerm,
        campusCodes: opts.campusCodes,
        departmentCodes: opts.departmentCodes,
      });

      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        source: 'xkfw',
        termLabel: `${termName}（教务全校课表）`,
        batchCode: `JWXT-${resolvedTerm}`,
        batchName: `${termName}（教务全校课表）`,
        studentCode: this.cas.studentCode,
        defaultCampus: opts.campusCodes?.[0] || '1',
        campuses: JWXT_CAMPUS_OPTIONS,
        courses,
        selectedIds: [],
      };
    } finally {
      this.syncInFlight = false;
    }
  }
}
