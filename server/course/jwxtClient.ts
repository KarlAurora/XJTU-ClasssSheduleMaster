import type {
  CampusInfo,
  CatalogSnapshot,
  CourseClass,
  CoursePoolType,
  DepartmentOption,
  ElectiveCategoryOption,
  MajorProgramPlan,
  ProgramPlanCourse,
  SchoolCourseSearchParams,
  SchoolCourseSearchResult,
  TermOption,
} from '../../shared/types.js';
import {
  buildNormalizedCourseKey,
  classifyCourseNature,
  cleanSportNameCandidate,
  extractPeTier,
  extractSportNameFromText,
  formatPeCourseName,
  isPhysicalEducationCourse,
  isPracticeOrInternshipCourse,
  resolveCourseNature,
} from '../../shared/courseClassification.js';
import {
  buildProgramPlanCourseIndex,
  classifyPlanScope,
  formatPlanScopeCourseTypeName,
  inferPlanCourseNature,
  parseGradeYear,
  resolvePlanCourseTiming,
  resolveSelectionTermCode,
} from '../../shared/programPlan.js';
import {
  backfillSessionLocations,
  extractCourseSchedule,
  formatLocationsSummary,
  type RawTeachingTimeItem,
} from '../../shared/scheduleParser.js';
import { JWXT_BASE_URL, XjtuCasSession } from '../auth/casClient.js';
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
const PLAN_CACHE_TTL_MS = 15 * 60 * 1000; // 15 分钟软 TTL，兼顾命中率与长驻进程内存回收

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

