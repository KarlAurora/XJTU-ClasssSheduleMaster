import { useMemo } from 'react';
import { TOTAL_WEEK_SLOTS } from '@shared/constants';
import {
  COURSE_NATURE_META,
  type CourseClass,
  type CourseGroup,
  type CourseNature,
  type CoursePoolType,
  type PlanScopeType,
} from '@shared/types';
import {
  collectInPlanPeCourseKeys,
  extractPeTier,
  formatPeGroupName,
  matchesCoursePoolFilter,
  resolveCourseNature,
  type CoursePoolFilter,
} from '@shared/courseClassification';
import { isCrossYearOrTermPlanScope, PLAN_SCOPE_META } from '@shared/programPlan';
import { buildCourseGridSlots, type FastCourseSlot } from '@shared/scheduleParser';

export interface SlotFilter {
  dayOfWeek: number;
  period: number;
}

export type PoolFilter = CoursePoolFilter;
export type NatureFilter = 'ALL' | CourseNature;
export type PlanScopeFilter = 'ALL' | 'cross_year' | PlanScopeType;

export interface IndexedCourseEntry {
  course: CourseClass;
  nature: CourseNature;
  searchText: string;
  slots: FastCourseSlot[];
}

export interface SelectedOccupancy {
  totalGrid: Int32Array;
  gridExcludingKey: Map<string, Int32Array>;
  selectedByCourseKey: Map<string, string>;
  selectedCampusSet: Set<string>;
}

const GROUP_POOL_PRIORITY: Record<CoursePoolType, number> = {
  TJKC: 0,
  TYKC: 1,
  FANKC: 2,
  XGXK: 3,
  FAWKC: 4,
  MANUAL: 5,
};

const SORT_POOL_ORDER: Record<CoursePoolType, number> = {
  TJKC: 0,
  FANKC: 1,
  FAWKC: 2,
  XGXK: 3,
  TYKC: 4,
  MANUAL: 5,
};

const SORT_NATURE_ORDER: Record<CourseNature, number> = {
  major_required: 0,
  public_required: 1,
  major_elective: 2,
  general_core: 3,
  general_elective: 4,
  cross_elective: 5,
  unknown: 6,
};

const UNKNOWN_PE_TIER = 99;

// WeakMap 单课索引缓存：单课容量刷新或性质修改时仅重算变更的 1 个对象，其余未变对象 O(1) 零分配命中
const indexedCourseCache = new WeakMap<CourseClass, IndexedCourseEntry>();

/**
 * 获取或构建单门教学班的检索文本、解析性质与位掩码时段索引。
 */
export function getOrIndexCourse(course: CourseClass): IndexedCourseEntry {
  const cached = indexedCourseCache.get(course);
  if (cached) return cached;

  const nature = resolveCourseNature(course);
  const peGroupLabel =
    course.classType === 'TYKC'
      ? formatPeGroupName(course.courseNumber, course.courseName, course.sportName)
      : '';
  const scopeLabel = course.planScope ? PLAN_SCOPE_META[course.planScope].label : '';
  const searchText = [
    course.courseName,
    peGroupLabel,
    course.sportName || '',
    course.courseNumber,
    course.teacherName,
    course.teachingClassId,
    course.departmentName || '',
    course.teachingPlace,
    course.courseTypeName,
    COURSE_NATURE_META[nature].label,
    course.classGroup || '',
    course.planTermLabel || '',
    course.planGroupName || '',
    scopeLabel,
    course.campusName,
  ]
    .join(' ')
    .toLowerCase();

  const entry: IndexedCourseEntry = {
    course,
    nature,
    searchText,
    slots: buildCourseGridSlots(course),
  };
  indexedCourseCache.set(course, entry);
  return entry;
}

function matchesSlotFilter(course: CourseClass, slotFilter: SlotFilter | null): boolean {
  if (!slotFilter) return true;
  return course.sessions.some(
    (session) =>
      session.dayOfWeek === slotFilter.dayOfWeek &&
      session.startPeriod <= slotFilter.period &&
      session.endPeriod >= slotFilter.period,
  );
}

export function hasBitmaskOverlap(slots: readonly FastCourseSlot[], grid: Int32Array): boolean {
  for (let i = 0; i < slots.length; i++) {
    if ((grid[slots[i].cellIdx] & slots[i].weekMask) !== 0) return true;
  }
  return false;
}

