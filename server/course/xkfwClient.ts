import {
  COURSE_POOL_META,
  type BatchInfo,
  type CampusInfo,
  type CatalogSnapshot,
  type CourseClass,
  type CoursePoolType,
} from '../../shared/types.js';
import {
  buildNormalizedCourseKey,
  classifyCourseNature,
  cleanSportNameCandidate,
  extractSportNameFromText,
  formatPeCourseName,
  isPhysicalEducationCourse,
  isPracticeOrInternshipCourse,
} from '../../shared/courseClassification.js';
import {
  extractCourseSchedule,
  type RawTeachingTimeItem,
} from '../../shared/scheduleParser.js';
import {
  extractBatchTermCodes,
  extractTermCodeFromCourses,
} from '../../shared/termCode.js';
import { XKFW_BASE_URL, XjtuCasSession } from '../auth/casClient.js';
import type { HttpRequestOptions } from '../http/cookieJar.js';

interface PoolQueryConfig {
  endpoint: string;
  hasTcList: boolean;
  isPublicCourse: boolean;
}

interface PoolEndpointAttempt {
  endpoint: string;
  isPublicCourse: boolean;
  isMajor: string;
  /** 非专属体育回退端点需严格按课程特征校验体育课，禁止把普通公选/主修课误标为 TYKC */
  strictVerifyPe?: boolean;
}

const POOL_QUERY_CONFIGS: Record<Exclude<CoursePoolType, 'MANUAL'>, PoolQueryConfig> = {
  TJKC: { endpoint: 'recommendedCourse.do', hasTcList: true, isPublicCourse: false },
  FANKC: { endpoint: 'programCourse.do', hasTcList: true, isPublicCourse: false },
  FAWKC: { endpoint: 'programCourse.do', hasTcList: true, isPublicCourse: false },
  TYKC: { endpoint: 'programCourse.do', hasTcList: true, isPublicCourse: false },
  XGXK: { endpoint: 'publicCourse.do', hasTcList: false, isPublicCourse: true },
};

// 西交及金智 xsxkapp 不同批次/部署下，TYKC（体育选课）可能位于 programCourse.do、publicCourse.do、
// recommendedCourse.do 或 sportCourse.do；主端点返回空时自动按序温和探测，主端点命中时零额外请求。
const TYKC_ENDPOINT_ATTEMPTS: PoolEndpointAttempt[] = [
  { endpoint: 'programCourse.do', isPublicCourse: false, isMajor: '1', strictVerifyPe: false },
  { endpoint: 'publicCourse.do', isPublicCourse: true, isMajor: '1', strictVerifyPe: true },
  { endpoint: 'recommendedCourse.do', isPublicCourse: false, isMajor: '1', strictVerifyPe: true },
  { endpoint: 'sportCourse.do', isPublicCourse: false, isMajor: '1', strictVerifyPe: false },
  { endpoint: 'programCourse.do', isPublicCourse: false, isMajor: '0', strictVerifyPe: true },
];

const ALL_POOLS: Array<Exclude<CoursePoolType, 'MANUAL'>> = [
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
];

// 体育专项 (TYKC) 置顶：若体育课同时出现在主修推荐/方案内与体育专项池，必须保留 TYKC 归属与 sportName
const POOL_MERGE_PRIORITY: Record<Exclude<CoursePoolType, 'MANUAL'>, number> = {
  TYKC: 0,
  TJKC: 1,
  FANKC: 2,
  XGXK: 3,
  FAWKC: 4,
};

const REQUEST_PAGE_SIZE = 50;
const MAX_FETCH_PAGES = 60;
const POOL_CACHE_TTL_MS = 15 * 60 * 1000; // 15 分钟软 TTL，防止长驻进程长期滞留陈旧万级课程堆内存

export interface StudentProfileHints {
  majorName?: string;
  className?: string;
  departmentName?: string;
  grade?: string;
}

const UPSTREAM_CONCURRENCY = 3; // 温和受控并发上限，兼顾提速与对学校选课系统友好

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const cur = nextIdx++;
        results[cur] = await worker(items[cur], cur);
      }
    }),
  );
  return results;
}

