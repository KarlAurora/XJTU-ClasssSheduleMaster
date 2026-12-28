import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Globe } from 'lucide-react';
import type { CampusInfo, CourseClass, MajorProgramPlan } from '@shared/types';
import type { CoursePoolFilter } from '@shared/courseClassification';
import { CourseGroupCard, GROUP_CLASS_WINDOW } from './explorer/CourseGroupCard';
import { ExplorerFilterBar } from './explorer/ExplorerFilterBar';
import { ExplorerPoolBanners } from './explorer/ExplorerPoolBanners';
import {
  useCourseExplorerGroups,
  type NatureFilter,
  type PlanScopeFilter,
  type PoolFilter,
  type SlotFilter,
} from './explorer/useCourseExplorerGroups';

export type { SlotFilter };

const WINDOW_STEP = 60;
const INTERSECTION_ROOT_MARGIN = '240px';
const AUTO_EXPAND_SINGLE_GROUP_MAX_CLASSES = 20;
const AUTO_EXPAND_SMALL_RESULT_MAX_GROUPS = 4;
const AUTO_EXPAND_SMALL_RESULT_MAX_CLASSES = 12;
const AUTO_EXPAND_FILTERED_MAX_GROUPS = 12;

interface CourseExplorerProps {
  allCourses: CourseClass[];
  catalogIdentity?: string;
  selectedClasses: CourseClass[];
  campuses: CampusInfo[];
  trainingPlanKeys: Set<string>;
  programPlan?: MajorProgramPlan;
  explorerJump?: { pool: CoursePoolFilter; crossYearOnly?: boolean; nonce: number } | null;
  isSyncingProgramPlan?: boolean;
  searchKeyword: string;
  onSearchChange: (keyword: string) => void;
  slotFilter: SlotFilter | null;
  onClearSlotFilter: () => void;
  isLiveConnected: boolean;
  onToggleCourseClass: (cls: CourseClass) => void;
  onToggleTrainingPlan: (cls: CourseClass) => void;
  onHoverClass: (cls: CourseClass | null) => void;
  onInspectClass: (cls: CourseClass) => void;
  onRefreshCapacity: (teachingClassId: string) => Promise<void>;
  onOpenSchoolCourseSearch: () => void;
  onSyncTrainingPlan?: () => Promise<void>;
}

