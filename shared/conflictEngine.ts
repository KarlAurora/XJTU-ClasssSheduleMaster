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
import { resolveCourseNature } from './courseClassification.js';
import { maskToWeeks, weeksToMask } from './scheduleParser.js';

export interface SessionOverlap {
  dayOfWeek: number;
  overlapPeriods: number[];
  overlapWeeks: number[];
}

export function checkSessionOverlap(a: TeachingSession, b: TeachingSession): SessionOverlap | null {
  if (a.dayOfWeek !== b.dayOfWeek) return null;

  const startP = Math.max(a.startPeriod, b.startPeriod);
  const endP = Math.min(a.endPeriod, b.endPeriod);
  if (startP > endP) return null;

  const weekMask = weeksToMask(a.weeks) & weeksToMask(b.weeks);
  if (weekMask === 0) return null;

  const overlapPeriods: number[] = [];
  for (let p = startP; p <= endP; p++) overlapPeriods.push(p);

  return {
    dayOfWeek: a.dayOfWeek,
    overlapPeriods,
    overlapWeeks: maskToWeeks(weekMask),
  };
}

export function findClassTimeConflicts(a: CourseClass, b: CourseClass): TimeConflict[] {
  if (a.teachingClassId === b.teachingClassId) return [];
  const conflicts: TimeConflict[] = [];

  for (const sa of a.sessions) {
    for (const sb of b.sessions) {
      const ov = checkSessionOverlap(sa, sb);
      if (ov) {
        conflicts.push({
          classAId: a.teachingClassId,
          classBId: b.teachingClassId,
          classAName: a.courseName,
          classBName: b.courseName,
          dayOfWeek: ov.dayOfWeek,
          overlapPeriods: ov.overlapPeriods,
          overlapWeeks: ov.overlapWeeks,
        });
      }
    }
  }
  return conflicts;
}

export function hasTimeConflict(a: CourseClass, b: CourseClass): boolean {
  if (a.teachingClassId === b.teachingClassId) return false;
  for (const sa of a.sessions) {
    const maskA = weeksToMask(sa.weeks);
    if (maskA === 0) continue;
    for (const sb of b.sessions) {
      if (sa.dayOfWeek !== sb.dayOfWeek) continue;
      if (sa.endPeriod < sb.startPeriod || sb.endPeriod < sa.startPeriod) continue;
      if ((maskA & weeksToMask(sb.weeks)) !== 0) return true;
    }
  }
  return false;
}

/**
 * 零字符串/对象分配的跨校区紧邻次数统计，供智能排课器预计算惩罚矩阵使用。
 * 与 findCrossCampusWarnings 保持严格一致的判定逻辑。
 */
export function countCrossCampusTransitions(a: CourseClass, b: CourseClass): number {
  if (a.teachingClassId === b.teachingClassId) return 0;
  const campusA = (a.campusName || a.campus || '').trim();
  const campusB = (b.campusName || b.campus || '').trim();
  if (!campusA || !campusB || campusA === campusB) return 0;

  let count = 0;
  let seenMask: Set<number> | null = null;
  let firstKey = -1;

  for (const sa of a.sessions) {
    const maskA = weeksToMask(sa.weeks);
    if (maskA === 0) continue;
    for (const sb of b.sessions) {
      if (sa.dayOfWeek !== sb.dayOfWeek) continue;
      if ((maskA & weeksToMask(sb.weeks)) === 0) continue;

      let gap = -1;
      let earlierEnd = 0;
      let laterStart = 0;
      if (sa.endPeriod < sb.startPeriod) {
        gap = sb.startPeriod - sa.endPeriod - 1;
        earlierEnd = sa.endPeriod;
        laterStart = sb.startPeriod;
      } else if (sb.endPeriod < sa.startPeriod) {
        gap = sa.startPeriod - sb.endPeriod - 1;
        earlierEnd = sb.endPeriod;
        laterStart = sa.startPeriod;
      }
      if (gap < 0 || gap > 1) continue;

      const key = (sa.dayOfWeek << 8) | (earlierEnd << 4) | laterStart;
      if (count === 0) {
        firstKey = key;
        count = 1;
      } else if (count === 1) {
        if (key === firstKey) continue;
        seenMask = new Set<number>([firstKey, key]);
        count = 2;
      } else if (seenMask && !seenMask.has(key)) {
        seenMask.add(key);
        count++;
      }
    }
  }

  return count;
}

/**
 * 检测同一天相邻节次的跨校区课程（例如 1-2节在兴庆，3-4节在创新港，或 3-4节在兴庆，5-6节在创新港）
 */
