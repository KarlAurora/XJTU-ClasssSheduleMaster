import type {
  CourseClass,
  MajorProgramPlan,
  ProgramPlanCourse,
} from '../../shared/types.js';
import {
  buildNormalizedCourseKey,
  extractPeTier,
  formatPeCourseName,
  resolveCourseNature,
} from '../../shared/courseClassification.js';
import {
  buildProgramPlanCourseIndex,
  buildPromotedProgramPlanCourse,
  classifyPlanScope,
  inferPlanCourseNature,
  isCrossYearOrTermPlanScope,
  resolveSelectionTermCode,
} from '../../shared/programPlan.js';
import {
  backfillSessionLocations,
  formatLocationsSummary,
} from '../../shared/scheduleParser.js';
import { asTrimmedString } from '../../shared/valueParsers.js';
import type { UnscheduledCourseHint } from './jwxtNormalizer.js';
import type { StudentProfileHints } from './xkfwClient.js';

const MIN_TJKC_FOR_ADMIN_CLASS_INFERENCE = 2;
const ADMIN_CLASS_MAJORITY_RATIO = 0.5;
const GENERIC_CLASS_GROUP_REGEX = /^(?:全校|校公选|通识|公选|跨选|体育|重修|辅修)/;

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

interface MergeCatalogOptions {
  studentProfile?: StudentProfileHints;
  programPlan?: MajorProgramPlan | null;
  currentTermCode?: string;
  unscheduledHints?: UnscheduledCourseHint[];
}

interface JwxtLookupIndex {
  byId: Map<string, CourseClass>;
  byCourseNo: Map<string, CourseClass>;
  peCourseNoByTier: Map<number, string>;
}

interface XkfwReferenceIndex {
  inPlanByCourseNo: Map<string, CourseClass>;
  tjkcCourseNos: Set<string>;
  peCourseNos: Set<string>;
  peCourseNoByTier: Map<number, string>;
  peByDedupKey: Map<string, CourseClass[]>;
  generalByCourseNo: Map<string, CourseClass>;
}

function normalizeCourseNumber(code?: string): string {
  return asTrimmedString(code).toUpperCase();
}

function splitClassGroupTokens(classGroup?: string): string[] {
  if (!classGroup) return [];
  return Array.from(
    new Set(
      classGroup
        .split(/[,，、;；/\s]+/)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2 && !GENERIC_CLASS_GROUP_REGEX.test(token)),
    ),
  );
}

function buildPeDedupKey(cls: CourseClass): string {
  if (cls.sessions.length === 0) return '';
  const teacher = cls.teacherName.trim().toLowerCase();
  if (!teacher) return '';
  const sessSig = cls.sessions
    .map((session) => `${session.dayOfWeek}:${session.startPeriod}-${session.endPeriod}:${session.weeks.join(',')}`)
    .sort()
    .join(';');
  const campus = (cls.campusName || cls.campus || '').trim();
  return `${cls.courseKey}|${teacher}|${campus}|${sessSig}`;
}

function buildJwxtLookupIndex(jwxtCourses: readonly CourseClass[]): JwxtLookupIndex {
  const byId = new Map<string, CourseClass>();
  const byCourseNo = new Map<string, CourseClass>();
  const peCourseNoByTier = new Map<number, string>();

  for (const jc of jwxtCourses) {
    if (!byId.has(jc.teachingClassId)) byId.set(jc.teachingClassId, jc);
    const courseNo = normalizeCourseNumber(jc.courseNumber);
    if (
      courseNo &&
      (!byCourseNo.has(courseNo) ||
        jc.courseNature === 'general_core' ||
        jc.courseNature === 'general_elective')
    ) {
      byCourseNo.set(courseNo, jc);
    }
    if (jc.classType === 'TYKC' && courseNo) {
      const tier = extractPeTier(courseNo, jc.courseName);
      if (tier !== null && !peCourseNoByTier.has(tier)) {
        peCourseNoByTier.set(tier, courseNo);
      }
    }
  }
  return { byId, byCourseNo, peCourseNoByTier };
}

