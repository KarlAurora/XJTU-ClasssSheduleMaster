import type {
  CourseClass,
  CourseGroup,
  SchedulerPreferences,
  SchedulerResult,
  SchedulerSolution,
} from './types.js';
import { findCrossCampusWarnings, hasTimeConflict } from './conflictEngine.js';
import { weeksToMask } from './scheduleParser.js';

const DEFAULT_MAX_STATES = 60000;

interface FastSlot {
  dayIdx: number; // 0..6
  period: number; // 0..10
  weekMask: number;
}

interface PreparedClass {
  raw: CourseClass;
  slots: FastSlot[];
}

function prepareClass(c: CourseClass): PreparedClass {
  const slots: FastSlot[] = [];
  for (const s of c.sessions) {
    const weekMask = weeksToMask(s.weeks);
    if (weekMask === 0) continue;
    for (let p = s.startPeriod; p <= s.endPeriod; p++) {
      slots.push({
        dayIdx: s.dayOfWeek - 1,
        period: p - 1,
        weekMask,
      });
    }
  }
  return { raw: c, slots };
}

function canPlace(grid: Int32Array, pc: PreparedClass): boolean {
  for (const sl of pc.slots) {
    const idx = sl.dayIdx * 11 + sl.period;
    if ((grid[idx] & sl.weekMask) !== 0) return false;
  }
  return true;
}

function applyPlace(grid: Int32Array, pc: PreparedClass): void {
  for (const sl of pc.slots) {
    grid[sl.dayIdx * 11 + sl.period] |= sl.weekMask;
  }
}

function undoPlace(grid: Int32Array, pc: PreparedClass): void {
  for (const sl of pc.slots) {
    grid[sl.dayIdx * 11 + sl.period] &= ~sl.weekMask;
  }
}

function evaluateSolution(
  classes: CourseClass[],
  prefs: SchedulerPreferences,
): Omit<SchedulerSolution, 'id'> {
  let earlyMorningCount = 0;
  let eveningCount = 0;
  let fullClassCount = 0;
  let crossCampusCount = 0;
  let nonPreferredCampus = 0;
  const activeDaySet = new Set<number>();

  for (const c of classes) {
    if (
      typeof c.capacity === 'number' &&
      c.capacity > 0 &&
      typeof c.selectedCount === 'number' &&
      c.selectedCount >= c.capacity
    ) {
      fullClassCount++;
    }
    if (prefs.preferredCampus && c.campus && c.campus !== prefs.preferredCampus) {
      nonPreferredCampus++;
    }
    for (const s of c.sessions) {
      activeDaySet.add(s.dayOfWeek);
      if (s.startPeriod <= 2) earlyMorningCount++;
      if (s.endPeriod >= 9) eveningCount++;
    }
  }

  for (let i = 0; i < classes.length; i++) {
    for (let j = i + 1; j < classes.length; j++) {
      crossCampusCount += findCrossCampusWarnings(classes[i], classes[j]).length;
    }
  }

  let score = 100;
  if (prefs.avoidEarlyMorning) score -= earlyMorningCount * 10;
  if (prefs.avoidEvening) score -= eveningCount * 8;
  if (prefs.minimizeCrossCampus) score -= crossCampusCount * 18;
  if (prefs.preferCompactDays) score -= activeDaySet.size * 5;
  if (prefs.avoidFullClasses) score -= fullClassCount * 12;
  if (prefs.preferredCampus) score -= nonPreferredCampus * 6;

  return {
    classes,
    score: Math.round(score * 10) / 10,
    metrics: {
      earlyMorningCount,
      eveningCount,
      crossCampusCount,
      activeDays: activeDaySet.size,
      fullClassCount,
    },
  };
}

/**
 * 智能无冲突排课求解器：
 * - 保留所有已锁定教学班
 * - 为每个待排课程组选择一个不冲突的教学班
 * - 使用 MRV（可选班最少优先）+ 位掩码冲突剪枝
 * - 无解时自动分析两两不可共存的课程对
 */
