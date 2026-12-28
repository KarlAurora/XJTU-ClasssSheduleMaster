import type {
  CourseClass,
  CourseGroup,
  SchedulerPreferences,
  SchedulerResult,
  SchedulerSolution,
} from './types.js';
import {
  DAYS_PER_WEEK,
  EARLY_MORNING_MAX_PERIOD,
  EVENING_MIN_PERIOD,
  TOTAL_WEEK_SLOTS,
} from './constants.js';
import { countCrossCampusTransitions, hasTimeConflict } from './conflictEngine.js';
import { buildCourseGridSlots, type FastCourseSlot } from './scheduleParser.js';

const DEFAULT_MAX_STATES = 60_000;
const MAX_VISITED_NODES = 250_000;
const MAX_EXPLORED_COUNTER = 1_000_000_000;
const DEFAULT_MAX_RESULTS = 8;
const MAX_RESULTS_CAP = 20;
const BASE_SCHEDULE_SCORE = 100;
const MAX_CONFLICT_PAIRS_IN_REASON = 3;
const UINT8_MAX = 255;

const PENALTY_WEIGHTS = {
  EARLY_MORNING: 10,
  EVENING: 8,
  FULL_CLASS: 12,
  NON_PREFERRED_CAMPUS: 6,
  CROSS_CAMPUS: 18,
  ACTIVE_DAY: 5,
} as const;

// 7 位星期掩码 popcount 查表数组 (0..127)，O(1) 统计每周上课天数
const POPCOUNT_7 = new Uint8Array(1 << DAYS_PER_WEEK);
for (let mask = 1; mask < POPCOUNT_7.length; mask++) {
  POPCOUNT_7[mask] = POPCOUNT_7[mask >> 1] + (mask & 1);
}

interface PreparedClass {
  raw: CourseClass;
  slots: FastCourseSlot[];
  earlyMorningCount: number;
  eveningCount: number;
  isFull: boolean;
  dayMask: number;
  staticPenalty: number;
  campusKey: string;
  slotSig: string;
}

interface PreparedLockedClass extends PreparedClass {
  nodeIdx: number;
}

/**
 * 等效时段桶：将同课程组内占据完全相同时间网格、相同校区且静态指标一致的平行教学班
 * 聚合成单一搜索节点，消除多教师同槽平行班带来的指数级重复搜索子树。
 */
interface SlotBucket {
  nodeIdx: number;
  groupIdx: number;
  representative: PreparedClass;
  members: PreparedClass[];
  slots: FastCourseSlot[];
  earlyMorningCount: number;
  eveningCount: number;
  isFull: boolean;
  dayMask: number;
  staticPenalty: number;
}

interface PreparedGroup {
  group: CourseGroup;
  buckets: SlotBucket[];
}

interface SearchNodeMeta {
  nodeIdx: number;
  groupIdx: number;
  raw: CourseClass;
}

interface RankedBucketSolution {
  buckets: SlotBucket[];
  score: number;
  prefixSig: string;
  metrics: SchedulerSolution['metrics'];
}

interface BaselineMetrics {
  staticPenalty: number;
  earlyMorningCount: number;
  eveningCount: number;
  fullClassCount: number;
  dayMask: number;
  crossCampusCount: number;
}