interface ExplorerFilterContext {
  poolFilter: PoolFilter;
  poolFilterOpts: { inPlanPeKeys: Set<string> };
  natureFilter: NatureFilter;
  planScopeFilter: PlanScopeFilter;
  sportFilter: string;
  campusFilter: string;
  slotFilter: SlotFilter | null;
  normalizedKeyword: string;
  isConflictFreeOnly: boolean;
  selectedIdSet: ReadonlySet<string>;
  selectedOccupancy: SelectedOccupancy;
}

function matchesExplorerFilters(item: IndexedCourseEntry, ctx: ExplorerFilterContext): boolean {
  const { course } = item;
  if (!matchesCoursePoolFilter(course, ctx.poolFilter, ctx.poolFilterOpts)) return false;
  if (ctx.natureFilter !== 'ALL' && item.nature !== ctx.natureFilter) return false;
  if (
    ctx.poolFilter === 'TYKC' &&
    ctx.sportFilter !== 'ALL' &&
    (course.sportName || '') !== ctx.sportFilter
  ) {
    return false;
  }

  if (ctx.poolFilter === 'FANKC' && ctx.planScopeFilter !== 'ALL') {
    const effectiveScope: PlanScopeType = course.planScope ?? 'current_term';
    if (ctx.planScopeFilter === 'cross_year') {
      if (!isCrossYearOrTermPlanScope(effectiveScope)) return false;
    } else if (effectiveScope !== ctx.planScopeFilter) {
      return false;
    }
  }

  if (ctx.campusFilter !== 'ALL' && course.campus !== ctx.campusFilter) return false;
  if (!matchesSlotFilter(course, ctx.slotFilter)) return false;
  if (ctx.normalizedKeyword && !item.searchText.includes(ctx.normalizedKeyword)) return false;

  if (ctx.isConflictFreeOnly && !ctx.selectedIdSet.has(course.teachingClassId)) {
    const checkGrid =
      ctx.selectedOccupancy.gridExcludingKey.get(course.courseKey) ??
      ctx.selectedOccupancy.totalGrid;
    if (hasBitmaskOverlap(item.slots, checkGrid)) return false;
  }

  return true;
}

interface UseCourseExplorerGroupsParams {
  allCourses: CourseClass[];
  selectedClasses: CourseClass[];
  poolFilterChoice: PoolFilter | null;
  natureFilter: NatureFilter;
  planScopeFilter: PlanScopeFilter;
  sportFilter: string;
  campusFilter: string;
  slotFilter: SlotFilter | null;
  deferredKeyword: string;
  isConflictFreeOnly: boolean;
}

/**
 * 构建选课目录的索引缓存、已选位掩码网格、各维度统计计数与排序后的课程组列表。
 */