export const CourseExplorer = memo(function CourseExplorer({
  allCourses,
  catalogIdentity = '',
  selectedClasses,
  campuses,
  trainingPlanKeys,
  programPlan,
  explorerJump,
  isSyncingProgramPlan = false,
  searchKeyword,
  onSearchChange,
  slotFilter,
  onClearSlotFilter,
  isLiveConnected,
  onToggleCourseClass,
  onToggleTrainingPlan,
  onHoverClass,
  onInspectClass,
  onRefreshCapacity,
  onOpenSchoolCourseSearch,
  onSyncTrainingPlan,
}: CourseExplorerProps) {
  const [poolFilterChoice, setPoolFilterChoice] = useState<PoolFilter | null>(null);
  const [natureFilter, setNatureFilter] = useState<NatureFilter>('ALL');
  const [planScopeFilter, setPlanScopeFilter] = useState<PlanScopeFilter>('ALL');
  const [sportFilter, setSportFilter] = useState<string>('ALL');
  const [campusFilter, setCampusFilter] = useState<string>('ALL');
  const [isConflictFreeOnly, setIsConflictFreeOnly] = useState(false);
  const [expandOverrides, setExpandOverrides] = useState<Record<string, boolean>>({});
  const [groupClassLimits, setGroupClassLimits] = useState<Record<string, number>>({});
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(WINDOW_STEP);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const deferredKeyword = useDeferredValue(searchKeyword);

  useEffect(() => {
    if (!explorerJump) return;
    setPoolFilterChoice(explorerJump.pool);
    setNatureFilter('ALL');
    setSportFilter('ALL');
    setPlanScopeFilter(explorerJump.crossYearOnly ? 'cross_year' : 'ALL');
  }, [explorerJump]);

  // 点击课表空白格「空位反查」时自动切至「全部」，以便查到通识/体育/跨选课
  const prevSlotRef = useRef<SlotFilter | null>(null);
  useEffect(() => {
    const prev = prevSlotRef.current;
    prevSlotRef.current = slotFilter;
    if (slotFilter && !prev && (poolFilterChoice === null || poolFilterChoice === 'IN_PLAN')) {
      setPoolFilterChoice('ALL');
      setNatureFilter('ALL');
      setPlanScopeFilter('ALL');
    }
  }, [slotFilter, poolFilterChoice]);

  const {
    poolFilter,
    poolCounts,
    natureCounts,
    otherPoolMatchCount,
    fankcScopeCounts,
    sportCounts,
    groups,
    selectedIdSet,
    selectedOccupancy,
  } = useCourseExplorerGroups({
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
  });

  useEffect(() => {
    setVisibleCount(WINDOW_STEP);
  }, [
    poolFilter,
    natureFilter,
    planScopeFilter,
    sportFilter,
    campusFilter,
    slotFilter,
    deferredKeyword,
    isConflictFreeOnly,
    catalogIdentity,
  ]);

  useEffect(() => {
    setExpandOverrides({});
    setGroupClassLimits({});
  }, [poolFilter, planScopeFilter, sportFilter, deferredKeyword, slotFilter]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || visibleCount >= groups.length || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(groups.length, prev + WINDOW_STEP));
        }
      },
      { rootMargin: INTERSECTION_ROOT_MARGIN },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, groups.length]);

  const visibleGroups = useMemo(() => groups.slice(0, visibleCount), [groups, visibleCount]);

  const handleSelectPool = (pool: PoolFilter) => {
    setPoolFilterChoice(pool);
    setNatureFilter('ALL');
    setSportFilter('ALL');
    setPlanScopeFilter('ALL');
  };

  const handleRefreshCap = async (e: React.MouseEvent, teachingClassId: string) => {
    e.stopPropagation();
    setRefreshingId(teachingClassId);
    try {
      await onRefreshCapacity(teachingClassId);
    } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <ExplorerFilterBar
        searchKeyword={searchKeyword}
        onSearchChange={onSearchChange}
        poolFilter={poolFilter}
        poolCounts={poolCounts}
        onSelectPool={handleSelectPool}
        planScopeFilter={planScopeFilter}
        fankcScopeCounts={fankcScopeCounts}
        onSelectPlanScope={setPlanScopeFilter}
        sportFilter={sportFilter}
        sportCounts={sportCounts}
        onSelectSport={setSportFilter}
        natureFilter={natureFilter}
        natureCounts={natureCounts}
        onSelectNature={setNatureFilter}
        campuses={campuses}
        campusFilter={campusFilter}
        onSelectCampus={setCampusFilter}
        isConflictFreeOnly={isConflictFreeOnly}
        onToggleConflictFree={() => setIsConflictFreeOnly((prev) => !prev)}
        slotFilter={slotFilter}
        onClearSlotFilter={onClearSlotFilter}
      />

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        <ExplorerPoolBanners
          poolFilter={poolFilter}
          poolCounts={poolCounts}
          otherPoolMatchCount={otherPoolMatchCount}
          deferredKeyword={deferredKeyword}
          programPlan={programPlan}
          isLiveConnected={isLiveConnected}
          isSyncingProgramPlan={isSyncingProgramPlan}
          onShowAllPools={() => {
            setPoolFilterChoice('ALL');
            setNatureFilter('ALL');
            setPlanScopeFilter('ALL');
          }}
          onOpenSchoolCourseSearch={onOpenSchoolCourseSearch}
          onSyncTrainingPlan={onSyncTrainingPlan}
        />

        {groups.length === 0 ? (
          <div className="py-12 text-center px-4 space-y-2">
            <p className="text-sm font-medium text-slate-500">没有符合筛选条件的课程</p>
            <p className="text-xs text-slate-400">
              试试切换校区/课程性质、关闭「仅无冲突」，或检索教务全校开课添加跨选候选
            </p>
            <button
              onClick={onOpenSchoolCourseSearch}
              className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>前往全校开课检索跨选课</span>
            </button>
          </div>
        ) : (
          <>
            {visibleGroups.map((group) => {
              const hasActiveQueryFilter = Boolean(
                deferredKeyword.trim() ||
                  slotFilter ||
                  (poolFilter === 'TYKC' && sportFilter !== 'ALL'),
              );
              const defaultExpanded =
                (groups.length === 1 &&
                  group.classes.length <= AUTO_EXPAND_SINGLE_GROUP_MAX_CLASSES) ||
                (poolFilter !== 'TYKC' &&
                  groups.length <= AUTO_EXPAND_SMALL_RESULT_MAX_GROUPS &&
                  group.classes.length <= AUTO_EXPAND_SMALL_RESULT_MAX_CLASSES) ||
                (hasActiveQueryFilter &&
                  groups.length <= AUTO_EXPAND_FILTERED_MAX_GROUPS &&
                  group.classes.length <= AUTO_EXPAND_SINGLE_GROUP_MAX_CLASSES);
              const isExpanded =
                expandOverrides[group.courseKey] !== undefined
                  ? expandOverrides[group.courseKey]
                  : defaultExpanded;
              const classLimit = groupClassLimits[group.courseKey] ?? GROUP_CLASS_WINDOW;

              return (
                <CourseGroupCard
                  key={group.courseKey}
                  group={group}
                  isExpanded={isExpanded}
                  classLimit={classLimit}
                  selectedClasses={selectedClasses}
                  selectedIdSet={selectedIdSet}
                  selectedOccupancy={selectedOccupancy}
                  isInTrainingPlan={trainingPlanKeys.has(group.courseKey)}
                  isLiveConnected={isLiveConnected}
                  refreshingId={refreshingId}
                  onToggleExpand={() =>
                    setExpandOverrides((prev) => ({
                      ...prev,
                      [group.courseKey]: !isExpanded,
                    }))
                  }
                  onExpandMoreClasses={() =>
                    setGroupClassLimits((prev) => ({
                      ...prev,
                      [group.courseKey]: classLimit + GROUP_CLASS_WINDOW,
                    }))
                  }
                  onToggleTrainingPlan={onToggleTrainingPlan}
                  onToggleCourseClass={onToggleCourseClass}
                  onHoverClass={onHoverClass}
                  onInspectClass={onInspectClass}
                  onRefreshCapacity={handleRefreshCap}
                />
              );
            })}
            {visibleCount < groups.length && (
              <div ref={loadMoreRef} className="py-3 text-center">
                <button
                  type="button"
                  onClick={() =>
                    setVisibleCount((prev) => Math.min(groups.length, prev + WINDOW_STEP))
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition cursor-pointer"
                >
                  已显示 {visibleGroups.length} / {groups.length} 门课程，点击加载更多
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});
