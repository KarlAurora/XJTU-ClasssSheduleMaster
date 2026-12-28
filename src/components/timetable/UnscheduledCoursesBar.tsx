import { Briefcase, CalendarPlus, Lock } from 'lucide-react';
import { COURSE_POOL_META, type CourseClass, type PlanSelection } from '@shared/types';
import { isPracticeOrInternshipCourse } from '@shared/courseClassification';

interface UnscheduledCoursesBarProps {
  unscheduledClasses: CourseClass[];
  selectionMetaMap: Map<string, PlanSelection>;
  onClickCourseBlock: (cls: CourseClass) => void;
  onEditCourseSchedule?: (cls: CourseClass) => void;
}

/**
 * 展示未排固定节次 / 实践实习类的已选预排课（不占周课表网格）。
 */
export function UnscheduledCoursesBar({
  unscheduledClasses,
  selectionMetaMap,
  onClickCourseBlock,
  onEditCourseSchedule,
}: UnscheduledCoursesBarProps) {
  if (unscheduledClasses.length === 0) return null;

  return (
    <div className="px-4 py-2 bg-teal-50/85 border-b border-teal-200/80 shrink-0">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-teal-900">
          <Briefcase className="w-3.5 h-3.5 text-teal-600 shrink-0" />
          <span>未排固定节次 / 实践实习课程（{unscheduledClasses.length} 门）</span>
          <span className="text-[11px] font-normal text-teal-700 hidden sm:inline">
            · 不走教务教室排课或暂未定节次，不占用下方周课表网格，点击可查看详情或手动补录时间
          </span>
        </div>
      </div>

      <div className="mt-1.5 flex items-center gap-2 flex-wrap">
        {unscheduledClasses.map((course) => {
          const poolMeta = COURSE_POOL_META[course.classType];
          const selMeta = selectionMetaMap.get(course.teachingClassId);
          const isPractice = isPracticeOrInternshipCourse(course);
          const timeHint =
            course.classTime && course.classTime !== '时间待定'
              ? course.classTime
              : isPractice
                ? '实习/实践 · 不走教务排课'
                : '时间待定';
          return (
            <div
              key={course.teachingClassId}
              onClick={() => onClickCourseBlock(course)}
              className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-lg bg-white border border-teal-200/90 hover:border-teal-400 shadow-2xs transition cursor-pointer text-[11.5px] max-w-full"
              title={`${course.courseName}（${course.credit}学分 · ${timeHint}）— 点击查看详情或补录上课时间`}
            >
              <span
                className="w-1.5 h-4 rounded-full shrink-0"
                style={{ backgroundColor: poolMeta.color }}
              />
              <span className="font-semibold text-slate-900 truncate max-w-[160px]">
                {course.courseName}
              </span>
              <span className="text-[10.5px] text-slate-500 tabular-nums shrink-0">
                {course.credit}分
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200/70 truncate max-w-[160px]">
                {timeHint}
              </span>
              {selMeta?.locked && <Lock className="w-3 h-3 text-amber-600 shrink-0" />}
              {onEditCourseSchedule && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditCourseSchedule(course);
                  }}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-semibold transition cursor-pointer shrink-0"
                  title="手动补录该课程的上课时间，以便显示在周课表网格中"
                >
                  <CalendarPlus className="w-3 h-3" />
                  <span>补录时间</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
