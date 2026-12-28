import type {
  CampusInfo,
  CatalogSnapshot,
  CourseClass,
  DepartmentOption,
  ElectiveCategoryOption,
  MajorProgramPlan,
  SchoolCourseSearchParams,
  SchoolCourseSearchResult,
  TermOption,
} from '../../shared/types.js';
import {
  DAYS_PER_WEEK,
  PERIODS_PER_DAY,
  XJTU_CAMPUSES,
  XJTU_ELECTIVE_CATEGORIES,
} from '../../shared/constants.js';
import { parseGradeYear } from '../../shared/programPlan.js';
import {
  asFiniteNumber,
  asTrimmedString,
  mapWithConcurrency,
} from '../../shared/valueParsers.js';
import { JWXT_BASE_URL, XjtuCasSession } from '../auth/casClient.js';
import {
  EpochSingleflight,
  OperationInProgressError,
} from '../http/singleflight.js';
import { mergeXkfwAndJwxtCourses } from './catalogMerger.js';
import {
  buildJwxtQuerySetting,
  normalizeJwxtSchoolCourseRows,
  normalizeJwxtTrainingPlan,
  normalizeJwxtUnscheduledRows,
  type TrainingPlanSummaryOption,
  type UnscheduledCourseHint,
} from './jwxtNormalizer.js';
import type { StudentProfileHints } from './xkfwClient.js';

const KCBCX_BASE = `${JWXT_BASE_URL}/jwapp/sys/kcbcx`;
const KCBCX_INDEX_URL = `${KCBCX_BASE}/*default/index.do`;
const CURRENT_TERM_URL = `${KCBCX_BASE}/modules/bjkcb/dqxnxq.do`;
const TERM_LIST_URL = `${KCBCX_BASE}/modules/bjkcb/xnxqcx.do`;
const DEPT_URL = `${JWXT_BASE_URL}/jwapp/code/44e02e19-e31b-4916-91b2-0a04380cbd3a.do`;
const SCHOOL_COURSE_QUERY_URL = `${KCBCX_BASE}/modules/qxkcb/qxfbkccx.do`;

const HOMEAPP_CURRENT_USER_URL = `${JWXT_BASE_URL}/jwapp/sys/homeapp/api/home/currentUser.do`;
const HOMEAPP_CHANGE_ROLE_URL = `${JWXT_BASE_URL}/jwapp/sys/homeapp/api/home/changeAppRole.do`;
const JWPUB_SET_ROLE_URL = `${JWXT_BASE_URL}/jwapp/sys/jwpubapp/pub/setJwCommonAppRole.do`;
const HOMEAPP_REFERER = `${JWXT_BASE_URL}/jwapp/sys/homeapp/home/index.html?av=&contextPath=/jwapp`;

const XSFACX_INDEX_URL = `${JWXT_BASE_URL}/jwapp/sys/xsfacx/*default/index.do`;
const XSFACX_PERSONAL_PLAN_URL = `${JWXT_BASE_URL}/jwapp/sys/xsfacx/modules/pyfacxepg/grpyfacx.do`;
const QXFACX_INDEX_URL = `${JWXT_BASE_URL}/jwapp/sys/qxfacx/*default/index.do`;
const QXFACX_PLAN_LIST_URL = `${JWXT_BASE_URL}/jwapp/sys/qxfacx/modules/pyfacxepg/qxpyfacxzl.do`;
const PYFA_GROUPS_URL = `${JWXT_BASE_URL}/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do`;
const PYFA_COURSES_URL = `${JWXT_BASE_URL}/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do`;
const PYFA_COURSES_ALT_URL = `${JWXT_BASE_URL}/jwapp/sys/jwpubapp/modules/pyfa/kzkccxnddz.do`;

const WDKB_INDEX_URL = `${JWXT_BASE_URL}/jwapp/sys/wdkb/*default/index.do`;
const WDKB_UNSCHEDULED_URL = `${JWXT_BASE_URL}/jwapp/sys/wdkb/modules/xskcb/xswpkc.do`;

const KCBCX_AJAX_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
  Referer: KCBCX_INDEX_URL,
};

const JWXT_PAGE_CONCURRENCY = 3;
const PLAN_CACHE_TTL_MS = 15 * 60 * 1000;
const JWXT_ROLE_TIMEOUT_MS = 12_000;
const JWXT_META_TIMEOUT_MS = 15_000;
const JWXT_APP_INIT_TIMEOUT_MS = 18_000;
const JWXT_QUERY_TIMEOUT_MS = 20_000;