export function findCrossCampusWarnings(a: CourseClass, b: CourseClass): CrossCampusWarning[] {
  if (a.teachingClassId === b.teachingClassId) return [];
  const campusA = (a.campusName || a.campus || '').trim();
  const campusB = (b.campusName || b.campus || '').trim();
  if (!campusA || !campusB || campusA === campusB) return [];

  const warnings: CrossCampusWarning[] = [];
  const seen = new Set<string>();

  for (const sa of a.sessions) {
    for (const sb of b.sessions) {
      if (sa.dayOfWeek !== sb.dayOfWeek) continue;
      const weekMask = weeksToMask(sa.weeks) & weeksToMask(sb.weeks);
      if (weekMask === 0) continue;

      // 计算两门课节次间距（不重叠前提下）
      let gap = -1;
      if (sa.endPeriod < sb.startPeriod) {
        gap = sb.startPeriod - sa.endPeriod - 1;
      } else if (sb.endPeriod < sa.startPeriod) {
        gap = sa.startPeriod - sb.endPeriod - 1;
      }
      if (gap < 0 || gap > 1) continue;

      // 判断是否在同一半天紧邻（如 2->3 或 6->7 只有20分钟课间，高危）还是跨午休/晚休（4->5 或 8->9，中危）
      const earlier = sa.endPeriod < sb.startPeriod ? sa : sb;
      const later = sa.endPeriod < sb.startPeriod ? sb : sa;
      const sameHalfDay =
        (earlier.endPeriod <= 2 && later.startPeriod <= 4) ||
        (earlier.endPeriod >= 5 && earlier.endPeriod <= 6 && later.startPeriod <= 8) ||
        (earlier.endPeriod >= 9 && later.startPeriod >= 9);

      const severity: 'high' | 'medium' = sameHalfDay && gap === 0 ? 'high' : 'medium';
      const key = `${sa.dayOfWeek}|${earlier.endPeriod}-${later.startPeriod}`;
      if (seen.has(key)) continue;
      seen.add(key);

      warnings.push({
        classAId: a.teachingClassId,
        classBId: b.teachingClassId,
        classAName: a.courseName,
        classBName: b.courseName,
        campusA,
        campusB,
        dayOfWeek: sa.dayOfWeek,
        periodGap: gap,
        overlapWeeks: maskToWeeks(weekMask),
        severity,
      });
    }
  }

  return warnings;
}

/**
 * 连通冲突簇（Connected Overlap Cluster）单日课表扫描线列宽排布算法。
 * 确保同一连通交叠簇内所有课程块共享一致的 totalCols，彻底消除链式交叠时的横向遮挡。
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

    for (const it of cluster) {
      let col = colEnds.findIndex((endP) => endP < it.startPeriod);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(it.endPeriod);
      } else {
        colEnds[col] = it.endPeriod;
      }
      placed.push({ item: it, col });
    }

    const totalCols = Math.max(1, colEnds.length);
    for (const p of placed) {
      output.push({ ...p.item, col: p.col, totalCols });
    }
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const it of sorted) {
    if (cluster.length > 0 && it.startPeriod > clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(it);
    if (it.endPeriod > clusterMaxEnd) {
      clusterMaxEnd = it.endPeriod;
    }
  }
  flushCluster();

  return output;
}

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

  // 同门课若误选多班只计一次学分，避免误导
  const seenCourses = new Set<string>();
  let total = 0;

  for (const c of classes) {
    if (seenCourses.has(c.courseKey)) continue;
    seenCourses.add(c.courseKey);
    const cr = Number.isFinite(c.credit) ? c.credit : 0;
    byPool[c.classType] = roundCredit(byPool[c.classType] + cr);
    const nature = resolveCourseNature(c);
    byNature[nature] = roundCredit(byNature[nature] + cr);
    total = roundCredit(total + cr);
  }

  return {
    total,
    inPlan: roundCredit(byPool.TJKC + byPool.FANKC + byPool.TYKC),
    crossSelect: roundCredit(byPool.FAWKC + byPool.MANUAL),
    general: roundCredit(byPool.XGXK),
    byPool,
    byNature,
    courseCount: seenCourses.size,
  };
}

function roundCredit(v: number): number {
  return Math.round(v * 100) / 100;
}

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
        const ccWarnings = findCrossCampusWarnings(classes[i], classes[j]);
        if (ccWarnings.length > 0) {
          crossCampusWarnings.push(...ccWarnings);
        }
      }
    }
  }

  const byCourseKey = new Map<string, CourseClass[]>();
  for (const c of classes) {
    const arr = byCourseKey.get(c.courseKey) ?? [];
    arr.push(c);
    byCourseKey.set(c.courseKey, arr);
  }

  const duplicateCourses: PlanAnalysis['duplicateCourses'] = [];
  for (const [courseKey, list] of byCourseKey.entries()) {
    if (list.length > 1) {
      duplicateCourses.push({
        courseKey,
        courseName: list[0].courseName,
        classIds: list.map((c) => c.teachingClassId),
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
 * 检查某个候选教学班相对于当前已选课表的冲突情况。
 * ignoreSameCourse=true 时，忽略同门课程的已有教学班（用于“一键替换教学班”场景）。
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
      const cc = findCrossCampusWarnings(candidate, existing);
      if (cc.length > 0) crossCampusWith.push(...cc);
    }
  }

  return {
    isSelected,
    sameCourseSelectedId,
    conflictsWith,
    crossCampusWith,
  };
}
