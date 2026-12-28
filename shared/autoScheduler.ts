import type {
  CourseClass,
  CourseGroup,
  SchedulerPreferences,
  SchedulerResult,
  SchedulerSolution,
} from './types.js';
import { countCrossCampusTransitions, hasTimeConflict } from './conflictEngine.js';
import { weeksToMask } from './scheduleParser.js';

const DEFAULT_MAX_STATES = 60000;
const MAX_VISITED_NODES = 250000; // 防止极端无解高分支组合阻塞主线程
const MAX_EXPLORED_COUNTER = 1_000_000_000;

// 7 位星期掩码 popcount 查表数组 (0..127)，零分配 O(1) 统计每周上课天数
const POPCOUNT_7 = new Uint8Array(128);
for (let m = 1; m < 128; m++) {
  POPCOUNT_7[m] = POPCOUNT_7[m >> 1] + (m & 1);
}

interface FastSlot {
  cellIdx: number; // dayIdx * 11 + period (0..76)
  weekMask: number;
}

interface PreparedClass {
  raw: CourseClass;
  slots: FastSlot[];
  earlyMorningCount: number;
  eveningCount: number;
  isFull: number; // 0 | 1
  dayMask: number; // 7-bit mask (bit d = dayOfWeek d+1)
  staticPenalty: number;
  campusKey: string;
  slotSig: string;
}

/**
 * 等效时段桶：同课程组内占据完全相同时间网格、相同校区且静态扣分指标一致的平行教学班
 * 聚合成单一搜索节点，彻底消除多教师同槽平行班造成的指数级重复子树与误截断假“无解”。
 */
interface SlotBucket {
  nodeIdx: number;
  groupIdx: number;
  rep: PreparedClass;
  members: PreparedClass[];
  slots: FastSlot[];
  earlyMorningCount: number;
  eveningCount: number;
  isFull: number;
  dayMask: number;
  staticPenalty: number;
}

function buildCanonicalSlots(c: CourseClass): {
  slots: FastSlot[];
  earlyMorningCount: number;
  eveningCount: number;
  dayMask: number;
  slotSig: string;
} {
  const cellMasks = new Map<number, number>();
  let earlyMorningCount = 0;
  let eveningCount = 0;
  let dayMask = 0;

  for (const s of c.sessions) {
    if (s.dayOfWeek >= 1 && s.dayOfWeek <= 7) {
      dayMask |= 1 << (s.dayOfWeek - 1);
    }
    if (s.startPeriod <= 2) earlyMorningCount++;
    if (s.endPeriod >= 9) eveningCount++;

    const weekMask = weeksToMask(s.weeks);
    if (weekMask === 0 || s.dayOfWeek < 1 || s.dayOfWeek > 7) continue;
    const dayOffset = (s.dayOfWeek - 1) * 11;
    for (let p = s.startPeriod; p <= s.endPeriod; p++) {
      if (p < 1 || p > 11) continue;
      const cellIdx = dayOffset + (p - 1);
      cellMasks.set(cellIdx, (cellMasks.get(cellIdx) ?? 0) | weekMask);
    }
  }

  const sortedEntries = Array.from(cellMasks.entries()).sort((a, b) => a[0] - b[0]);
  const slots: FastSlot[] = sortedEntries.map(([cellIdx, weekMask]) => ({ cellIdx, weekMask }));
  const slotSig = sortedEntries.map(([cellIdx, weekMask]) => `${cellIdx}:${weekMask}`).join(',');
  return { slots, earlyMorningCount, eveningCount, dayMask, slotSig };
}

function prepareClass(c: CourseClass, prefs: SchedulerPreferences): PreparedClass {
  const { slots, earlyMorningCount, eveningCount, dayMask, slotSig } = buildCanonicalSlots(c);

  const isFull =
    typeof c.capacity === 'number' &&
    c.capacity > 0 &&
    typeof c.selectedCount === 'number' &&
    c.selectedCount >= c.capacity
      ? 1
      : 0;

  const nonPreferredCampus =
    prefs.preferredCampus && c.campus && c.campus !== prefs.preferredCampus ? 1 : 0;

  let staticPenalty = 0;
  if (prefs.avoidEarlyMorning) staticPenalty += earlyMorningCount * 10;
  if (prefs.avoidEvening) staticPenalty += eveningCount * 8;
  if (prefs.avoidFullClasses) staticPenalty += isFull * 12;
  if (prefs.preferredCampus) staticPenalty += nonPreferredCampus * 6;

  const campusKey = (c.campusName || c.campus || '').trim();

  return {
    raw: c,
    slots,
    earlyMorningCount,
    eveningCount,
    isFull,
    dayMask,
    staticPenalty,
    campusKey,
    slotSig,
  };
}