function extractJwxtSportName(
  raw: Record<string, unknown>,
  courseName: string,
  remarkRaw: string,
  allowTextExtraction: boolean,
): string {
  const fields = [
    'TYXMDM_DISPLAY',
    'TYXMMC',
    'TYXMMC_DISPLAY',
    'TYXM',
    'sportName',
    'XMMC',
    'FXMC',
  ];
  for (const f of fields) {
    const cleaned = cleanSportNameCandidate(asString(raw[f]));
    if (cleaned) return cleaned;
  }
  if (allowTextExtraction) {
    return extractSportNameFromText(courseName, asString(raw.JXBMC), remarkRaw);
  }
  return '';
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
    const rawCourseName = asString(raw.KCM);
    if (!rawCourseName) continue;

    const sectionNumber = asString(raw.KXH);
    const termCode = asString(raw.XNXQDM) || fallbackTermCode;
    const teachingClassId =
      asString(raw.JXBID) ||
      `JWXT-${termCode || 'TERM'}-${courseNumber || rawCourseName}-${sectionNumber || results.length + 1}`;

    const isPublicElective = asString(raw.SFXGXK) === '1';
    const electiveCode = asString(raw.XGXKLBDM);
    const electiveDisplay = asString(raw.XGXKLBDM_DISPLAY);
    const natureDisplay = asString(raw.KCXZDM_DISPLAY ?? raw.KCLBDM_DISPLAY);
    const natureCode = asString(raw.KCXZDM ?? raw.KCLBDM);
    const departmentName = asString(raw.KKDWDM_DISPLAY) || undefined;
    const remarkRaw = asString(raw.BZ ?? raw.KCBZ ?? raw.JXBBZ ?? raw.SKSM);

    const isGeneral = isPublicElective || Boolean(electiveCode) || Boolean(electiveDisplay);
    const explicitSportName = extractJwxtSportName(raw, rawCourseName, remarkRaw, false);
    const isPe = isPhysicalEducationCourse({
      courseNumber,
      courseName: rawCourseName,
      departmentName,
      sportName: explicitSportName,
      courseNatureName: natureDisplay,
      publicCourseTypeCode: electiveCode,
      publicCourseTypeName: electiveDisplay,
      isPublicElective: isGeneral,
    });

    const classType: CoursePoolType = isPe ? 'TYKC' : isGeneral ? 'XGXK' : 'FAWKC';
    const sportName =
      explicitSportName ||
      (classType === 'TYKC' ? extractJwxtSportName(raw, rawCourseName, remarkRaw, true) : '');
    const courseName =
      classType === 'TYKC' && sportName
        ? formatPeCourseName(rawCourseName, sportName)
        : rawCourseName;

    const classified = classifyCourseNature({
      classType,
      courseTypeName:
        classType === 'TYKC'
          ? natureDisplay || '公共体育'
          : electiveDisplay || natureDisplay || (isGeneral ? '基础通识' : '跨专业跨选（全校课表）'),
      courseTypeCode: electiveCode || natureCode,
      courseNatureName: natureDisplay,
      courseNatureCode: natureCode,
      publicCourseTypeName: electiveDisplay,
      publicCourseTypeCode: electiveCode,
      courseNumber,
      courseName,
      departmentName,
      sportName: sportName || undefined,
      isPublicElective: classType === 'XGXK',
      fromJwxt: true,
    });

    const campusCode = asString(raw.XXXQDM) || '1';
    const campusName =
      asString(raw.XXXQDM_DISPLAY) ||
      JWXT_CAMPUS_OPTIONS.find((c) => c.code === campusCode)?.name ||
      campusCode;

    const rawTimePlace = asString(raw.YPSJDD);
    const rawTimeFallback = asString(raw.SKSJ ?? raw.SKSJDD);
    const rawLocFallback = asString(raw.SKDD ?? raw.JASMC);
    const syntheticTimeList: RawTeachingTimeItem[] | undefined =
      !rawTimePlace && !rawTimeFallback && raw.SKXQ && raw.KSJC
        ? [
            {
              dayOfWeek: asString(raw.SKXQ),
              beginSection: asString(raw.KSJC),
              endSection: asString(raw.JSJC) || asString(raw.KSJC),
              weekBin: asString(raw.SKZC),
              weekName: asString(raw.ZCMC),
              classroomName: rawLocFallback,
            },
          ]
        : undefined;

    const schedule = extractCourseSchedule({
      teachingTimeList: syntheticTimeList,
      teachingPlace: rawTimePlace,
      timeText: rawTimeFallback,
      locationText: rawLocFallback,
      teacherName: asString(raw.SKJS),
    });

    const classGroup = asString(raw.SKBJ);
    // 载荷瘦身：classGroup 已有独立字段、dataSource='jwxt' 前端已渲染徽章，避免万级课程重复拼接长固定模板文案
    const compactRemark = remarkRaw || undefined;
    const isPracticeCourse = isPracticeOrInternshipCourse({
      courseName,
      courseTypeName: classified.displayLabel || natureDisplay,
      rawNatureLabel: [electiveDisplay, natureDisplay].filter(Boolean).join(' / ') || undefined,
      remark: compactRemark,
    });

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
      teacherName: asString(raw.SKJS),
      credit: asNumber(raw.XF) ?? 0,
      hours: asNumber(raw.XS),
      classType,
      courseTypeName:
        classified.displayLabel ||
        electiveDisplay ||
        natureDisplay ||
        (classType === 'TYKC' ? '公共体育' : isGeneral ? '基础通识' : '跨专业跨选（全校课表）'),
      courseTypeCode: electiveCode || natureCode || undefined,
      courseNature: classified.nature,
      courseNatureSource: classified.source,
      rawNatureLabel: [electiveDisplay, natureDisplay].filter(Boolean).join(' / ') || undefined,
      dataSource: 'jwxt',
      sectionNumber: sectionNumber || undefined,
      classGroup: classGroup || undefined,
      departmentName,
      campus: campusCode,
      campusName,
      sportName: sportName || undefined,
      teachingPlace: schedule.teachingPlace,
      classTime: schedule.classTime,
      rawSchedule:
        schedule.rawSchedule &&
        schedule.rawSchedule !== schedule.classTime &&
        schedule.rawSchedule !== schedule.teachingPlace
          ? schedule.rawSchedule
          : undefined,
      sessions: schedule.sessions,
      capacity: asNumber(raw.KRL),
      selectedCount: asNumber(raw.XKZRS ?? raw.NSXKRS),
      ...(isPracticeCourse ? { isPracticeCourse: true } : {}),
      remark: compactRemark,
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

export interface TrainingPlanSummaryOption {
  planCode: string;
  planName: string;
  routeCode?: string;
  routeName?: string;
  grade?: string;
  majorName?: string;
  departmentName?: string;
  requiredCredits?: number;
}

export interface UnscheduledCourseHint {
  teachingClassId: string;
  courseNumber: string;
  courseName: string;
  teacherName: string;
  weekText: string;
  credit?: number;
}

/**
 * 将本科教务系统 xswpkc.do 返回的未排固定节次课程（如专业实习、科研训练、实践课）归一化为辅助元数据。
 */
export function normalizeJwxtUnscheduledRows(rows: unknown): UnscheduledCourseHint[] {
  if (!Array.isArray(rows)) return [];
  const results: UnscheduledCourseHint[] = [];
  for (const raw of rows as Array<Record<string, unknown>>) {
    const courseName = asString(raw.KCM);
    if (!courseName) continue;
    const courseNumber = asString(raw.KCH).toUpperCase();
    const teachingClassId =
      asString(raw.JXBID) || (courseNumber ? `${courseNumber}-${asString(raw.KXH)}` : '');
    results.push({
      teachingClassId,
      courseNumber,
      courseName,
      teacherName: asString(raw.SKJS),
      weekText: asString(raw.SKZC ?? raw.ZCMC),
      credit: asNumber(raw.XF),
    });
  }
  return results;
}

/**
 * 将本科教务系统个人培养方案接口 (grpyfacx.do + kzcx.do + kzkccx.do) 返回的原始行归一化为标准 MajorProgramPlan。
 * 完整保留大一~大四各学年/学期的计划修读时段与课程组层次，供跨学年「方案内跨选」精准匹配。
 */
export function normalizeJwxtTrainingPlan(
  planRow: Record<string, unknown>,
  groupRows: unknown,
  courseRows: unknown,
): MajorProgramPlan {
  const planCode = asString(planRow.PYFADM);
  const planName = asString(planRow.PYFAMC) || planCode;
  const rawGrade = asString(
    planRow.XZNJ ?? planRow.NJDM ?? planRow.XZNJ_DISPLAY ?? planRow.NJDM_DISPLAY,
  );
  const parsedGrade = parseGradeYear(rawGrade) ?? parseGradeYear(planName);
  const grade = parsedGrade ? String(parsedGrade) : rawGrade.replace(/级$/, '') || undefined;

  const groupMetaById = new Map<
    string,
    {
      id: string;
      parentId: string;
      name: string;
      natureName: string;
      categoryName: string;
    }
  >();

  if (Array.isArray(groupRows)) {
    for (const raw of groupRows as Array<Record<string, unknown>>) {
      const id = asString(raw.KZH);
      if (!id) continue;
      const parentRaw = asString(raw.FKZH);
      const parentId =
        parentRaw && parentRaw !== '-1' && parentRaw !== 'null' && parentRaw !== planCode
          ? parentRaw
          : '';
      groupMetaById.set(id, {
        id,
        parentId,
        name: asString(raw.KZM),
        natureName: asString(raw.KCXZDM_DISPLAY),
        categoryName: asString(raw.KCLBDM_DISPLAY),
      });
    }
  }

  const groupPathCache = new Map<string, string>();
  const resolveGroupPath = (id: string): string => {
    if (!id) return '';
    const cached = groupPathCache.get(id);
    if (cached !== undefined) return cached;
    const parts: string[] = [];
    const visited = new Set<string>();
    let cur = id;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const node = groupMetaById.get(cur);
      if (!node) break;
      if (node.name) parts.unshift(node.name);
      cur = node.parentId;
    }
    const joined = parts.join(' / ');
    groupPathCache.set(id, joined);
    return joined;
  };

  const courses: ProgramPlanCourse[] = [];
  if (Array.isArray(courseRows)) {
    for (const raw of courseRows as Array<Record<string, unknown>>) {
      const courseNumber = asString(raw.KCH).toUpperCase();
      const courseName = asString(raw.KCM);
      if (!courseNumber && !courseName) continue;

      const groupId = asString(raw.KZH);
      const gMeta = groupId ? groupMetaById.get(groupId) : undefined;
      const groupName = gMeta?.name || asString(raw.KZM) || undefined;
      const groupPath = (groupId ? resolveGroupPath(groupId) : '') || groupName;
      const natureName = asString(raw.KCXZDM_DISPLAY) || gMeta?.natureName || undefined;
      const categoryName = asString(raw.KCLBDM_DISPLAY) || gMeta?.categoryName || undefined;

      const plannedYear = asString(raw.JHXNDM_DISPLAY ?? raw.JHXNDM) || undefined;
      const plannedTerm = asString(raw.JHXQDM_DISPLAY ?? raw.JHXQDM) || undefined;
      const xnxqRaw = asString(raw.XNXQ_DISPLAY ?? raw.XNXQ) || undefined;
      const semNum = asNumber(raw.XDXNXQ ?? raw.JYXDXQ);
      const plannedSemester =
        semNum !== undefined && Number.isInteger(semNum) && semNum >= 1 && semNum <= 12
          ? semNum
          : undefined;

      const timing = resolvePlanCourseTiming(
        {
          plannedYear,
          plannedTerm,
          plannedTermCode: xnxqRaw,
          plannedSemester,
          plannedTermLabel: xnxqRaw,
        },
        grade,
      );

      const combinedNatureText = [natureName, categoryName, groupPath].filter(Boolean).join(' ');
      const isRequiredFlag =
        (/必修|主干/.test(combinedNatureText) || asString(raw.SFZGKC_DISPLAY) === '是') &&
        !/选修|限选|任选/.test(combinedNatureText);

      const draft: ProgramPlanCourse = {
        courseNumber,
        courseName,
        credit: asNumber(raw.XF),
        groupId: groupId || undefined,
        groupName,
        groupPath,
        natureName,
        categoryName,
        plannedYear,
        plannedTerm,
        plannedTermCode: timing.plannedTermCode,
        plannedSemester: timing.plannedSemester,
        plannedTermLabel: timing.label || undefined,
        departmentName: asString(raw.KKDWDM_DISPLAY) || undefined,
        required: isRequiredFlag,
      };
      draft.courseNature = inferPlanCourseNature(draft);
      courses.push(draft);
    }
  }

  return {
    planCode: planCode || planName,
    planName,
    grade,
    majorName: asString(planRow.ZYDM_DISPLAY ?? planRow.ZYMC) || undefined,
    departmentName: asString(planRow.YXDM_DISPLAY ?? planRow.DWDM_DISPLAY) || undefined,
    routeName: asString(planRow.XDLXDM_DISPLAY) || undefined,
    requiredCredits: asNumber(planRow.ZSYQXF),
    fetchedAt: new Date().toISOString(),
    courses,
  };
}