function enrichXkfwCourseWithJwxt(
  source: CourseClass,
  jwxtIndex: JwxtLookupIndex,
  programPlanIndex: Map<string, ProgramPlanCourse>,
  xkfwTjkcCourseNos: Set<string>,
  unscheduledById: Map<string, UnscheduledCourseHint>,
  unscheduledByNo: Map<string, UnscheduledCourseHint>,
  selectionTermCode?: string,
  studentGrade?: string,
): { course: CourseClass; didEnrich: boolean } {
  const updated: CourseClass = { ...source };
  const exactMatch = jwxtIndex.byId.get(source.teachingClassId);
  let didEnrich = false;

  if (updated.classType === 'TYKC' && !updated.courseNumber) {
    const tier = extractPeTier(undefined, updated.courseName);
    const inferredNo =
      normalizeCourseNumber(exactMatch?.courseNumber) ||
      (tier !== null ? jwxtIndex.peCourseNoByTier.get(tier) || '' : '');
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

  const courseNo = normalizeCourseNumber(updated.courseNumber);
  const courseMatch = exactMatch ?? (courseNo ? jwxtIndex.byCourseNo.get(courseNo) : undefined);

  if (updated.sessions.length === 0 && (unscheduledById.size > 0 || unscheduledByNo.size > 0)) {
    const hint =
      unscheduledById.get(updated.teachingClassId) ??
      (courseNo ? unscheduledByNo.get(courseNo) : undefined);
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
      if (hint.weekText && (!updated.classTime || updated.classTime === '时间待定')) {
        updated.classTime = hint.weekText;
        didEnrich = true;
      }
    }
  }

  const planMatch = courseNo ? programPlanIndex.get(courseNo) : undefined;
  if (planMatch) {
    const scopeInfo = classifyPlanScope(planMatch, selectionTermCode, studentGrade);
    const planGroupName = planMatch.groupName || planMatch.groupPath || undefined;
    const isCurrentRoundRecommended =
      updated.classType === 'TJKC' ||
      (updated.classType === 'FANKC' && Boolean(courseNo && xkfwTjkcCourseNos.has(courseNo)));

    if (isCurrentRoundRecommended) {
      if (updated.planScope !== 'current_term') {
        updated.planScope = 'current_term';
        didEnrich = true;
      }
    } else if (updated.classType === 'FANKC' && updated.planScope !== scopeInfo.planScope) {
      updated.planScope = scopeInfo.planScope;
      didEnrich = true;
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
      const planNature = inferPlanCourseNature(planMatch);
      if (resolveCourseNature(updated) === 'unknown' && planNature !== 'unknown') {
        updated.courseNature = planNature;
        updated.courseNatureSource = 'jwxt';
        didEnrich = true;
      }
    }
  }

  if (!courseMatch) {
    return { course: updated, didEnrich };
  }

  const currentNature = resolveCourseNature(updated);
  const jwxtNature = resolveCourseNature(courseMatch);
  const canUpgradeGeneral =
    updated.classType === 'XGXK' &&
    (jwxtNature === 'general_core' || jwxtNature === 'general_elective') &&
    (currentNature === 'unknown' || updated.courseNatureSource === 'inferred');
  const canUpgradeUnknown =
    currentNature === 'unknown' && jwxtNature !== 'unknown' && jwxtNature !== 'cross_elective';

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
      if (backfilled.hasFilledLocations) {
        updated.sessions = backfilled.sessions;
        updated.teachingPlace = formatLocationsSummary(updated.sessions, updated.teachingPlace);
        didEnrich = true;
      }
    }
  }

  return { course: updated, didEnrich };
}