const SEARCH_MAX_PAGE = 200;
const SEARCH_MAX_PAGE_SIZE = 100;
const SEARCH_DEFAULT_PAGE_SIZE = 30;
const CATALOG_MIN_MAX_COURSES = 100;
const CATALOG_DEFAULT_MAX_COURSES = 10_000;
const CATALOG_HARD_MAX_COURSES = 15_000;
const CATALOG_PAGE_SIZE = 100;
const CATALOG_MAX_PAGES = 120;
const PE_SUPPLEMENTAL_CAP_DELTA = 600;
const PLAN_TABLE_PAGE_SIZE = 500;
const PLAN_TABLE_MAX_PAGES = 10;

export interface JwxtMetadata {
  currentTerm: string;
  terms: TermOption[];
  departments: DepartmentOption[];
  campuses: CampusInfo[];
  electiveCategories: ElectiveCategoryOption[];
}

/**
 * 严格只读的西交本科教务系统 (jwxt.xjtu.edu.cn) 全校课表与个人培养方案客户端。
 * 复用统一身份认证 CookieJar 自动单点登录，用于合并全校开课与跨学年方案内跨选。
 */
export class JwxtSchoolCourseClient {
  private kcbcxInitialized = false;
  private xsfacxInitialized = false;
  private qxfacxInitialized = false;
  private wdkbInitialized = false;
  private studentRoleId = '';
  private studentRoleApplied = false;
  private cachedTerms: TermOption[] | null = null;
  private cachedDepartments: DepartmentOption[] | null = null;
  private cachedCurrentTerm = '';
  private cachedTrainingPlansByCode = new Map<
    string,
    { plan: MajorProgramPlan; fetchedAt: number }
  >();
  private cachedAvailablePlans: TrainingPlanSummaryOption[] | null = null;
  private cachedPrimaryPlanCode = '';
  private isSyncRunning = false;
  private cacheEpoch: number;

  private readonly readyFlight = new EpochSingleflight<number>();
  private readonly metadataFlight = new EpochSingleflight<JwxtMetadata>();

  constructor(private readonly casSession: XjtuCasSession) {
    this.cacheEpoch = casSession.currentEpoch;
  }

  private ensureCacheEpoch(): void {
    if (this.cacheEpoch === this.casSession.currentEpoch) return;
    this.cacheEpoch = this.casSession.currentEpoch;
    this.clearCache();
  }

  public clearCache(): void {
    this.kcbcxInitialized = false;
    this.xsfacxInitialized = false;
    this.qxfacxInitialized = false;
    this.wdkbInitialized = false;
    this.studentRoleId = '';
    this.studentRoleApplied = false;
    this.cachedTerms = null;
    this.cachedDepartments = null;
    this.cachedCurrentTerm = '';
    this.cachedTrainingPlansByCode.clear();
    this.cachedAvailablePlans = null;
    this.cachedPrimaryPlanCode = '';
    this.readyFlight.clear();
    this.metadataFlight.clear();
  }

  private ensureReady(): Promise<number> {
    this.ensureCacheEpoch();
    const startEpoch = this.casSession.currentEpoch;
    return this.readyFlight.run(startEpoch, async () => {
      const sso = await this.casSession.ensureJwxtSso();
      if (sso.needsSafetyVerify) {
        throw new Error('本科教务系统需要完成一次短信/邮箱二次认证，请在连接窗口中完成验证');
      }
      if (!sso.ready) {
        throw new Error('尚未登录西交教务系统，请先通过统一身份认证登录');
      }
      const opEpoch = this.casSession.currentEpoch;
      if (!this.kcbcxInitialized) {
        // 必须先访问 kcbcx 首页建立应用上下文，否则下拉字典与查询接口会返回空行
        await this.casSession.http.request(KCBCX_INDEX_URL, {
          method: 'GET',
          headers: { Accept: 'text/html' },
          timeoutMs: JWXT_QUERY_TIMEOUT_MS,
        });
        if (this.casSession.currentEpoch !== opEpoch) {
          throw new Error('会话已重置，操作已取消');
        }
        this.kcbcxInitialized = true;
      }
      return opEpoch;
    });
  }

