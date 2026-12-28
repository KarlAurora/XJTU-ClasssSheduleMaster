import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bookmark,
  BookmarkCheck,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Filter,
  Globe,
  GraduationCap,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CampusInfo,
  type CourseClass,
  type CourseGroup,
  type CourseNature,
  type CoursePoolType,
  type MajorProgramPlan,
  type PlanScopeType,
} from '@shared/types';
import {
  collectInPlanPeCourseKeys,
  extractPeTier,
  formatPeGroupName,
  isPracticeOrInternshipCourse,
  isUnscheduledCourse,
  matchesCoursePoolFilter,
  type CoursePoolFilter,
  resolveCourseNature,
} from '@shared/courseClassification';
import { PLAN_SCOPE_META } from '@shared/programPlan';
import { evaluateCandidateAgainstPlan } from '@shared/conflictEngine';
import { dayLabel, weeksToMask } from '@shared/scheduleParser';

export interface SlotFilter {
  dayOfWeek: number;
  period: number;
}

interface CourseExplorerProps {
  allCourses: CourseClass[];
  catalogIdentity?: string;
  selectedClasses: CourseClass[];
  campuses: CampusInfo[];
  trainingPlanKeys: Set<string>;
  programPlan?: MajorProgramPlan;
  explorerJump?: { pool: CoursePoolFilter; crossYearOnly?: boolean; nonce: number } | null;
  syncingProgramPlan?: boolean;
  searchKeyword: string;
  onSearchChange: (kw: string) => void;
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

type PoolFilter = CoursePoolFilter;
type NatureFilter = 'ALL' | CourseNature;
type PlanScopeFilter = 'ALL' | 'cross_year' | PlanScopeType;

const POOL_TABS: Array<{ key: PoolFilter; label: string }> = [
  { key: 'IN_PLAN', label: '主修与方案内' },
  { key: 'TJKC', label: '主修推荐' },
  { key: 'FANKC', label: '方案内跨选' },
  { key: 'FAWKC', label: '跨专业跨选' },
  { key: 'XGXK', label: '基础通识' },
  { key: 'TYKC', label: '体育' },
  { key: 'MANUAL', label: '自定义' },
  { key: 'PRESELECTED', label: '系统已选' },
  { key: 'ALL', label: '全部' },
];

const POOL_PRIORITY: Record<CoursePoolType, number> = {
  TJKC: 0,
  TYKC: 1,
  FANKC: 2,
  XGXK: 3,
  FAWKC: 4,
  MANUAL: 5,
};

const NATURE_TABS: Array<{ key: NatureFilter; label: string }> = [
  { key: 'ALL', label: '全部性质' },
  { key: 'major_required', label: '专业必修' },
  { key: 'major_elective', label: '专业选修' },
  { key: 'general_core', label: '通识核心' },
  { key: 'general_elective', label: '通识选修' },
  { key: 'public_required', label: '公共必修' },
  { key: 'cross_elective', label: '跨专业选修' },
  { key: 'unknown', label: '待细分' },
];

const WINDOW_STEP = 60;
const GROUP_CLASS_WINDOW = 40;

interface FastCourseSlot {
  cellIdx: number;
  weekMask: number;
}

interface IndexedCourseEntry {
  course: CourseClass;
  nature: CourseNature;
  searchText: string;
  slots: FastCourseSlot[];
}

// WeakMap 单课索引缓存：单课容量刷新或性质修改时仅重算变更的 1 个对象，9,999 个未变对象 O(1) 零分配命中
const indexedCourseCache = new WeakMap<CourseClass, IndexedCourseEntry>();

function buildFastCourseSlots(cls: CourseClass): FastCourseSlot[] {
  const slots: FastCourseSlot[] = [];
  for (const s of cls.sessions) {
    if (s.dayOfWeek < 1 || s.dayOfWeek > 7) continue;
    const weekMask = weeksToMask(s.weeks);
    if (weekMask === 0) continue;
    const dayOffset = (s.dayOfWeek - 1) * 11;
    for (let p = s.startPeriod; p <= s.endPeriod; p++) {
      if (p >= 1 && p <= 11) {
        slots.push({ cellIdx: dayOffset + (p - 1), weekMask });
      }
    }
  }
  return slots;
}

function getOrIndexCourse(c: CourseClass): IndexedCourseEntry {
  const cached = indexedCourseCache.get(c);
  if (cached) return cached;
  const nature = resolveCourseNature(c);
  const peGroupLabel =
    c.classType === 'TYKC' ? formatPeGroupName(c.courseNumber, c.courseName, c.sportName) : '';
  const scopeLabel = c.planScope ? PLAN_SCOPE_META[c.planScope].label : '';
  const searchText = [
    c.courseName,
    peGroupLabel,
    c.sportName || '',
    c.courseNumber,
    c.teacherName,
    c.teachingClassId,
    c.departmentName || '',
    c.teachingPlace,
    c.courseTypeName,
    COURSE_NATURE_META[nature].label,
    c.classGroup || '',
    c.planTermLabel || '',
    c.planGroupName || '',
    scopeLabel,
    c.campusName,
  ]
    .join(' ')
    .toLowerCase();
  const entry: IndexedCourseEntry = {
    course: c,
    nature,
    searchText,
    slots: buildFastCourseSlots(c),
  };
  indexedCourseCache.set(c, entry);
  return entry;
}

export const CourseExplorer = memo(function CourseExplorer({
  allCourses,
  catalogIdentity = '',
  selectedClasses,
  campuses,
  trainingPlanKeys,
  programPlan,
  explorerJump,
  syncingProgramPlan = false,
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
  const [poolFilterChoice, setPoolFilter] = useState<PoolFilter | null>(null);
  const [natureFilter, setNatureFilter] = useState<NatureFilter>('ALL');
  const [planScopeFilter, setPlanScopeFilter] = useState<PlanScopeFilter>('ALL');
  const [sportFilter, setSportFilter] = useState<string>('ALL');
  const [campusFilter, setCampusFilter] = useState<string>('ALL');
  const [onlyConflictFree, setOnlyConflictFree] = useState(false);
  const [expandOverrides, setExpandOverrides] = useState<Record<string, boolean>>({});
  const [groupClassLimits, setGroupClassLimits] = useState<Record<string, number>>({});
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(WINDOW_STEP);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const deferredKeyword = useDeferredValue(searchKeyword);

  useEffect(() => {
    if (!explorerJump) return;
    setPoolFilter(explorerJump.pool);
    setNatureFilter('ALL');
    setSportFilter('ALL');
    setPlanScopeFilter(explorerJump.crossYearOnly ? 'cross_year' : 'ALL');
  }, [explorerJump]);

  // 预构建课程检索、性质与紧凑位掩码节次索引（通过 WeakMap 复用未变更课程对象，单课变更 < 0.1ms）
  const indexedCourses = useMemo(
    () => allCourses.map(getOrIndexCourse),
    [allCourses],
  );

  const selectedIdSet = useMemo(
    () => new Set(selectedClasses.map((s) => s.teachingClassId)),
    [selectedClasses],
  );

  // 预计算当前已选课表的 7×11 位掩码网格、同门课映射与校区集合，令万级无冲突筛选及卡片渲染期秒级短路
  const selectedOccupancy = useMemo(() => {
    const totalGrid = new Int32Array(77);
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
      const subGrid = new Int32Array(77);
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

  // 点击课表空白格「空位反查」时，若当前停留在默认的「主修与方案内」，自动展开为「全部」以便查到通识/体育/跨选课
  const prevSlotRef = useRef<SlotFilter | null>(null);
  useEffect(() => {
    const prev = prevSlotRef.current;
    prevSlotRef.current = slotFilter;
    if (slotFilter && !prev && (poolFilterChoice === null || poolFilterChoice === 'IN_PLAN')) {
      setPoolFilter('ALL');
      setNatureFilter('ALL');
      setPlanScopeFilter('ALL');
    }
  }, [slotFilter, poolFilterChoice]);

  // 属于学生本人选课池/已选的体育课集合（确保「主修与方案内」包含本学期体育但不混入跨年级纯教务体育）
  const inPlanPeKeys = useMemo(() => collectInPlanPeCourseKeys(allCourses), [allCourses]);
  const poolFilterOpts = useMemo(() => ({ inPlanPeKeys }), [inPlanPeKeys]);

  // 统计各分类课程数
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
    for (const c of allCourses) {
      counts[c.classType]++;
      if (matchesCoursePoolFilter(c, 'IN_PLAN', poolFilterOpts)) counts.IN_PLAN++;
      if (c.isPreselected) counts.PRESELECTED++;
    }
    return counts;
  }, [allCourses, poolFilterOpts]);
  // 仅有全校教务目录时，默认展示全部，避免首屏为空。
  const poolFilter = poolFilterChoice ?? (poolCounts.IN_PLAN > 0 ? 'IN_PLAN' : 'ALL');

  // 统计当前选课池下各细分性质课程数（复用预计算索引）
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
      const c = item.course;
      if (!matchesCoursePoolFilter(c, poolFilter, poolFilterOpts)) continue;
      counts.ALL++;
      counts[item.nature]++;
    }
    return counts;
  }, [indexedCourses, poolFilter, poolFilterOpts]);