function canPlace(grid: Int32Array, slots: readonly FastSlot[]): boolean {
  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    if ((grid[sl.cellIdx] & sl.weekMask) !== 0) return false;
  }
  return true;
}

function applyPlace(grid: Int32Array, slots: readonly FastSlot[]): void {
  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    grid[sl.cellIdx] |= sl.weekMask;
  }
}

function undoPlace(grid: Int32Array, slots: readonly FastSlot[]): void {
  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    grid[sl.cellIdx] &= ~sl.weekMask;
  }
}

/**
 * 智能无冲突排课求解器：
 * - 保留所有已锁定教学班
 * - 对每个待排课程组按「等效时段 + 校区 + 静态评分指标」聚合为等效桶（SlotBucket），
 *   主 DFS 仅在等效桶间做 MRV + 分支限界（Branch-and-Bound）搜索，缩小搜索空间 10x~1000x；
 * - 单校区场景自动跳过 O(M^2) 跨校区惩罚矩阵构建，多校区场景跳过同组内不可能共存的对；
 * - 命中 Top-K 后再按需从等效桶展开多样化平行教学班，兼顾高层课程多样性与响应速度。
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

  // 初始化时间网格 (7天 x 11节) 与锁定节点 + 等效时段桶索引池
  const grid = new Int32Array(7 * 11);
  const allNodes: Array<{ nodeIdx: number; groupIdx: number; raw: CourseClass }> = [];
  const distinctCampuses = new Set<string>();

  const preparedLocked: Array<PreparedClass & { nodeIdx: number }> = [];
  for (const lc of lockedClasses) {
    const pc = prepareClass(lc, prefs);
    const nodeIdx = allNodes.length;
    allNodes.push({ nodeIdx, groupIdx: -1, raw: lc });
    if (pc.campusKey) distinctCampuses.add(pc.campusKey);
    preparedLocked.push({ ...pc, nodeIdx });
    applyPlace(grid, pc.slots);
  }

  // 组内按 teachingClassId 去重，过滤与锁定课直接冲突的教学班，再聚合为等效时段桶
  const preparedGroups = filteredGroups.map((g, groupIdx) => {
    const seenIds = new Set<string>();
    const bucketMap = new Map<string, SlotBucket>();
    const buckets: SlotBucket[] = [];

    for (const cls of g.classes) {
      if (seenIds.has(cls.teachingClassId)) continue;
      seenIds.add(cls.teachingClassId);
      const pc = prepareClass(cls, prefs);
      if (!canPlace(grid, pc.slots)) continue;
      if (pc.campusKey) distinctCampuses.add(pc.campusKey);

      const bucketKey = `${pc.campusKey}|${pc.staticPenalty}|${pc.earlyMorningCount}|${pc.eveningCount}|${pc.isFull}|${pc.slotSig}`;
      const existingBucket = bucketMap.get(bucketKey);
      if (existingBucket) {
        existingBucket.members.push(pc);
      } else {
        const nodeIdx = allNodes.length;
        allNodes.push({ nodeIdx, groupIdx, raw: cls });
        const bucket: SlotBucket = {
          nodeIdx,
          groupIdx,
          rep: pc,
          members: [pc],
          slots: pc.slots,
          earlyMorningCount: pc.earlyMorningCount,
          eveningCount: pc.eveningCount,
          isFull: pc.isFull,
          dayMask: pc.dayMask,
          staticPenalty: pc.staticPenalty,
        };
        bucketMap.set(bucketKey, bucket);
        buckets.push(bucket);
      }
    }

    return { group: g, buckets };
  });

  // 检查是否有课程所有教学班都与已锁定课程冲突
  const blockedByLocked = preparedGroups.find((pg) => pg.buckets.length === 0);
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

  // 仅当存在 >= 2 个不同校区时才构建跨校区紧邻次数矩阵，并跳过同课程组内部不可能共存的对
  const totalNodes = allNodes.length;
  const hasMultiCampus = distinctCampuses.size > 1;
  const crossMatrix = hasMultiCampus ? new Uint8Array(totalNodes * totalNodes) : null;
  if (crossMatrix) {
    for (let i = 0; i < totalNodes; i++) {
      const ni = allNodes[i];
      const rowOffset = i * totalNodes;
      for (let j = i + 1; j < totalNodes; j++) {
        const nj = allNodes[j];
        if (ni.groupIdx >= 0 && ni.groupIdx === nj.groupIdx) continue;
        const cnt = countCrossCampusTransitions(ni.raw, nj.raw);
        if (cnt > 0) {
          const clamped = cnt > 255 ? 255 : cnt;
          crossMatrix[rowOffset + j] = clamped;
          crossMatrix[j * totalNodes + i] = clamped;
        }
      }
    }
  }

  // 计算已锁定集合的基准指标
  let baseStaticPenalty = 0;
  let baseEarly = 0;
  let baseEvening = 0;
  let baseFull = 0;
  let baseDayMask = 0;
  let baseCrossCount = 0;

  for (let i = 0; i < preparedLocked.length; i++) {
    const lc = preparedLocked[i];
    baseStaticPenalty += lc.staticPenalty;
    baseEarly += lc.earlyMorningCount;
    baseEvening += lc.eveningCount;
    baseFull += lc.isFull;
    baseDayMask |= lc.dayMask;
    if (crossMatrix) {
      for (let j = i + 1; j < preparedLocked.length; j++) {
        baseCrossCount += crossMatrix[lc.nodeIdx * totalNodes + preparedLocked[j].nodeIdx];
      }
    }
  }

  // MRV 排序：等效时段桶最少的课程优先排，最大程度提前剪枝
  preparedGroups.sort((a, b) => a.buckets.length - b.buckets.length);

  // 同组内按「静态惩罚 + 相对锁定课跨校区惩罚 + 新增天数惩罚」升序排列，令高质量解尽早收紧分支限界
  const crossWeight = prefs.minimizeCrossCampus && hasMultiCampus ? 18 : 0;
  const compactWeight = prefs.preferCompactDays ? 5 : 0;

  for (const pg of preparedGroups) {
    pg.buckets.sort((a, b) => {
      let penA = a.staticPenalty + POPCOUNT_7[baseDayMask | a.dayMask] * compactWeight;
      let penB = b.staticPenalty + POPCOUNT_7[baseDayMask | b.dayMask] * compactWeight;
      if (crossWeight > 0 && crossMatrix) {
        for (let i = 0; i < preparedLocked.length; i++) {
          const lIdx = preparedLocked[i].nodeIdx;
          penA += crossMatrix[a.nodeIdx * totalNodes + lIdx] * crossWeight;
          penB += crossMatrix[b.nodeIdx * totalNodes + lIdx] * crossWeight;
        }
      }
      return penA - penB;
    });
  }

  interface RankedBucketSolution {
    buckets: SlotBucket[];
    score: number;
    prefixSig: string;
    metrics: SchedulerSolution['metrics'];
  }

  const topBucketSolutions: RankedBucketSolution[] = [];
  const chosenBuckets: SlotBucket[] = [];
  const chosenNodeIndices: number[] = preparedLocked.map((lc) => lc.nodeIdx);
  const prefixCountAtMin = new Map<string, number>();
  const hasMultipleDepths = preparedGroups.length >= 2;
  let exploredBuckets = 0;
  let totalConcreteExplored = 0;
  let visitedNodes = 0;
  let truncated = false;
  let minTopScore = -Infinity;
  let canDiversifyTies = false;

  function recomputeTieDiversityState(): void {
    prefixCountAtMin.clear();
    canDiversifyTies = false;
    if (!hasMultipleDepths || topBucketSolutions.length < maxResults) return;
    minTopScore = topBucketSolutions[maxResults - 1].score;
    for (let i = 0; i < topBucketSolutions.length; i++) {
      const s = topBucketSolutions[i];
      if (s.score === minTopScore) {
        const nextCnt = (prefixCountAtMin.get(s.prefixSig) ?? 0) + 1;
        prefixCountAtMin.set(s.prefixSig, nextCnt);
        if (nextCnt > 1) canDiversifyTies = true;
      }
    }
  }

  function buildCurrentPrefixSig(): string {
    if (!hasMultipleDepths) return '';
    // 剥离最深层（桶数最多），以高层课程（主修/核心课）组合作为多样性指纹
    let sig = '';
    const endIdx = chosenBuckets.length - 1;
    for (let i = 0; i < endIdx; i++) {
      if (i > 0) sig += '|';
      sig += String(chosenBuckets[i].nodeIdx);
    }
    return sig;
  }

  function insertTopBucketSolution(sol: RankedBucketSolution): void {
    if (topBucketSolutions.length >= maxResults && sol.score === minTopScore) {
      if (!canDiversifyTies || (prefixCountAtMin.get(sol.prefixSig) ?? 0) > 0) {
        return;
      }
      let victimIdx = -1;
      for (let i = topBucketSolutions.length - 1; i >= 0; i--) {
        const cand = topBucketSolutions[i];
        if (cand.score === minTopScore && (prefixCountAtMin.get(cand.prefixSig) ?? 0) > 1) {
          victimIdx = i;
          break;
        }
      }
      if (victimIdx < 0) return;
      topBucketSolutions[victimIdx] = sol;
      recomputeTieDiversityState();
      return;
    }

    let pos = topBucketSolutions.length;
    while (pos > 0 && topBucketSolutions[pos - 1].score < sol.score) {
      pos--;
    }
    if (pos >= maxResults) return;
    topBucketSolutions.splice(pos, 0, sol);
    if (topBucketSolutions.length > maxResults) {
      topBucketSolutions.pop();
    }
    if (topBucketSolutions.length === maxResults) {
      minTopScore = topBucketSolutions[maxResults - 1].score;
      recomputeTieDiversityState();
    }
  }

  function dfs(
    depth: number,
    curStaticPenalty: number,
    curCrossCount: number,
    curDayMask: number,
    curEarly: number,
    curEvening: number,
    curFull: number,
  ): void {
    visitedNodes++;
    if (exploredBuckets >= DEFAULT_MAX_STATES || visitedNodes >= MAX_VISITED_NODES) {
      truncated = true;
      return;
    }

    if (depth === preparedGroups.length) {
      exploredBuckets++;
      let leafCombos = 1;
      for (let i = 0; i < chosenBuckets.length; i++) {
        leafCombos *= chosenBuckets[i].members.length;
        if (leafCombos > MAX_EXPLORED_COUNTER) {
          leafCombos = MAX_EXPLORED_COUNTER;
          break;
        }
      }
      totalConcreteExplored = Math.min(MAX_EXPLORED_COUNTER, totalConcreteExplored + leafCombos);

      const totalPenalty =
        curStaticPenalty +
        curCrossCount * crossWeight +
        POPCOUNT_7[curDayMask] * compactWeight;
      const score = Math.round((100 - totalPenalty) * 10) / 10;

      if (topBucketSolutions.length >= maxResults) {
        if (score < minTopScore) return;
        if (score === minTopScore && !canDiversifyTies) return;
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
        truncated = true;
        return;
      }
      const cand = buckets[i];
      if (!canPlace(grid, cand.slots)) continue;

      let addedCross = 0;
      if (crossMatrix) {
        const candRow = cand.nodeIdx * totalNodes;
        for (let k = 0; k < chosenNodeIndices.length; k++) {
          addedCross += crossMatrix[candRow + chosenNodeIndices[k]];
        }
      }

      const nextStaticPenalty = curStaticPenalty + cand.staticPenalty;
      const nextCrossCount = curCrossCount + addedCross;
      const nextDayMask = curDayMask | cand.dayMask;

      // 分支限界（Branch-and-Bound）：全部扣分项单调非降，当前部分得分即子树严格上界；
      // 若同分仍可提升高层课程组合多样性则允许探索新前缀，一旦多样性饱和立即按 <= 剪枝。
      if (topBucketSolutions.length >= maxResults) {
        const upperBoundPenalty =
          nextStaticPenalty +
          nextCrossCount * crossWeight +
          POPCOUNT_7[nextDayMask] * compactWeight;
        const upperBoundScore = Math.round((100 - upperBoundPenalty) * 10) / 10;
        if (upperBoundScore < minTopScore) {
          continue;
        }
        if (upperBoundScore === minTopScore) {
          if (!canDiversifyTies) continue;
          if (isLeafDepth && leafTieAddedForPrefix >= 1) continue;
        }
      }

      const beforeTopLen = topBucketSolutions.length;
      applyPlace(grid, cand.slots);
      chosenBuckets.push(cand);
      chosenNodeIndices.push(cand.nodeIdx);
      dfs(
        depth + 1,
        nextStaticPenalty,
        nextCrossCount,
        nextDayMask,
        curEarly + cand.earlyMorningCount,
        curEvening + cand.eveningCount,
        curFull + cand.isFull,
      );
      chosenNodeIndices.pop();
      chosenBuckets.pop();
      undoPlace(grid, cand.slots);

      if (
        isLeafDepth &&
        topBucketSolutions.length >= maxResults &&
        beforeTopLen >= maxResults
      ) {
        leafTieAddedForPrefix++;
      }
    }
  }

  dfs(0, baseStaticPenalty, baseCrossCount, baseDayMask, baseEarly, baseEvening, baseFull);

  if (topBucketSolutions.length === 0) {
    // 诊断成对完全冲突的课程（仅在等效桶间检测，极大减少冗余检查）
    const conflictPairs: Array<{ courseA: string; courseB: string }> = [];
    for (let i = 0; i < preparedGroups.length; i++) {
      for (let j = i + 1; j < preparedGroups.length; j++) {
        const gA = preparedGroups[i];
        const gB = preparedGroups[j];
        let anyPairOk = false;
        for (const ba of gA.buckets) {
          for (const bb of gB.buckets) {
            if (!hasTimeConflict(ba.rep.raw, bb.rep.raw)) {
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
      totalExplored: totalConcreteExplored,
      truncated,
      unsolvableReason: reason,
      conflictPairs,
    };
  }

  // Phase 2：先为每个最优不同等效桶组合输出 1 套代表解（优先保时段与高层课程多样性），
  // 若不足 maxResults，再按高分优先从多成员等效桶按需展开不同教师/平行班备选方案。
  const lockedRaw = preparedLocked.map((lc) => lc.raw);
  const solutions: SchedulerSolution[] = [];
  const emittedSigs = new Set<string>();

  const tryEmit = (
    classes: CourseClass[],
    score: number,
    metrics: SchedulerSolution['metrics'],
  ): boolean => {
    if (solutions.length >= maxResults) return false;
    const sig = classes
      .map((c) => c.teachingClassId)
      .sort()
      .join('|');
    if (emittedSigs.has(sig)) return false;
    emittedSigs.add(sig);
    solutions.push({
      id: `sol-${solutions.length + 1}`,
      classes,
      score,
      metrics,
    });
    return true;
  };

  for (const bs of topBucketSolutions) {
    if (solutions.length >= maxResults) break;
    tryEmit([...lockedRaw, ...bs.buckets.map((b) => b.rep.raw)], bs.score, bs.metrics);
  }

  if (solutions.length < maxResults) {
    for (const bs of topBucketSolutions) {
      if (solutions.length >= maxResults) break;
      const multiDims = bs.buckets
        .map((b, dim) => ({ dim, len: b.members.length }))
        .filter((x) => x.len > 1);
      if (multiDims.length === 0) continue;

      // 优先逐维轮换同一等效桶内的不同平行教学班
      for (const { dim, len } of multiDims) {
        for (let m = 1; m < len && solutions.length < maxResults; m++) {
          const picked = bs.buckets.map((b, idx) =>
            idx === dim ? b.members[m].raw : b.rep.raw,
          );
          tryEmit([...lockedRaw, ...picked], bs.score, bs.metrics);
        }
        if (solutions.length >= maxResults) break;
      }

      // 若单维轮换仍不足 maxResults，做有限笛卡尔展开（最多补齐剩余槽位）
      if (solutions.length < maxResults && multiDims.length >= 2) {
        const indices = new Array<number>(bs.buckets.length).fill(0);
        const expandCartesian = (dimPos: number): void => {
          if (solutions.length >= maxResults) return;
          if (dimPos === multiDims.length) {
            const picked = bs.buckets.map((b, idx) => b.members[indices[idx]].raw);
            tryEmit([...lockedRaw, ...picked], bs.score, bs.metrics);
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

  // 保证最终输出严格按评分降序排列并重新编号
  solutions.sort((a, b) => b.score - a.score);
  for (let i = 0; i < solutions.length; i++) {
    solutions[i].id = `sol-${i + 1}`;
  }

  return {
    solutions,
    totalExplored: totalConcreteExplored,
    truncated,
  };
}