  /**
   * 获取全校课表元数据（当前学期、学期列表、开课院系、校区与通识类别）。
   */
  public async getMetadata(): Promise<JwxtMetadata> {
    const opEpoch = await this.ensureReady();
    if (this.cachedTerms && this.cachedDepartments && this.cachedCurrentTerm) {
      return {
        currentTerm: this.cachedCurrentTerm,
        terms: this.cachedTerms,
        departments: this.cachedDepartments,
        campuses: [...XJTU_CAMPUSES],
        electiveCategories: [...XJTU_ELECTIVE_CATEGORIES],
      };
    }

    return this.metadataFlight.run(opEpoch, async () => {
      const [curRes, termRes, deptRes] = await Promise.allSettled([
        this.cachedCurrentTerm
          ? Promise.resolve(this.cachedCurrentTerm)
          : this.casSession.http
              .request(CURRENT_TERM_URL, {
                method: 'POST',
                headers: KCBCX_AJAX_HEADERS,
                form: {},
                timeoutMs: JWXT_META_TIMEOUT_MS,
              })
              .then((resp) => {
                const currentTermPayload = JSON.parse(resp.bodyText) as {
                  datas?: { dqxnxq?: { rows?: Array<{ DM?: string }> } };
                };
                return asTrimmedString(currentTermPayload.datas?.dqxnxq?.rows?.[0]?.DM);
              }),
        this.cachedTerms
          ? Promise.resolve(this.cachedTerms)
          : this.casSession.http
              .request(TERM_LIST_URL, {
                method: 'POST',
                headers: KCBCX_AJAX_HEADERS,
                form: { '*order': '-DM' },
                timeoutMs: JWXT_META_TIMEOUT_MS,
              })
              .then((resp) => {
                const termListPayload = JSON.parse(resp.bodyText) as {
                  datas?: { xnxqcx?: { rows?: Array<{ DM?: string; MC?: string }> } };
                };
                return (termListPayload.datas?.xnxqcx?.rows ?? [])
                  .map((row) => ({
                    code: asTrimmedString(row.DM),
                    name: asTrimmedString(row.MC) || asTrimmedString(row.DM),
                  }))
                  .filter((term) => Boolean(term.code));
              }),
        this.cachedDepartments
          ? Promise.resolve(this.cachedDepartments)
          : this.casSession.http
              .request(DEPT_URL, {
                method: 'POST',
                headers: KCBCX_AJAX_HEADERS,
                form: {},
                timeoutMs: JWXT_META_TIMEOUT_MS,
              })
              .then((resp) => {
                const deptPayload = JSON.parse(resp.bodyText) as {
                  datas?: { code?: { rows?: Array<{ id?: string; name?: string }> } };
                };
                return (deptPayload.datas?.code?.rows ?? [])
                  .map((row) => ({ code: asTrimmedString(row.id), name: asTrimmedString(row.name) }))
                  .filter((dept) => Boolean(dept.code && dept.name))
                  .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
              }),
      ]);

      if (this.casSession.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，操作已取消');
      }

      const terms = termRes.status === 'fulfilled' ? termRes.value : [];
      const departments = deptRes.status === 'fulfilled' ? deptRes.value : [];
      let currentTerm = curRes.status === 'fulfilled' ? curRes.value : '';

      if (terms.length > 0) this.cachedTerms = terms;
      if (departments.length > 0) this.cachedDepartments = departments;
      if (!currentTerm && terms.length > 0) currentTerm = terms[0].code;
      if (currentTerm) this.cachedCurrentTerm = currentTerm;

      return {
        currentTerm,
        terms,
        departments,
        campuses: [...XJTU_CAMPUSES],
        electiveCategories: [...XJTU_ELECTIVE_CATEGORIES],
      };
    });
  }