export function solveSchedules(
  lockedClasses: CourseClass[],
  targetGroups: CourseGroup[],
  prefs: SchedulerPreferences,
): SchedulerResult {
  const maxResults = Math.max(1, Math.min(20, prefs.maxResults || 8));

  // 1. 先校验锁定课程内部是否存在时间冲突
  for (let i = 0; i < lockedClasses.length; i++) {
    for (let j = i + 1; j < lockedClasses.length; j++) {
      if (hasTimeConflict(lockedClasses[i], lockedClasses[j])) {
        return {
          solutions: [],
          totalExplored: 0,
          truncated: false,
          unsolvableReason: `已锁定课程「${lockedClasses[i].courseName}」与「${lockedClasses[j].courseName}」本身存在时间冲突，请先解锁或调整其中一门。`,
          conflictPairs: [
            {
              courseA: lockedClasses[i].courseName,
              courseB: lockedClasses[j].courseName,
            },
          ],
        };
      }
    }
  }

  const lockedKeys = new Set(lockedClasses.map((c) => c.courseKey));
  const filteredGroups = targetGroups.filter(
    (g) => !lockedKeys.has(g.courseKey) && g.classes.length > 0,
  );

  // 初始化时间网格 (7天 x 11节)
  const grid = new Int32Array(7 * 11);
  for (const lc of lockedClasses) {
    applyPlace(grid, prepareClass(lc));
  }

  // 过滤掉与锁定课程直接冲突的候选教学班
  const preparedGroups = filteredGroups.map((g) => ({
    group: g,
    candidates: g.classes
      .map(prepareClass)
      .filter((pc) => canPlace(grid, pc)),
  }));

  // 检查是否有课程所有教学班都与已锁定课程冲突
  const blockedByLocked = preparedGroups.find((pg) => pg.candidates.length === 0);
  if (blockedByLocked) {
    const conflictedWith = lockedClasses
      .filter((lc) =>
        blockedByLocked.group.classes.every((cand) => hasTimeConflict(cand, lc)),
      )
      .map((lc) => lc.courseName);

    return {
      solutions: [],
      totalExplored: 0,
      truncated: false,
      unsolvableReason:
        conflictedWith.length > 0
          ? `「${blockedByLocked.group.courseName}」的全部教学班均与已锁定课程（${conflictedWith.join('、')}）冲突。`
          : `「${blockedByLocked.group.courseName}」的全部教学班均与当前已锁定课程时间冲突。`,
      conflictPairs: conflictedWith.map((name) => ({
        courseA: blockedByLocked.group.courseName,
        courseB: name,
      })),
    };
  }

  // MRV 排序：候选教学班越少的课程越先排，大幅剪枝
  preparedGroups.sort((a, b) => a.candidates.length - b.candidates.length);

  // 同一组内按偏好预先排序，让高质量解更早出现
  for (const pg of preparedGroups) {
    pg.candidates.sort((a, b) => {
      const sa = evaluateSolution([a.raw], prefs).score;
      const sb = evaluateSolution([b.raw], prefs).score;
      return sb - sa;
    });
  }

  const topSolutions: Array<Omit<SchedulerSolution, 'id'>> = [];
  const chosen: CourseClass[] = [...lockedClasses];
  let explored = 0;
  let truncated = false;

  const keepLimit = maxResults * 4;

  function dfs(depth: number): void {
    if (explored >= DEFAULT_MAX_STATES) {
      truncated = true;
      return;
    }
    if (depth === preparedGroups.length) {
      explored++;
      const evaluated = evaluateSolution([...chosen], prefs);
      if (topSolutions.length < keepLimit) {
        topSolutions.push(evaluated);
        topSolutions.sort((a, b) => b.score - a.score);
      } else if (evaluated.score > topSolutions[topSolutions.length - 1].score) {
        topSolutions[topSolutions.length - 1] = evaluated;
        topSolutions.sort((a, b) => b.score - a.score);
      }
      return;
    }

    const { candidates } = preparedGroups[depth];
    for (const cand of candidates) {
      if (explored >= DEFAULT_MAX_STATES) {
        truncated = true;
        return;
      }
      if (!canPlace(grid, cand)) continue;
      applyPlace(grid, cand);
      chosen.push(cand.raw);
      dfs(depth + 1);
      chosen.pop();
      undoPlace(grid, cand);
    }
  }

  dfs(0);

  if (topSolutions.length === 0) {
    // 诊断成对完全冲突的课程
    const conflictPairs: Array<{ courseA: string; courseB: string }> = [];
    for (let i = 0; i < preparedGroups.length; i++) {
      for (let j = i + 1; j < preparedGroups.length; j++) {
        const gA = preparedGroups[i];
        const gB = preparedGroups[j];
        let anyPairOk = false;
        for (const ca of gA.candidates) {
          for (const cb of gB.candidates) {
            if (!hasTimeConflict(ca.raw, cb.raw)) {
              anyPairOk = true;
              break;
            }
          }
          if (anyPairOk) break;
        }
        if (!anyPairOk) {
          conflictPairs.push({
            courseA: gA.group.courseName,
            courseB: gB.group.courseName,
          });
        }
      }
    }

    const reason =
      conflictPairs.length > 0
        ? `存在无法同时安排的课程组合：${conflictPairs
            .slice(0, 3)
            .map((p) => `「${p.courseA}」×「${p.courseB}」`)
            .join('、')}。`
        : '所选课程组合在整体时间上相互掣肘，无法同时无冲突排入（建议减少一门选修或跨选课后重试）。';

    return {
      solutions: [],
      totalExplored: explored,
      truncated,
      unsolvableReason: reason,
      conflictPairs,
    };
  }

  // 去重并取前 maxResults 个
  const solutions: SchedulerSolution[] = topSolutions.slice(0, maxResults).map((sol, idx) => ({
    ...sol,
    id: `sol-${idx + 1}`,
  }));

  return {
    solutions,
    totalExplored: explored,
    truncated,
  };
}