  // 在非「全部」分类下搜索关键词时，统计其他分类的命中教学班数，避免默认「主修与方案内」静默隐藏通识/跨专业搜索结果
  const otherPoolMatchCount = useMemo(() => {
    const kw = deferredKeyword.trim().toLowerCase();
    if (!kw || poolFilter === 'ALL') return 0;
    let count = 0;
    for (const item of indexedCourses) {
      const c = item.course;
      if (matchesCoursePoolFilter(c, poolFilter, poolFilterOpts)) continue;
      if (campusFilter !== 'ALL' && c.campus !== campusFilter) continue;
      if (slotFilter) {
        const matchesSlot = c.sessions.some(
          (s) =>
            s.dayOfWeek === slotFilter.dayOfWeek &&
            s.startPeriod <= slotFilter.period &&
            s.endPeriod >= slotFilter.period,
        );
        if (!matchesSlot) continue;
      }
      if (item.searchText.includes(kw)) count++;
    }
    return count;
  }, [indexedCourses, deferredKeyword, poolFilter, poolFilterOpts, campusFilter, slotFilter]);

  // 方案内跨选 (FANKC) 跨学年/培养方案子维度统计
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
      const c = item.course;
      if (c.classType !== 'FANKC') continue;
      if (campusFilter !== 'ALL' && c.campus !== campusFilter) continue;
      counts.ALL++;
      const scope: PlanScopeType = c.planScope ?? 'current_term';
      counts[scope]++;
      if (scope === 'advance' || scope === 'retake' || scope === 'cross_term') {
        counts.cross_year++;
      }
    }
    return counts;
  }, [indexedCourses, poolFilter, campusFilter]);

  // 体育专项快速筛选选项（仅在切换到「体育」池且存在多个专项时显示）
  const sportCounts = useMemo(() => {
    if (poolFilter !== 'TYKC') return [] as Array<{ name: string; count: number }>;
    const map = new Map<string, number>();
    for (const item of indexedCourses) {
      const c = item.course;
      if (c.classType !== 'TYKC') continue;
      if (campusFilter !== 'ALL' && c.campus !== campusFilter) continue;
      const sp = c.sportName?.trim();
      if (!sp) continue;
      map.set(sp, (map.get(sp) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  }, [indexedCourses, poolFilter, campusFilter]);

  // 过滤并按课程归组（体育课统一按课程编号与对应的体育1/体育2/体育3/体育4归组，不按教务/选课来源拆分）
  const groups = useMemo(() => {
    const kw = deferredKeyword.trim().toLowerCase();
    const map = new Map<string, CourseGroup>();

    // 建立 体育1~4 学期序号 -> 已知课程编号 映射，兜底归并缺少课程号的体育记录
    const peCourseNoByTier = new Map<number, string>();
    for (const item of indexedCourses) {
      const c = item.course;
      if (c.classType !== 'TYKC' || !c.courseNumber) continue;
      const tier = extractPeTier(c.courseNumber, c.courseName);
      if (tier !== null && !peCourseNoByTier.has(tier)) {
        peCourseNoByTier.set(tier, c.courseNumber.trim().toUpperCase());
      }
    }

    for (const item of indexedCourses) {
      const c = item.course;
      if (!matchesCoursePoolFilter(c, poolFilter, poolFilterOpts)) continue;

      if (natureFilter !== 'ALL' && item.nature !== natureFilter) {
        continue;
      }

      if (poolFilter === 'TYKC' && sportFilter !== 'ALL' && (c.sportName || '') !== sportFilter) {
        continue;
      }

      if (poolFilter === 'FANKC' && planScopeFilter !== 'ALL') {
        const effectiveScope: PlanScopeType = c.planScope ?? 'current_term';
        if (planScopeFilter === 'cross_year') {
          if (
            effectiveScope !== 'advance' &&
            effectiveScope !== 'retake' &&
            effectiveScope !== 'cross_term'
          ) {
            continue;
          }
        } else if (effectiveScope !== planScopeFilter) {
          continue;
        }
      }

      if (campusFilter !== 'ALL' && c.campus !== campusFilter) {
        continue;
      }

      if (slotFilter) {
        const matchesSlot = c.sessions.some(
          (s) =>
            s.dayOfWeek === slotFilter.dayOfWeek &&
            s.startPeriod <= slotFilter.period &&
            s.endPeriod >= slotFilter.period,
        );
        if (!matchesSlot) continue;
      }

      if (kw && !item.searchText.includes(kw)) {
        continue;
      }

      if (onlyConflictFree && !selectedIdSet.has(c.teachingClassId)) {
        const checkGrid =
          selectedOccupancy.gridExcludingKey.get(c.courseKey) ?? selectedOccupancy.totalGrid;
        let hasOverlap = false;
        const slots = item.slots;
        for (let i = 0; i < slots.length; i++) {
          if ((checkGrid[slots[i].cellIdx] & slots[i].weekMask) !== 0) {
            hasOverlap = true;
            break;
          }
        }
        if (hasOverlap) {
          continue;
        }
      }

      let groupKey = c.courseKey;
      let resolvedCourseNo = c.courseNumber;
      if (c.classType === 'TYKC') {
        const tier = extractPeTier(c.courseNumber, c.courseName);
        const normalizedNo =
          c.courseNumber.trim().toUpperCase() ||
          (tier !== null ? peCourseNoByTier.get(tier) || '' : '');
        if (normalizedNo) {
          resolvedCourseNo = normalizedNo;
          groupKey = `${normalizedNo}::TYKC`;
        } else if (tier !== null) {
          groupKey = `体育${tier}::TYKC`;
        }
      }

      const existing = map.get(groupKey);
      if (existing) {
        existing.classes.push(c);
        if (!existing.courseNumber && resolvedCourseNo) {
          existing.courseNumber = resolvedCourseNo;
        }
        // 归组代表池按培养方案优先级选取（主修推荐 > 体育 > 方案内跨选 > 通识 > 跨专业跨选）
        if (POOL_PRIORITY[c.classType] < POOL_PRIORITY[existing.classType]) {
          existing.classType = c.classType;
          existing.courseTypeName = c.courseTypeName;
          if (item.nature !== 'unknown') {
            existing.courseNature = item.nature;
          }
        }
      } else {
        map.set(groupKey, {
          courseKey: groupKey,
          courseNumber: resolvedCourseNo,
          courseName:
            c.classType === 'TYKC'
              ? formatPeGroupName(resolvedCourseNo, c.courseName, c.sportName) || c.courseName
              : c.courseName,
          credit: c.credit,
          classType: c.classType,
          courseTypeName: c.courseTypeName,
          courseNature: item.nature,
          departmentName: c.departmentName || '',
          classes: [c],
        });
      }
    }

    // 组内教学班按归属优先级排序：体育组优先按专项名聚合，普通组按 主修推荐 -> 方案内跨选 -> 跨专业跨选
    for (const g of map.values()) {
      if (g.classes.length > 1) {
        g.classes.sort(
          (a, b) =>
            (g.classType === 'TYKC'
              ? (a.sportName || 'zzz').localeCompare(b.sportName || 'zzz', 'zh-CN')
              : 0) ||
            POOL_PRIORITY[a.classType] - POOL_PRIORITY[b.classType] ||
            (a.sectionNumber || a.teachingClassId).localeCompare(
              b.sectionNumber || b.teachingClassId,
            ),
        );
      }
    }

    // 排序：培养计划内/主修优先，同池内必修优先于选修，通识核心优先于通识选修；体育按 体育1->体育2->体育3->体育4 与课程编号排序
    const poolOrder: Record<CoursePoolType, number> = {
      TJKC: 0,
      FANKC: 1,
      FAWKC: 2,
      XGXK: 3,
      TYKC: 4,
      MANUAL: 5,
    };
    const natureOrder: Record<CourseNature, number> = {
      major_required: 0,
      public_required: 1,
      major_elective: 2,
      general_core: 3,
      general_elective: 4,
      cross_elective: 5,
      unknown: 6,
    };

    return Array.from(map.values()).sort((a, b) => {
      if (poolOrder[a.classType] !== poolOrder[b.classType]) {
        return poolOrder[a.classType] - poolOrder[b.classType];
      }
      if (a.classType === 'TYKC' && b.classType === 'TYKC') {
        const tierA = extractPeTier(a.courseNumber, a.courseName) ?? 99;
        const tierB = extractPeTier(b.courseNumber, b.courseName) ?? 99;
        if (tierA !== tierB) return tierA - tierB;
        const codeCmp = (a.courseNumber || '').localeCompare(b.courseNumber || '');
        if (codeCmp !== 0) return codeCmp;
      }
      if (natureOrder[a.courseNature] !== natureOrder[b.courseNature]) {
        return natureOrder[a.courseNature] - natureOrder[b.courseNature];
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
    onlyConflictFree,
    selectedIdSet,
    selectedOccupancy,
  ]);

  // 筛选条件或目录批次变化时重置渐进渲染窗口；单课容量刷新/标注修改不重置滚动进度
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
    onlyConflictFree,
    catalogIdentity,
  ]);

  // 切换选课池、专项或搜索条件时重置手动展开状态与大组分页上限，避免旧展开状态残留
  useEffect(() => {
    setExpandOverrides({});
    setGroupClassLimits({});
  }, [poolFilter, planScopeFilter, sportFilter, deferredKeyword, slotFilter]);

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || visibleCount >= groups.length) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((prev) => Math.min(groups.length, prev + WINDOW_STEP));
        }
      },
      { rootMargin: '240px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, groups.length]);

  const visibleGroups = useMemo(
    () => groups.slice(0, visibleCount),
    [groups, visibleCount],
  );

  const toggleExpand = (courseKey: string, currentExpanded: boolean) => {
    setExpandOverrides((prev) => ({
      ...prev,
      [courseKey]: !currentExpanded,
    }));
  };

  const handleRefreshCap = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setRefreshingId(id);
    try {
      await onRefreshCapacity(id);
    } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 搜索框 */}
      <div className="p-3 pb-2 space-y-2 border-b border-slate-100 bg-white shrink-0">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchKeyword}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索课程名、教师、课程号、院系或教室..."
            className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:border-blue-400 focus:ring-2 focus:ring-blue-100 outline-none transition"
          />
          {searchKeyword && (
            <button
              onClick={() => onSearchChange('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* 选课池分类标签（始终保留「方案内跨选」「跨专业跨选」「体育」以便清晰区分与核查） */}
        <div className="flex flex-wrap gap-1">
          {POOL_TABS.filter(
            (t) =>
              t.key === poolFilter ||
              t.key === 'ALL' ||
              t.key === 'FANKC' ||
              t.key === 'FAWKC' ||
              t.key === 'TYKC' ||
              poolCounts[t.key] > 0,
          ).map((tab) => {
            const active = poolFilter === tab.key;
            const activeStyle =
              tab.key === 'FANKC'
                ? 'bg-emerald-600 text-white shadow-2xs'
                : tab.key === 'FAWKC'
                  ? 'bg-amber-600 text-white shadow-2xs'
                  : tab.key === 'TYKC'
                    ? 'bg-cyan-600 text-white shadow-2xs'
                    : 'bg-blue-600 text-white shadow-2xs';
            return (
              <button
                key={tab.key}
                onClick={() => {
                  setPoolFilter(tab.key);
                  setNatureFilter('ALL');
                  setSportFilter('ALL');
                  setPlanScopeFilter('ALL');
                }}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                  active
                    ? activeStyle
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] tabular-nums ${
                    active ? 'text-white/85' : 'text-slate-400'
                  }`}
                >
                  {poolCounts[tab.key]}
                </span>
              </button>
            );
          })}
        </div>

        {/* 方案内跨选 (FANKC) 跨学年/培养方案快捷筛选条 */}
        {poolFilter === 'FANKC' && fankcScopeCounts.ALL > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {(
              [
                { key: 'ALL', label: '全部方案内' },
                { key: 'cross_year', label: '跨学年/跨学期' },
                { key: 'advance', label: '跨学年提前修' },
                { key: 'retake', label: '跨学年补修' },
                { key: 'in_plan', label: '方案模块选修' },
                { key: 'current_term', label: '本学期平行班' },
              ] as Array<{ key: PlanScopeFilter; label: string }>
            )
              .filter((tab) => tab.key === 'ALL' || fankcScopeCounts[tab.key] > 0)
              .map((tab) => {
                const active = planScopeFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    onClick={() => setPlanScopeFilter(active && tab.key !== 'ALL' ? 'ALL' : tab.key)}
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition cursor-pointer flex items-center gap-1 ${
                      active
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-emerald-50/70 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="text-[9.5px] opacity-80 tabular-nums">
                      {fankcScopeCounts[tab.key]}
                    </span>
                  </button>
                );
              })}
          </div>
        )}

        {/* 体育专项快捷筛选条 */}
        {poolFilter === 'TYKC' && sportCounts.length > 1 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            <button
              onClick={() => setSportFilter('ALL')}
              className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition cursor-pointer ${
                sportFilter === 'ALL'
                  ? 'bg-cyan-700 text-white border-cyan-700'
                  : 'bg-white text-cyan-800 border-cyan-200 hover:bg-cyan-50'
              }`}
            >
              全部专项
            </button>
            {sportCounts.map((sp) => {
              const active = sportFilter === sp.name;
              return (
                <button
                  key={sp.name}
                  onClick={() => setSportFilter(active ? 'ALL' : sp.name)}
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition cursor-pointer flex items-center gap-1 ${
                    active
                      ? 'bg-cyan-600 text-white border-cyan-600'
                      : 'bg-cyan-50/70 text-cyan-800 border-cyan-200/80 hover:bg-cyan-100/70'
                  }`}
                >
                  <span>{sp.name}</span>
                  <span className="text-[9.5px] opacity-75 tabular-nums">{sp.count}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 课程性质细分标签：精准区分 专业必修 / 专业选修、通识核心 / 通识选修 */}
        <div className="flex flex-wrap gap-1 pt-0.5">
          {NATURE_TABS.filter((t) => t.key === 'ALL' || natureCounts[t.key] > 0).map((tab) => {
            const active = natureFilter === tab.key;
            const meta = tab.key === 'ALL' ? null : COURSE_NATURE_META[tab.key];
            return (
              <button
                key={tab.key}
                onClick={() => setNatureFilter(tab.key)}
                style={
                  active && meta
                    ? { backgroundColor: meta.color, color: '#FFFFFF', borderColor: meta.color }
                    : meta
                      ? {
                          backgroundColor: meta.bgLight,
                          color: meta.textDark,
                          borderColor: meta.borderLight,
                        }
                      : undefined
                }
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition cursor-pointer flex items-center gap-1 ${
                  !meta
                    ? active
                      ? 'bg-slate-800 text-white border-slate-800'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    : 'hover:brightness-95'
                }`}
              >
                <span>{tab.label}</span>
                <span className="text-[9.5px] opacity-80 tabular-nums">
                  {natureCounts[tab.key]}
                </span>
              </button>
            );
          })}
        </div>

        {/* 辅助筛选行：校区 + 仅看无冲突 + 空位过滤提示 */}
        <div className="flex items-center gap-2 flex-wrap pt-0.5">
          <div className="relative flex items-center">
            <Building2 className="w-3.5 h-3.5 text-slate-400 absolute left-2 pointer-events-none" />
            <select
              value={campusFilter}
              onChange={(e) => setCampusFilter(e.target.value)}
              className="pl-7 pr-6 py-1 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md outline-none focus:border-blue-400 cursor-pointer"
            >
              <option value="ALL">全部校区（支持跨校区）</option>
              {campuses.map((cp) => (
                <option key={cp.code} value={cp.code}>
                  {cp.name}
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={() => setOnlyConflictFree((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition cursor-pointer ${
              onlyConflictFree
                ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Filter className="w-3 h-3" />
            <span>仅无冲突</span>
          </button>

          {slotFilter && (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
              <Sparkles className="w-3 h-3" />
              <span>
                空位反查：{dayLabel(slotFilter.dayOfWeek)} 第{slotFilter.period}节
              </span>
              <button
                onClick={onClearSlotFilter}
                className="ml-0.5 hover:bg-indigo-100 rounded p-0.5 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>
      </div>

      {/* 归组课程列表 */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {/* 搜索关键词在其他分类池有匹配时的显式提示条（避免默认「主修与方案内」静默隐藏通识/跨专业/体育结果） */}
        {otherPoolMatchCount > 0 && deferredKeyword.trim() && (
          <div className="px-3 py-2 rounded-xl bg-blue-50/90 border border-blue-200 flex items-center justify-between gap-2 text-[11.5px] text-blue-900">
            <span className="min-w-0 truncate">
              其他分类中还有 <strong>{otherPoolMatchCount}</strong> 个教学班匹配「
              {deferredKeyword.trim()}」
            </span>
            <button
              type="button"
              onClick={() => {
                setPoolFilter('ALL');
                setNatureFilter('ALL');
                setPlanScopeFilter('ALL');
              }}
              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold shrink-0 cursor-pointer transition"
            >
              查看全部
            </button>
          </div>
        )}

        {/* 默认「主修与方案内」视图下的培养方案同步引导（未关联完整培养方案时提示补全跨学年课程） */}
        {poolFilter === 'IN_PLAN' && !programPlan && isLiveConnected && onSyncTrainingPlan && (
          <div className="px-3 py-2 rounded-xl bg-emerald-50/80 border border-emerald-200/90 flex items-center justify-between gap-2 text-[11px] text-emerald-900">
            <span className="leading-snug">
              当前展示本学期主修、方案内与体育课；同步个人培养方案可自动补全跨学年方案内跨选
            </span>
            <button
              type="button"
              disabled={syncingProgramPlan}
              onClick={() => void onSyncTrainingPlan()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-emerald-100/80 text-emerald-800 border border-emerald-300 font-semibold shrink-0 cursor-pointer transition disabled:opacity-60"
            >
              {syncingProgramPlan ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>同步方案</span>
            </button>
          </div>
        )}

        {/* 体育专项空态引导条 */}
        {poolFilter === 'TYKC' && poolCounts.TYKC === 0 && (
          <div className="p-2.5 rounded-xl border bg-cyan-50/90 border-cyan-200 text-cyan-950 text-[11.5px] space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 shrink-0 text-cyan-600" />
                当前目录暂无体育课程
              </span>
              <button
                onClick={onOpenSchoolCourseSearch}
                className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white text-[11px] font-semibold cursor-pointer shrink-0 transition"
              >
                查全校体育课
              </button>
            </div>
            <p className="text-[11px] opacity-90 leading-relaxed">
              若当前选课轮次尚未开放体育专项选课或高年级无需必修体育，可在「同步」时勾选合并教务全校课表，或点击右侧直接检索体育中心/体育学院全校开课。
            </p>
          </div>
        )}

        {/* 方案内跨选 / 跨专业跨选提示条 */}
        {(poolFilter === 'FANKC' || poolFilter === 'FAWKC' || poolCounts.FAWKC === 0) && (
          <div
            className={`p-2.5 rounded-xl border text-[11.5px] space-y-1.5 ${
              poolFilter === 'FANKC'
                ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                : 'bg-amber-50/90 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-semibold flex items-center gap-1.5 min-w-0">
                {poolFilter === 'FANKC' ? (
                  <GraduationCap className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                ) : (
                  <Globe className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                )}
                <span className="truncate">
                  {poolFilter === 'FANKC'
                    ? programPlan
                      ? `已关联培养方案：${programPlan.planName}`
                      : '方案内跨选（支持读取专业培养方案解锁跨学年）'
                    : '跨专业跨选（方案外 / 其他学院专业课）'}
                </span>
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {poolFilter === 'FANKC' && onSyncTrainingPlan && (
                  <button
                    type="button"
                    disabled={syncingProgramPlan}
                    onClick={() => void onSyncTrainingPlan()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-emerald-100/80 text-emerald-800 border border-emerald-300 text-[11px] font-semibold cursor-pointer transition disabled:opacity-60"
                    title="从教务系统读取个人完整 4 年培养方案，自动识别跨学年/跨学期方案内跨选课"
                  >
                    {syncingProgramPlan ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>{programPlan ? '刷新培养方案' : '同步培养方案'}</span>
                  </button>
                )}
                <button
                  onClick={onOpenSchoolCourseSearch}
                  className={`px-2.5 py-1 rounded-lg text-white text-[11px] font-semibold cursor-pointer shrink-0 transition ${
                    poolFilter === 'FANKC'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-amber-600 hover:bg-amber-700'
                  }`}
                >
                  查全校开课
                </button>
              </div>
            </div>
            <p className="text-[11px] opacity-90 leading-relaxed">
              {poolFilter === 'FANKC'
                ? programPlan
                  ? `已按本专业完整培养方案（共 ${programPlan.courses.length} 门）自动匹配本学期开设的跨学年提前修、跨学年补修、跨学期及模块选修课程；上方可按跨学年类型快捷筛选。`
                  : '当前仅识别了本学期主修同课号与本班平行班。点击「同步培养方案」或在重新同步时勾选合并教务全校课表，即可跟着个人完整专业培养方案自动识别跨学年方案内跨选！'
                : '这里展示非本专业培养方案的跨专业/跨学院课程。点进任意课程详情均可一键在「方案内跨选」与「跨专业跨选」之间调整归属。'}
            </p>
          </div>
        )}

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
              const meta = COURSE_POOL_META[group.classType];
              const natureMeta = COURSE_NATURE_META[group.courseNature];
              const hasInPlanCrossClass =
                group.classType !== 'FANKC' &&
                group.classes.some((c) => c.classType === 'FANKC');
              const hasOutOfPlanCrossClass =
                group.classType !== 'FAWKC' &&
                group.classes.some((c) => c.classType === 'FAWKC');
              const allFromJwxt = group.classes.every((c) => c.dataSource === 'jwxt');
              const groupPlanScope = group.classes.find(
                (c) =>
                  c.classType === 'FANKC' &&
                  (c.planScope === 'advance' ||
                    c.planScope === 'retake' ||
                    c.planScope === 'cross_term'),
              )?.planScope;
              const groupPlanTermLabel = group.classes.find((c) => c.planTermLabel)?.planTermLabel;
              const allUnscheduled = group.classes.every((c) => isUnscheduledCourse(c));
              const isPracticeGroup =
                allUnscheduled && group.classes.some((c) => isPracticeOrInternshipCourse(c));
              const selectedInGroup = group.classes.find((c) =>
                selectedIdSet.has(c.teachingClassId),
              );
              const inPlanChecklist = trainingPlanKeys.has(group.courseKey);
              // 仅在结果较少且班数可控时默认展开，且用户手动点击展开/折叠永远具有最高优先级
              const defaultExpanded =
                (groups.length === 1 && group.classes.length <= 20) ||
                (poolFilter !== 'TYKC' && groups.length <= 4 && group.classes.length <= 12) ||
                (Boolean(
                  deferredKeyword.trim() ||
                    slotFilter ||
                    (poolFilter === 'TYKC' && sportFilter !== 'ALL'),
                ) &&
                  groups.length <= 12 &&
                  group.classes.length <= 20);
              const isExpanded =
                expandOverrides[group.courseKey] !== undefined
                  ? expandOverrides[group.courseKey]
                  : defaultExpanded;

            return (
              <div
                key={group.courseKey}
                className={`rounded-xl border bg-white transition overflow-hidden ${
                  selectedInGroup
                    ? 'border-blue-300/90 shadow-xs'
                    : 'border-slate-200/80 hover:border-slate-300'
                }`}
              >
                {/* 课程组标题行 */}
                <div
                  onClick={() => toggleExpand(group.courseKey, isExpanded)}
                  className="px-3 py-2.5 flex items-start gap-2 cursor-pointer select-none hover:bg-slate-50/80 transition"
                >
                  <span className="mt-0.5 text-slate-400 shrink-0">
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4" />
                    ) : (
                      <ChevronRight className="w-4 h-4" />
                    )}
                  </span>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: natureMeta.bgLight,
                          color: natureMeta.textDark,
                          border: `1px solid ${natureMeta.borderLight}`,
                        }}
                        title={group.courseTypeName || natureMeta.description}
                      >
                        {natureMeta.label}
                      </span>
                      <span
                        className="text-[10px] font-medium px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: meta.bgLight,
                          color: meta.textDark,
                        }}
                      >
                        {meta.shortLabel}
                      </span>
                      {hasInPlanCrossClass && (
                        <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                          含方案内跨选
                        </span>
                      )}
                      {hasOutOfPlanCrossClass && (
                        <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                          含跨专业班
                        </span>
                      )}
                      {groupPlanScope && (
                        <span
                          className={`text-[9.5px] font-semibold px-1.5 py-0.5 rounded border ${
                            groupPlanScope === 'advance'
                              ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              : groupPlanScope === 'retake'
                                ? 'bg-sky-50 text-sky-700 border-sky-200'
                                : 'bg-teal-50 text-teal-700 border-teal-200'
                          }`}
                          title={groupPlanTermLabel ? `计划修读：${groupPlanTermLabel}` : undefined}
                        >
                          {PLAN_SCOPE_META[groupPlanScope].shortLabel}
                          {groupPlanTermLabel ? ` · ${groupPlanTermLabel.split(' · ')[0]}` : ''}
                        </span>
                      )}
                      {allUnscheduled && (
                        <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">
                          {isPracticeGroup ? '实习/未排节次' : '未排节次'}
                        </span>
                      )}
                      {allFromJwxt && group.classType !== 'TYKC' && (
                        <span className="text-[9.5px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                          教务课表
                        </span>
                      )}
                      <span className="text-[13px] font-semibold text-slate-900 truncate">
                        {group.courseName}
                      </span>
                      {selectedInGroup && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                          <Check className="w-2.5 h-2.5" />
                          已排入
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500 flex-wrap">
                      <span className="font-semibold text-slate-700 tabular-nums">
                        {group.credit} 学分
                      </span>
                      {group.courseNumber && (
                        <span className="font-mono text-[10.5px] text-slate-400">
                          {group.courseNumber}
                        </span>
                      )}
                      {group.departmentName && (
                        <span className="truncate max-w-[140px]">{group.departmentName}</span>
                      )}
                      <span className="text-slate-400">· {group.classes.length} 个教学班</span>
                    </div>
                  </div>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTrainingPlan(group.classes[0]);
                    }}
                    className={`p-1.5 rounded-lg transition shrink-0 cursor-pointer ${
                      inPlanChecklist
                        ? 'text-amber-600 bg-amber-50 hover:bg-amber-100'
                        : 'text-slate-300 hover:text-amber-600 hover:bg-slate-100'
                    }`}
                    title={inPlanChecklist ? '已加入培养计划追踪清单（点击移出）' : '加入培养计划追踪清单'}
                  >
                    {inPlanChecklist ? (
                      <BookmarkCheck className="w-4 h-4" />
                    ) : (
                      <Bookmark className="w-4 h-4" />
                    )}
                  </button>
                </div>

                {/* 展开的教学班列表（大组如体育1-4 渐进分页挂载，消除百级卡片瞬间卡顿） */}
                {isExpanded && (() => {
                  const classLimit = groupClassLimits[group.courseKey] ?? GROUP_CLASS_WINDOW;
                  const displayedClasses =
                    group.classes.length > classLimit
                      ? group.classes.slice(0, classLimit)
                      : group.classes;
                  const remainingClasses = group.classes.length - displayedClasses.length;
                  return (
                  <div className="border-t border-slate-100 divide-y divide-slate-100 bg-slate-50/40">
                    {displayedClasses.map((cls) => {
                      const clsPoolMeta = COURSE_POOL_META[cls.classType];
                      const isSelected = selectedIdSet.has(cls.teachingClassId);
                      const sameCourseSelectedId = isSelected
                        ? null
                        : (selectedOccupancy.selectedByCourseKey.get(cls.courseKey) ?? null);
                      const isSwitchCandidate = !isSelected && Boolean(sameCourseSelectedId);

                      // O(1) 位掩码与校区快速短路：绝大多数无冲突同校区卡片直接跳过 evaluateCandidateAgainstPlan
                      let conflictsWith: CourseClass[] = [];
                      let crossCampusWith: ReturnType<
                        typeof evaluateCandidateAgainstPlan
                      >['crossCampusWith'] = [];
                      if (!isSelected && selectedClasses.length > 0) {
                        const candSlots = getOrIndexCourse(cls).slots;
                        const checkGrid =
                          selectedOccupancy.gridExcludingKey.get(cls.courseKey) ??
                          selectedOccupancy.totalGrid;
                        let hasBitOverlap = false;
                        for (let i = 0; i < candSlots.length; i++) {
                          if ((checkGrid[candSlots[i].cellIdx] & candSlots[i].weekMask) !== 0) {
                            hasBitOverlap = true;
                            break;
                          }
                        }
                        const candCampus = (cls.campusName || cls.campus || '').trim();
                        const mayCrossCampus =
                          Boolean(candCampus) &&
                          (selectedOccupancy.selectedCampusSet.size > 1 ||
                            (selectedOccupancy.selectedCampusSet.size === 1 &&
                              !selectedOccupancy.selectedCampusSet.has(candCampus)));
                        if (hasBitOverlap || mayCrossCampus) {
                          const evalRes = evaluateCandidateAgainstPlan(cls, selectedClasses, true);
                          conflictsWith = evalRes.conflictsWith;
                          crossCampusWith = evalRes.crossCampusWith;
                        }
                      }
                      const hasConflict = !isSelected && conflictsWith.length > 0;
                      const hasCrossCampus = !isSelected && crossCampusWith.length > 0;
                      const isFull =
                        typeof cls.capacity === 'number' &&
                        cls.capacity > 0 &&
                        typeof cls.selectedCount === 'number' &&
                        cls.selectedCount >= cls.capacity;

                      return (
                        <div
                          key={cls.teachingClassId}
                          onMouseEnter={() => onHoverClass(cls)}
                          onMouseLeave={() => onHoverClass(null)}
                          onClick={() => onInspectClass(cls)}
                          className={`px-3 py-2.5 transition cursor-pointer ${
                            isSelected
                              ? 'bg-blue-50/70'
                              : hasConflict
                                ? 'hover:bg-rose-50/50'
                                : 'hover:bg-white'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              {/* 教师 + 教学班跨选归属 + 体育项 + 校区 + 余量 */}
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800">
                                  <User className="w-3 h-3 text-slate-400" />
                                  {cls.teacherName || '教师待定'}
                                </span>
                                <span
                                  className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded border"
                                  style={{
                                    backgroundColor: clsPoolMeta.bgLight,
                                    color: clsPoolMeta.textDark,
                                    borderColor: clsPoolMeta.borderLight,
                                  }}
                                >
                                  {clsPoolMeta.shortLabel}
                                </span>
                                {cls.dataSource === 'jwxt' && cls.classType !== 'TYKC' && (
                                  <span className="text-[9.5px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                    教务课表
                                  </span>
                                )}
                                {cls.classType === 'FANKC' &&
                                  cls.planScope &&
                                  (cls.planScope === 'advance' ||
                                    cls.planScope === 'retake' ||
                                    cls.planScope === 'cross_term') && (
                                    <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      {PLAN_SCOPE_META[cls.planScope].shortLabel}
                                      {cls.planTermLabel
                                        ? ` · ${cls.planTermLabel.split(' · ')[0]}`
                                        : ''}
                                    </span>
                                  )}
                                {isUnscheduledCourse(cls) && (
                                  <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">
                                    {isPracticeOrInternshipCourse(cls) ? '实习/未排节次' : '未排节次'}
                                  </span>
                                )}
                                {cls.sportName && (
                                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700 border border-cyan-200">
                                    {cls.sportName}
                                  </span>
                                )}
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                  {cls.campusName || cls.campus}
                                </span>
                                {cls.isPreselected && (
                                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    系统已选
                                  </span>
                                )}
                                {typeof cls.capacity === 'number' && cls.capacity > 0 && (
                                  <span
                                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded tabular-nums ${
                                      isFull
                                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                        : 'bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    {cls.selectedCount ?? 0}/{cls.capacity}
                                    {isFull ? ' 已满' : ''}
                                  </span>
                                )}
                                {isLiveConnected && cls.classType !== 'MANUAL' && cls.dataSource !== 'jwxt' && (
                                  <button
                                    onClick={(e) => handleRefreshCap(e, cls.teachingClassId)}
                                    className="p-0.5 text-slate-400 hover:text-blue-600 rounded cursor-pointer"
                                    title="从选课系统实时刷新该教学班容量"
                                  >
                                    <RefreshCw
                                      className={`w-3 h-3 ${
                                        refreshingId === cls.teachingClassId ? 'animate-spin' : ''
                                      }`}
                                    />
                                  </button>
                                )}
                              </div>

                              {/* 面向班级（便于直观区分本专业方案内班 vs 外专业班） */}
                              {cls.classGroup && (
                                <div className="flex items-start gap-1 text-[10.5px] text-slate-500">
                                  <Users className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                                  <span className="truncate">面向：{cls.classGroup}</span>
                                </div>
                              )}

                              {/* 时间段 */}
                              <div className="flex items-start gap-1 text-[11px] text-slate-600">
                                <Clock className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                                <span className="leading-snug">{cls.classTime}</span>
                              </div>

                              {/* 地点 */}
                              {cls.teachingPlace && (
                                <div className="flex items-start gap-1 text-[11px] text-slate-500">
                                  <MapPin className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                                  <span className="truncate">{cls.teachingPlace}</span>
                                </div>
                              )}

                              {/* 冲突 / 跨校区提示 */}
                              {hasConflict && (
                                <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  <span>
                                    与《{conflictsWith[0].courseName}》
                                    {conflictsWith.length > 1
                                      ? `等 ${conflictsWith.length} 门课`
                                      : ''}
                                    时间冲突
                                  </span>
                                </div>
                              )}
                              {!hasConflict && hasCrossCampus && (
                                <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  <span>
                                    与《{crossCampusWith[0].classBName === cls.courseName
                                      ? crossCampusWith[0].classAName
                                      : crossCampusWith[0].classBName}
                                    》跨校区紧邻
                                  </span>
                                </div>
                              )}
                            </div>

                            {/* 右侧操作按钮 */}
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleCourseClass(cls);
                              }}
                              className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                                isSelected
                                  ? 'bg-slate-200/80 text-slate-700 hover:bg-rose-100 hover:text-rose-700'
                                  : isSwitchCandidate
                                    ? 'bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100'
                                    : hasConflict
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                                      : 'bg-blue-600 text-white hover:bg-blue-700 shadow-2xs'
                              }`}
                              title={
                                isSelected
                                  ? '从当前方案移出'
                                  : isSwitchCandidate
                                    ? '替换当前已选的同门其他教学班'
                                    : hasConflict
                                      ? '强制加入以在课表上直观对比冲突'
                                      : '加入当前模拟课表'
                              }
                            >
                              {isSelected ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  <span>已选</span>
                                </>
                              ) : isSwitchCandidate ? (
                                <>
                                  <ArrowRightLeft className="w-3 h-3" />
                                  <span>换班</span>
                                </>
                              ) : (
                                <>
                                  <Plus className="w-3 h-3" />
                                  <span>{hasConflict ? '试排' : '选入'}</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {remainingClasses > 0 && (
                      <div className="px-3 py-2 text-center bg-white/80">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setGroupClassLimits((prev) => ({
                              ...prev,
                              [group.courseKey]: classLimit + GROUP_CLASS_WINDOW,
                            }));
                          }}
                          className="px-3 py-1 rounded-md text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200/80 transition cursor-pointer"
                        >
                          已展示 {displayedClasses.length} / {group.classes.length} 个教学班 · 展开更多（剩余 {remainingClasses} 个）
                        </button>
                      </div>
                    )}
                  </div>
                  );
                })()}
              </div>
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
