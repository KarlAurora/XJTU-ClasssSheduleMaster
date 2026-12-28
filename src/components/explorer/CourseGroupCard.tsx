import {
  AlertTriangle,
  ArrowRightLeft,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  MapPin,
  Plus,
  RefreshCw,
  User,
  Users,
} from 'lucide-react';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CourseClass,
  type CourseGroup,
} from '@shared/types';
import {
  isPracticeOrInternshipCourse,
  isUnscheduledCourse,
} from '@shared/courseClassification';
import { isCrossYearOrTermPlanScope, PLAN_SCOPE_META } from '@shared/programPlan';
import { evaluateCandidateAgainstPlan } from '@shared/conflictEngine';
import {
  getOrIndexCourse,
  hasBitmaskOverlap,
  type SelectedOccupancy,
} from './useCourseExplorerGroups';

export const GROUP_CLASS_WINDOW = 40;

interface CourseGroupCardProps {
  group: CourseGroup;
  isExpanded: boolean;
  classLimit: number;
  selectedClasses: CourseClass[];
  selectedIdSet: ReadonlySet<string>;
  selectedOccupancy: SelectedOccupancy;
  isInTrainingPlan: boolean;
  isLiveConnected: boolean;
  refreshingId: string | null;
  onToggleExpand: () => void;
  onExpandMoreClasses: () => void;
  onToggleTrainingPlan: (cls: CourseClass) => void;
  onToggleCourseClass: (cls: CourseClass) => void;
  onHoverClass: (cls: CourseClass | null) => void;
  onInspectClass: (cls: CourseClass) => void;
  onRefreshCapacity: (e: React.MouseEvent, teachingClassId: string) => void;
}

function evaluateRowStatus(
  cls: CourseClass,
  isSelected: boolean,
  selectedClasses: CourseClass[],
  selectedOccupancy: SelectedOccupancy,
) {
  if (isSelected || selectedClasses.length === 0) {
    return { conflictsWith: [] as CourseClass[], crossCampusWith: [] as ReturnType<typeof evaluateCandidateAgainstPlan>['crossCampusWith'] };
  }
  const candSlots = getOrIndexCourse(cls).slots;
  const checkGrid =
    selectedOccupancy.gridExcludingKey.get(cls.courseKey) ?? selectedOccupancy.totalGrid;
  const hasBitOverlap = hasBitmaskOverlap(candSlots, checkGrid);
  const candCampus = (cls.campusName || cls.campus || '').trim();
  const mayCrossCampus =
    Boolean(candCampus) &&
    (selectedOccupancy.selectedCampusSet.size > 1 ||
      (selectedOccupancy.selectedCampusSet.size === 1 &&
        !selectedOccupancy.selectedCampusSet.has(candCampus)));

  if (!hasBitOverlap && !mayCrossCampus) {
    return { conflictsWith: [] as CourseClass[], crossCampusWith: [] as ReturnType<typeof evaluateCandidateAgainstPlan>['crossCampusWith'] };
  }
  const evaluation = evaluateCandidateAgainstPlan(cls, selectedClasses, true);
  return {
    conflictsWith: evaluation.conflictsWith,
    crossCampusWith: evaluation.crossCampusWith,
  };
}

/**
 * 选课目录单门课程组折叠卡片，内含分页展示的教学班行。
 */