function prepareClass(course: CourseClass, prefs: SchedulerPreferences): PreparedClass {
  const slots = buildCourseGridSlots(course);
  let earlyMorningCount = 0;
  let eveningCount = 0;
  let dayMask = 0;

  for (const session of course.sessions) {
    if (session.dayOfWeek >= 1 && session.dayOfWeek <= DAYS_PER_WEEK) {
      dayMask |= 1 << (session.dayOfWeek - 1);
    }
    if (session.startPeriod <= EARLY_MORNING_MAX_PERIOD) earlyMorningCount++;
    if (session.endPeriod >= EVENING_MIN_PERIOD) eveningCount++;
  }

  const isFull =
    typeof course.capacity === 'number' &&
    course.capacity > 0 &&
    typeof course.selectedCount === 'number' &&
    course.selectedCount >= course.capacity;

  const isNonPreferredCampus = Boolean(
    prefs.preferredCampus && course.campus && course.campus !== prefs.preferredCampus,
  );

  let staticPenalty = 0;
  if (prefs.avoidEarlyMorning) staticPenalty += earlyMorningCount * PENALTY_WEIGHTS.EARLY_MORNING;
  if (prefs.avoidEvening) staticPenalty += eveningCount * PENALTY_WEIGHTS.EVENING;
  if (prefs.avoidFullClasses && isFull) staticPenalty += PENALTY_WEIGHTS.FULL_CLASS;
  if (prefs.preferredCampus && isNonPreferredCampus) {
    staticPenalty += PENALTY_WEIGHTS.NON_PREFERRED_CAMPUS;
  }

  return {
    raw: course,
    slots,
    earlyMorningCount,
    eveningCount,
    isFull,
    dayMask,
    staticPenalty,
    campusKey: (course.campusName || course.campus || '').trim(),
    slotSig: slots.map((slot) => `${slot.cellIdx}:${slot.weekMask}`).join(','),
  };
}

function canPlaceSlots(grid: Int32Array, slots: readonly FastCourseSlot[]): boolean {
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if ((grid[slot.cellIdx] & slot.weekMask) !== 0) return false;
  }
  return true;
}

function applyPlaceSlots(grid: Int32Array, slots: readonly FastCourseSlot[]): void {
  for (let i = 0; i < slots.length; i++) {
    grid[slots[i].cellIdx] |= slots[i].weekMask;
  }
}

function undoPlaceSlots(grid: Int32Array, slots: readonly FastCourseSlot[]): void {
  for (let i = 0; i < slots.length; i++) {
    grid[slots[i].cellIdx] &= ~slots[i].weekMask;
  }
}

function computeRoundedScore(totalPenalty: number): number {
  return Math.round((BASE_SCHEDULE_SCORE - totalPenalty) * 10) / 10;
}

