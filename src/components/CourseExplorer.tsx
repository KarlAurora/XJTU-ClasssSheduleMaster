import { useMemo, useState } from 'react';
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
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import {
  COURSE_POOL_META,
  type CampusInfo,
  type CourseClass,
  type CourseGroup,
  type CoursePoolType,
} from '@shared/types';
import { evaluateCandidateAgainstPlan } from '@shared/conflictEngine';
import { dayLabel } from '@shared/scheduleParser';

export interface SlotFilter {
  dayOfWeek: number;
  period: number;
}

interface CourseExplorerProps {
  allCourses: CourseClass[];
  selectedClasses: CourseClass[];
  campuses: CampusInfo[];
  trainingPlanKeys: Set<string>;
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
}

type PoolFilter = 'ALL' | 'PRESELECTED' | CoursePoolType;

const POOL_TABS: Array<{ key: PoolFilter; label: string }> = [
  { key: 'ALL', label: '全部' },
  { key: 'TJKC', label: '主修推荐' },
  { key: 'FANKC', label: '方案内' },
  { key: 'FAWKC', label: '方案外跨选' },
  { key: 'XGXK', label: '基础通识' },
  { key: 'TYKC', label: '体育' },
  { key: 'MANUAL', label: '自定义' },
  { key: 'PRESELECTED', label: '系统已选' },
];

export function CourseExplorer({
  allCourses,
  selectedClasses,
  campuses,
  trainingPlanKeys,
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
}: CourseExplorerProps) {
  const [poolFilter, setPoolFilter] = useState<PoolFilter>('ALL');
  const [campusFilter, setCampusFilter] = useState<string>('ALL');
  const [onlyConflictFree, setOnlyConflictFree] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  // 统计各分类课程数
  const poolCounts = useMemo(() => {
    const counts: Record<PoolFilter, number> = {
      ALL: allCourses.length,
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
      if (c.isPreselected) counts.PRESELECTED++;
    }
    return counts;
  }, [allCourses]);

  // 过滤并按课程归组
  const groups = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    const map = new Map<string, CourseGroup>();

    for (const c of allCourses) {
      if (poolFilter === 'PRESELECTED') {
        if (!c.isPreselected) continue;
      } else if (poolFilter !== 'ALL' && c.classType !== poolFilter) {
        continue;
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

      if (kw) {
        const hay = [
          c.courseName,
          c.courseNumber,
          c.teacherName,
          c.teachingClassId,
          c.departmentName || '',
          c.teachingPlace,
          c.courseTypeName,
          c.campusName,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(kw)) continue;
      }

      if (onlyConflictFree) {
        const evalRes = evaluateCandidateAgainstPlan(c, selectedClasses, true);
        if (!evalRes.isSelected && evalRes.conflictsWith.length > 0) {
          continue;
        }
      }

      const existing = map.get(c.courseKey);
      if (existing) {
        existing.classes.push(c);
      } else {
        map.set(c.courseKey, {
          courseKey: c.courseKey,
          courseNumber: c.courseNumber,
          courseName: c.classType === 'TYKC' ? c.courseName.split('-')[0] || c.courseName : c.courseName,
          credit: c.credit,
          classType: c.classType,
          courseTypeName: c.courseTypeName,
          departmentName: c.departmentName || '',
          classes: [c],
        });
      }
    }

    // 排序：培养计划内/主修优先，其次按课程名
    const order: Record<CoursePoolType, number> = {
      TJKC: 0,
      FANKC: 1,
      FAWKC: 2,
      XGXK: 3,
      TYKC: 4,
      MANUAL: 5,
    };

    return Array.from(map.values()).sort((a, b) => {
      if (order[a.classType] !== order[b.classType]) {
        return order[a.classType] - order[b.classType];
      }
      return a.courseName.localeCompare(b.courseName, 'zh-CN');
    });
  }, [allCourses, poolFilter, campusFilter, slotFilter, searchKeyword, onlyConflictFree, selectedClasses]);

  const toggleExpand = (courseKey: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(courseKey)) next.delete(courseKey);
      else next.add(courseKey);
      return next;
    });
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

        {/* 选课池分类标签 */}
        <div className="flex flex-wrap gap-1">
          {POOL_TABS.filter((t) => t.key === 'ALL' || poolCounts[t.key] > 0).map((tab) => {
            const active = poolFilter === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setPoolFilter(tab.key)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                  active
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] tabular-nums ${
                    active ? 'text-blue-100' : 'text-slate-400'
                  }`}
                >
                  {poolCounts[tab.key]}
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
        {groups.length === 0 ? (
          <div className="py-16 text-center px-4">
            <p className="text-sm font-medium text-slate-500">没有符合筛选条件的课程</p>
            <p className="text-xs text-slate-400 mt-1">
              试试切换校区为「全部校区」、关闭「仅无冲突」或清空关键词
            </p>
          </div>
        ) : (
          groups.map((group) => {
            const meta = COURSE_POOL_META[group.classType];
            const selectedInGroup = group.classes.find((c) =>
              selectedClasses.some((s) => s.teachingClassId === c.teachingClassId),
            );
            const inPlanChecklist = trainingPlanKeys.has(group.courseKey);
            // 当用户搜索或空位过滤、或只有少量结果时自动展开，方便快速挑班
            const autoExpanded = Boolean(searchKeyword.trim() || slotFilter || groups.length <= 4);
            const isExpanded = expandedKeys.has(group.courseKey) || autoExpanded;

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
                  onClick={() => toggleExpand(group.courseKey)}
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
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: meta.bgLight,
                          color: meta.textDark,
                          border: `1px solid ${meta.borderLight}`,
                        }}
                      >
                        {meta.shortLabel}
                      </span>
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

                {/* 展开的教学班列表 */}
                {isExpanded && (
                  <div className="border-t border-slate-100 divide-y divide-slate-100 bg-slate-50/40">
                    {group.classes.map((cls) => {
                      const evalRes = evaluateCandidateAgainstPlan(cls, selectedClasses, true);
                      const isSelected = evalRes.isSelected;
                      const isSwitchCandidate = !isSelected && Boolean(evalRes.sameCourseSelectedId);
                      const hasConflict = !isSelected && evalRes.conflictsWith.length > 0;
                      const hasCrossCampus = !isSelected && evalRes.crossCampusWith.length > 0;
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
                              {/* 教师 + 体育项 + 校区 + 余量 */}
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800">
                                  <User className="w-3 h-3 text-slate-400" />
                                  {cls.teacherName || '教师待定'}
                                </span>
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
                                {isLiveConnected && cls.classType !== 'MANUAL' && (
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
                                    与《{evalRes.conflictsWith[0].courseName}》
                                    {evalRes.conflictsWith.length > 1
                                      ? `等 ${evalRes.conflictsWith.length} 门课`
                                      : ''}
                                    时间冲突
                                  </span>
                                </div>
                              )}
                              {!hasConflict && hasCrossCampus && (
                                <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  <span>
                                    与《{evalRes.crossCampusWith[0].classBName === cls.courseName
                                      ? evalRes.crossCampusWith[0].classAName
                                      : evalRes.crossCampusWith[0].classBName}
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
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