function asString(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function asNumber(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function extractSportName(
  primary: Record<string, unknown>,
  fallback?: Record<string, unknown>,
  courseName?: string,
  remark?: string,
  allowTextExtraction = false,
): string {
  const sportFields = [
    'sportName',
    'sportItemName',
    'sportProjectName',
    'sportTypeName',
    'tyxmmc',
    'TYXMMC',
    'TYXMDM_DISPLAY',
    'tyxm',
    'TYXM',
    'sport',
    'itemName',
    'projectName',
    'subCourseName',
  ];

  for (const field of sportFields) {
    const a = cleanSportNameCandidate(asString(primary[field]));
    if (a) return a;
    if (fallback) {
      const b = cleanSportNameCandidate(asString(fallback[field]));
      if (b) return b;
    }
  }

  if (allowTextExtraction) {
    const teachingClassName = firstNonEmpty(
      primary.teachingClassName,
      primary.teachClassName,
      primary.className,
      primary.jxbmc,
      primary.JXBMC,
      fallback?.teachingClassName,
    );
    return extractSportNameFromText(courseName, teachingClassName, remark);
  }
  return '';
}

/**
 * 兼容提取金智 xsxkapp 分页响应体中的 dataList 与 totalCount（支持顶层及 data 嵌套结构）。
 */
export function extractXkfwPagePayload(raw: unknown): {
  rawList: unknown[];
  totalCount: number;
} {
  if (!raw || typeof raw !== 'object') {
    return { rawList: [], totalCount: 0 };
  }
  const obj = raw as Record<string, unknown>;
  const nested =
    obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : undefined;

  const listCandidates = [
    obj.dataList,
    nested?.dataList,
    nested?.rows,
    nested?.list,
    obj.rows,
    obj.list,
  ];
  const rawList = listCandidates.find((c): c is unknown[] => Array.isArray(c)) ?? [];

  const countCandidates = [
    obj.totalCount,
    nested?.totalCount,
    obj.total,
    nested?.total,
    nested?.totalSize,
    obj.totalSize,
  ];
  let totalCount = 0;
  for (const c of countCandidates) {
    const n = asNumber(c);
    if (n !== undefined && n >= 0) {
      totalCount = n;
      break;
    }
  }

  return { rawList, totalCount };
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

  const isCompulsoryRaw =
    primary.isCompulsory ?? primary.compulsory ?? fallback?.isCompulsory ?? fallback?.compulsory;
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
 * 自动兼容嵌套 tcList 与扁平教学班列表，并精准识别体育专项 (TYKC) 及 sportName。
 * 导出供单元测试直接验证真实 Wisedu xsxkapp 响应结构。
 */
export function normalizeXkfwRecords(
  rawDataList: unknown,
  classType: Exclude<CoursePoolType, 'MANUAL'>,
  campusMap: Map<string, string>,
  defaultCampus: string,
  dictMaps?: Map<string, Map<string, string>>,
  strictVerifyPe = false,
): CourseClass[] {
  if (!Array.isArray(rawDataList)) return [];

  const cfg = POOL_QUERY_CONFIGS[classType];
  const results: CourseClass[] = [];

  for (const parent of rawDataList as Array<Record<string, unknown>>) {
    const hasNonEmptyTcList = Array.isArray(parent.tcList) && parent.tcList.length > 0;
    const isFlatPublicStyle = cfg.isPublicCourse && !hasNonEmptyTcList;
    const tcList = hasNonEmptyTcList
      ? (parent.tcList as Array<Record<string, unknown>>)
      : [parent];

    const baseCourseName = asString(parent.courseName ?? parent.kcm ?? parent.KCM);
    const parentCourseNumber = asString(
      parent.courseNumber ??
        parent.courseNo ??
        parent.courseCode ??
        parent.kch ??
        parent.KCH ??
        parent.kcdm ??
        parent.KCDM,
    );
    const parentCredit = asNumber(parent.credit ?? parent.xf ?? parent.XF) ?? 0;
    const parentHours = asNumber(parent.hours ?? parent.courseHour ?? parent.xs ?? parent.XS);
    const parentDept = asString(
      parent.departmentName ?? parent.collegeName ?? parent.kkdw ?? parent.KKDWDM_DISPLAY,
    );

    for (const tc of tcList) {
      const teachingClassId = asString(tc.teachingClassID ?? tc.teachingClassId ?? tc.jxbid ?? tc.JXBID);
      if (!teachingClassId) continue;

      const resolvedCourseNumber =
        parentCourseNumber ||
        asString(
          tc.courseNumber ??
            tc.courseNo ??
            tc.courseCode ??
            tc.kch ??
            tc.KCH ??
            tc.kcdm ??
            tc.KCDM,
        );
      const rawName = baseCourseName || asString(tc.courseName ?? tc.kcm ?? tc.KCM);
      if (!rawName) continue;

      const departmentName =
        asString(tc.departmentName ?? tc.collegeName ?? tc.kkdw ?? tc.KKDWDM_DISPLAY) ||
        parentDept ||
        undefined;
      const remarkText =
        asString(tc.extInfo ?? tc.remark ?? tc.teachingLanguage ?? parent.remark) || undefined;
      const hints = extractNatureHints(tc, tc === parent ? undefined : parent, dictMaps);

      // 先提取显式体育项目字段，再结合课程号/开课单位/课程名精准判定是否为体育课
      const explicitSportName = extractSportName(
        tc,
        tc === parent ? undefined : parent,
        rawName,
        remarkText,
        false,
      );
      const isPeCourse = isPhysicalEducationCourse({
        classType: strictVerifyPe ? undefined : classType,
        courseNumber: resolvedCourseNumber,
        courseName: rawName,
        departmentName,
        sportName: explicitSportName,
        courseTypeName: hints.typeName,
        courseNatureName: hints.courseNatureName,
        publicCourseTypeCode: hints.publicCourseTypeCode,
        publicCourseTypeName: hints.publicCourseTypeName,
        isPublicElective: isFlatPublicStyle,
      });

      // 当处于 TYKC 通用端点回退探测模式时，严格丢弃未经体育特征确认的非体育课程，杜绝污染
      if (strictVerifyPe && classType === 'TYKC' && !isPeCourse) {
        continue;
      }

      const effectiveClassType: Exclude<CoursePoolType, 'MANUAL'> = isPeCourse ? 'TYKC' : classType;
      const sportName =
        explicitSportName ||
        (effectiveClassType === 'TYKC'
          ? extractSportName(
              tc,
              tc === parent ? undefined : parent,
              rawName,
              remarkText,
              true,
            )
          : '');
      const courseName =
        effectiveClassType === 'TYKC' && sportName
          ? formatPeCourseName(rawName, sportName)
          : rawName;

      const campus = asString(tc.campus ?? parent.campus) || defaultCampus;
      const campusName =
        asString(tc.campusName ?? parent.campusName) || campusMap.get(campus) || campus;
      const rawPlace = firstNonEmpty(tc.teachingPlace, parent.teachingPlace);
      const rawTimeText = firstNonEmpty(
        tc.classTime,
        tc.teachingTime,
        tc.sksj,
        tc.ypsjdd,
        tc.timePlace,
        parent.classTime,
        parent.teachingTime,
      );
      const rawLocationText = firstNonEmpty(
        tc.classroomName,
        tc.classroom,
        tc.jasmc,
        tc.skdd,
        parent.classroomName,
      );
      const rawTimeList = (tc.teachingTimeList ?? parent.teachingTimeList) as
        | RawTeachingTimeItem[]
        | undefined;

      const classified = classifyCourseNature({
        classType: effectiveClassType,
        courseTypeName: hints.typeName,
        courseTypeCode: hints.typeCode,
        courseNatureName: hints.courseNatureName,
        courseNatureCode: hints.courseNatureCode,
        publicCourseTypeName: hints.publicCourseTypeName,
        publicCourseTypeCode: hints.publicCourseTypeCode,
        courseNumber: resolvedCourseNumber,
        courseName,
        departmentName,
        sportName: sportName || undefined,
        isCompulsory: hints.isCompulsory,
        isPublicElective: effectiveClassType === 'XGXK',
      });

      const resolvedTypeName =
        effectiveClassType === 'XGXK'
          ? firstNonEmpty(
              hints.publicCourseTypeName,
              hints.courseNatureName,
              hints.typeName,
              classified.displayLabel,
            ) || '基础通识'
          : firstNonEmpty(
              hints.courseNatureName,
              hints.publicCourseTypeName,
              hints.typeName,
              classified.displayLabel,
            ) || effectiveClassType;
      const resolvedTypeCode = firstNonEmpty(
        effectiveClassType === 'XGXK' ? hints.publicCourseTypeCode : hints.courseNatureCode,
        effectiveClassType === 'XGXK' ? hints.courseNatureCode : hints.publicCourseTypeCode,
        hints.typeCode,
      );
      const rawNatureLabel = Array.from(
        new Set([hints.courseNatureName, hints.publicCourseTypeName, hints.typeName].filter(Boolean)),
      ).join(' · ');

      const teacherName = asString(tc.teacherName ?? parent.teacherName);
      const schedule = extractCourseSchedule({
        teachingTimeList: rawTimeList,
        teachingPlace: rawPlace,
        timeText: rawTimeText,
        locationText: rawLocationText,
        teacherName,
      });
      const isPracticeCourse = isPracticeOrInternshipCourse({
        courseName,
        courseTypeName: resolvedTypeName,
        rawNatureLabel: rawNatureLabel || undefined,
        remark: remarkText,
      });

      results.push({
        teachingClassId,
        courseNumber: resolvedCourseNumber,
        courseKey: buildNormalizedCourseKey(
          resolvedCourseNumber,
          courseName,
          effectiveClassType,
          sportName || undefined,
        ),
        courseName,
        teacherName: asString(tc.teacherName ?? parent.teacherName),
        credit: asNumber(tc.credit ?? tc.xf) ?? parentCredit,
        hours: asNumber(tc.hours ?? tc.courseHour ?? tc.xs) ?? parentHours,
        classType: effectiveClassType,
        courseTypeName: resolvedTypeName,
        courseTypeCode: resolvedTypeCode || undefined,
        courseNature: classified.nature,
        courseNatureSource: classified.source,
        rawNatureLabel: rawNatureLabel || undefined,
        dataSource: 'xkfw',
        sectionNumber: firstNonEmpty(tc.sectionNumber, tc.kxh, tc.KXH) || undefined,
        classGroup: firstNonEmpty(tc.classGroup, tc.skbj, tc.SKBJ, parent.skbj) || undefined,
        departmentName,
        campus,
        campusName,
        sportName: sportName || undefined,
        teachingPlace: schedule.teachingPlace,
        classTime: schedule.classTime,
        rawSchedule: schedule.rawSchedule,
        sessions: schedule.sessions,
        capacity: asNumber(tc.classCapacity ?? tc.capacity ?? parent.classCapacity),
        selectedCount: asNumber(tc.numberOfSelected ?? tc.selectedCount ?? parent.numberOfSelected),
        firstVolunteerCount: asNumber(tc.numberOfFirstVolunteer ?? parent.numberOfFirstVolunteer),
        ...(isPracticeCourse ? { isPracticeCourse: true } : {}),
        conflictDesc: asString(tc.conflictDesc ?? parent.conflictDesc) || undefined,
        remark: remarkText,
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
    const teachingClassId = asString(
      raw.teachingClassID ?? raw.teachingClassId ?? raw.jxbid ?? raw.JXBID,
    );
    const rawCourseName = asString(raw.courseName ?? raw.kcm ?? raw.KCM);
    if (!teachingClassId || !rawCourseName) continue;

    const courseNumber = asString(
      raw.courseNumber ?? raw.courseNo ?? raw.courseCode ?? raw.kch ?? raw.KCH ?? raw.kcdm ?? raw.KCDM,
    );
    const departmentName =
      asString(raw.departmentName ?? raw.collegeName ?? raw.kkdw ?? raw.KKDWDM_DISPLAY) ||
      undefined;
    const remarkText =
      asString(raw.extInfo ?? raw.remark ?? raw.bz ?? raw.BZ) || undefined;
    const campus = asString(raw.campus ?? raw.xq ?? raw.XQ) || '1';
    const campusName = asString(raw.campusName ?? raw.xqmc) || campusMap.get(campus) || campus;
    const rawPlace = firstNonEmpty(raw.teachingPlace, raw.skdd, raw.SKDD);
    const rawTimeText = firstNonEmpty(
      raw.classTime,
      raw.teachingTime,
      raw.sksj,
      raw.SKSJ,
      raw.ypsjdd,
      raw.YPSJDD,
      raw.timePlace,
    );
    const rawWeekHint = firstNonEmpty(raw.weekName, raw.weeks, raw.skzc, raw.SKZC, raw.zcmc, raw.ZCMC);
    const rawLocationText = firstNonEmpty(
      raw.classroomName,
      raw.classroom,
      raw.jasmc,
      raw.JASMC,
      raw.skdd,
      raw.SKDD,
    );
    const rawTimeList = raw.teachingTimeList as RawTeachingTimeItem[] | undefined;

    const teacherName = asString(raw.teacherName ?? raw.skjs ?? raw.SKJS);
    const schedule = extractCourseSchedule({
      teachingTimeList: rawTimeList,
      teachingPlace: rawPlace,
      timeText: rawTimeText,
      locationText: rawLocationText,
      teacherName,
    });

    const rawType = asString(raw.teachingClassType || raw.courseType).toUpperCase();
    const baseClassType: CoursePoolType = (
      ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC'].includes(rawType) ? rawType : 'TJKC'
    ) as CoursePoolType;

    const hints = extractNatureHints(raw, undefined, dictMaps);
    const explicitSportName = extractSportName(raw, undefined, rawCourseName, remarkText, false);
    const isPeCourse = isPhysicalEducationCourse({
      classType: baseClassType,
      courseNumber,
      courseName: rawCourseName,
      departmentName,
      sportName: explicitSportName,
      courseTypeName: hints.typeName,
      courseNatureName: hints.courseNatureName,
      publicCourseTypeCode: hints.publicCourseTypeCode,
      publicCourseTypeName: hints.publicCourseTypeName,
      isPublicElective: baseClassType === 'XGXK',
    });

    const classType: CoursePoolType = isPeCourse ? 'TYKC' : baseClassType;
    const sportName =
      explicitSportName ||
      (classType === 'TYKC'
        ? extractSportName(raw, undefined, rawCourseName, remarkText, true)
        : '');
    const courseName =
      classType === 'TYKC' && sportName ? formatPeCourseName(rawCourseName, sportName) : rawCourseName;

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
      departmentName,
      sportName: sportName || undefined,
      isCompulsory: hints.isCompulsory,
      isPublicElective: classType === 'XGXK',
    });

    const resolvedTypeName =
      firstNonEmpty(
        hints.courseNatureName,
        hints.publicCourseTypeName,
        hints.typeName,
        classified.displayLabel,
      ) || '已预置/已选课程';
    const isPracticeCourse = isPracticeOrInternshipCourse({
      courseName,
      courseTypeName: resolvedTypeName,
      rawNatureLabel:
        firstNonEmpty(hints.courseNatureName, hints.publicCourseTypeName, hints.typeName) ||
        undefined,
      remark: remarkText,
    });
    const resolvedClassTime =
      schedule.sessions.length === 0 && schedule.classTime === '时间待定' && rawWeekHint
        ? rawWeekHint
        : schedule.classTime;

    results.push({
      teachingClassId,
      courseNumber,
      courseKey: buildNormalizedCourseKey(
        courseNumber,
        courseName,
        classType,
        sportName || undefined,
      ),
      courseName,
      teacherName: asString(raw.teacherName ?? raw.skjs ?? raw.SKJS),
      credit: asNumber(raw.credit ?? raw.xf ?? raw.XF) ?? 0,
      classType,
      courseTypeName: resolvedTypeName,
      courseNature: classified.nature,
      courseNatureSource: classified.source,
      rawNatureLabel:
        firstNonEmpty(hints.courseNatureName, hints.publicCourseTypeName, hints.typeName) ||
        undefined,
      dataSource: 'xkfw',
      departmentName,
      campus,
      campusName,
      sportName: sportName || undefined,
      teachingPlace: schedule.teachingPlace,
      classTime: resolvedClassTime,
      rawSchedule: schedule.rawSchedule,
      sessions: schedule.sessions,
      isPreselected: true,
      ...(isPracticeCourse ? { isPracticeCourse: true } : {}),
      remark: remarkText,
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
  private campusMapCache = new Map<string, string>();
  private dictionaryMaps = new Map<string, Map<string, string>>();
  private batchTypeMap = new Map<string, string>();
  private batchNameMap = new Map<string, string>();
  private poolCache = new Map<string, { courses: CourseClass[]; fetchedAt: number }>();
  private poolInFlight = new Map<string, { epoch: number; promise: Promise<CourseClass[]> }>();
  private studentProfile: StudentProfileHints = {};
  private syncInFlight = false;

  private cacheEpoch: number;

  constructor(private readonly cas: XjtuCasSession) {
    this.cacheEpoch = cas.currentEpoch;
  }

  private ensureCacheEpoch(): void {
    if (this.cacheEpoch === this.cas.currentEpoch) return;
    this.cacheEpoch = this.cas.currentEpoch;
    this.clearCache();
    this.batchTypeMap.clear();
    this.batchNameMap.clear();
    this.setCampusList([]);
  }

  public isSyncInFlight(): boolean {
    return this.syncInFlight;
  }

  public getStudentProfile(): StudentProfileHints {
    this.ensureCacheEpoch();
    return { ...this.studentProfile };
  }

  public clearCache(): void {
    this.poolCache.clear();
    this.poolInFlight.clear();
    this.dictionaryMaps.clear();
    this.studentProfile = {};
  }

  public getCampuses(): CampusInfo[] {
    this.ensureCacheEpoch();
    return this.campusList;
  }

  public getCurrentBatchName(): string {
    this.ensureCacheEpoch();
    return this.batchNameMap.get(this.cas.batchCode) || '';
  }

  private setCampusList(list: CampusInfo[]): void {
    this.campusList = list;
    this.campusMapCache = new Map(list.map((c) => [c.code, c.name]));
  }

  private getCampusMap(): Map<string, string> {
    return this.campusMapCache;
  }

  private async ensureAlive(): Promise<void> {
    this.ensureCacheEpoch();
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

  /**
   * 带过期自动重试的 JSON 请求：若 TTL 缓存期内上游实际失效跳转 CAS，自动清除缓存续期并重试一次。
   */
  private async requestJson<T>(
    url: string,
    opts: HttpRequestOptions,
    opEpoch: number,
  ): Promise<T> {
    const exec = async () =>
      this.cas.http.request(url, {
        ...opts,
        headers: { ...(opts.headers ?? {}), Token: this.cas.token },
      });

    let resp = await exec();
    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    const isRedirectedToCas =
      resp.finalUrl.includes('login.xjtu.edu.cn') || resp.finalUrl.includes('/cas/');
    if (isRedirectedToCas || resp.status === 401) {
      this.cas.invalidateAliveCache();
      const relogged = await this.cas.reloginIfNeeded();
      if (!relogged || this.cas.currentEpoch !== opEpoch) {
        throw new Error('西交选课会话已过期，请重新登录');
      }
      resp = await exec();
      if (this.cas.currentEpoch !== opEpoch) {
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

  public async getBatches(): Promise<BatchInfo[]> {
    await this.ensureAlive();
    const opEpoch = this.cas.currentEpoch;
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/${encodeURIComponent(
      this.cas.studentCode,
    )}.do?timestamp=${Date.now()}`;
    const j = await this.requestJson<{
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

    // 顺带记录选课系统返回的学生专业/行政班元信息，供合并教务课表时区分方案内跨选与跨专业跨选
    if (j.data && this.cas.currentEpoch === opEpoch) {
      const stu = (j.data.student && typeof j.data.student === 'object'
        ? j.data.student
        : j.data) as Record<string, unknown>;
      const majorName = firstNonEmpty(stu.majorName, stu.zymc, j.data.majorName, j.data.zymc);
      const className = firstNonEmpty(
        stu.className,
        stu.adminClass,
        stu.bjmc,
        j.data.className,
        j.data.bjmc,
      );
      const departmentName = firstNonEmpty(
        stu.departmentName,
        stu.collegeName,
        stu.yxmc,
        j.data.departmentName,
        j.data.yxmc,
      );
      const grade = firstNonEmpty(stu.grade, stu.nj, j.data.grade, j.data.nj);
      if (majorName || className || departmentName || grade) {
        this.studentProfile = {
          ...(majorName ? { majorName } : {}),
          ...(className ? { className } : {}),
          ...(departmentName ? { departmentName } : {}),
          ...(grade ? { grade } : {}),
        };
      }
    }

    const list = j.data?.electiveBatchList ?? [];
    return list.map((b) => {
      const code = asString(b.code);
      const name = asString(b.name);
      const typeCode = asString(b.typeCode);
      if (code && this.cas.currentEpoch === opEpoch) {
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
    const opEpoch = this.cas.currentEpoch;
    // 并行触发进入轮次与字典拉取（xkxf.do 返回学生默认校区，dictionary.do 返回校区与课程性质字典）
    const [xkxfResult, dictResult] = await Promise.allSettled([
      this.requestJson<{ data?: { campus?: string } }>(
        `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/xkxf.do`,
        {
          method: 'POST',
          form: {
            xh: this.cas.studentCode,
            xklcdm: batchCode,
            xklclx: '01',
          },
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

    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    if (xkxfResult.status === 'rejected') {
      throw new Error('进入选课轮次失败，请重试');
    }
    this.cas.batchCode = batchCode;
    this.cas.batchType = this.batchTypeMap.get(batchCode) || '';
    this.clearCache();
    if (xkxfResult.value.data?.campus) {
      this.cas.campus = asString(xkxfResult.value.data.campus);
    }

    if (dictResult.status === 'fulfilled') {
      const dictList = dictResult.value.data?.dictionaryList ?? {};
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
      this.setCampusList(
        xq
          .map((item) => ({ code: asString(item.code), name: asString(item.name) }))
          .filter((item) => Boolean(item.code)),
      );
    } else {
      this.setCampusList([]);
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
    const opEpoch = this.cas.currentEpoch;
    const params = new URLSearchParams({
      timestamp: String(Date.now()),
      studentCode: this.cas.studentCode,
      electiveBatchCode: this.cas.batchCode,
    });
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/courseResult.do?${params.toString()}`;
    const j = await this.requestJson<{ dataList?: unknown }>(url, { method: 'GET' }, opEpoch);
    return normalizeSelectedRecords(j.dataList, this.getCampusMap(), this.dictionaryMaps);
  }

  public async queryPool(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus?: string,
    keyword = '',
    forceRefresh = false,
  ): Promise<CourseClass[]> {
    await this.ensureAlive();
    const opEpoch = this.cas.currentEpoch;
    const targetCampus = campus || this.cas.campus || '1';
    const cacheKey = `${this.cas.batchCode}:${classType}:${targetCampus}`;

    const cachedEntry = !forceRefresh ? this.poolCache.get(cacheKey) : undefined;
    let courses: CourseClass[] | undefined;
    if (cachedEntry) {
      if (Date.now() - cachedEntry.fetchedAt < POOL_CACHE_TTL_MS) {
        courses = cachedEntry.courses;
      } else {
        this.poolCache.delete(cacheKey);
      }
    }
    if (!courses) {
      const existingFlight = this.poolInFlight.get(cacheKey);
      if (existingFlight && existingFlight.epoch === opEpoch) {
        courses = await existingFlight.promise;
      } else {
        let entry: { epoch: number; promise: Promise<CourseClass[]> } | null = null;
        const promise = (async () => {
          try {
            return await this.fetchAllPages(classType, targetCampus, opEpoch);
          } finally {
            if (this.poolInFlight.get(cacheKey) === entry) {
              this.poolInFlight.delete(cacheKey);
            }
          }
        })();
        entry = { epoch: opEpoch, promise };
        this.poolInFlight.set(cacheKey, entry);
        courses = await promise;
        if (this.cas.currentEpoch === opEpoch) {
          const now = Date.now();
          for (const [k, v] of this.poolCache.entries()) {
            if (now - v.fetchedAt >= POOL_CACHE_TTL_MS) {
              this.poolCache.delete(k);
            }
          }
          if (this.poolCache.size >= 30 && !this.poolCache.has(cacheKey)) {
            const oldestKey = this.poolCache.keys().next().value;
            if (oldestKey !== undefined) this.poolCache.delete(oldestKey);
          }
          this.poolCache.set(cacheKey, { courses, fetchedAt: now });
        }
      }
    }

    if (!keyword.trim()) return [...courses];
    const kw = keyword.trim().toLowerCase();
    return courses.filter(
      (c) =>
        c.courseName.toLowerCase().includes(kw) ||
        (c.sportName || '').toLowerCase().includes(kw) ||
        c.teacherName.toLowerCase().includes(kw) ||
        c.courseNumber.toLowerCase().includes(kw) ||
        c.teachingClassId.toLowerCase().includes(kw),
    );
  }

  private async fetchEndpointPages(
    classType: Exclude<CoursePoolType, 'MANUAL'>,
    campus: string,
    opEpoch: number,
    attempt: PoolEndpointAttempt,
  ): Promise<CourseClass[]> {
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/${attempt.endpoint}`;
    const campusMap = this.getCampusMap();

    const makeQuerySetting = (pageNumber: number) =>
      JSON.stringify({
        data: {
          studentCode: this.cas.studentCode,
          campus,
          electiveBatchCode: this.cas.batchCode,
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

    const firstJson = await this.requestJson<unknown>(
      url,
      {
        method: 'POST',
        form: { querySetting: makeQuerySetting(0) },
      },
      opEpoch,
    );

    const strictVerifyPe = Boolean(attempt.strictVerifyPe);
    const { rawList: firstRawList, totalCount } = extractXkfwPagePayload(firstJson);
    const firstNormalized = normalizeXkfwRecords(
      firstRawList,
      classType,
      campusMap,
      campus,
      this.dictionaryMaps,
      strictVerifyPe,
    );

    const merged = new Map<string, CourseClass>();
    for (const c of firstNormalized) {
      if (!merged.has(c.teachingClassId)) {
        merged.set(c.teachingClassId, c);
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

    let effectivePageSize = REQUEST_PAGE_SIZE;
    let startPage = 1;

    // 兼容部分选课接口（如体育课/公选课）在服务端强制限制 pageSize（如 10 或 20）的情况：
    // 首页返回条数小于请求页大小但 totalCount 更大时，先探测第 2 页验证真实分页大小再并发拉齐。
    if (firstRawLen < REQUEST_PAGE_SIZE) {
      const probeJson = await this.requestJson<unknown>(
        url,
        {
          method: 'POST',
          form: { querySetting: makeQuerySetting(1) },
        },
        opEpoch,
      );
      const { rawList: probeRawList } = extractXkfwPagePayload(probeJson);
      const probeNormalized = normalizeXkfwRecords(
        probeRawList,
        classType,
        campusMap,
        campus,
        this.dictionaryMaps,
        strictVerifyPe,
      );
      let addedOnProbe = 0;
      for (const c of probeNormalized) {
        if (!merged.has(c.teachingClassId)) {
          merged.set(c.teachingClassId, c);
          addedOnProbe++;
        }
      }
      if (addedOnProbe === 0) {
        // totalCount 统计的是嵌套教学班数而非父课程数，首页已拉全，直接结束
        return Array.from(merged.values());
      }
      effectivePageSize = firstRawLen;
      startPage = 2;
    } else {
      effectivePageSize = firstRawLen;
    }

    const totalPages = Math.min(MAX_FETCH_PAGES, Math.ceil(totalCount / effectivePageSize));
    if (totalPages > startPage) {
      const remainingPages = Array.from(
        { length: totalPages - startPage },
        (_, i) => i + startPage,
      );
      const pageLists = await mapWithConcurrency(
        remainingPages,
        UPSTREAM_CONCURRENCY,
        async (page) => {
          const pj = await this.requestJson<unknown>(
            url,
            {
              method: 'POST',
              form: { querySetting: makeQuerySetting(page) },
            },
            opEpoch,
          );
          const { rawList } = extractXkfwPagePayload(pj);
          return normalizeXkfwRecords(
            rawList,
            classType,
            campusMap,
            campus,
            this.dictionaryMaps,
            strictVerifyPe,
          );
        },
      );
      for (const pageCourses of pageLists) {
        for (const c of pageCourses) {
          if (!merged.has(c.teachingClassId)) {
            merged.set(c.teachingClassId, c);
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
    const cfg = POOL_QUERY_CONFIGS[classType];
    const attempts: PoolEndpointAttempt[] =
      classType === 'TYKC'
        ? TYKC_ENDPOINT_ATTEMPTS
        : [{ endpoint: cfg.endpoint, isPublicCourse: cfg.isPublicCourse, isMajor: '1' }];

    let lastErr: unknown = null;
    let primaryErr: unknown = null;
    let hadSuccessfulAttempt = false;
    for (let idx = 0; idx < attempts.length; idx++) {
      const attempt = attempts[idx];
      try {
        const list = await this.fetchEndpointPages(classType, campus, opEpoch, attempt);
        hadSuccessfulAttempt = true;
        if (list.length > 0 || attempts.length === 1) {
          return list;
        }
      } catch (err) {
        if (this.cas.currentEpoch !== opEpoch) throw err;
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

  public async checkCapacity(teachingClassId: string): Promise<{
    teachingClassId: string;
    selectedCount: number;
    capacity: number;
  }> {
    await this.ensureAlive();
    const opEpoch = this.cas.currentEpoch;
    const params = new URLSearchParams({
      teachingClassId,
      capacitySuffix: '',
      xh: this.cas.studentCode,
      timestamp: String(Date.now()),
    });
    const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/elective/teachingclass/capacity.do?${params.toString()}`;
    const j = await this.requestJson<{
      data?: { numberOfSelected?: string | number; classCapacity?: string | number };
    }>(url, { method: 'GET' }, opEpoch);
    const capacity = Number(j.data?.classCapacity ?? 0);
    const selectedCount = Number(j.data?.numberOfSelected ?? 0);
    if (!Number.isFinite(capacity) || capacity <= 0) {
      throw new Error('未能读取教学班容量（会话可能已失效或当前轮次未开放容量查询）');
    }
    return { teachingClassId, selectedCount, capacity };
  }

  /**
   * 一键同步指定校区的完整选课池 + 已选课，采用受控并发显著缩短同步耗时，返回可直接离线保存的 CatalogSnapshot
   */
  public async syncCatalog(
    campusCodes?: string[],
    pools: Array<Exclude<CoursePoolType, 'MANUAL'>> = ALL_POOLS,
    warnings: string[] = [],
  ): Promise<CatalogSnapshot> {
    if (this.syncInFlight) {
      throw new Error('正在同步课程目录，请等待当前同步完成');
    }
    this.syncInFlight = true;
    try {
      await this.ensureAlive();
      const opEpoch = this.cas.currentEpoch;
      const targetCampuses =
        campusCodes && campusCodes.length > 0
          ? campusCodes
          : [this.cas.campus || this.campusList[0]?.code || '1'];

      // 按选课池优先级（TYKC > TJKC > FANKC > XGXK > FAWKC）排列任务，确保体育与方案内优先于方案外
      const orderedPools = [...pools].sort(
        (a, b) => POOL_MERGE_PRIORITY[a] - POOL_MERGE_PRIORITY[b],
      );
      const tasks: Array<{ campus: string; pool: Exclude<CoursePoolType, 'MANUAL'> }> = [];
      for (const pool of orderedPools) {
        for (const campus of targetCampuses) {
          tasks.push({ campus, pool });
        }
      }

      // 已选课与各课程池保持并行拉取以维持同步性能；已选课失败直接中止，不得构造虚假空已选列表。
      const [selectedList, poolResults] = await Promise.all([
        this.querySelected(),
        mapWithConcurrency(tasks, UPSTREAM_CONCURRENCY, async ({ campus, pool }) => {
          try {
            return await this.queryPool(pool, campus, '', true);
          } catch {
            // 未开放或查询失败的课程池允许跳过，但须告知用户数据不完整。
            const campusLabel = this.getCampusMap().get(campus) || campus;
            const poolLabel = COURSE_POOL_META[pool]?.label;
            warnings.push(
              `${campusLabel} · ${poolLabel ? `${poolLabel}(${pool})` : pool}`,
            );
            return [] as CourseClass[];
          }
        }),
      ]);

      if (this.cas.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，同步已取消');
      }

      const selectedIds = selectedList.map((c) => c.teachingClassId);
      const selectedSet = new Set(selectedIds);
      const merged = new Map<string, CourseClass>();

      // 先放入五大池课程（元数据更全），重复教学班互相补全 sportName / 学院 / 容量 / 节次
      for (const list of poolResults) {
        for (const item of list) {
          const existing = merged.get(item.teachingClassId);
          if (!existing) {
            merged.set(item.teachingClassId, {
              ...item,
              isPreselected: selectedSet.has(item.teachingClassId),
            });
          } else {
            if (item.classType === 'TYKC' && existing.classType !== 'TYKC') {
              existing.classType = 'TYKC';
              existing.courseKey = item.courseKey;
              if (item.courseNature && item.courseNature !== 'unknown') {
                existing.courseNature = item.courseNature;
                existing.courseNatureSource = item.courseNatureSource;
              }
            }
            if (!existing.sportName && item.sportName) {
              existing.sportName = item.sportName;
              existing.courseName = formatPeCourseName(existing.courseName, item.sportName);
            }
            if (!existing.departmentName && item.departmentName) {
              existing.departmentName = item.departmentName;
            }
            if (existing.sessions.length === 0 && item.sessions.length > 0) {
              existing.sessions = item.sessions;
              existing.classTime = item.classTime;
              existing.teachingPlace = item.teachingPlace;
            }
            if (!existing.capacity && item.capacity) {
              existing.capacity = item.capacity;
              existing.selectedCount = item.selectedCount;
            }
            if (
              (!existing.courseNature || existing.courseNature === 'unknown') &&
              item.courseNature &&
              item.courseNature !== 'unknown'
            ) {
              existing.courseNature = item.courseNature;
              existing.courseNatureSource = item.courseNatureSource;
            }
          }
        }
      }

      for (const sel of selectedList) {
        const existing = merged.get(sel.teachingClassId);
        if (existing) {
          existing.isPreselected = true;
          if (!existing.credit && sel.credit) existing.credit = sel.credit;
          if (!existing.sportName && sel.sportName) {
            existing.sportName = sel.sportName;
            if (existing.classType === 'TYKC') {
              existing.courseName = formatPeCourseName(existing.courseName, sel.sportName);
            }
          }
        } else {
          merged.set(sel.teachingClassId, sel);
        }
      }

      const batchName =
        this.batchNameMap.get(this.cas.batchCode) || this.cas.batchCode || '当前选课轮次';
      const courses = Array.from(merged.values());
      const termCode =
        extractBatchTermCodes(batchName, this.cas.batchCode)[0] ||
        extractTermCodeFromCourses(courses) ||
        undefined;
      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        source: 'xkfw',
        ...(termCode ? { termCode } : {}),
        termLabel: batchName,
        batchCode: this.cas.batchCode,
        batchName,
        studentCode: this.cas.studentCode,
        defaultCampus: this.cas.campus,
        campuses: this.campusList,
        courses,
        selectedIds,
      };
    } finally {
      this.syncInFlight = false;
    }
  }
}