function findLockedClassesConflict(lockedClasses: CourseClass[]): SchedulerResult | null {
  for (let i = 0; i < lockedClasses.length; i++) {
    for (let j = i + 1; j < lockedClasses.length; j++) {
      if (!hasTimeConflict(lockedClasses[i], lockedClasses[j])) continue;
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
  return null;
}

function buildPreparedCourseGroups(
  grid: Int32Array,
  filteredGroups: CourseGroup[],
  prefs: SchedulerPreferences,
  allNodes: SearchNodeMeta[],
  distinctCampuses: Set<string>,
): PreparedGroup[] {
  return filteredGroups.map((group, groupIdx) => {
    const seenIds = new Set<string>();
    const bucketMap = new Map<string, SlotBucket>();
    const buckets: SlotBucket[] = [];

    for (const cls of group.classes) {
      if (seenIds.has(cls.teachingClassId)) continue;
      seenIds.add(cls.teachingClassId);

      const prepared = prepareClass(cls, prefs);
      if (!canPlaceSlots(grid, prepared.slots)) continue;
      if (prepared.campusKey) distinctCampuses.add(prepared.campusKey);

      const bucketKey = `${prepared.campusKey}|${prepared.staticPenalty}|${prepared.earlyMorningCount}|${prepared.eveningCount}|${Number(prepared.isFull)}|${prepared.slotSig}`;
      const existingBucket = bucketMap.get(bucketKey);
      if (existingBucket) {
        existingBucket.members.push(prepared);
        continue;
      }

      const nodeIdx = allNodes.length;
      allNodes.push({ nodeIdx, groupIdx, raw: cls });
      const bucket: SlotBucket = {
        nodeIdx,
        groupIdx,
        representative: prepared,
        members: [prepared],
        slots: prepared.slots,
        earlyMorningCount: prepared.earlyMorningCount,
        eveningCount: prepared.eveningCount,
        isFull: prepared.isFull,
        dayMask: prepared.dayMask,
        staticPenalty: prepared.staticPenalty,
      };
      bucketMap.set(bucketKey, bucket);
      buckets.push(bucket);
    }

    return { group, buckets };
  });
}

function buildCrossCampusPenaltyMatrix(
  allNodes: readonly SearchNodeMeta[],
  hasMultiCampus: boolean,
): Uint8Array | null {
  if (!hasMultiCampus) return null;
  const totalNodes = allNodes.length;
  const matrix = new Uint8Array(totalNodes * totalNodes);

  for (let i = 0; i < totalNodes; i++) {
    const nodeI = allNodes[i];
    const rowOffset = i * totalNodes;
    for (let j = i + 1; j < totalNodes; j++) {
      const nodeJ = allNodes[j];
      if (nodeI.groupIdx >= 0 && nodeI.groupIdx === nodeJ.groupIdx) continue;
      const transitionCount = countCrossCampusTransitions(nodeI.raw, nodeJ.raw);
      if (transitionCount > 0) {
        const clamped = transitionCount > UINT8_MAX ? UINT8_MAX : transitionCount;
        matrix[rowOffset + j] = clamped;
        matrix[j * totalNodes + i] = clamped;
      }
    }
  }
  return matrix;
}

function computeBaselineMetrics(
  preparedLocked: readonly PreparedLockedClass[],
  crossMatrix: Uint8Array | null,
  totalNodes: number,
): BaselineMetrics {
  let staticPenalty = 0;
  let earlyMorningCount = 0;
  let eveningCount = 0;
  let fullClassCount = 0;
  let dayMask = 0;
  let crossCampusCount = 0;

  for (let i = 0; i < preparedLocked.length; i++) {
    const locked = preparedLocked[i];
    staticPenalty += locked.staticPenalty;
    earlyMorningCount += locked.earlyMorningCount;
    eveningCount += locked.eveningCount;
    if (locked.isFull) fullClassCount++;
    dayMask |= locked.dayMask;

    if (crossMatrix) {
      for (let j = i + 1; j < preparedLocked.length; j++) {
        crossCampusCount += crossMatrix[locked.nodeIdx * totalNodes + preparedLocked[j].nodeIdx];
      }
    }
  }

  return {
    staticPenalty,
    earlyMorningCount,
    eveningCount,
    fullClassCount,
    dayMask,
    crossCampusCount,
  };
}

function searchTopBucketSolutions(params: {
  grid: Int32Array;
  preparedGroups: readonly PreparedGroup[];
  preparedLocked: readonly PreparedLockedClass[];
  baseline: BaselineMetrics;
  crossMatrix: Uint8Array | null;
  totalNodes: number;
  crossWeight: number;
  compactWeight: number;
  maxResults: number;
}): {
  topBucketSolutions: RankedBucketSolution[];
  totalConcreteExplored: number;
  isTruncated: boolean;
} {
  const {
    grid,
    preparedGroups,
    preparedLocked,
    baseline,
    crossMatrix,
    totalNodes,
    crossWeight,
    compactWeight,
    maxResults,
  } = params;

  const topBucketSolutions: RankedBucketSolution[] = [];
  const chosenBuckets: SlotBucket[] = [];
  const chosenNodeIndices: number[] = preparedLocked.map((locked) => locked.nodeIdx);
  const prefixCountAtMin = new Map<string, number>();
  const hasMultipleDepths = preparedGroups.length >= 2;
  let exploredBuckets = 0;
  let totalConcreteExplored = 0;
  let visitedNodes = 0;
  let isTruncated = false;
  let minTopScore = -Infinity;
  let canDiversifyTies = false;

  const recomputeTieDiversityState = (): void => {
    prefixCountAtMin.clear();
    canDiversifyTies = false;
    if (!hasMultipleDepths || topBucketSolutions.length < maxResults) return;
    minTopScore = topBucketSolutions[maxResults - 1].score;
    for (const sol of topBucketSolutions) {
      if (sol.score === minTopScore) {
        const nextCount = (prefixCountAtMin.get(sol.prefixSig) ?? 0) + 1;
        prefixCountAtMin.set(sol.prefixSig, nextCount);
        if (nextCount > 1) canDiversifyTies = true;
      }
    }
  };

  const buildCurrentPrefixSig = (): string => {
    if (!hasMultipleDepths) return '';
    // 剥离最深层（桶数最多），以高层主修/核心课组合作为多样性指纹
    let sig = '';
    const endIdx = chosenBuckets.length - 1;
    for (let i = 0; i < endIdx; i++) {
      if (i > 0) sig += '|';
      sig += String(chosenBuckets[i].nodeIdx);
    }
    return sig;
  };

  const insertTopBucketSolution = (solution: RankedBucketSolution): void => {
    if (topBucketSolutions.length >= maxResults && solution.score === minTopScore) {
      if (!canDiversifyTies || (prefixCountAtMin.get(solution.prefixSig) ?? 0) > 0) {
        return;
      }
      for (let i = topBucketSolutions.length - 1; i >= 0; i--) {
        const candidate = topBucketSolutions[i];
        if (candidate.score === minTopScore && (prefixCountAtMin.get(candidate.prefixSig) ?? 0) > 1) {
          topBucketSolutions[i] = solution;
          recomputeTieDiversityState();
          return;
        }
      }
      return;
    }

    let pos = topBucketSolutions.length;
    while (pos > 0 && topBucketSolutions[pos - 1].score < solution.score) {
      pos--;
    }
    if (pos >= maxResults) return;
    topBucketSolutions.splice(pos, 0, solution);
    if (topBucketSolutions.length > maxResults) {
      topBucketSolutions.pop();
    }
    if (topBucketSolutions.length === maxResults) {
      minTopScore = topBucketSolutions[maxResults - 1].score;
      recomputeTieDiversityState();
    }
  };

  const dfs = (
    depth: number,
    curStaticPenalty: number,
    curCrossCount: number,
    curDayMask: number,
    curEarly: number,
    curEvening: number,
    curFull: number,
  ): void => {
    visitedNodes++;
    if (exploredBuckets >= DEFAULT_MAX_STATES || visitedNodes >= MAX_VISITED_NODES) {
      isTruncated = true;
      return;
    }

    if (depth === preparedGroups.length) {
      exploredBuckets++;
      let leafCombos = 1;
      for (const bucket of chosenBuckets) {
        leafCombos *= bucket.members.length;
        if (leafCombos > MAX_EXPLORED_COUNTER) {
          leafCombos = MAX_EXPLORED_COUNTER;
          break;
        }
      }
      totalConcreteExplored = Math.min(MAX_EXPLORED_COUNTER, totalConcreteExplored + leafCombos);

      const totalPenalty =
        curStaticPenalty + curCrossCount * crossWeight + POPCOUNT_7[curDayMask] * compactWeight;
      const score = computeRoundedScore(totalPenalty);

      if (topBucketSolutions.length >= maxResults) {
        if (score < minTopScore || (score === minTopScore && !canDiversifyTies)) return;
      }

      const prefixSig = buildCurrentPrefixSig();
      if (
        topBucketSolutions.length >= maxResults &&
        score === minTopScore &&
        (prefixCountAtMin.get(prefixSig) ?? 0) > 0
      ) {
        return;
      }

      insertTopBucketSolution({
        buckets: [...chosenBuckets],
        score,
        prefixSig,
        metrics: {
          earlyMorningCount: curEarly,
          eveningCount: curEvening,
          crossCampusCount: curCrossCount,
          activeDays: POPCOUNT_7[curDayMask],
          fullClassCount: curFull,
        },
      });
      return;
    }

    const { buckets } = preparedGroups[depth];
    const isLeafDepth = depth === preparedGroups.length - 1;
    let leafTieAddedForPrefix = 0;

    for (let i = 0; i < buckets.length; i++) {
      if (exploredBuckets >= DEFAULT_MAX_STATES || visitedNodes >= MAX_VISITED_NODES) {
        isTruncated = true;
        return;
      }
      const candidate = buckets[i];
      if (!canPlaceSlots(grid, candidate.slots)) continue;

      let addedCross = 0;
      if (crossMatrix) {
        const candRow = candidate.nodeIdx * totalNodes;
        for (let k = 0; k < chosenNodeIndices.length; k++) {
          addedCross += crossMatrix[candRow + chosenNodeIndices[k]];
        }
      }

      const nextStaticPenalty = curStaticPenalty + candidate.staticPenalty;
      const nextCrossCount = curCrossCount + addedCross;
      const nextDayMask = curDayMask | candidate.dayMask;

      // 分支限界：全部扣分项单调非降，当前部分得分即子树严格上界
      if (topBucketSolutions.length >= maxResults) {
        const upperBoundPenalty =
          nextStaticPenalty + nextCrossCount * crossWeight + POPCOUNT_7[nextDayMask] * compactWeight;
        const upperBoundScore = computeRoundedScore(upperBoundPenalty);
        if (upperBoundScore < minTopScore) continue;
        if (upperBoundScore === minTopScore) {
          if (!canDiversifyTies || (isLeafDepth && leafTieAddedForPrefix >= 1)) continue;
        }
      }

      const beforeTopLen = topBucketSolutions.length;
      applyPlaceSlots(grid, candidate.slots);
      chosenBuckets.push(candidate);
      chosenNodeIndices.push(candidate.nodeIdx);
      dfs(
        depth + 1,
        nextStaticPenalty,
        nextCrossCount,
        nextDayMask,
        curEarly + candidate.earlyMorningCount,
        curEvening + candidate.eveningCount,
        curFull + (candidate.isFull ? 1 : 0),
      );
      chosenNodeIndices.pop();
      chosenBuckets.pop();
      undoPlaceSlots(grid, candidate.slots);

      if (isLeafDepth && topBucketSolutions.length >= maxResults && beforeTopLen >= maxResults) {
        leafTieAddedForPrefix++;
      }
    }
  };

  dfs(
    0,
    baseline.staticPenalty,
    baseline.crossCampusCount,
    baseline.dayMask,
    baseline.earlyMorningCount,
    baseline.eveningCount,
    baseline.fullClassCount,
  );

  return { topBucketSolutions, totalConcreteExplored, isTruncated };
}

function diagnoseUnsolvableConflicts(
  preparedGroups: readonly PreparedGroup[],
): { reason: string; conflictPairs: Array<{ courseA: string; courseB: string }> } {
  const conflictPairs: Array<{ courseA: string; courseB: string }> = [];
  for (let i = 0; i < preparedGroups.length; i++) {
    for (let j = i + 1; j < preparedGroups.length; j++) {
      const groupA = preparedGroups[i];
      const groupB = preparedGroups[j];
      const hasCompatiblePair = groupA.buckets.some((bucketA) =>
        groupB.buckets.some(
          (bucketB) => !hasTimeConflict(bucketA.representative.raw, bucketB.representative.raw),
        ),
      );
      if (!hasCompatiblePair) {
        conflictPairs.push({
          courseA: groupA.group.courseName,
          courseB: groupB.group.courseName,
        });
      }
    }
  }

  const reason =
    conflictPairs.length > 0
      ? `存在无法同时安排的课程组合：${conflictPairs
          .slice(0, MAX_CONFLICT_PAIRS_IN_REASON)
          .map((pair) => `「${pair.courseA}」×「${pair.courseB}」`)
          .join('、')}。`
      : '所选课程组合在整体时间上相互掣肘，无法同时无冲突排入（建议减少一门选修或跨选课后重试）。';
  return { reason, conflictPairs };
}

function expandBucketSolutions(
  topBucketSolutions: readonly RankedBucketSolution[],
  lockedRaw: readonly CourseClass[],
  maxResults: number,
): SchedulerSolution[] {
  const solutions: SchedulerSolution[] = [];
  const emittedSigs = new Set<string>();

  const tryEmit = (
    classes: CourseClass[],
    score: number,
    metrics: SchedulerSolution['metrics'],
  ): boolean => {
    if (solutions.length >= maxResults) return false;
    const sig = classes
      .map((cls) => cls.teachingClassId)
      .sort()
      .join('|');
    if (emittedSigs.has(sig)) return false;
    emittedSigs.add(sig);
    solutions.push({ id: `sol-${solutions.length + 1}`, classes, score, metrics });
    return true;
  };

  // Phase 1：先为每个最优等效桶组合输出 1 套代表解，优先保证时段与高层课程多样性
  for (const bucketSol of topBucketSolutions) {
    if (solutions.length >= maxResults) break;
    tryEmit(
      [...lockedRaw, ...bucketSol.buckets.map((bucket) => bucket.representative.raw)],
      bucketSol.score,
      bucketSol.metrics,
    );
  }

  // Phase 2：若名额未满，从多成员等效桶按单维轮换 -> 有限笛卡尔积补充不同平行班备选
  if (solutions.length < maxResults) {
    for (const bucketSol of topBucketSolutions) {
      if (solutions.length >= maxResults) break;
      const multiDims = bucketSol.buckets
        .map((bucket, dim) => ({ dim, len: bucket.members.length }))
        .filter((item) => item.len > 1);
      if (multiDims.length === 0) continue;

      for (const { dim, len } of multiDims) {
        for (let m = 1; m < len && solutions.length < maxResults; m++) {
          const picked = bucketSol.buckets.map((bucket, idx) =>
            idx === dim ? bucket.members[m].raw : bucket.representative.raw,
          );
          tryEmit([...lockedRaw, ...picked], bucketSol.score, bucketSol.metrics);
        }
        if (solutions.length >= maxResults) break;
      }

      if (solutions.length < maxResults && multiDims.length >= 2) {
        const indices = new Array<number>(bucketSol.buckets.length).fill(0);
        const expandCartesian = (dimPos: number): void => {
          if (solutions.length >= maxResults) return;
          if (dimPos === multiDims.length) {
            const picked = bucketSol.buckets.map((bucket, idx) => bucket.members[indices[idx]].raw);
            tryEmit([...lockedRaw, ...picked], bucketSol.score, bucketSol.metrics);
            return;
          }
          const { dim, len } = multiDims[dimPos];
          for (let m = 0; m < len && solutions.length < maxResults; m++) {
            indices[dim] = m;
            expandCartesian(dimPos + 1);
          }
        };
        expandCartesian(0);
      }
    }
  }

  solutions.sort((a, b) => b.score - a.score);
  for (let i = 0; i < solutions.length; i++) {
    solutions[i].id = `sol-${i + 1}`;
  }
  return solutions;
}

/**
 * 智能无冲突排课求解器：
 * 固定保留已锁定教学班，对候选课程组按等效时段桶聚合后执行 MRV + 分支限界 DFS 搜索，
 * 返回按作息偏好评分降序排列的前 K 套无冲突排课方案或不可解根因诊断。
 */
export function solveSchedules(
  lockedClasses: CourseClass[],
  targetGroups: CourseGroup[],
  prefs: SchedulerPreferences,
): SchedulerResult {
  const maxResults = Math.max(1, Math.min(MAX_RESULTS_CAP, prefs.maxResults || DEFAULT_MAX_RESULTS));

  const lockedConflict = findLockedClassesConflict(lockedClasses);
  if (lockedConflict) return lockedConflict;

  const lockedKeys = new Set(lockedClasses.map((course) => course.courseKey));
  const filteredGroups = targetGroups.filter(
    (group) => !lockedKeys.has(group.courseKey) && group.classes.length > 0,
  );

  const grid = new Int32Array(TOTAL_WEEK_SLOTS);
  const allNodes: SearchNodeMeta[] = [];
  const distinctCampuses = new Set<string>();
  const preparedLocked: PreparedLockedClass[] = [];

  for (const lockedCourse of lockedClasses) {
    const prepared = prepareClass(lockedCourse, prefs);
    const nodeIdx = allNodes.length;
    allNodes.push({ nodeIdx, groupIdx: -1, raw: lockedCourse });
    if (prepared.campusKey) distinctCampuses.add(prepared.campusKey);
    preparedLocked.push({ ...prepared, nodeIdx });
    applyPlaceSlots(grid, prepared.slots);
  }

  const preparedGroups = buildPreparedCourseGroups(
    grid,
    filteredGroups,
    prefs,
    allNodes,
    distinctCampuses,
  );

  const blockedGroup = preparedGroups.find((pg) => pg.buckets.length === 0);
  if (blockedGroup) {
    const conflictedWith = lockedClasses
      .filter((locked) =>
        blockedGroup.group.classes.every((candidate) => hasTimeConflict(candidate, locked)),
      )
      .map((locked) => locked.courseName);

    return {
      solutions: [],
      totalExplored: 0,
      truncated: false,
      unsolvableReason:
        conflictedWith.length > 0
          ? `「${blockedGroup.group.courseName}」的全部教学班均与已锁定课程（${conflictedWith.join('、')}）冲突。`
          : `「${blockedGroup.group.courseName}」的全部教学班均与当前已锁定课程时间冲突。`,
      conflictPairs: conflictedWith.map((name) => ({
        courseA: blockedGroup.group.courseName,
        courseB: name,
      })),
    };
  }

  const totalNodes = allNodes.length;
  const hasMultiCampus = distinctCampuses.size > 1;
  const crossMatrix = buildCrossCampusPenaltyMatrix(allNodes, hasMultiCampus);
  const baseline = computeBaselineMetrics(preparedLocked, crossMatrix, totalNodes);

  // MRV 排序：等效桶最少的课程优先展开以尽早剪枝
  preparedGroups.sort((a, b) => a.buckets.length - b.buckets.length);

  const crossWeight = prefs.minimizeCrossCampus && hasMultiCampus ? PENALTY_WEIGHTS.CROSS_CAMPUS : 0;
  const compactWeight = prefs.preferCompactDays ? PENALTY_WEIGHTS.ACTIVE_DAY : 0;

  for (const pg of preparedGroups) {
    pg.buckets.sort((a, b) => {
      let penaltyA = a.staticPenalty + POPCOUNT_7[baseline.dayMask | a.dayMask] * compactWeight;
      let penaltyB = b.staticPenalty + POPCOUNT_7[baseline.dayMask | b.dayMask] * compactWeight;
      if (crossWeight > 0 && crossMatrix) {
        for (const locked of preparedLocked) {
          penaltyA += crossMatrix[a.nodeIdx * totalNodes + locked.nodeIdx] * crossWeight;
          penaltyB += crossMatrix[b.nodeIdx * totalNodes + locked.nodeIdx] * crossWeight;
        }
      }
      return penaltyA - penaltyB;
    });
  }

  const { topBucketSolutions, totalConcreteExplored, isTruncated } = searchTopBucketSolutions({
    grid,
    preparedGroups,
    preparedLocked,
    baseline,
    crossMatrix,
    totalNodes,
    crossWeight,
    compactWeight,
    maxResults,
  });

  if (topBucketSolutions.length === 0) {
    const { reason, conflictPairs } = diagnoseUnsolvableConflicts(preparedGroups);
    return {
      solutions: [],
      totalExplored: totalConcreteExplored,
      truncated: isTruncated,
      unsolvableReason: reason,
      conflictPairs,
    };
  }

  const solutions = expandBucketSolutions(
    topBucketSolutions,
    preparedLocked.map((locked) => locked.raw),
    maxResults,
  );
  return { solutions, totalExplored: totalConcreteExplored, truncated: isTruncated };
}