function inferStudentAdminClasses(
  profileClassName: string | undefined,
  adminClassCourseHits: Map<string, Set<string>>,
  matchedTjkcCount: number,
): Set<string> {
  const adminClasses = new Set<string>(splitClassGroupTokens(profileClassName));
  if (matchedTjkcCount >= MIN_TJKC_FOR_ADMIN_CLASS_INFERENCE) {
    const threshold = Math.max(
      MIN_TJKC_FOR_ADMIN_CLASS_INFERENCE,
      Math.ceil(matchedTjkcCount * ADMIN_CLASS_MAJORITY_RATIO),
    );
    for (const [token, coursesHit] of adminClassCourseHits.entries()) {
      if (coursesHit.size >= threshold) {
        adminClasses.add(token);
      }
    }
  }
  return adminClasses;
}

function mergeOrAppendJwxtPeCourse(
  jc: CourseClass,
  courseNo: string,
  xkfwRefs: XkfwReferenceIndex,
  merged: CourseClass[],
): { appended: boolean; enriched: boolean } {
  const isInPlanPe = Boolean(courseNo && xkfwRefs.peCourseNos.has(courseNo));
  const peTier = extractPeTier(courseNo, jc.courseName);
  const resolvedPeNo =
    courseNo || (peTier !== null ? xkfwRefs.peCourseNoByTier.get(peTier) || '' : '');
  const peKey = buildNormalizedCourseKey(resolvedPeNo, jc.courseName, 'TYKC', jc.sportName);
  const candidate: CourseClass = {
    ...jc,
    courseNumber: resolvedPeNo || jc.courseNumber,
    classType: 'TYKC',
    courseKey: peKey,
  };

  const dedupKey = buildPeDedupKey(candidate);
  const existingMatch = dedupKey
    ? xkfwRefs.peByDedupKey
        .get(dedupKey)
        ?.find(
          (item) =>
            !item.sportName || !candidate.sportName || item.sportName === candidate.sportName,
        )
    : undefined;

  if (existingMatch) {
    let hasChanged = false;
    if (!existingMatch.courseNumber && candidate.courseNumber) {
      existingMatch.courseNumber = candidate.courseNumber;
      hasChanged = true;
    }
    if (!existingMatch.sportName && candidate.sportName) {
      existingMatch.sportName = candidate.sportName;
      existingMatch.courseName = formatPeCourseName(existingMatch.courseName, candidate.sportName);
      hasChanged = true;
    }
    const canonicalPeKey = buildNormalizedCourseKey(
      existingMatch.courseNumber,
      existingMatch.courseName,
      'TYKC',
      existingMatch.sportName,
    );
    if (existingMatch.courseKey !== canonicalPeKey) {
      existingMatch.courseKey = canonicalPeKey;
      hasChanged = true;
    }
    if (!existingMatch.departmentName && candidate.departmentName) {
      existingMatch.departmentName = candidate.departmentName;
      hasChanged = true;
    }
    if (!existingMatch.classGroup && candidate.classGroup) {
      existingMatch.classGroup = candidate.classGroup;
      hasChanged = true;
    }
    if (candidate.sessions.length > 0) {
      const backfilled = backfillSessionLocations(existingMatch.sessions, candidate.sessions);
      if (backfilled.hasFilledLocations) {
        existingMatch.sessions = backfilled.sessions;
        existingMatch.teachingPlace = formatLocationsSummary(
          existingMatch.sessions,
          existingMatch.teachingPlace,
        );
        hasChanged = true;
      }
    }
    return { appended: false, enriched: hasChanged };
  }

  const rawPeNature = resolveCourseNature(jc);
  const peNature = rawPeNature === 'general_elective' ? 'general_elective' : 'public_required';
  merged.push({
    ...candidate,
    courseNature: peNature,
    courseNatureSource: isInPlanPe ? 'xkfw' : jc.courseNatureSource ?? 'jwxt',
    courseTypeName: peNature === 'general_elective' ? '体育选修' : '公共体育必修',
    remark: jc.classGroup ? `面向班级：${jc.classGroup}` : undefined,
  });
  return { appended: true, enriched: false };
}

