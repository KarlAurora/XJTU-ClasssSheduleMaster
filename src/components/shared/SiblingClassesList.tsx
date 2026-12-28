import { AlertTriangle, ArrowRightLeft, Check } from 'lucide-react';
import { COURSE_POOL_META, type CourseClass } from '@shared/types';
import { evaluateCandidateAgainstPlan } from '@shared/conflictEngine';

interface SiblingClassesListProps {
  siblings: CourseClass[];
  selectedClasses: CourseClass[];
  onSwitchClass: (cls: CourseClass) => void;
}

/**
 * 同门课程平行教学班列表（含当前选中标记、冲突提示与一键换班）。
 */
export function SiblingClassesList({
  siblings,
  selectedClasses,
  onSwitchClass,
}: SiblingClassesListProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-slate-700">
          同门课全部教学班（共 {siblings.length} 个 · 点击一键换班）
        </span>
      </div>
      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
        {siblings.map((sibling) => {
          const siblingPoolMeta = COURSE_POOL_META[sibling.classType];
          const evaluation = evaluateCandidateAgainstPlan(sibling, selectedClasses, true);
          const isCurrentPicked = evaluation.isSelected;
          const hasConflict = !isCurrentPicked && evaluation.conflictsWith.length > 0;
          return (
            <div
              key={sibling.teachingClassId}
              className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                isCurrentPicked
                  ? 'bg-blue-50 border-blue-300'
                  : hasConflict
                    ? 'bg-rose-50/40 border-rose-200'
                    : 'bg-white border-slate-200'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-semibold text-slate-900">
                    {sibling.teacherName || '待定'}
                  </span>
                  <span
                    className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded border"
                    style={{
                      backgroundColor: siblingPoolMeta.bgLight,
                      color: siblingPoolMeta.textDark,
                      borderColor: siblingPoolMeta.borderLight,
                    }}
                  >
                    {siblingPoolMeta.shortLabel}
                  </span>
                  {sibling.sportName && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700">
                      {sibling.sportName}
                    </span>
                  )}
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                    {sibling.campusName}
                  </span>
                  {typeof sibling.capacity === 'number' && sibling.capacity > 0 && (
                    <span className="text-[10px] text-slate-500 tabular-nums">
                      {sibling.selectedCount ?? 0}/{sibling.capacity}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                  {sibling.classTime}
                  {sibling.teachingPlace ? ` · ${sibling.teachingPlace}` : ''}
                </div>
                {sibling.classGroup && (
                  <div className="text-[10.5px] text-slate-400 mt-0.5 truncate">
                    面向：{sibling.classGroup}
                  </div>
                )}
                {hasConflict && (
                  <div className="text-[10.5px] text-rose-600 mt-0.5 inline-flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" />
                    <span>与《{evaluation.conflictsWith[0].courseName}》冲突</span>
                  </div>
                )}
              </div>

              {isCurrentPicked ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold shrink-0">
                  <Check className="w-3 h-3" />
                  当前班
                </span>
              ) : (
                <button
                  onClick={() => onSwitchClass(sibling)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-semibold shrink-0 cursor-pointer"
                >
                  <ArrowRightLeft className="w-3 h-3" />
                  <span>切换到此班</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