export function useCourseExplorerGroups({
  allCourses,
  selectedClasses,
  poolFilterChoice,
  natureFilter,
  planScopeFilter,
  sportFilter,
  campusFilter,
  slotFilter,
  deferredKeyword,
  isConflictFreeOnly,
}: UseCourseExplorerGroupsParams) {
  const indexedCourses = useMemo(() => allCourses.map(getOrIndexCourse), [allCourses]);

  const selectedIdSet = useMemo(
    () => new Set(selectedClasses.map((course) => course.teachingClassId)),
    [selectedClasses],
  );

  const selectedOccupancy = useMemo<SelectedOccupancy>(() => {
    const totalGrid = new Int32Array(TOTAL_WEEK_SLOTS);
    const selectedKeys = new Set<string>();
    const selectedByCourseKey = new Map<string, string>();
    const selectedCampusSet = new Set<string>();

    const perClassSlots = selectedClasses.map((cls) => {
      selectedKeys.add(cls.courseKey);
      selectedByCourseKey.set(cls.courseKey, cls.teachingClassId);
      const campusKey = (cls.campusName || cls.campus || '').trim();
      if (campusKey) selectedCampusSet.add(campusKey);
      const slots = getOrIndexCourse(cls).slots;
      for (let i = 0; i < slots.length; i++) {
        totalGrid[slots[i].cellIdx] |= slots[i].weekMask;
      }
      return { courseKey: cls.courseKey, slots };
    });

    const gridExcludingKey = new Map<string, Int32Array>();
    for (const excludedKey of selectedKeys) {
      const subGrid = new Int32Array(TOTAL_WEEK_SLOTS);
      for (let i = 0; i < perClassSlots.length; i++) {
        const item = perClassSlots[i];
        if (item.courseKey === excludedKey) continue;
        for (let j = 0; j < item.slots.length; j++) {
          subGrid[item.slots[j].cellIdx] |= item.slots[j].weekMask;
        }
      }
      gridExcludingKey.set(excludedKey, subGrid);
    }

    return { totalGrid, gridExcludingKey, selectedByCourseKey, selectedCampusSet };
  }, [selectedClasses]);

  const inPlanPeKeys = useMemo(() => collectInPlanPeCourseKeys(allCourses), [allCourses]);
  const poolFilterOpts = useMemo(() => ({ inPlanPeKeys }), [inPlanPeKeys]);

  const poolCounts = useMemo(() => {
    const counts: Record<PoolFilter, number> = {
      ALL: allCourses.length,
      IN_PLAN: 0,
      PRESELECTED: 0,
      TJKC: 0,
      FANKC: 0,
      FAWKC: 0,
      XGXK: 0,
      TYKC: 0,
      MANUAL: 0,
    };
    for (const course of allCourses) {
      counts[course.classType]++;
      if (matchesCoursePoolFilter(course, 'IN_PLAN', poolFilterOpts)) counts.IN_PLAN++;
      if (course.isPreselected) counts.PRESELECTED++;
    }
    return counts;
  }, [allCourses, poolFilterOpts]);

  const poolFilter: PoolFilter =
    poolFilterChoice ?? (poolCounts.IN_PLAN > 0 ? 'IN_PLAN' : 'ALL');

  const natureCounts = useMemo(() => {
    const counts: Record<NatureFilter, number> = {
      ALL: 0,
      major_required: 0,
      major_elective: 0,
      general_core: 0,
      general_elective: 0,
      public_required: 0,
      cross_elective: 0,
      unknown: 0,
    };
    for (const item of indexedCourses) {
      if (!matchesCoursePoolFilter(item.course, poolFilter, poolFilterOpts)) continue;
      counts.ALL++;
      counts[item.nature]++;
    }
    return counts;
  }, [indexedCourses, poolFilter, poolFilterOpts]);

  const otherPoolMatchCount = useMemo(() => {
    const keyword = deferredKeyword.trim().toLowerCase();
    if (!keyword || poolFilter === 'ALL') return 0;
    let count = 0;
    for (const item of indexedCourses) {
      const { course } = item;
      if (matchesCoursePoolFilter(course, poolFilter, poolFilterOpts)) continue;
      if (campusFilter !== 'ALL' && course.campus !== campusFilter) continue;
      if (!matchesSlotFilter(course, slotFilter)) continue;
      if (item.searchText.includes(keyword)) count++;
    }
    return count;
  }, [indexedCourses, deferredKeyword, poolFilter, poolFilterOpts, campusFilter, slotFilter]);

  const fankcScopeCounts = useMemo(() => {
    const counts: Record<PlanScopeFilter, number> = {
      ALL: 0,
      cross_year: 0,
      advance: 0,
      retake: 0,
      cross_term: 0,
      in_plan: 0,
      current_term: 0,
    };
    if (poolFilter !== 'FANKC') return counts;
    for (const item of indexedCourses) {
      const { course } = item;
      if (course.classType !== 'FANKC') continue;
      if (campusFilter !== 'ALL' && course.campus !== campusFilter) continue;
      counts.ALL++;
      const scope: PlanScopeType = course.planScope ?? 'current_term';
      counts[scope]++;
      if (isCrossYearOrTermPlanScope(scope)) counts.cross_year++;
    }
    return counts;
  }, [indexedCourses, poolFilter, campusFilter]);

  const sportCounts = useMemo(() => {
    if (poolFilter !== 'TYKC') return [] as Array<{ name: string; count: number }>;
    const countMap = new Map<string, number>();
    for (const item of indexedCourses) {
      const { course } = item;
      if (course.classType !== 'TYKC') continue;
      if (campusFilter !== 'ALL' && course.campus !== campusFilter) continue;
      const sport = course.sportName?.trim();
      if (sport) countMap.set(sport, (countMap.get(sport) ?? 0) + 1);
    }
    return Array.from(countMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  }, [indexedCourses, poolFilter, campusFilter]);

  const groups = useMemo(() => {
    const normalizedKeyword = deferredKeyword.trim().toLowerCase();
    const filterCtx: ExplorerFilterContext = {
      poolFilter,
      poolFilterOpts,
      natureFilter,
      planScopeFilter,
      sportFilter,
      campusFilter,
      slotFilter,
      normalizedKeyword,
      isConflictFreeOnly,
      selectedIdSet,
      selectedOccupancy,
    };

    const peCourseNoByTier = new Map<number, string>();
    for (const item of indexedCourses) {
      const { course } = item;
      if (course.classType !== 'TYKC' || !course.courseNumber) continue;
      const tier = extractPeTier(course.courseNumber, course.courseName);
      if (tier !== null && !peCourseNoByTier.has(tier)) {
        peCourseNoByTier.set(tier, course.courseNumber.trim().toUpperCase());
      }
    }

    const groupMap = new Map<string, CourseGroup>();
    for (const item of indexedCourses) {
      if (!matchesExplorerFilters(item, filterCtx)) continue;
      const { course } = item;

      let groupKey = course.courseKey;
      let resolvedCourseNo = course.courseNumber;
      if (course.classType === 'TYKC') {
        const tier = extractPeTier(course.courseNumber, course.courseName);
        const normalizedNo =
          course.courseNumber.trim().toUpperCase() ||
          (tier !== null ? peCourseNoByTier.get(tier) || '' : '');
        if (normalizedNo) {
          resolvedCourseNo = normalizedNo;
          groupKey = `${normalizedNo}::TYKC`;
        } else if (tier !== null) {
          groupKey = `体育${tier}::TYKC`;
        }
      }

      const existing = groupMap.get(groupKey);
      if (existing) {
        existing.classes.push(course);
        if (!existing.courseNumber && resolvedCourseNo) {
          existing.courseNumber = resolvedCourseNo;
        }
        if (GROUP_POOL_PRIORITY[course.classType] < GROUP_POOL_PRIORITY[existing.classType]) {
          existing.classType = course.classType;
          existing.courseTypeName = course.courseTypeName;
          if (item.nature !== 'unknown') existing.courseNature = item.nature;
        }
      } else {
        groupMap.set(groupKey, {
          courseKey: groupKey,
          courseNumber: resolvedCourseNo,
          courseName:
            course.classType === 'TYKC'
              ? formatPeGroupName(resolvedCourseNo, course.courseName, course.sportName) ||
                course.courseName
              : course.courseName,
          credit: course.credit,
          classType: course.classType,
          courseTypeName: course.courseTypeName,
          courseNature: item.nature,
          departmentName: course.departmentName || '',
          classes: [course],
        });
      }
    }

    for (const group of groupMap.values()) {
      if (group.classes.length <= 1) continue;
      group.classes.sort(
        (a, b) =>
          (group.classType === 'TYKC'
            ? (a.sportName || 'zzz').localeCompare(b.sportName || 'zzz', 'zh-CN')
            : 0) ||
          GROUP_POOL_PRIORITY[a.classType] - GROUP_POOL_PRIORITY[b.classType] ||
          (a.sectionNumber || a.teachingClassId).localeCompare(
            b.sectionNumber || b.teachingClassId,
          ),
      );
    }

    return Array.from(groupMap.values()).sort((a, b) => {
      if (SORT_POOL_ORDER[a.classType] !== SORT_POOL_ORDER[b.classType]) {
        return SORT_POOL_ORDER[a.classType] - SORT_POOL_ORDER[b.classType];
      }
      if (a.classType === 'TYKC' && b.classType === 'TYKC') {
        const tierA = extractPeTier(a.courseNumber, a.courseName) ?? UNKNOWN_PE_TIER;
        const tierB = extractPeTier(b.courseNumber, b.courseName) ?? UNKNOWN_PE_TIER;
        if (tierA !== tierB) return tierA - tierB;
        const codeCmp = (a.courseNumber || '').localeCompare(b.courseNumber || '');
        if (codeCmp !== 0) return codeCmp;
      }
      if (SORT_NATURE_ORDER[a.courseNature] !== SORT_NATURE_ORDER[b.courseNature]) {
        return SORT_NATURE_ORDER[a.courseNature] - SORT_NATURE_ORDER[b.courseNature];
      }
      return a.courseName.localeCompare(b.courseName, 'zh-CN');
    });
  }, [
    indexedCourses,
    poolFilter,
    poolFilterOpts,
    natureFilter,
    planScopeFilter,
    sportFilter,
    campusFilter,
    slotFilter,
    deferredKeyword,
    isConflictFreeOnly,
    selectedIdSet,
    selectedOccupancy,
  ]);

  return {
    poolFilter,
    poolCounts,
    natureCounts,
    otherPoolMatchCount,
    fankcScopeCounts,
    sportCounts,
    groups,
    selectedIdSet,
    selectedOccupancy,
  };
}
