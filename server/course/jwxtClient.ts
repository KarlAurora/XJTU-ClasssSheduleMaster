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
import {
  buildNormalizedCourseKey,
  classifyCourseNature,
  cleanSportNameCandidate,
  extractPeTier,
  extractSportNameFromText,
  formatPeCourseName,
  isPhysicalEducationCourse,
  resolveCourseNature,
} from '../../shared/courseClassification.js';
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
    });

    const classGroup = asString(raw.SKBJ);
    // 载荷瘦身：classGroup 已有独立字段、dataSource='jwxt' 前端已渲染徽章，避免万级课程重复拼接长固定模板文案
    const compactRemark = remarkRaw || undefined;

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

export interface UnifiedMergeStats {
  xkfwCount: number;
  jwxtAddedCount: number;
  jwxtAddedInPlanCount: number;
  jwxtAddedPeCount: number;
  jwxtAddedCrossCount: number;
  jwxtAddedGeneralCount: number;
  enrichedCount: number;
}

export interface MergeCatalogOptions {
  studentProfile?: StudentProfileHints;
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

    // 3) 课程号已在本专业 TJKC / FANKC 培养方案中 -> 自动识别为「方案内跨选 (FANKC)」
    const inPlanRef = cno ? xkfwInPlanByCourseNo.get(cno) : undefined;
    if (inPlanRef) {
      const refNature = resolveCourseNature(inPlanRef);
      const resolvedNature = refNature !== 'cross_elective' ? refNature : 'unknown';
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
        remark: [
          jc.classGroup ? `面向班级：${jc.classGroup}` : '',
          '本专业培养方案内同课程其他教学班（来自教务全校课表，可用于提前规划方案内跨选）',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      jwxtAddedInPlanCount++;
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
  private cachedTerms: TermOption[] | null = null;
  private cachedDepartments: DepartmentOption[] | null = null;
  private cachedCurrentTerm = '';
  private syncInFlight = false;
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

  constructor(private readonly cas: XjtuCasSession) {}

  public isSyncInFlight(): boolean {
    return this.syncInFlight;
  }

  public clearCache(): void {
    this.kcbcxInitialized = false;
    this.cachedTerms = null;
    this.cachedDepartments = null;
    this.cachedCurrentTerm = '';
    this.readyInFlight = null;
    this.metadataInFlight = null;
  }

  private async ensureReady(): Promise<number> {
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

      // 每次 3 路轻量并发拉取分页，兼顾速度与对教务系统友好
      for (let p = 2; p <= totalPages && merged.size < capLimit; p += 3) {
        if (this.cas.currentEpoch !== opEpoch) {
          throw new Error('会话已重置，操作已取消');
        }
        const batchPages: number[] = [];
        for (let k = p; k < p + 3 && k <= totalPages; k++) batchPages.push(k);
        const settled = await Promise.allSettled(
          batchPages.map((pg) =>
            this.queryCoursePageRaw(
              { ...baseParams, page: pg },
              opEpoch,
              prebuiltQuerySetting,
            ),
          ),
        );
        for (const s of settled) {
          if (s.status !== 'fulfilled') throw s.reason;
          for (const c of s.value.courses) {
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