export function CourseGroupCard({
  group,
  isExpanded,
  classLimit,
  selectedClasses,
  selectedIdSet,
  selectedOccupancy,
  isInTrainingPlan,
  isLiveConnected,
  refreshingId,
  onToggleExpand,
  onExpandMoreClasses,
  onToggleTrainingPlan,
  onToggleCourseClass,
  onHoverClass,
  onInspectClass,
  onRefreshCapacity,
}: CourseGroupCardProps) {
  const poolMeta = COURSE_POOL_META[group.classType];
  const natureMeta = COURSE_NATURE_META[group.courseNature];
  const hasInPlanCrossClass =
    group.classType !== 'FANKC' && group.classes.some((cls) => cls.classType === 'FANKC');
  const hasOutOfPlanCrossClass =
    group.classType !== 'FAWKC' && group.classes.some((cls) => cls.classType === 'FAWKC');
  const isAllFromJwxt = group.classes.every((cls) => cls.dataSource === 'jwxt');
  const groupPlanScope = group.classes.find(
    (cls) => cls.classType === 'FANKC' && isCrossYearOrTermPlanScope(cls.planScope),
  )?.planScope;
  const groupPlanTermLabel = group.classes.find((cls) => cls.planTermLabel)?.planTermLabel;
  const isAllUnscheduled = group.classes.every((cls) => isUnscheduledCourse(cls));
  const isPracticeGroup =
    isAllUnscheduled && group.classes.some((cls) => isPracticeOrInternshipCourse(cls));
  const selectedInGroup = group.classes.find((cls) => selectedIdSet.has(cls.teachingClassId));

  const displayedClasses =
    group.classes.length > classLimit ? group.classes.slice(0, classLimit) : group.classes;
  const remainingClasses = group.classes.length - displayedClasses.length;

  return (
    <div
      className={`rounded-xl border bg-white transition overflow-hidden ${
        selectedInGroup
          ? 'border-blue-300/90 shadow-xs'
          : 'border-slate-200/80 hover:border-slate-300'
      }`}
    >
      <div
        onClick={onToggleExpand}
        className="px-3 py-2.5 flex items-start gap-2 cursor-pointer select-none hover:bg-slate-50/80 transition"
      >
        <span className="mt-0.5 text-slate-400 shrink-0">
          {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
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
                backgroundColor: poolMeta.bgLight,
                color: poolMeta.textDark,
              }}
            >
              {poolMeta.shortLabel}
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
            {isAllUnscheduled && (
              <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">
                {isPracticeGroup ? '实习/未排节次' : '未排节次'}
              </span>
            )}
            {isAllFromJwxt && group.classType !== 'TYKC' && (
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
            <span className="font-semibold text-slate-700 tabular-nums">{group.credit} 学分</span>
            {group.courseNumber && (
              <span className="font-mono text-[10.5px] text-slate-400">{group.courseNumber}</span>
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
            isInTrainingPlan
              ? 'text-amber-600 bg-amber-50 hover:bg-amber-100'
              : 'text-slate-300 hover:text-amber-600 hover:bg-slate-100'
          }`}
          title={
            isInTrainingPlan ? '已加入培养计划追踪清单（点击移出）' : '加入培养计划追踪清单'
          }
        >
          {isInTrainingPlan ? (
            <BookmarkCheck className="w-4 h-4" />
          ) : (
            <Bookmark className="w-4 h-4" />
          )}
        </button>
      </div>

      {isExpanded && (
        <div className="border-t border-slate-100 divide-y divide-slate-100 bg-slate-50/40">
          {displayedClasses.map((cls) => {
            const clsPoolMeta = COURSE_POOL_META[cls.classType];
            const isSelected = selectedIdSet.has(cls.teachingClassId);
            const sameCourseSelectedId = isSelected
              ? null
              : (selectedOccupancy.selectedByCourseKey.get(cls.courseKey) ?? null);
            const isSwitchCandidate = !isSelected && Boolean(sameCourseSelectedId);
            const { conflictsWith, crossCampusWith } = evaluateRowStatus(
              cls,
              isSelected,
              selectedClasses,
              selectedOccupancy,
            );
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
                        isCrossYearOrTermPlanScope(cls.planScope) && (
                          <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                            {PLAN_SCOPE_META[cls.planScope].shortLabel}
                            {cls.planTermLabel ? ` · ${cls.planTermLabel.split(' · ')[0]}` : ''}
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
                      {isLiveConnected &&
                        cls.classType !== 'MANUAL' &&
                        cls.dataSource !== 'jwxt' && (
                          <button
                            onClick={(e) => onRefreshCapacity(e, cls.teachingClassId)}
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

                    {cls.classGroup && (
                      <div className="flex items-start gap-1 text-[10.5px] text-slate-500">
                        <Users className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                        <span className="truncate">面向：{cls.classGroup}</span>
                      </div>
                    )}

                    <div className="flex items-start gap-1 text-[11px] text-slate-600">
                      <Clock className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                      <span className="leading-snug">{cls.classTime}</span>
                    </div>

                    {cls.teachingPlace && (
                      <div className="flex items-start gap-1 text-[11px] text-slate-500">
                        <MapPin className="w-3 h-3 text-slate-400 mt-0.5 shrink-0" />
                        <span className="truncate">{cls.teachingPlace}</span>
                      </div>
                    )}

                    {hasConflict && (
                      <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>
                          与《{conflictsWith[0].courseName}》
                          {conflictsWith.length > 1 ? `等 ${conflictsWith.length} 门课` : ''}
                          时间冲突
                        </span>
                      </div>
                    )}
                    {!hasConflict && hasCrossCampus && (
                      <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>
                          与《
                          {crossCampusWith[0].classBName === cls.courseName
                            ? crossCampusWith[0].classAName
                            : crossCampusWith[0].classBName}
                          》跨校区紧邻
                        </span>
                      </div>
                    )}
                  </div>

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
                  onExpandMoreClasses();
                }}
                className="px-3 py-1 rounded-md text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200/80 transition cursor-pointer"
              >
                已展示 {displayedClasses.length} / {group.classes.length} 个教学班 ·
                展开更多（剩余 {remainingClasses} 个）
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