/**
 * 将选课系统 (xkfw) 课程池与本科教务全校课表 (jwxt) 合并为统一课程目录：
 * - 对已有 xkfw 课程使用 jwxt 元数据、未排课清单与个人 4 年培养方案补强；
 * - 对新增 jwxt 课程精准区分体育 (TYKC)、基础通识 (XGXK)、方案内跨选 (FANKC) 与跨专业跨选 (FAWKC)。
 */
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

  const tjkcCourseNos = new Set<string>();
  for (const xc of xkfwCourses) {
    if (xc.classType === 'TJKC' && xc.courseNumber) {
      tjkcCourseNos.add(normalizeCourseNumber(xc.courseNumber));
    }
  }

  const unscheduledById = new Map<string, UnscheduledCourseHint>();
  const unscheduledByNo = new Map<string, UnscheduledCourseHint>();
  for (const hint of options?.unscheduledHints ?? []) {
    if (hint.teachingClassId && !unscheduledById.has(hint.teachingClassId)) {
      unscheduledById.set(hint.teachingClassId, hint);
    }
    const hintNo = normalizeCourseNumber(hint.courseNumber);
    if (hintNo && !unscheduledByNo.has(hintNo)) {
      unscheduledByNo.set(hintNo, hint);
    }
  }

  const jwxtIndex = buildJwxtLookupIndex(jwxtCourses);
  const xkfwRefs: XkfwReferenceIndex = {
    inPlanByCourseNo: new Map(),
    tjkcCourseNos,
    peCourseNos: new Set(),
    peCourseNoByTier: new Map(),
    peByDedupKey: new Map(),
    generalByCourseNo: new Map(),
  };

  const merged: CourseClass[] = [];
  const seenIds = new Set<string>();
  const adminClassCourseHits = new Map<string, Set<string>>();
  const matchedTjkcCourseKeys = new Set<string>();
  let enrichedCount = 0;

  for (const xc of xkfwCourses) {
    seenIds.add(xc.teachingClassId);
    const { course: updated, didEnrich } = enrichXkfwCourseWithJwxt(
      xc,
      jwxtIndex,
      programPlanIndex,
      tjkcCourseNos,
      unscheduledById,
      unscheduledByNo,
      selectionTermCode,
      studentGrade,
    );
    if (didEnrich) enrichedCount++;
    merged.push(updated);

    const courseNo = normalizeCourseNumber(updated.courseNumber);
    if (courseNo) {
      if (updated.classType === 'TJKC' || updated.classType === 'FANKC') {
        const prev = xkfwRefs.inPlanByCourseNo.get(courseNo);
        const prevNature = prev ? resolveCourseNature(prev) : 'unknown';
        const curNature = resolveCourseNature(updated);
        if (
          !prev ||
          (prev.classType !== 'TJKC' && updated.classType === 'TJKC') ||
          (prevNature === 'unknown' && curNature !== 'unknown')
        ) {
          xkfwRefs.inPlanByCourseNo.set(courseNo, updated);
        }
      } else if (updated.classType === 'TYKC') {
        xkfwRefs.peCourseNos.add(courseNo);
        const tier = extractPeTier(courseNo, updated.courseName);
        if (tier !== null && !xkfwRefs.peCourseNoByTier.has(tier)) {
          xkfwRefs.peCourseNoByTier.set(tier, courseNo);
        }
      } else if (updated.classType === 'XGXK' && !xkfwRefs.generalByCourseNo.has(courseNo)) {
        xkfwRefs.generalByCourseNo.set(courseNo, updated);
      }
    }

    if (updated.classType === 'TYKC') {
      const dedupKey = buildPeDedupKey(updated);
      if (dedupKey) {
        const bucket = xkfwRefs.peByDedupKey.get(dedupKey) ?? [];
        bucket.push(updated);
        xkfwRefs.peByDedupKey.set(dedupKey, bucket);
      }
    }

    if (updated.classType === 'TJKC' && updated.classGroup) {
      const tokens = splitClassGroupTokens(updated.classGroup);
      if (tokens.length > 0) {
        matchedTjkcCourseKeys.add(updated.courseKey);
        for (const token of tokens) {
          let hitSet = adminClassCourseHits.get(token);
          if (!hitSet) {
            hitSet = new Set<string>();
            adminClassCourseHits.set(token, hitSet);
          }
          hitSet.add(updated.courseKey);
        }
      }
    }
  }

  const studentAdminClasses = inferStudentAdminClasses(
    options?.studentProfile?.className,
    adminClassCourseHits,
    matchedTjkcCourseKeys.size,
  );

  let jwxtAddedInPlanCount = 0;
  let jwxtAddedCrossYearInPlanCount = 0;
  let jwxtAddedPeCount = 0;
  let jwxtAddedCrossCount = 0;
  let jwxtAddedGeneralCount = 0;

  for (const jc of jwxtCourses) {
    if (seenIds.has(jc.teachingClassId)) continue;
    seenIds.add(jc.teachingClassId);
    const courseNo = normalizeCourseNumber(jc.courseNumber);

    if ((courseNo && xkfwRefs.peCourseNos.has(courseNo)) || jc.classType === 'TYKC') {
      const peResult = mergeOrAppendJwxtPeCourse(jc, courseNo, xkfwRefs, merged);
      if (peResult.enriched) enrichedCount++;
      if (peResult.appended) {
        jwxtAddedInPlanCount++;
        jwxtAddedPeCount++;
      }
      continue;
    }

    const xkfwGeneral = courseNo ? xkfwRefs.generalByCourseNo.get(courseNo) : undefined;
    if (jc.classType === 'XGXK' || xkfwGeneral) {
      const jcNature = resolveCourseNature(jc);
      const generalNature =
        jcNature === 'general_core' || jcNature === 'general_elective'
          ? jcNature
          : xkfwGeneral
            ? resolveCourseNature(xkfwGeneral)
            : jcNature;
      merged.push({
        ...jc,
        classType: 'XGXK',
        courseNature: generalNature === 'cross_elective' ? 'unknown' : generalNature,
      });
      jwxtAddedGeneralCount++;
      continue;
    }

    const inPlanRef = courseNo ? xkfwRefs.inPlanByCourseNo.get(courseNo) : undefined;
    const planCourse = courseNo ? programPlanIndex.get(courseNo) : undefined;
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
        inPlanRef.classType === 'TJKC' || Boolean(courseNo && tjkcCourseNos.has(courseNo));
      const rawScopeInfo = planCourse
        ? classifyPlanScope(planCourse, selectionTermCode, studentGrade)
        : { planScope: 'current_term' as const, planTermLabel: '', plannedSemester: undefined };
      const effectivePlanScope = isTjkcParallel ? 'current_term' : rawScopeInfo.planScope;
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
        planGroupName: planCourse?.groupName || planCourse?.groupPath || undefined,
        plannedSemester: rawScopeInfo.plannedSemester,
        remark: [
          jc.classGroup ? `面向班级：${jc.classGroup}` : '',
          '本专业培养方案内同课程其他教学班（来自教务全校课表，可用于提前规划方案内跨选）',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      jwxtAddedInPlanCount++;
      if (isCrossYearOrTermPlanScope(effectivePlanScope)) jwxtAddedCrossYearInPlanCount++;
      continue;
    }

    if (planCourse && programPlan) {
      const scopeInfo = classifyPlanScope(planCourse, selectionTermCode, studentGrade);
      merged.push(
        buildPromotedProgramPlanCourse(jc, programPlan, planCourse, scopeInfo, {
          promoteCurrentTermToTjkc: isStandaloneJwxt,
          includeClassGroupPrefix: true,
        }),
      );
      jwxtAddedInPlanCount++;
      if (isCrossYearOrTermPlanScope(scopeInfo.planScope)) jwxtAddedCrossYearInPlanCount++;
      continue;
    }

    if (studentAdminClasses.size > 0 && jc.classGroup) {
      const tokens = splitClassGroupTokens(jc.classGroup);
      if (tokens.some((token) => studentAdminClasses.has(token))) {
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
