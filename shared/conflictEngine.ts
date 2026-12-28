import type {
  CourseClass,
  CourseNature,
  CoursePoolType,
  CreditSummary,
  CrossCampusWarning,
  PlanAnalysis,
  TeachingSession,
  TimeConflict,
} from './types.js';
import {
  AFTERNOON_END_PERIOD,
  AFTERNOON_MID_END_PERIOD,
  AFTERNOON_START_PERIOD,
  EARLY_MORNING_MAX_PERIOD,
  EVENING_MIN_PERIOD,
} from './constants.js';
import { resolveCourseNature } from './courseClassification.js';
import { decodeMaskToWeeks, encodeWeeksToMask } from './scheduleParser.js';

const MAX_CROSS_CAMPUS_PERIOD_GAP = 1;
const MORNING_END_PERIOD = 4;

interface SessionOverlap {
  dayOfWeek: number;
  overlapPeriods: number[];
  overlapWeeks: number[];
}

interface AdjacentSessionGap {
  gap: number;
  earlierEnd: number;
  laterStart: number;
  weekMask: number;
}

/**
 * 检测两条单次上课会话是否存在同日、节次重叠且周次相交的时间冲突。
 */
export function checkSessionOverlap(
  sessionA: TeachingSession,
  sessionB: TeachingSession,
): SessionOverlap | null {
  if (sessionA.dayOfWeek !== sessionB.dayOfWeek) return null;

  const startPeriod = Math.max(sessionA.startPeriod, sessionB.startPeriod);
  const endPeriod = Math.min(sessionA.endPeriod, sessionB.endPeriod);
  if (startPeriod > endPeriod) return null;

  const weekMask = encodeWeeksToMask(sessionA.weeks) & encodeWeeksToMask(sessionB.weeks);
  if (weekMask === 0) return null;

  const overlapPeriods: number[] = [];
  for (let period = startPeriod; period <= endPeriod; period++) {
    overlapPeriods.push(period);
  }
  return {
    dayOfWeek: sessionA.dayOfWeek,
    overlapPeriods,
    overlapWeeks: decodeMaskToWeeks(weekMask),
  };
}

function findClassTimeConflicts(classA: CourseClass, classB: CourseClass): TimeConflict[] {
  if (classA.teachingClassId === classB.teachingClassId) return [];
  const conflicts: TimeConflict[] = [];

  for (const sessionA of classA.sessions) {
    for (const sessionB of classB.sessions) {
      const overlap = checkSessionOverlap(sessionA, sessionB);
      if (overlap) {
        conflicts.push({
          classAId: classA.teachingClassId,
          classBId: classB.teachingClassId,
          classAName: classA.courseName,
          classBName: classB.courseName,
          dayOfWeek: overlap.dayOfWeek,
          overlapPeriods: overlap.overlapPeriods,
          overlapWeeks: overlap.overlapWeeks,
        });
      }
    }
  }
  return conflicts;
}

/**
 * 快速判断两个教学班是否存在任意周次与节次上的时间冲突（无对象分配短路版本）。
 */
export function hasTimeConflict(classA: CourseClass, classB: CourseClass): boolean {
  if (classA.teachingClassId === classB.teachingClassId) return false;
  for (const sessionA of classA.sessions) {
    const maskA = encodeWeeksToMask(sessionA.weeks);
    if (maskA === 0) continue;
    for (const sessionB of classB.sessions) {
      if (
        sessionA.dayOfWeek !== sessionB.dayOfWeek ||
        sessionA.endPeriod < sessionB.startPeriod ||
        sessionB.endPeriod < sessionA.startPeriod
      ) {
        continue;
      }
      if ((maskA & encodeWeeksToMask(sessionB.weeks)) !== 0) return true;
    }
  }
  return false;
}

function resolveDistinctCampuses(
  classA: CourseClass,
  classB: CourseClass,
): [string, string] | null {
  if (classA.teachingClassId === classB.teachingClassId) return null;
  const campusA = (classA.campusName || classA.campus || '').trim();
  const campusB = (classB.campusName || classB.campus || '').trim();
  if (!campusA || !campusB || campusA === campusB) return null;
  return [campusA, campusB];
}

function measureAdjacentSessionGap(
  sessionA: TeachingSession,
  sessionB: TeachingSession,
  maskA: number,
): AdjacentSessionGap | null {
  if (sessionA.dayOfWeek !== sessionB.dayOfWeek) return null;
  const weekMask = maskA & encodeWeeksToMask(sessionB.weeks);
  if (weekMask === 0) return null;

  let gap = -1;
  let earlierEnd = 0;
  let laterStart = 0;
  if (sessionA.endPeriod < sessionB.startPeriod) {
    gap = sessionB.startPeriod - sessionA.endPeriod - 1;
    earlierEnd = sessionA.endPeriod;
    laterStart = sessionB.startPeriod;
  } else if (sessionB.endPeriod < sessionA.startPeriod) {
    gap = sessionA.startPeriod - sessionB.endPeriod - 1;
    earlierEnd = sessionB.endPeriod;
    laterStart = sessionA.startPeriod;
  }

  if (gap < 0 || gap > MAX_CROSS_CAMPUS_PERIOD_GAP) return null;
  return { gap, earlierEnd, laterStart, weekMask };
}