export interface UnifiedMergeStats {
  xkfwCount: number;
  jwxtAddedCount: number;
  jwxtAddedInPlanCount: number;
  jwxtAddedCrossYearInPlanCount: number;
  jwxtAddedPeCount: number;
  jwxtAddedCrossCount: number;
  jwxtAddedGeneralCount: number;
  enrichedCount: number;
}

export interface MergeCatalogOptions {
  studentProfile?: StudentProfileHints;
  programPlan?: MajorProgramPlan | null;
  currentTermCode?: string;
  unscheduledHints?: UnscheduledCourseHint[];
}

const GENERIC_CLASS_GROUP_REGEX = /^(?:全校|校公选|通识|公选|跨选|体育|重修|辅修)/;

function splitClassGroupTokens(classGroup?: string): string[] {
  if (!classGroup) return [];
  return Array.from(
    new Set(
      classGroup
        .split(/[,，、;；/\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2 && !GENERIC_CLASS_GROUP_REGEX.test(s)),
    ),
  );
}

function normalizeCourseNumber(code?: string): string {
  return (code || '').trim().toUpperCase();
}

const GENERIC_XKFW_TYPE_NAMES = new Set([
  '',
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
  '主修推荐',
  '方案内',
  '方案内课程',
  '方案内跨选',
  '方案外',
  '方案外课程',
  '方案外跨选',
  '跨专业跨选',
]);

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
export { inferTermCodeFromBatch } from '../../shared/termCode.js';

/**
 * 将选课系统 (xkfw) 课程池与本科教务全校课表 (jwxt) 合并为单一统一课程目录：
 * 1) 对已在 xkfw 中的课程：按教学班号/课程号用 jwxt 元数据补强（包括 XGXKLBDM 通识核心/选修分类、面向班级 SKBJ、缺失教室回填）；
 * 2) 对 xkfw 中缺失的教务教学班，精准区分「方案内跨选 (FANKC)」与「跨专业跨选 (FAWKC)」：
 *    - 课程号已存在于 xkfw 的 TJKC / FANKC 中 -> 自动归为 FANKC（方案内跨选 · 同课平行班）并继承原课程性质；
 *    - 面向行政班 SKBJ 精准命中本学生行政班 -> 自动归为 FANKC（方案内跨选 · 面向本班）；
 *    - 课程号属于 TYKC / XGXK -> 归回对应池，避免污染跨专业池；
 *    - 其余真正属于其他专业的课程 -> 归为 FAWKC（跨专业跨选）。
 */
function buildPeSessionSig(cls: CourseClass): string {
  if (cls.sessions.length === 0) return '';
  return cls.sessions
    .map((s) => `${s.dayOfWeek}:${s.startPeriod}-${s.endPeriod}:${s.weeks.join(',')}`)
    .sort()
    .join(';');
}

function buildPeDedupKey(cls: CourseClass): string {
  const teacher = cls.teacherName.trim().toLowerCase();
  const sessSig = buildPeSessionSig(cls);
  if (!teacher || !sessSig) return '';
  const campus = (cls.campusName || cls.campus || '').trim();
  return `${cls.courseKey}|${teacher}|${campus}|${sessSig}`;
}

export function mergeXkfwAndJwxtCourses(
  xkfwCourses: CourseClass[],
  jwxtCourses: CourseClass[],
  options?: MergeCatalogOptions,
): { courses: CourseClass[]; stats: UnifiedMergeStats } {
  const programPlan = options?.programPlan ?? null;
  const programPlanIndex = buildProgramPlanCourseIndex(programPlan);
  const selectionTermCode =
    resolveSelectionTermCode({
      explicitTermCode: options?.currentTermCode,
      courses: xkfwCourses,
      programPlan,
    }) || options?.currentTermCode;
  const studentGrade = programPlan?.grade || options?.studentProfile?.grade;
  const isStandaloneJwxt = xkfwCourses.length === 0;

  const xkfwTjkcCourseNos = new Set<string>();
  for (const xc of xkfwCourses) {
    if (xc.classType === 'TJKC' && xc.courseNumber) {
      xkfwTjkcCourseNos.add(normalizeCourseNumber(xc.courseNumber));
    }
  }

  const unscheduledById = new Map<string, UnscheduledCourseHint>();
  const unscheduledByNo = new Map<string, UnscheduledCourseHint>();
  for (const hint of options?.unscheduledHints ?? []) {
    if (hint.teachingClassId && !unscheduledById.has(hint.teachingClassId)) {
      unscheduledById.set(hint.teachingClassId, hint);
    }
    const hcno = normalizeCourseNumber(hint.courseNumber);
    if (hcno && !unscheduledByNo.has(hcno)) {
      unscheduledByNo.set(hcno, hint);
    }
  }

  const jwxtById = new Map<string, CourseClass>();
  const jwxtByCourseNo = new Map<string, CourseClass>();
  const jwxtPeCourseNoByTier = new Map<number, string>();

  for (const jc of jwxtCourses) {
    if (!jwxtById.has(jc.teachingClassId)) {
      jwxtById.set(jc.teachingClassId, jc);
    }
    const cno = normalizeCourseNumber(jc.courseNumber);
    if (cno && !jwxtByCourseNo.has(cno)) {
      jwxtByCourseNo.set(cno, jc);
    } else if (
      cno &&
      (jc.courseNature === 'general_core' || jc.courseNature === 'general_elective')
    ) {
      jwxtByCourseNo.set(cno, jc);
    }
    if (jc.classType === 'TYKC' && cno) {
      const tier = extractPeTier(cno, jc.courseName);
      if (tier !== null && !jwxtPeCourseNoByTier.has(tier)) {
        jwxtPeCourseNoByTier.set(tier, cno);
      }
    }
  }

  // 从 xkfw 权威课程池建立「培养方案内 / 体育 / 通识」课程号索引，用于识别 jwxt 新增平行班归属
  const xkfwInPlanByCourseNo = new Map<string, CourseClass>();
  const xkfwPeCourseNos = new Set<string>();
  const xkfwPeCourseNoByTier = new Map<number, string>();
  const xkfwPeByDedupKey = new Map<string, CourseClass[]>();
  const xkfwGeneralByCourseNo = new Map<string, CourseClass>();

  const merged: CourseClass[] = [];
  const seenIds = new Set<string>();
  let enrichedCount = 0;

  // 统计主修推荐 (TJKC) 在 jwxt 中精确匹配到的行政班频次，用于精准推导学生本人行政班
  const adminClassCourseHits = new Map<string, Set<string>>();
  const matchedTjkcCourseKeys = new Set<string>();

  for (const xc of xkfwCourses) {
    seenIds.add(xc.teachingClassId);
    const exactMatch = jwxtById.get(xc.teachingClassId);

    const updated: CourseClass = { ...xc };
    let didEnrich = false;

    // 体育课若在选课系统侧缺少课程号，尝试用教务精确匹配或同级体育1~4课程号补齐，彻底避免按来源拆分
    if (updated.classType === 'TYKC' && !updated.courseNumber) {
      const tier = extractPeTier(undefined, updated.courseName);
      const inferredNo =
        normalizeCourseNumber(exactMatch?.courseNumber) ||
        (tier !== null ? jwxtPeCourseNoByTier.get(tier) || '' : '');
      if (inferredNo) {
        updated.courseNumber = inferredNo;
        updated.courseKey = buildNormalizedCourseKey(
          inferredNo,
          updated.courseName,
          'TYKC',
          updated.sportName,
        );
        didEnrich = true;
      }
    }

    const cno = normalizeCourseNumber(updated.courseNumber);
    const courseMatch = exactMatch ?? (cno ? jwxtByCourseNo.get(cno) : undefined);

    // 若选课系统返回了无排课节次的已选课（如专业实习、实践课），尝试用教务未排课清单 (xswpkc.do) 补齐缺失的教师/周次/学分
    if (updated.sessions.length === 0 && (unscheduledById.size > 0 || unscheduledByNo.size > 0)) {
      const hint =
        unscheduledById.get(updated.teachingClassId) ??
        (cno ? unscheduledByNo.get(cno) : undefined);
      if (hint) {
        if (!updated.teacherName && hint.teacherName) {
          updated.teacherName = hint.teacherName;
          didEnrich = true;
        }
        if (!updated.courseNumber && hint.courseNumber) {
          updated.courseNumber = hint.courseNumber;
          didEnrich = true;
        }
        if (!updated.credit && hint.credit) {
          updated.credit = hint.credit;
          didEnrich = true;
        }
        if (
          hint.weekText &&
          (!updated.classTime || updated.classTime === '时间待定')
        ) {
          updated.classTime = hint.weekText;
          didEnrich = true;
        }
      }
    }

    // 用完整个人专业培养方案补强已有 TJKC / FANKC 课程的跨学年/模块/性质元数据
    // 注意：本选课轮次的主修推荐 (TJKC) 及同课号 FANKC 平行班始终归属「本选课学期 (current_term)」，绝不误标为跨学期
    const xkfwPlanMatch = cno ? programPlanIndex.get(cno) : undefined;
    if (xkfwPlanMatch) {
      const scopeInfo = classifyPlanScope(xkfwPlanMatch, selectionTermCode, studentGrade);
      const planGroupName = xkfwPlanMatch.groupName || xkfwPlanMatch.groupPath || undefined;
      if (
        updated.classType === 'TJKC' ||
        (updated.classType === 'FANKC' && cno && xkfwTjkcCourseNos.has(cno))
      ) {
        if (updated.planScope !== 'current_term') {
          updated.planScope = 'current_term';
          didEnrich = true;
        }
      } else if (updated.classType === 'FANKC') {
        if (updated.planScope !== scopeInfo.planScope) {
          updated.planScope = scopeInfo.planScope;
          didEnrich = true;
        }
      }
      if (!updated.planTermLabel && scopeInfo.planTermLabel) {
        updated.planTermLabel = scopeInfo.planTermLabel;
        didEnrich = true;
      }
      if (!updated.planGroupName && planGroupName) {
        updated.planGroupName = planGroupName;
        didEnrich = true;
      }
      if (updated.plannedSemester === undefined && scopeInfo.plannedSemester !== undefined) {
        updated.plannedSemester = scopeInfo.plannedSemester;
        didEnrich = true;
      }
      if (updated.classType === 'TJKC' || updated.classType === 'FANKC') {
        const curNature = resolveCourseNature(updated);
        const planNature = inferPlanCourseNature(xkfwPlanMatch);
        if (curNature === 'unknown' && planNature !== 'unknown') {
          updated.courseNature = planNature;
          updated.courseNatureSource = 'jwxt';
          didEnrich = true;
        }
      }
    }

    if (courseMatch) {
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
      // 体育课跨源校正：若教务明确识别为体育课（如开课单位体育中心/PHED），且选课系统此前误落入主修推荐或缺专项名，自动归正并补全 sportName
      if (
        updated.classType !== 'XGXK' &&
        (updated.classType === 'TYKC' || courseMatch.classType === 'TYKC')
      ) {
        if (updated.classType !== 'TYKC') {
          updated.classType = 'TYKC';
          if (!updated.courseNature || updated.courseNature === 'unknown') {
            updated.courseNature = resolveCourseNature(courseMatch);
            updated.courseNatureSource = 'jwxt';
          }
          didEnrich = true;
        }
        if (!updated.sportName && exactMatch?.sportName) {
          updated.sportName = exactMatch.sportName;
          updated.courseName = formatPeCourseName(updated.courseName, exactMatch.sportName);
          didEnrich = true;
        }
        const canonicalPeKey = buildNormalizedCourseKey(
          updated.courseNumber,
          updated.courseName,
          'TYKC',
          updated.sportName,
        );
        if (updated.courseKey !== canonicalPeKey) {
          updated.courseKey = canonicalPeKey;
          didEnrich = true;
        }
      }
      if (!updated.hours && courseMatch.hours) {
        updated.hours = courseMatch.hours;
        didEnrich = true;
      }
      if (exactMatch && exactMatch.sessions.length > 0) {
        if (updated.sessions.length === 0) {
          updated.sessions = exactMatch.sessions;
          updated.classTime = exactMatch.classTime;
          updated.teachingPlace = formatLocationsSummary(
            exactMatch.sessions,
            exactMatch.teachingPlace || updated.teachingPlace,
          );
          if (!updated.rawSchedule && exactMatch.rawSchedule) {
            updated.rawSchedule = exactMatch.rawSchedule;
          }
          didEnrich = true;
        } else {
          const backfilled = backfillSessionLocations(updated.sessions, exactMatch.sessions);
          if (backfilled.filled) {
            updated.sessions = backfilled.sessions;
            updated.teachingPlace = formatLocationsSummary(
              updated.sessions,
              updated.teachingPlace,
            );
            didEnrich = true;
          }
        }
      }
    }

    if (cno) {
      if (updated.classType === 'TJKC' || updated.classType === 'FANKC') {
        const prev = xkfwInPlanByCourseNo.get(cno);
        const prevNature = prev ? resolveCourseNature(prev) : 'unknown';
        const curNature = resolveCourseNature(updated);
        if (
          !prev ||
          (prev.classType !== 'TJKC' && updated.classType === 'TJKC') ||
          (prevNature === 'unknown' && curNature !== 'unknown')
        ) {
          xkfwInPlanByCourseNo.set(cno, updated);
        }
      } else if (updated.classType === 'TYKC') {
        xkfwPeCourseNos.add(cno);
        const tier = extractPeTier(cno, updated.courseName);
        if (tier !== null && !xkfwPeCourseNoByTier.has(tier)) {
          xkfwPeCourseNoByTier.set(tier, cno);
        }
      } else if (updated.classType === 'XGXK') {
        if (!xkfwGeneralByCourseNo.has(cno)) {
          xkfwGeneralByCourseNo.set(cno, updated);
        }
      }
    }

    if (updated.classType === 'TYKC') {
      const dedupKey = buildPeDedupKey(updated);
      if (dedupKey) {
        const bucket = xkfwPeByDedupKey.get(dedupKey) ?? [];
        bucket.push(updated);
        xkfwPeByDedupKey.set(dedupKey, bucket);
      }
    }

    if (updated.classType === 'TJKC' && updated.classGroup) {
      const tokens = splitClassGroupTokens(updated.classGroup);
      if (tokens.length > 0) {
        matchedTjkcCourseKeys.add(updated.courseKey);
        for (const tk of tokens) {
          let hitSet = adminClassCourseHits.get(tk);
          if (!hitSet) {
            hitSet = new Set<string>();
            adminClassCourseHits.set(tk, hitSet);
          }
          hitSet.add(updated.courseKey);
        }
      }
    }

    if (didEnrich) enrichedCount++;
    merged.push(updated);
  }

  // 构建学生本人行政班集合（优先使用选课系统学生档案显式 className，其次用多门 TJKC 交集推导）
  const studentAdminClasses = new Set<string>(
    splitClassGroupTokens(options?.studentProfile?.className),
  );
  if (matchedTjkcCourseKeys.size >= 2) {
    const threshold = Math.max(2, Math.ceil(matchedTjkcCourseKeys.size * 0.5));
    for (const [token, coursesHit] of adminClassCourseHits.entries()) {
      if (coursesHit.size >= threshold) {
        studentAdminClasses.add(token);
      }
    }
  }

  let jwxtAddedInPlanCount = 0;
  let jwxtAddedCrossYearInPlanCount = 0;
  let jwxtAddedPeCount = 0;
  let jwxtAddedCrossCount = 0;
  let jwxtAddedGeneralCount = 0;

  for (const jc of jwxtCourses) {
    if (seenIds.has(jc.teachingClassId)) continue;
    seenIds.add(jc.teachingClassId);

    const cno = normalizeCourseNumber(jc.courseNumber);

    // 1) 体育课按课程编号与体育1~4统一归入 TYKC，不按教务/选课来源拆分，并对不同 ID 同班次去重合并
    const isInPlanPe = Boolean(cno && xkfwPeCourseNos.has(cno));
    if (isInPlanPe || jc.classType === 'TYKC') {
      const peTier = extractPeTier(cno, jc.courseName);
      const resolvedPeNo = cno || (peTier !== null ? xkfwPeCourseNoByTier.get(peTier) || '' : '');
      const peKey = buildNormalizedCourseKey(resolvedPeNo, jc.courseName, 'TYKC', jc.sportName);
      const normalizedPeCandidate: CourseClass = {
        ...jc,
        courseNumber: resolvedPeNo || jc.courseNumber,
        classType: 'TYKC',
        courseKey: peKey,
      };

      // 若选课系统与教务使用不同教学班号表示同一位老师同时间同校区的体育班，直接合并补全而不重复列出
      const dedupKey = buildPeDedupKey(normalizedPeCandidate);
      const existingPeMatch = dedupKey
        ? xkfwPeByDedupKey
            .get(dedupKey)
            ?.find(
              (cand) =>
                !cand.sportName ||
                !normalizedPeCandidate.sportName ||
                cand.sportName === normalizedPeCandidate.sportName,
            )
        : undefined;

      if (existingPeMatch) {
        let changed = false;
        if (!existingPeMatch.courseNumber && normalizedPeCandidate.courseNumber) {
          existingPeMatch.courseNumber = normalizedPeCandidate.courseNumber;
          changed = true;
        }
        if (!existingPeMatch.sportName && normalizedPeCandidate.sportName) {
          existingPeMatch.sportName = normalizedPeCandidate.sportName;
          existingPeMatch.courseName = formatPeCourseName(
            existingPeMatch.courseName,
            normalizedPeCandidate.sportName,
          );
          changed = true;
        }
        const canonicalPeKey = buildNormalizedCourseKey(
          existingPeMatch.courseNumber,
          existingPeMatch.courseName,
          'TYKC',
          existingPeMatch.sportName,
        );
        if (existingPeMatch.courseKey !== canonicalPeKey) {
          existingPeMatch.courseKey = canonicalPeKey;
          changed = true;
        }
        if (!existingPeMatch.departmentName && normalizedPeCandidate.departmentName) {
          existingPeMatch.departmentName = normalizedPeCandidate.departmentName;
          changed = true;
        }
        if (!existingPeMatch.classGroup && normalizedPeCandidate.classGroup) {
          existingPeMatch.classGroup = normalizedPeCandidate.classGroup;
          changed = true;
        }
        if (normalizedPeCandidate.sessions.length > 0) {
          const backfilled = backfillSessionLocations(
            existingPeMatch.sessions,
            normalizedPeCandidate.sessions,
          );
          if (backfilled.filled) {
            existingPeMatch.sessions = backfilled.sessions;
            existingPeMatch.teachingPlace = formatLocationsSummary(
              existingPeMatch.sessions,
              existingPeMatch.teachingPlace,
            );
            changed = true;
          }
        }
        if (changed) enrichedCount++;
        continue;
      }

      const rawPeNature = resolveCourseNature(jc);
      const peNature =
        rawPeNature === 'general_elective' ? 'general_elective' : 'public_required';
      merged.push({
        ...normalizedPeCandidate,
        courseNature: peNature,
        courseNatureSource: isInPlanPe ? 'xkfw' : jc.courseNatureSource ?? 'jwxt',
        courseTypeName: peNature === 'general_elective' ? '体育选修' : '公共体育必修',
        remark: jc.classGroup ? `面向班级：${jc.classGroup}` : undefined,
      });
      jwxtAddedInPlanCount++;
      jwxtAddedPeCount++;
      continue;
    }

    // 2) 基础通识课归入 XGXK
    const xkfwGen = cno ? xkfwGeneralByCourseNo.get(cno) : undefined;
    if (jc.classType === 'XGXK' || xkfwGen) {
      const jcNature = resolveCourseNature(jc);
      const genNature =
        jcNature === 'general_core' || jcNature === 'general_elective'
          ? jcNature
          : xkfwGen
            ? resolveCourseNature(xkfwGen)
            : jcNature;
      merged.push({
        ...jc,
        classType: 'XGXK',
        courseNature: genNature === 'cross_elective' ? 'unknown' : genNature,
      });
      jwxtAddedGeneralCount++;
      continue;
    }

    // 3) 课程号已在本学期 xkfw TJKC / FANKC 中 -> 自动识别为「方案内跨选 (FANKC · 本学期平行班)」
    const inPlanRef = cno ? xkfwInPlanByCourseNo.get(cno) : undefined;
    const planCourse = cno ? programPlanIndex.get(cno) : undefined;
    if (inPlanRef) {
      const refNature = resolveCourseNature(inPlanRef);
      const planNature = planCourse ? inferPlanCourseNature(planCourse) : 'unknown';
      const resolvedNature =
        refNature !== 'cross_elective' && refNature !== 'unknown'
          ? refNature
          : planNature !== 'unknown'
            ? planNature
            : 'unknown';
      const isTjkcParallel =
        inPlanRef.classType === 'TJKC' || Boolean(cno && xkfwTjkcCourseNos.has(cno));
      const rawScopeInfo = planCourse
        ? classifyPlanScope(planCourse, selectionTermCode, studentGrade)
        : { planScope: 'current_term' as const, planTermLabel: '', plannedSemester: undefined };
      const effectivePlanScope = isTjkcParallel ? 'current_term' : rawScopeInfo.planScope;
      const planGroupName = planCourse?.groupName || planCourse?.groupPath || undefined;
      const refLabel =
        inPlanRef.courseTypeName && !GENERIC_XKFW_TYPE_NAMES.has(inPlanRef.courseTypeName)
          ? `${inPlanRef.courseTypeName} · 方案内平行班`
          : '方案内跨选（同课平行班）';

      merged.push({
        ...jc,
        classType: 'FANKC',
        courseNature: resolvedNature,
        courseNatureSource: inPlanRef.courseNatureSource ?? 'xkfw',
        courseTypeName: refLabel,
        planScope: effectivePlanScope,
        planTermLabel: rawScopeInfo.planTermLabel || undefined,
        planGroupName,
        plannedSemester: rawScopeInfo.plannedSemester,
        remark: [
          jc.classGroup ? `面向班级：${jc.classGroup}` : '',
          '本专业培养方案内同课程其他教学班（来自教务全校课表，可用于提前规划方案内跨选）',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      jwxtAddedInPlanCount++;
      if (
        effectivePlanScope === 'advance' ||
        effectivePlanScope === 'retake' ||
        effectivePlanScope === 'cross_term'
      ) {
        jwxtAddedCrossYearInPlanCount++;
      }
      continue;
    }

    // 3b) 课程号命中学生完整个人专业培养方案（覆盖大一~大四全部学年）-> 识别跨学年/跨学期「方案内跨选 (FANKC)」
    if (planCourse && programPlan) {
      const scopeInfo = classifyPlanScope(planCourse, selectionTermCode, studentGrade);
      const planGroupName = planCourse.groupName || planCourse.groupPath || undefined;
      const planNature = inferPlanCourseNature(planCourse);
      const jcNature = resolveCourseNature(jc);
      const resolvedNature =
        planNature !== 'unknown'
          ? planNature
          : jcNature === 'cross_elective'
            ? 'major_elective'
            : jcNature;
      const targetPool: CoursePoolType =
        isStandaloneJwxt && scopeInfo.planScope === 'current_term' ? 'TJKC' : 'FANKC';

      merged.push({
        ...jc,
        classType: targetPool,
        courseNature: resolvedNature,
        courseNatureSource: planNature !== 'unknown' ? 'jwxt' : 'inferred',
        courseTypeName:
          targetPool === 'TJKC'
            ? planGroupName
              ? `培养方案本学期 · ${planGroupName}`
              : '培养方案本学期课程'
            : formatPlanScopeCourseTypeName(scopeInfo.planScope, planGroupName),
        planScope: scopeInfo.planScope,
        planTermLabel: scopeInfo.planTermLabel || undefined,
        planGroupName,
        plannedSemester: scopeInfo.plannedSemester,
        remark: [
          jc.classGroup ? `面向班级：${jc.classGroup}` : '',
          `命中培养方案「${programPlan.planName}」`,
          scopeInfo.planTermLabel ? `计划修读：${scopeInfo.planTermLabel}` : '',
          planGroupName ? `模块：${planGroupName}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      jwxtAddedInPlanCount++;
      if (
        scopeInfo.planScope === 'advance' ||
        scopeInfo.planScope === 'retake' ||
        scopeInfo.planScope === 'cross_term'
      ) {
        jwxtAddedCrossYearInPlanCount++;
      }
      continue;
    }

    // 4) 面向行政班精准命中学生本人行政班 -> 识别为「方案内跨选 (FANKC)」
    if (studentAdminClasses.size > 0 && jc.classGroup) {
      const tokens = splitClassGroupTokens(jc.classGroup);
      if (tokens.some((tk) => studentAdminClasses.has(tk))) {
        const jcNature = resolveCourseNature(jc);
        merged.push({
          ...jc,
          classType: 'FANKC',
          courseNature: jcNature === 'cross_elective' ? 'major_elective' : jcNature,
          courseNatureSource: jcNature === 'cross_elective' ? 'inferred' : jc.courseNatureSource,
          courseTypeName: '方案内跨选（面向本班）',
          planScope: 'current_term',
          remark: [
            `面向班级：${jc.classGroup}`,
            '来源：教务全校课表（面向本行政班，已自动归入方案内跨选，可在课程详情调整）',
          ].join(' · '),
        });
        jwxtAddedInPlanCount++;
        continue;
      }
    }

    // 5) 其余为真正的「跨专业跨选 (FAWKC)」
    merged.push(jc);
    jwxtAddedCrossCount++;
  }

  return {
    courses: merged,
    stats: {
      xkfwCount: xkfwCourses.length,
      jwxtAddedCount: jwxtAddedInPlanCount + jwxtAddedCrossCount + jwxtAddedGeneralCount,
      jwxtAddedInPlanCount,
      jwxtAddedCrossYearInPlanCount,
      jwxtAddedPeCount,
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
  private syncInFlight = false;
  private cacheEpoch: number;
  private readyInFlight: { epoch: number; promise: Promise<number> } | null = null;
  private metadataInFlight: {
    epoch: number;
    promise: Promise<{
      currentTerm: string;
      terms: TermOption[];
      departments: DepartmentOption[];
      campuses: CampusInfo[];
      electiveCategories: ElectiveCategoryOption[];
    }>;
  } | null = null;

  constructor(private readonly cas: XjtuCasSession) {
    this.cacheEpoch = cas.currentEpoch;
  }

  private ensureCacheEpoch(): void {
    if (this.cacheEpoch === this.cas.currentEpoch) return;
    this.cacheEpoch = this.cas.currentEpoch;
    this.clearCache();
  }

  public isSyncInFlight(): boolean {
    return this.syncInFlight;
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
    this.readyInFlight = null;
    this.metadataInFlight = null;
  }

  private async ensureReady(): Promise<number> {
    this.ensureCacheEpoch();
    const startEpoch = this.cas.currentEpoch;
    if (this.readyInFlight && this.readyInFlight.epoch === startEpoch) {
      return this.readyInFlight.promise;
    }

    let entry: { epoch: number; promise: Promise<number> } | null = null;
    const promise = (async () => {
      try {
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
      } finally {
        if (this.readyInFlight === entry) {
          this.readyInFlight = null;
        }
      }
    })();

    entry = { epoch: startEpoch, promise };
    this.readyInFlight = entry;
    return promise;
  }

  public async getMetadata(): Promise<{
    currentTerm: string;
    terms: TermOption[];
    departments: DepartmentOption[];
    campuses: CampusInfo[];
    electiveCategories: ElectiveCategoryOption[];
  }> {
    const opEpoch = await this.ensureReady();
    if (this.cachedTerms && this.cachedDepartments && this.cachedCurrentTerm) {
      return {
        currentTerm: this.cachedCurrentTerm,
        terms: this.cachedTerms,
        departments: this.cachedDepartments,
        campuses: JWXT_CAMPUS_OPTIONS,
        electiveCategories: JWXT_ELECTIVE_CATEGORIES,
      };
    }
    if (this.metadataInFlight && this.metadataInFlight.epoch === opEpoch) {
      return this.metadataInFlight.promise;
    }

    let entry: {
      epoch: number;
      promise: Promise<{
        currentTerm: string;
        terms: TermOption[];
        departments: DepartmentOption[];
        campuses: CampusInfo[];
        electiveCategories: ElectiveCategoryOption[];
      }>;
    } | null = null;
    const promise = (async () => {
      try {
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
      } finally {
        if (this.metadataInFlight === entry) {
          this.metadataInFlight = null;
        }
      }
    })();

    entry = { epoch: opEpoch, promise };
    this.metadataInFlight = entry;
    return promise;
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
        querySetting: prebuiltQuerySetting ?? buildJwxtQuerySetting({ ...params, termCode }),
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

  public async searchCourses(params: SchoolCourseSearchParams): Promise<SchoolCourseSearchResult> {
    const opEpoch = await this.ensureReady();
    return this.queryCoursePageRaw(params, opEpoch);
  }

  /**
   * 批量拉取指定学期、校区与学院范围内的全校开课（分页并发限速），用于与选课系统合并为单一课程来源。
   * 入口一次性校验 SSO 与构建各作用域 querySetting，彻底消除分页循环内的冗余校验与重复序列化；
   * 当全校开课量超过翻页上限导致截断时，自动针对「体育中心 / 体育学院」做轻量补拉，避免排在后面的体育课被截断漏抓。
   */
  public async fetchCatalogCourses(opts: {
    termCode: string;
    campusCodes?: string[];
    departmentCodes?: string[];
    maxCourses?: number;
  }): Promise<CourseClass[]> {
    const opEpoch = await this.ensureReady();
    const maxCourses = Math.max(100, Math.min(15000, opts.maxCourses ?? 10000));
    const campuses =
      opts.campusCodes && opts.campusCodes.length > 0
        ? Array.from(new Set(opts.campusCodes.filter(Boolean)))
        : [''];
    const hasExplicitDepartments = Boolean(opts.departmentCodes && opts.departmentCodes.length > 0);
    const depts = hasExplicitDepartments
      ? Array.from(new Set((opts.departmentCodes ?? []).filter(Boolean)))
      : [''];

    const merged = new Map<string, CourseClass>();
    const pageSize = 100;
    let wasTruncated = false;

    const fetchScopePages = async (
      campusCode: string,
      departmentCode: string,
      capLimit: number,
    ): Promise<void> => {
      if (merged.size >= capLimit || this.cas.currentEpoch !== opEpoch) return;

      const baseParams: SchoolCourseSearchParams = {
        termCode: opts.termCode,
        campusCode: campusCode || undefined,
        departmentCode: departmentCode || undefined,
        pageSize,
      };
      const prebuiltQuerySetting = buildJwxtQuerySetting(baseParams);

      const first = await this.queryCoursePageRaw(
        { ...baseParams, page: 1 },
        opEpoch,
        prebuiltQuerySetting,
      );

      for (const c of first.courses) {
        if (!merged.has(c.teachingClassId)) {
          merged.set(c.teachingClassId, c);
        }
      }

      const remainingAllowed = Math.max(0, capLimit - merged.size);
      const naturalTotalPages = Math.ceil(first.totalSize / pageSize);
      const totalPages = Math.min(
        120,
        naturalTotalPages,
        1 + Math.ceil(remainingAllowed / pageSize),
      );
      if (naturalTotalPages > totalPages || first.totalSize > capLimit) {
        wasTruncated = true;
      }

      // 采用 3 路滑动窗口并发池拉取剩余分页，彻底消除固定 3 页栅栏中的单页抖动队头阻塞
      if (totalPages >= 2 && merged.size < capLimit) {
        const remainingPages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
        let nextIdx = 0;
        let fatalError: unknown = null;
        const pageResults = new Array<CourseClass[] | undefined>(remainingPages.length);
        const workerCount = Math.min(JWXT_PAGE_CONCURRENCY, remainingPages.length);

        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (nextIdx < remainingPages.length && !fatalError) {
              if (this.cas.currentEpoch !== opEpoch) {
                fatalError = new Error('会话已重置，操作已取消');
                return;
              }
              const idx = nextIdx++;
              const pg = remainingPages[idx];
              try {
                let res: SchoolCourseSearchResult;
                try {
                  res = await this.queryCoursePageRaw(
                    { ...baseParams, page: pg },
                    opEpoch,
                    prebuiltQuerySetting,
                  );
                } catch (firstErr) {
                  if (this.cas.currentEpoch !== opEpoch) throw firstErr;
                  // 单页偶发网络抖动时重试一次，避免长分页同步被单次瞬时失败整批中断
                  res = await this.queryCoursePageRaw(
                    { ...baseParams, page: pg },
                    opEpoch,
                    prebuiltQuerySetting,
                  );
                }
                pageResults[idx] = res.courses;
              } catch (err) {
                if (!fatalError) fatalError = err;
                return;
              }
            }
          }),
        );

        if (fatalError) throw fatalError;
        for (const list of pageResults) {
          if (!list) continue;
          for (const c of list) {
            if (merged.size >= capLimit) break;
            if (!merged.has(c.teachingClassId)) {
              merged.set(c.teachingClassId, c);
            }
          }
        }
      }
    };

    for (const campusCode of campuses) {
      for (const departmentCode of depts) {
        if (merged.size >= maxCourses || this.cas.currentEpoch !== opEpoch) {
          if (merged.size >= maxCourses) wasTruncated = true;
          break;
        }
        await fetchScopePages(campusCode, departmentCode, maxCourses);
      }
    }

    // 若未指定开课学院且全量翻页发生截断，额外补拉「体育中心 / 体育学院」防止因 KKDWDM 排序靠后漏抓体育课
    if (!hasExplicitDepartments && wasTruncated && this.cas.currentEpoch === opEpoch) {
      const peDepartments = (this.cachedDepartments ?? []).filter((d) => /体育/.test(d.name));
      const peSupplementalCap = merged.size + 600;
      for (const peDept of peDepartments) {
        for (const campusCode of campuses) {
          if (this.cas.currentEpoch !== opEpoch || merged.size >= peSupplementalCap) break;
          await fetchScopePages(campusCode, peDept.code, peSupplementalCap);
        }
      }
    }

    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    return Array.from(merged.values());
  }

  /**
   * 切换到网页端「学生」身份后再初始化指定教务子应用上下文。
   * 说明：移动教务登录可能把服务端当前身份切为「移动应用学生」，导致 xsfacx / qxfacx 返回 403；
   * 先通过 homeapp currentUser.do 查出「学生」roleId 并按需切回即可恢复只读访问。
   */
  private async ensureAppContext(
    opEpoch: number,
    app: 'xsfacx' | 'qxfacx' | 'wdkb',
  ): Promise<void> {
    if (app === 'xsfacx' && this.xsfacxInitialized) return;
    if (app === 'qxfacx' && this.qxfacxInitialized) return;
    if (app === 'wdkb' && this.wdkbInitialized) return;

    const indexUrl =
      app === 'xsfacx'
        ? XSFACX_INDEX_URL
        : app === 'qxfacx'
          ? QXFACX_INDEX_URL
          : WDKB_INDEX_URL;

    if (!this.studentRoleApplied) {
      try {
        const userResp = await this.cas.http.request(HOMEAPP_CURRENT_USER_URL, {
          method: 'GET',
          headers: {
            Referer: `${JWXT_BASE_URL}/jwapp/sys/homeapp/home/index.html?av=&contextPath=/jwapp`,
          },
          timeoutMs: 12000,
        });
        if (this.cas.currentEpoch !== opEpoch) {
          throw new Error('会话已重置，操作已取消');
        }
        const parsed = JSON.parse(userResp.bodyText) as {
          datas?: {
            userGroups?: Array<{
              roleId?: string;
              roleName?: string;
              currentRole?: boolean | string;
            }>;
          };
        };
        const groups = parsed.datas?.userGroups ?? [];
        const studentRole =
          groups.find((g) => asString(g.roleName) === '学生') ??
          groups.find((g) => asString(g.roleName).includes('本科')) ??
          null;
        const roleId = asString(studentRole?.roleId);
        if (roleId) {
          this.studentRoleId = roleId;
          const isAlreadyCurrent =
            studentRole?.currentRole === true || asString(studentRole?.currentRole) === 'true';
          if (!isAlreadyCurrent) {
            await this.cas.http.request(HOMEAPP_CHANGE_ROLE_URL, {
              method: 'POST',
              headers: {
                'X-Requested-With': 'XMLHttpRequest',
                Referer: `${JWXT_BASE_URL}/jwapp/sys/homeapp/home/index.html?av=&contextPath=/jwapp`,
              },
              form: { appRole: roleId },
              timeoutMs: 12000,
            });
          }
        }
      } catch (err) {
        if (this.cas.currentEpoch !== opEpoch) throw err;
        // 身份探测失败不阻断直接尝试初始化应用上下文
      }
      this.studentRoleApplied = true;
    }

    if (this.studentRoleId && (app === 'xsfacx' || app === 'qxfacx')) {
      try {
        await this.cas.http.request(JWPUB_SET_ROLE_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: indexUrl,
          },
          form: { ROLEID: this.studentRoleId },
          timeoutMs: 12000,
        });
      } catch (err) {
        if (this.cas.currentEpoch !== opEpoch) throw err;
      }
    }

    await this.cas.http.request(indexUrl, {
      method: 'GET',
      headers: { Accept: 'text/html' },
      timeoutMs: 18000,
    });
    if (this.cas.currentEpoch !== opEpoch) {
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
    paginated = false,
  ): Promise<Array<Record<string, unknown>>> {
    const fetchPage = async (pageNumber: number, pageSize: number) => {
      const resp = await this.cas.http.request(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: referer,
        },
        form: paginated
          ? { ...form, pageNumber: String(pageNumber), pageSize: String(pageSize) }
          : form,
        timeoutMs: 20000,
      });
      if (this.cas.currentEpoch !== opEpoch) {
        throw new Error('会话已重置，操作已取消');
      }
      if (resp.finalUrl.includes('login.xjtu.edu.cn')) {
        throw new Error('教务系统登录态已失效，请重新登录');
      }
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`教务培养方案接口请求失败（HTTP ${resp.status}）`);
      }
      const parsed = JSON.parse(resp.bodyText) as {
        code?: string | number;
        datas?: Record<string, { totalSize?: number | string; rows?: unknown }>;
      };
      const code = asString(parsed.code);
      if (code && code !== '0') {
        throw new Error(`教务培养方案接口返回异常（code=${code}）`);
      }
      const block = parsed.datas?.[tableKey];
      const rows = Array.isArray(block?.rows)
        ? (block!.rows as Array<Record<string, unknown>>)
        : [];
      const totalSize = Number(block?.totalSize ?? rows.length) || rows.length;
      return { rows, totalSize };
    };

    const pageSize = 500;
    const first = await fetchPage(1, pageSize);
    if (!paginated || first.rows.length === 0 || first.totalSize <= first.rows.length) {
      return first.rows;
    }

    const all = [...first.rows];
    const totalPages = Math.min(10, Math.ceil(first.totalSize / pageSize));
    if (totalPages >= 2) {
      const pageNums = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
      const restPages = await mapWithConcurrency(
        pageNums,
        JWXT_PAGE_CONCURRENCY,
        async (p) => (await fetchPage(p, pageSize)).rows,
      );
      for (const rows of restPages) {
        if (rows.length === 0) break;
        all.push(...rows);
        if (all.length >= first.totalSize) break;
      }
    }
    return all;
  }

  /**
   * 从本科教务系统 (jwxt.xjtu.edu.cn) 只读拉取学生本人的完整专业培养方案（覆盖大一~大四全学年课程）。
   * 优先走个人培养方案接口 (xsfacx/grpyfacx.do)，若无结果且具备专业与年级信息则温和回退至全校方案查询 (qxfacx)。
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
          return {
            plan: cached.plan,
            availablePlans: this.cachedAvailablePlans ?? [],
          };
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
      if (this.cas.currentEpoch !== opEpoch) throw err;
      planRows = [];
    }

    // 个人方案入口无结果时，若已有学生专业与年级线索，尝试只读查询全校已发布主修培养方案兜底
    if (
      planRows.length === 0 &&
      opts?.studentProfile?.majorName &&
      parseGradeYear(opts.studentProfile.grade)
    ) {
      const gradeYear = String(parseGradeYear(opts.studentProfile.grade)!);
      const majorName = opts.studentProfile.majorName.trim();
      try {
        await this.ensureAppContext(opEpoch, 'qxfacx');
        const setting = [
          [{ name: 'PYFAMC', value: majorName, builder: 'include', linkOpt: 'OR' }],
          { name: 'NJDM', linkOpt: 'AND', builder: 'equal', value: gradeYear },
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
        if (catalogRows.length > 0) {
          const exactMajor = catalogRows.filter((r) =>
            asString(r.ZYDM_DISPLAY || r.PYFAMC).includes(majorName),
          );
          if (exactMajor.length === 1) {
            planRows = exactMajor;
            activeApp = 'qxfacx';
          } else if (catalogRows.length === 1) {
            planRows = catalogRows;
            activeApp = 'qxfacx';
          }
        }
      } catch (err) {
        if (this.cas.currentEpoch !== opEpoch) throw err;
      }
    }

    if (planRows.length === 0) {
      return { plan: null, availablePlans: [] };
    }

    const availablePlans: TrainingPlanSummaryOption[] = planRows
      .map((r) => ({
        planCode: asString(r.PYFADM),
        planName: asString(r.PYFAMC) || asString(r.PYFADM),
        routeCode: asString(r.XDLXDM) || undefined,
        routeName: asString(r.XDLXDM_DISPLAY) || undefined,
        grade: asString(r.XZNJ ?? r.NJDM) || undefined,
        majorName: asString(r.ZYDM_DISPLAY) || undefined,
        departmentName: asString(r.YXDM_DISPLAY ?? r.DWDM_DISPLAY) || undefined,
        requiredCredits: asNumber(r.ZSYQXF),
      }))
      .filter((p) => Boolean(p.planCode));

    const selectedRow =
      (requestedCode
        ? planRows.find((r) => asString(r.PYFADM) === requestedCode)
        : undefined) ??
      planRows.find((r) => asString(r.XDLXDM) === '01') ??
      planRows[0];

    const planCode = asString(selectedRow?.PYFADM);
    if (!planCode) {
      return { plan: null, availablePlans };
    }

    const referer = activeApp === 'xsfacx' ? XSFACX_INDEX_URL : QXFACX_INDEX_URL;
    const [groupRes, courseRes] = await Promise.allSettled([
      this.postJwxtTableRows(
        PYFA_GROUPS_URL,
        'kzcx',
        referer,
        opEpoch,
        { PYFADM: planCode },
        true,
      ),
      this.postJwxtTableRows(
        PYFA_COURSES_URL,
        'kzkccx',
        referer,
        opEpoch,
        { PYFADM: planCode },
        true,
      ),
    ]);

    if (this.cas.currentEpoch !== opEpoch) {
      throw new Error('会话已重置，操作已取消');
    }

    const groupRows = groupRes.status === 'fulfilled' ? groupRes.value : [];
    let courseRows = courseRes.status === 'fulfilled' ? courseRes.value : [];

    // 部分学校/版本部署采用 kzkccxnddz.do 返回培养方案课程列表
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
        if (this.cas.currentEpoch !== opEpoch) throw err;
      }
    }

    const normalized = normalizeJwxtTrainingPlan(selectedRow, groupRows, courseRows);
    if (this.cas.currentEpoch === opEpoch) {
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
   * 可选只读补全：从教务「我的课表」未排课清单 (xswpkc.do) 获取本学期未排固定节次课程的教师/周次/学分线索。
   * 仅作最佳实践类/实习课信息补强，接口不可用或无数据时静默返回空数组，绝不阻断主同步。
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
        ? mergeXkfwAndJwxtCourses([], rawCourses, {
            programPlan,
            currentTermCode: resolvedTerm,
          }).courses
        : rawCourses;

      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        source: 'xkfw',
        termCode: resolvedTerm,
        termLabel: `${termName}（教务全校课表）`,
        batchCode: `JWXT-${resolvedTerm}`,
        batchName: `${termName}（教务全校课表）`,
        studentCode: this.cas.studentCode,
        defaultCampus: opts.campusCodes?.[0] || '1',
        campuses: JWXT_CAMPUS_OPTIONS,
        courses,
        selectedIds: [],
        ...(programPlan ? { programPlan } : {}),
      };
    } finally {
      this.syncInFlight = false;
    }
  }
}