  private async queryCoursePageRaw(
    params: SchoolCourseSearchParams,
    opEpoch: number,
    prebuiltQuerySetting?: string,
  ): Promise<SchoolCourseSearchResult> {
    const termCode = params.termCode.trim();
    if (!termCode) {
      throw new Error('请选择要查询的学年学期');
    }

    const pageNumber = Math.max(1, Math.min(SEARCH_MAX_PAGE, Math.floor(params.page ?? 1)));
    const pageSize = Math.max(
      1,
      Math.min(SEARCH_MAX_PAGE_SIZE, Math.floor(params.pageSize ?? SEARCH_DEFAULT_PAGE_SIZE)),
    );
    const weekday =
      params.weekday && params.weekday >= 1 && params.weekday <= DAYS_PER_WEEK
        ? String(params.weekday)
        : '';
    const startSection =
      params.startSection && params.startSection >= 1 && params.startSection <= PERIODS_PER_DAY
        ? String(params.startSection)
        : '';
    const endSection =
      params.endSection && params.endSection >= 1 && params.endSection <= PERIODS_PER_DAY
        ? String(params.endSection)
        : '';

    const resp = await this.casSession.http.request(SCHOOL_COURSE_QUERY_URL, {
      method: 'POST',
      headers: KCBCX_AJAX_HEADERS,
      form: {
        querySetting: prebuiltQuerySetting ?? buildJwxtQuerySetting({ ...params, termCode }),
        '*order': '+KKDWDM,+KCH,+KXH',
        SKXQ: weekday,
        KSJC: startSection,
        JSJC: endSection,
        pageSize: String(pageSize),
        pageNumber: String(pageNumber),
      },
      timeoutMs: JWXT_QUERY_TIMEOUT_MS,
    });

    if (this.casSession.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }
    if (resp.finalUrl.includes('login.xjtu.edu.cn')) {
      this.kcbcxInitialized = false;
      this.casSession.invalidateAliveCache();
      throw new Error('教务系统登录态已失效，请重新登录');
    }

    let searchPayload: {
      datas?: { qxfbkccx?: { totalSize?: number | string; rows?: unknown } };
    };
    try {
      searchPayload = JSON.parse(resp.bodyText) as {
        datas?: { qxfbkccx?: { totalSize?: number | string; rows?: unknown } };
      };
    } catch {
      this.kcbcxInitialized = false;
      this.casSession.invalidateAliveCache();
      throw new Error('教务系统返回了非预期响应，请重新登录教务系统后再试');
    }

    const block = searchPayload.datas?.qxfbkccx;
    const courses = normalizeJwxtSchoolCourseRows(block?.rows, termCode);
    const totalSize = Number(block?.totalSize ?? courses.length) || courses.length;

    return { totalSize, pageNumber, pageSize, termCode, courses };
  }

  /**
   * 按指定多维条件分页检索全校开课目录。
   */
  public async searchCourses(params: SchoolCourseSearchParams): Promise<SchoolCourseSearchResult> {
    const opEpoch = await this.ensureReady();
    return this.queryCoursePageRaw(params, opEpoch);
  }

