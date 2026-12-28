import { memo, useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CalendarPlus,
  Flag,
  Lock,
  Trash2,
  Unlock,
} from 'lucide-react';
import { VOLUNTEER_RANK_OPTIONS } from '@shared/constants';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CourseClass,
  type PlanAnalysis,
  type PlanSelection,
} from '@shared/types';
import {
  isPracticeOrInternshipCourse,
  isUnscheduledCourse,
  resolveCourseNature,
} from '@shared/courseClassification';
import { isCrossYearOrTermPlanScope, PLAN_SCOPE_META } from '@shared/programPlan';

interface SelectedListPanelProps {
  selections: PlanSelection[];
  courseMap: Map<string, CourseClass>;
  allCourses: CourseClass[];
  analysis: PlanAnalysis;
  onToggleLock: (teachingClassId: string) => void;
  onSetVolunteerRank: (teachingClassId: string, rank: string) => void;
  onRemoveClass: (teachingClassId: string) => void;
  onInspectClass: (cls: CourseClass) => void;
  onEditClassSchedule?: (cls: CourseClass) => void;
  onHoverClass: (cls: CourseClass | null) => void;
  onClearUnlocked: () => void;
}

export const SelectedListPanel = memo(function SelectedListPanel({
  selections,
  courseMap,
  allCourses,
  analysis,
  onToggleLock,
  onSetVolunteerRank,
  onRemoveClass,
  onInspectClass,
  onEditClassSchedule,
  onHoverClass,
  onClearUnlocked,
}: SelectedListPanelProps) {
  const selectedEntries = useMemo(
    () =>
      selections
        .map((selection) => ({ selection, course: courseMap.get(selection.teachingClassId) }))
        .filter(
          (entry): entry is { selection: PlanSelection; course: CourseClass } =>
            Boolean(entry.course),
        ),
    [selections, courseMap],
  );

  const siblingCountByCourseKey = useMemo(() => {
    const counts = new Map<string, number>();
    for (const course of allCourses) {
      counts.set(course.courseKey, (counts.get(course.courseKey) ?? 0) + 1);
    }
    return counts;
  }, [allCourses]);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-3 py-2.5 border-b border-slate-100 bg-white flex items-center justify-between shrink-0">
        <div>
          <span className="text-xs font-bold text-slate-800">
            当前方案已排 {selectedEntries.length} 个教学班
          </span>
          <span className="ml-2 text-xs font-semibold text-blue-600 tabular-nums">
            {analysis.creditSummary.total} 学分
          </span>
        </div>
        {selectedEntries.some((entry) => !entry.selection.locked) && (
          <button
            onClick={onClearUnlocked}
            className="text-[11px] font-medium text-slate-500 hover:text-rose-600 transition cursor-pointer"
          >
            清空未锁定
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {selectedEntries.length === 0 ? (
          <div className="py-16 text-center px-4">
            <p className="text-sm font-medium text-slate-500">当前方案暂无课程</p>
            <p className="text-xs text-slate-400 mt-1">
              切换到「选课目录」点选教学班，或点击顶部「智能排课」自动生成无冲突课表
            </p>
          </div>
        ) : (
          selectedEntries.map(({ selection, course }) => {
            const poolMeta = COURSE_POOL_META[course.classType];
            const natureMeta = COURSE_NATURE_META[resolveCourseNature(course)];
            const isConflicted = analysis.conflictingClassIds.has(course.teachingClassId);
            const alternativeCount = (siblingCountByCourseKey.get(course.courseKey) ?? 1) - 1;
            const isUnscheduled = isUnscheduledCourse(course);
            const isPractice = isPracticeOrInternshipCourse(course);
            const isCrossYear =
              course.classType === 'FANKC' && isCrossYearOrTermPlanScope(course.planScope);

            return (
              <div
                key={course.teachingClassId}
                onMouseEnter={() => onHoverClass(course)}
                onMouseLeave={() => onHoverClass(null)}
                onClick={() => onInspectClass(course)}
                className={`p-2.5 rounded-xl border bg-white transition cursor-pointer ${
                  isConflicted
                    ? 'border-rose-300 bg-rose-50/40'
                    : isUnscheduled
                      ? 'border-teal-200/90 bg-teal-50/20 hover:border-teal-400'
                      : 'border-slate-200/80 hover:border-blue-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: natureMeta.bgLight,
                          color: natureMeta.textDark,
                          border: `1px solid ${natureMeta.borderLight}`,
                        }}
                      >
                        {natureMeta.shortLabel}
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
                      {isUnscheduled && (
                        <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">
                          {isPractice ? '实习/未排节次' : '未排节次'}
                        </span>
                      )}
                      {course.hasManualSchedule && (
                        <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                          已补录时间
                        </span>
                      )}
                      {isCrossYear && course.planScope && (
                        <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                          {PLAN_SCOPE_META[course.planScope].shortLabel}
                          {course.planTermLabel ? ` · ${course.planTermLabel.split(' · ')[0]}` : ''}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {course.courseName}
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {course.credit}分
                      </span>
                      {isConflicted && (
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600 mt-1 truncate">
                      {course.teacherName || '教师待定'} · {course.campusName}
                    </p>
                    {isUnscheduled ? (
                      <p className="text-[11px] text-teal-700 mt-0.5 leading-snug">
                        {isPractice
                          ? `实习/实践预排课不走教务教室排课（${course.classTime}），已在课表顶部「未排固定节次」栏显示`
                          : `暂无固定上课节次（${course.classTime}），已在课表顶部栏显示`}
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                        {course.classTime}
                      </p>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => onToggleLock(course.teachingClassId)}
                      className={`p-1.5 rounded-lg transition cursor-pointer ${
                        selection.locked
                          ? 'bg-amber-50 text-amber-600 border border-amber-200'
                          : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                      }`}
                      title={
                        selection.locked
                          ? '已锁定（防止误删，智能排课固定保留）'
                          : '点击锁定该教学班'
                      }
                    >
                      {selection.locked ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5" />
                      )}
                    </button>

                    <button
                      disabled={Boolean(selection.locked)}
                      onClick={() => onRemoveClass(course.teachingClassId)}
                      className={`p-1.5 rounded-lg transition ${
                        selection.locked
                          ? 'text-slate-200 cursor-not-allowed'
                          : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer'
                      }`}
                      title={selection.locked ? '请先解锁后再移除' : '从当前方案移除'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div
                  className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between gap-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-1">
                    <Flag className="w-3 h-3 text-slate-400" />
                    <select
                      value={selection.volunteerRank || ''}
                      onChange={(e) => onSetVolunteerRank(course.teachingClassId, e.target.value)}
                      className="text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 outline-none focus:border-blue-400 cursor-pointer"
                    >
                      {VOLUNTEER_RANK_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-2">
                    {isUnscheduled && onEditClassSchedule && (
                      <button
                        onClick={() => onEditClassSchedule(course)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:text-teal-900 cursor-pointer"
                      >
                        <CalendarPlus className="w-3 h-3" />
                        <span>补录时间</span>
                      </button>
                    )}
                    {alternativeCount > 0 && (
                      <button
                        onClick={() => onInspectClass(course)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
                      >
                        <ArrowRightLeft className="w-3 h-3" />
                        <span>还有 {alternativeCount} 个平行班可切换</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});