function isSameHalfDayTransition(earlierEnd: number, laterStart: number): boolean {
  return (
    (earlierEnd <= EARLY_MORNING_MAX_PERIOD && laterStart <= MORNING_END_PERIOD) ||
    (earlierEnd >= AFTERNOON_START_PERIOD &&
      earlierEnd <= AFTERNOON_MID_END_PERIOD &&
      laterStart <= AFTERNOON_END_PERIOD) ||
    (earlierEnd >= EVENING_MIN_PERIOD && laterStart >= EVENING_MIN_PERIOD)
  );
}

/**
 * 零字符串/对象分配的跨校区紧邻次数统计，供智能排课器预计算惩罚矩阵使用。
 */
export function countCrossCampusTransitions(classA: CourseClass, classB: CourseClass): number {
  if (!resolveDistinctCampuses(classA, classB)) return 0;

  let count = 0;
  let firstKey = -1;
  let seenKeys: Set<number> | null = null;

  for (const sessionA of classA.sessions) {
    const maskA = encodeWeeksToMask(sessionA.weeks);
    if (maskA === 0) continue;
    for (const sessionB of classB.sessions) {
      const transition = measureAdjacentSessionGap(sessionA, sessionB, maskA);
      if (!transition) continue;

      const key = (sessionA.dayOfWeek << 8) | (transition.earlierEnd << 4) | transition.laterStart;
      if (count === 0) {
        firstKey = key;
        count = 1;
      } else if (count === 1) {
        if (key === firstKey) continue;
        seenKeys = new Set<number>([firstKey, key]);
        count = 2;
      } else if (seenKeys && !seenKeys.has(key)) {
        seenKeys.add(key);
        count++;
      }
    }
  }
  return count;
}

/**
 * 检测同一天相邻节次（间隔 <= 1 节）的跨校区课程，按是否同半天紧邻标注高/中风险。
 */