  /**
   * 批量受控并发拉取指定学期、校区与学院范围内的全校开课；
   * 若全量翻页触发截断，自动补拉「体育中心/体育学院」防止体育课因排位靠后漏抓。
   */
  public async fetchCatalogCourses(opts: {
    termCode: string;
    campusCodes?: string[];
    departmentCodes?: string[];
    maxCourses?: number;
  }): Promise<CourseClass[]> {
    const opEpoch = await this.ensureReady();
    const maxCourses = Math.max(
      CATALOG_MIN_MAX_COURSES,
      Math.min(CATALOG_HARD_MAX_COURSES, opts.maxCourses ?? CATALOG_DEFAULT_MAX_COURSES),
    );
    const campuses =
      opts.campusCodes && opts.campusCodes.length > 0
        ? Array.from(new Set(opts.campusCodes.filter(Boolean)))
        : [''];
    const hasExplicitDepartments = Boolean(opts.departmentCodes && opts.departmentCodes.length > 0);
    const departments = hasExplicitDepartments
      ? Array.from(new Set((opts.departmentCodes ?? []).filter(Boolean)))
      : [''];

    const merged = new Map<string, CourseClass>();
    let wasTruncated = false;

    const fetchScopePages = async (
      campusCode: string,
      departmentCode: string,
      capLimit: number,
    ): Promise<void> => {
      if (merged.size >= capLimit || this.casSession.currentEpoch !== opEpoch) return;

      const baseParams: SchoolCourseSearchParams = {
        termCode: opts.termCode,
        campusCode: campusCode || undefined,
        departmentCode: departmentCode || undefined,
        pageSize: CATALOG_PAGE_SIZE,
      };
      const prebuiltQuerySetting = buildJwxtQuerySetting(baseParams);
      const firstPage = await this.queryCoursePageRaw(
        { ...baseParams, page: 1 },
        opEpoch,
        prebuiltQuerySetting,
      );
      for (const course of firstPage.courses) {
        if (!merged.has(course.teachingClassId)) {
          merged.set(course.teachingClassId, course);
        }
      }

      const remainingAllowed = Math.max(0, capLimit - merged.size);
      const naturalTotalPages = Math.ceil(firstPage.totalSize / CATALOG_PAGE_SIZE);
      const totalPages = Math.min(
        CATALOG_MAX_PAGES,
        naturalTotalPages,
        1 + Math.ceil(remainingAllowed / CATALOG_PAGE_SIZE),
      );
      if (naturalTotalPages > totalPages || firstPage.totalSize > capLimit) {
        wasTruncated = true;
      }

      if (totalPages < 2 || merged.size >= capLimit) return;

      const remainingPages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
      const pageResults = await mapWithConcurrency(
        remainingPages,
        JWXT_PAGE_CONCURRENCY,
        async (pageNum) => {
          if (this.casSession.currentEpoch !== opEpoch) {
            throw new Error('会话已重置，操作已取消');
          }
          try {
            return (
              await this.queryCoursePageRaw(
                { ...baseParams, page: pageNum },
                opEpoch,
                prebuiltQuerySetting,
              )
            ).courses;
          } catch (firstErr) {
            if (this.casSession.currentEpoch !== opEpoch) throw firstErr;
            // 单页偶发网络抖动重试一次，避免长分页同步整体中断
            return (
              await this.queryCoursePageRaw(
                { ...baseParams, page: pageNum },
                opEpoch,
                prebuiltQuerySetting,
              )
            ).courses;
          }
        },
      );

      for (const list of pageResults) {
        for (const course of list) {
          if (merged.size >= capLimit) break;
          if (!merged.has(course.teachingClassId)) {
            merged.set(course.teachingClassId, course);
          }
        }
      }
    };

    for (const campusCode of campuses) {
      for (const departmentCode of departments) {
        if (merged.size >= maxCourses || this.casSession.currentEpoch !== opEpoch) {
          if (merged.size >= maxCourses) wasTruncated = true;
          break;
        }
        await fetchScopePages(campusCode, departmentCode, maxCourses);
      }
    }

    if (!hasExplicitDepartments && wasTruncated && this.casSession.currentEpoch === opEpoch) {
      const peDepartments = (this.cachedDepartments ?? []).filter((dept) => /体育/.test(dept.name));
      const peSupplementalCap = merged.size + PE_SUPPLEMENTAL_CAP_DELTA;
      for (const peDept of peDepartments) {
        for (const campusCode of campuses) {
          if (this.casSession.currentEpoch !== opEpoch || merged.size >= peSupplementalCap) break;
          await fetchScopePages(campusCode, peDept.code, peSupplementalCap);
        }
      }
    }

    if (this.casSession.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }
    return Array.from(merged.values());
  }

  /**
   * 切回网页端「学生」身份后初始化子应用上下文（规避移动教务身份导致 xsfacx/qxfacx 返回 403）。
   */
  private async ensureAppContext(
    opEpoch: number,
    app: 'xsfacx' | 'qxfacx' | 'wdkb',
  ): Promise<void> {
    if (
      (app === 'xsfacx' && this.xsfacxInitialized) ||
      (app === 'qxfacx' && this.qxfacxInitialized) ||
      (app === 'wdkb' && this.wdkbInitialized)
    ) {
      return;
    }

    const indexUrl =
      app === 'xsfacx'
        ? XSFACX_INDEX_URL
        : app === 'qxfacx'
          ? QXFACX_INDEX_URL
          : WDKB_INDEX_URL;

    if (!this.studentRoleApplied) {
      try {
        const userResp = await this.casSession.http.request(HOMEAPP_CURRENT_USER_URL, {
          method: 'GET',
          headers: { Referer: HOMEAPP_REFERER },
          timeoutMs: JWXT_ROLE_TIMEOUT_MS,
        });
        if (this.casSession.currentEpoch !== opEpoch) {
          throw new Error('会话已重置，操作已取消');
        }
        const userPayload = JSON.parse(userResp.bodyText) as {
          datas?: {
            userGroups?: Array<{
              roleId?: string;
              roleName?: string;
              currentRole?: boolean | string;
            }>;
          };
        };
        const groups = userPayload.datas?.userGroups ?? [];
        const studentRole =
          groups.find((group) => asTrimmedString(group.roleName) === '学生') ??
          groups.find((group) => asTrimmedString(group.roleName).includes('本科')) ??
          null;
        const roleId = asTrimmedString(studentRole?.roleId);
        if (roleId) {
          this.studentRoleId = roleId;
          const isAlreadyCurrent =
            studentRole?.currentRole === true || asTrimmedString(studentRole?.currentRole) === 'true';
          if (!isAlreadyCurrent) {
            await this.casSession.http.request(HOMEAPP_CHANGE_ROLE_URL, {
              method: 'POST',
              headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: HOMEAPP_REFERER },
              form: { appRole: roleId },
              timeoutMs: JWXT_ROLE_TIMEOUT_MS,
            });
          }
        }
      } catch (err) {
        if (this.casSession.currentEpoch !== opEpoch) throw err;
      }
      this.studentRoleApplied = true;
    }

