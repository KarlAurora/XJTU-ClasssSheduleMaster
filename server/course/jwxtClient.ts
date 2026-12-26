import type {
  CampusInfo,
  CourseClass,
  CoursePoolType,
  DepartmentOption,
  ElectiveCategoryOption,
  SchoolCourseSearchParams,
  SchoolCourseSearchResult,
  TermOption,
} from '../../shared/types.js';
import { classifyCourseNature } from '../../shared/courseClassification.js';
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

/**
 * 严格只读的西交本科教务系统 (jwxt.xjtu.edu.cn) 全校课表查询客户端。
 * 复用统一身份认证 CookieJar 自动单点登录，用于第一轮未开放跨选时提前检索全校开课并排入课表。
 */
export class JwxtSchoolCourseClient {
  private kcbcxInitialized = false;
  private cachedTerms: TermOption[] | null = null;
  private cachedDepartments: DepartmentOption[] | null = null;

  constructor(private readonly cas: XjtuCasSession) {}

  public clearCache(): void {
    this.kcbcxInitialized = false;
    this.cachedTerms = null;
    this.cachedDepartments = null;
  }

  private async ensureReady(): Promise<void> {
    const ok = await this.cas.ensureJwxtSso();
    if (!ok) {
      throw new Error('尚未登录西交教务系统，请先通过统一身份认证登录');
    }
    if (!this.kcbcxInitialized) {
      // 必须先访问 kcbcx 首页初始化应用上下文，否则后续下拉与查询接口会返回空行
      await this.cas.http.request(KCBCX_INDEX_URL, {
        method: 'GET',
        headers: { Accept: 'text/html' },
        timeoutMs: 20000,
      });
      this.kcbcxInitialized = true;
    }
  }

  public async getMetadata(): Promise<{
    currentTerm: string;
    terms: TermOption[];
    departments: DepartmentOption[];
    campuses: CampusInfo[];
    electiveCategories: ElectiveCategoryOption[];
  }> {
    await this.ensureReady();

    // 当前学期
    let currentTerm = '';
    try {
      const curResp = await this.cas.http.request(CURRENT_TERM_URL, {
        method: 'POST',
        headers: KCBCX_AJAX_HEADERS,
        form: {},
        timeoutMs: 15000,
      });
      const cj = JSON.parse(curResp.bodyText) as {
        datas?: { dqxnxq?: { rows?: Array<{ DM?: string }> } };
      };
      currentTerm = asString(cj.datas?.dqxnxq?.rows?.[0]?.DM);
    } catch {
      currentTerm = '';
    }

    // 学期列表
    if (!this.cachedTerms) {
      const termResp = await this.cas.http.request(TERM_LIST_URL, {
        method: 'POST',
        headers: KCBCX_AJAX_HEADERS,
        form: { '*order': '-DM' },
        timeoutMs: 15000,
      });
      const tj = JSON.parse(termResp.bodyText) as {
        datas?: { xnxqcx?: { rows?: Array<{ DM?: string; MC?: string }> } };
      };
      this.cachedTerms = (tj.datas?.xnxqcx?.rows ?? [])
        .map((r) => ({
          code: asString(r.DM),
          name: asString(r.MC) || asString(r.DM),
        }))
        .filter((t) => Boolean(t.code));
    }

    // 开课单位字典
    if (!this.cachedDepartments) {
      try {
        const deptResp = await this.cas.http.request(DEPT_URL, {
          method: 'POST',
          headers: KCBCX_AJAX_HEADERS,
          form: {},
          timeoutMs: 15000,
        });
        const dj = JSON.parse(deptResp.bodyText) as {
          datas?: { code?: { rows?: Array<{ id?: string; name?: string }> } };
        };
        this.cachedDepartments = (dj.datas?.code?.rows ?? [])
          .map((r) => ({ id: asString(r.id), name: asString(r.name) }))
          .filter((d) => Boolean(d.id && d.name))
          .map((d) => ({ code: d.id, name: d.name }))
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      } catch {
        this.cachedDepartments = [];
      }
    }

    if (!currentTerm && this.cachedTerms.length > 0) {
      currentTerm = this.cachedTerms[0].code;
    }

    return {
      currentTerm,
      terms: this.cachedTerms,
      departments: this.cachedDepartments,
      campuses: JWXT_CAMPUS_OPTIONS,
      electiveCategories: JWXT_ELECTIVE_CATEGORIES,
    };
  }

  public async searchCourses(params: SchoolCourseSearchParams): Promise<SchoolCourseSearchResult> {
    await this.ensureReady();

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

    if (resp.finalUrl.includes('login.xjtu.edu.cn')) {
      this.kcbcxInitialized = false;
      throw new Error('教务系统登录态已失效，请重新登录');
    }

    const parsed = JSON.parse(resp.bodyText) as {
      datas?: { qxfbkccx?: { totalSize?: number | string; rows?: unknown } };
    };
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
}