export function findCrossCampusWarnings(
  classA: CourseClass,
  classB: CourseClass,
): CrossCampusWarning[] {
  const campuses = resolveDistinctCampuses(classA, classB);
  if (!campuses) return [];
  const [campusA, campusB] = campuses;

  const warnings: CrossCampusWarning[] = [];
  const seenKeys = new Set<string>();

  for (const sessionA of classA.sessions) {
    const maskA = encodeWeeksToMask(sessionA.weeks);
    if (maskA === 0) continue;
    for (const sessionB of classB.sessions) {
      const transition = measureAdjacentSessionGap(sessionA, sessionB, maskA);
      if (!transition) continue;

      const dedupKey = `${sessionA.dayOfWeek}|${transition.earlierEnd}-${transition.laterStart}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      const severity: 'high' | 'medium' =
        transition.gap === 0 &&
        isSameHalfDayTransition(transition.earlierEnd, transition.laterStart)
          ? 'high'
          : 'medium';

      warnings.push({
        classAId: classA.teachingClassId,
        classBId: classB.teachingClassId,
        classAName: classA.courseName,
        classBName: classB.courseName,
        campusA,
        campusB,
        dayOfWeek: sessionA.dayOfWeek,
        periodGap: transition.gap,
        overlapWeeks: decodeMaskToWeeks(transition.weekMask),
        severity,
      });
    }
  }

  return warnings;
}

/**
 * 连通冲突簇（Connected Overlap Cluster）单日课表扫描线列宽排布算法。
 * 确保同一连通交叠簇内所有课程块共享一致的 totalCols，消除链式交叠时的横向遮挡。
 */
export function layoutDayScheduleBlocks<T extends { startPeriod: number; endPeriod: number }>(
  items: readonly T[],
): Array<T & { col: number; totalCols: number }> {
  if (items.length === 0) return [];
  const sorted = [...items].sort(
    (a, b) => a.startPeriod - b.startPeriod || b.endPeriod - a.endPeriod,
  );

  const output: Array<T & { col: number; totalCols: number }> = [];
  let cluster: T[] = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const colEnds: number[] = [];
    const placed: Array<{ item: T; col: number }> = [];

    for (const item of cluster) {
      let col = colEnds.findIndex((endPeriod) => endPeriod < item.startPeriod);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(item.endPeriod);
      } else {
        colEnds[col] = item.endPeriod;
      }
      placed.push({ item, col });
    }

    const totalCols = colEnds.length;
    for (const placedItem of placed) {
      output.push({ ...placedItem.item, col: placedItem.col, totalCols });
    }
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const item of sorted) {
    if (cluster.length > 0 && item.startPeriod > clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(item);
    if (item.endPeriod > clusterMaxEnd) {
      clusterMaxEnd = item.endPeriod;
    }
  }
  flushCluster();
  return output;
}

function roundCredit(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 统计课表方案的去重课程数与各选课池/各课程性质学分分布（同门课多班只计一次学分）。
 */
export function computeCreditSummary(classes: CourseClass[]): CreditSummary {
  const byPool: Record<CoursePoolType, number> = {
    TJKC: 0,
    FANKC: 0,
    FAWKC: 0,
    XGXK: 0,
    TYKC: 0,
    MANUAL: 0,
  };
  const byNature: Record<CourseNature, number> = {
    major_required: 0,
    major_elective: 0,
    general_core: 0,
    general_elective: 0,
    public_required: 0,
    cross_elective: 0,
    unknown: 0,
  };

  const seenCourseKeys = new Set<string>();
  let total = 0;

  for (const course of classes) {
    if (seenCourseKeys.has(course.courseKey)) continue;
    seenCourseKeys.add(course.courseKey);
    const credit = Number.isFinite(course.credit) ? course.credit : 0;
    byPool[course.classType] = roundCredit(byPool[course.classType] + credit);
    const nature = resolveCourseNature(course);
    byNature[nature] = roundCredit(byNature[nature] + credit);
    total = roundCredit(total + credit);
  }

  return {
    total,
    inPlan: roundCredit(byPool.TJKC + byPool.FANKC + byPool.TYKC),
    crossSelect: roundCredit(byPool.FAWKC + byPool.MANUAL),
    general: roundCredit(byPool.XGXK),
    byPool,
    byNature,
    courseCount: seenCourseKeys.size,
  };
}

/**
 * 对当前模拟方案执行全量诊断：输出时间冲突、重复选课、跨校区紧邻提醒与学分统计。
 */
export function analyzePlan(classes: CourseClass[]): PlanAnalysis {
  const conflicts: TimeConflict[] = [];
  const crossCampusWarnings: CrossCampusWarning[] = [];
  const conflictingClassIds = new Set<string>();

  for (let i = 0; i < classes.length; i++) {
    for (let j = i + 1; j < classes.length; j++) {
      const pairConflicts = findClassTimeConflicts(classes[i], classes[j]);
      if (pairConflicts.length > 0) {
        conflicts.push(...pairConflicts);
        conflictingClassIds.add(classes[i].teachingClassId);
        conflictingClassIds.add(classes[j].teachingClassId);
      } else {
        const warnings = findCrossCampusWarnings(classes[i], classes[j]);
        if (warnings.length > 0) {
          crossCampusWarnings.push(...warnings);
        }
      }
    }
  }

  const byCourseKey = new Map<string, CourseClass[]>();
  for (const course of classes) {
    const bucket = byCourseKey.get(course.courseKey) ?? [];
    bucket.push(course);
    byCourseKey.set(course.courseKey, bucket);
  }

  const duplicateCourses: PlanAnalysis['duplicateCourses'] = [];
  for (const [courseKey, list] of byCourseKey.entries()) {
    if (list.length > 1) {
      duplicateCourses.push({
        courseKey,
        courseName: list[0].courseName,
        classIds: list.map((course) => course.teachingClassId),
      });
    }
  }

  return {
    conflicts,
    duplicateCourses,
    crossCampusWarnings,
    creditSummary: computeCreditSummary(classes),
    conflictingClassIds,
  };
}

/**
 * 检查某个候选教学班相对于当前已选课表的冲突与跨校区紧邻情况。
 * ignoreSameCourse=true 时忽略同门课程的已有教学班（用于“一键换班”评估）。
 */
export function evaluateCandidateAgainstPlan(
  candidate: CourseClass,
  selectedClasses: CourseClass[],
  ignoreSameCourse = true,
): {
  isSelected: boolean;
  sameCourseSelectedId: string | null;
  conflictsWith: CourseClass[];
  crossCampusWith: CrossCampusWarning[];
} {
  let isSelected = false;
  let sameCourseSelectedId: string | null = null;
  const conflictsWith: CourseClass[] = [];
  const crossCampusWith: CrossCampusWarning[] = [];

  for (const existing of selectedClasses) {
    if (existing.teachingClassId === candidate.teachingClassId) {
      isSelected = true;
      continue;
    }
    if (existing.courseKey === candidate.courseKey) {
      sameCourseSelectedId = existing.teachingClassId;
      if (ignoreSameCourse) continue;
    }
    if (hasTimeConflict(candidate, existing)) {
      conflictsWith.push(existing);
    } else {
      const warnings = findCrossCampusWarnings(candidate, existing);
      if (warnings.length > 0) crossCampusWith.push(...warnings);
    }
  }

  return { isSelected, sameCourseSelectedId, conflictsWith, crossCampusWith };
}