    if (this.studentRoleId && (app === 'xsfacx' || app === 'qxfacx')) {
      try {
        await this.casSession.http.request(JWPUB_SET_ROLE_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: indexUrl,
          },
          form: { ROLEID: this.studentRoleId },
          timeoutMs: JWXT_ROLE_TIMEOUT_MS,
        });
      } catch (err) {
        if (this.casSession.currentEpoch !== opEpoch) throw err;
      }
    }

    await this.casSession.http.request(indexUrl, {
      method: 'GET',
      headers: { Accept: 'text/html' },
      timeoutMs: JWXT_APP_INIT_TIMEOUT_MS,
    });
    if (this.casSession.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    if (app === 'xsfacx') this.xsfacxInitialized = true;
    else if (app === 'qxfacx') this.qxfacxInitialized = true;
    else this.wdkbInitialized = true;
  }

  private async postJwxtTableRows(
    url: string,
    tableKey: string,
    referer: string,
    opEpoch: number,
    form: Record<string, string> = {},
    isPaginated = false,
  ): Promise<Array<Record<string, unknown>>> {
    const fetchPage = async (pageNumber: number, pageSize: number) => {
      const resp = await this.casSession.http.request(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: referer,
        },
        form: isPaginated
          ? { ...form, pageNumber: String(pageNumber), pageSize: String(pageSize) }
          : form,
        timeoutMs: JWXT_QUERY_TIMEOUT_MS,
      });
      if (this.casSession.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，操作已取消');
      }
      if (resp.finalUrl.includes('login.xjtu.edu.cn')) {
        throw new Error('教务系统登录态已失效，请重新登录');
      }
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`教务培养方案接口请求失败（HTTP ${resp.status}）`);
      }
      const tablePayload = JSON.parse(resp.bodyText) as {
        code?: string | number;
        datas?: Record<string, { totalSize?: number | string; rows?: unknown }>;
      };
      const code = asTrimmedString(tablePayload.code);
      if (code && code !== '0') {
        throw new Error(`教务培养方案接口返回异常（code=${code}）`);
      }
      const block = tablePayload.datas?.[tableKey];
      const rows = Array.isArray(block?.rows)
        ? (block.rows as Array<Record<string, unknown>>)
        : [];
      const totalSize = Number(block?.totalSize ?? rows.length) || rows.length;
      return { rows, totalSize };
    };

    const first = await fetchPage(1, PLAN_TABLE_PAGE_SIZE);
    if (!isPaginated || first.rows.length === 0 || first.totalSize <= first.rows.length) {
      return first.rows;
    }

    const allRows = [...first.rows];
    const totalPages = Math.min(PLAN_TABLE_MAX_PAGES, Math.ceil(first.totalSize / PLAN_TABLE_PAGE_SIZE));
    if (totalPages >= 2) {
      const pageNums = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
      const restPages = await mapWithConcurrency(
        pageNums,
        JWXT_PAGE_CONCURRENCY,
        async (pageNum) => (await fetchPage(pageNum, PLAN_TABLE_PAGE_SIZE)).rows,
      );
      for (const rows of restPages) {
        if (rows.length === 0) break;
        allRows.push(...rows);
        if (allRows.length >= first.totalSize) break;
      }
    }
    return allRows;
  }

  /**
   * 只读拉取学生本人完整专业培养方案（优先 xsfacx 个人方案，缺失时按专业与年级温和回退至 qxfacx）。
   */
  public async fetchTrainingPlan(opts?: {
    studentProfile?: StudentProfileHints;
    planCode?: string;
    forceRefresh?: boolean;
  }): Promise<{
    plan: MajorProgramPlan | null;
    availablePlans: TrainingPlanSummaryOption[];
  }> {
    const opEpoch = await this.ensureReady();
    const requestedCode = (opts?.planCode || '').trim();

    if (!opts?.forceRefresh) {
      const targetKey = requestedCode || this.cachedPrimaryPlanCode;
      const cached = targetKey ? this.cachedTrainingPlansByCode.get(targetKey) : undefined;
      if (cached) {
        if (Date.now() - cached.fetchedAt < PLAN_CACHE_TTL_MS) {
          return { plan: cached.plan, availablePlans: this.cachedAvailablePlans ?? [] };
        }
        this.cachedTrainingPlansByCode.delete(targetKey);
      }
    }

    let planRows: Array<Record<string, unknown>> = [];
    let activeApp: 'xsfacx' | 'qxfacx' = 'xsfacx';

    try {
      await this.ensureAppContext(opEpoch, 'xsfacx');
      planRows = await this.postJwxtTableRows(
        XSFACX_PERSONAL_PLAN_URL,
        'grpyfacx',
        XSFACX_INDEX_URL,
        opEpoch,
      );
    } catch (err) {
      if (this.casSession.currentEpoch !== opEpoch) throw err;
      planRows = [];
    }

    const gradeYearNum = parseGradeYear(opts?.studentProfile?.grade);
    if (planRows.length === 0 && opts?.studentProfile?.majorName && gradeYearNum) {
      const majorName = opts.studentProfile.majorName.trim();
      try {
        await this.ensureAppContext(opEpoch, 'qxfacx');
        const setting = [
          [{ name: 'PYFAMC', value: majorName, builder: 'include', linkOpt: 'OR' }],
          { name: 'NJDM', linkOpt: 'AND', builder: 'equal', value: String(gradeYearNum) },
          { name: 'FAZTDM', linkOpt: 'AND', builder: 'equal', value: '99' },
          { name: 'XDLXDM', linkOpt: 'AND', builder: 'equal', value: '01' },
        ];
        const catalogRows = await this.postJwxtTableRows(
          QXFACX_PLAN_LIST_URL,
          'qxpyfacxzl',
          QXFACX_INDEX_URL,
          opEpoch,
          {
            querySetting: JSON.stringify(setting),
            '*order': '-NJDM,+DWDM,+ZYDM',
            pageSize: '20',
            pageNumber: '1',
          },
        );
        const exactMajor = catalogRows.filter((row) =>
          asTrimmedString(row.ZYDM_DISPLAY || row.PYFAMC).includes(majorName),
        );
        if (exactMajor.length === 1) {
          planRows = exactMajor;
          activeApp = 'qxfacx';
        } else if (catalogRows.length === 1) {
          planRows = catalogRows;
          activeApp = 'qxfacx';
        }
      } catch (err) {
        if (this.casSession.currentEpoch !== opEpoch) throw err;
      }
    }

    if (planRows.length === 0) {
      return { plan: null, availablePlans: [] };
    }

    const availablePlans: TrainingPlanSummaryOption[] = planRows
      .map((row) => ({
        planCode: asTrimmedString(row.PYFADM),
        planName: asTrimmedString(row.PYFAMC) || asTrimmedString(row.PYFADM),
        routeCode: asTrimmedString(row.XDLXDM) || undefined,
        routeName: asTrimmedString(row.XDLXDM_DISPLAY) || undefined,
        grade: asTrimmedString(row.XZNJ ?? row.NJDM) || undefined,
        majorName: asTrimmedString(row.ZYDM_DISPLAY) || undefined,
        departmentName: asTrimmedString(row.YXDM_DISPLAY ?? row.DWDM_DISPLAY) || undefined,
        requiredCredits: asFiniteNumber(row.ZSYQXF),
      }))
      .filter((plan) => Boolean(plan.planCode));

    const selectedRow =
      (requestedCode ? planRows.find((row) => asTrimmedString(row.PYFADM) === requestedCode) : undefined) ??
      planRows.find((row) => asTrimmedString(row.XDLXDM) === '01') ??
      planRows[0];
    const planCode = asTrimmedString(selectedRow?.PYFADM);
    if (!planCode) return { plan: null, availablePlans };

    const referer = activeApp === 'xsfacx' ? XSFACX_INDEX_URL : QXFACX_INDEX_URL;
    const [groupRes, courseRes] = await Promise.allSettled([
      this.postJwxtTableRows(PYFA_GROUPS_URL, 'kzcx', referer, opEpoch, { PYFADM: planCode }, true),
      this.postJwxtTableRows(
        PYFA_COURSES_URL,
        'kzkccx',
        referer,
        opEpoch,
        { PYFADM: planCode },
        true,
      ),
    ]);
    if (this.casSession.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    const groupRows = groupRes.status === 'fulfilled' ? groupRes.value : [];
    let courseRows = courseRes.status === 'fulfilled' ? courseRes.value : [];
    if (courseRows.length === 0) {
      try {
        courseRows = await this.postJwxtTableRows(
          PYFA_COURSES_ALT_URL,
          'kzkccxnddz',
          referer,
          opEpoch,
          { PYFADM: planCode, '*order': '+KCH' },
          true,
        );
      } catch (err) {
        if (this.casSession.currentEpoch !== opEpoch) throw err;
      }
    }

    const normalized = normalizeJwxtTrainingPlan(selectedRow, groupRows, courseRows);
    if (this.casSession.currentEpoch === opEpoch) {
      this.cachedAvailablePlans = availablePlans;
      this.cachedTrainingPlansByCode.set(normalized.planCode, {
        plan: normalized,
        fetchedAt: Date.now(),
      });
      if (!requestedCode || !this.cachedPrimaryPlanCode) {
        this.cachedPrimaryPlanCode = normalized.planCode;
      }
    }
    return { plan: normalized, availablePlans };
  }

  /**
   * 可选只读补全：从教务「我的课表」未排课清单 (xswpkc.do) 获取本学期实习/实践课信息，失败静默返回空数组。
   */
  public async fetchUnscheduledSelectedCourses(termCode: string): Promise<UnscheduledCourseHint[]> {
    const trimmed = termCode.trim();
    if (!trimmed) return [];
    try {
      const opEpoch = await this.ensureReady();
      await this.ensureAppContext(opEpoch, 'wdkb');
      const rows = await this.postJwxtTableRows(
        WDKB_UNSCHEDULED_URL,
        'xswpkc',
        WDKB_INDEX_URL,
        opEpoch,
        { XNXQDM: trimmed },
        false,
      );
      return normalizeJwxtUnscheduledRows(rows);
    } catch {
      return [];
    }
  }

  /**
   * 仅基于教务全校课表构建可直接导入排课器的 CatalogSnapshot（用于选课系统暂未开放轮次的提前规划）。
   */
  public async syncStandaloneCatalog(opts: {
    termCode: string;
    campusCodes?: string[];
    departmentCodes?: string[];
  }): Promise<CatalogSnapshot> {
    if (this.isSyncRunning) {
      throw new OperationInProgressError('正在同步教务全校课表，请等待当前任务完成');
    }
    this.isSyncRunning = true;
    try {
      const meta = await this.getMetadata();
      const resolvedTerm = opts.termCode.trim() || meta.currentTerm || meta.terms[0]?.code || '';
      if (!resolvedTerm) {
        throw new Error('未能获取到可用的学年学期');
      }
      const termName = meta.terms.find((term) => term.code === resolvedTerm)?.name || resolvedTerm;
      const [rawCourses, planRes] = await Promise.all([
        this.fetchCatalogCourses({
          termCode: resolvedTerm,
          campusCodes: opts.campusCodes,
          departmentCodes: opts.departmentCodes,
        }),
        this.fetchTrainingPlan().catch(() => ({ plan: null, availablePlans: [] })),
      ]);

      const programPlan = planRes.plan && planRes.plan.courses.length > 0 ? planRes.plan : undefined;
      const courses = programPlan
        ? mergeXkfwAndJwxtCourses([], rawCourses, { programPlan, currentTermCode: resolvedTerm })
            .courses
        : rawCourses;

      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        source: 'xkfw',
        termCode: resolvedTerm,
        termLabel: `${termName}（教务全校课表）`,
        batchCode: `JWXT-${resolvedTerm}`,
        batchName: `${termName}（教务全校课表）`,
        studentCode: this.casSession.studentCode,
        defaultCampus: opts.campusCodes?.[0] || '1',
        campuses: [...XJTU_CAMPUSES],
        courses,
        selectedIds: [],
        ...(programPlan ? { programPlan } : {}),
      };
    } finally {
      this.isSyncRunning = false;
    }
  }
}
