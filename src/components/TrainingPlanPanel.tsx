import { memo, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookMarked,
  CheckCircle2,
  Circle,
  GraduationCap,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { DEFAULT_CREDIT_GOAL } from '@shared/constants';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CourseClass,
  type CourseNature,
  type CoursePoolType,
  type MajorProgramPlan,
  type PlanAnalysis,
  type TrainingPlanEntry,
} from '@shared/types';
import { resolveCourseNature } from '@shared/courseClassification';
import { isCrossYearOrTermPlanScope } from '@shared/programPlan';
import type { CreditGoalConfig } from '../lib/storage';

const MIN_CREDIT_LIMIT = 10;
const MAX_CREDIT_LIMIT = 45;
const DEFAULT_CUSTOM_CREDIT = '2.0';

interface TrainingPlanPanelProps {
  trainingPlan: TrainingPlanEntry[];
  programPlan?: MajorProgramPlan;
  selectedClasses: CourseClass[];
  allCourses: CourseClass[];
  analysis: PlanAnalysis;
  creditGoal: CreditGoalConfig;
  isLiveConnected?: boolean;
  isSyncingProgramPlan?: boolean;
  onUpdateCreditGoal: (goal: CreditGoalConfig) => void;
  onToggleRequired: (courseKey: string) => void;
  onRemoveEntry: (courseKey: string) => void;
  onAddEntry: (entry: TrainingPlanEntry) => void;
  onJumpToCourse: (keyword: string, category?: CoursePoolType) => void;
  onJumpToFankc?: (crossYearOnly?: boolean) => void;
  onSyncTrainingPlan?: () => Promise<void>;
  onAutoScheduleFromPlan: (courseKeys: string[]) => void;
}

export const TrainingPlanPanel = memo(function TrainingPlanPanel({
  trainingPlan,
  programPlan,
  selectedClasses,
  allCourses,
  analysis,
  creditGoal,
  isLiveConnected = false,
  isSyncingProgramPlan = false,
  onUpdateCreditGoal,
  onToggleRequired,
  onRemoveEntry,
  onAddEntry,
  onJumpToCourse,
  onJumpToFankc,
  onSyncTrainingPlan,
  onAutoScheduleFromPlan,
}: TrainingPlanPanelProps) {
  const [isAddingTarget, setIsAddingTarget] = useState(false);
  const [draftCourseName, setDraftCourseName] = useState('');
  const [draftCredit, setDraftCredit] = useState(DEFAULT_CUSTOM_CREDIT);
  const [draftCategory, setDraftCategory] = useState<CoursePoolType>('FAWKC');
  const [draftNature, setDraftNature] = useState<CourseNature>('cross_elective');

  const selectedByCourseKey = useMemo(() => {
    const map = new Map<string, CourseClass>();
    for (const course of selectedClasses) map.set(course.courseKey, course);
    return map;
  }, [selectedClasses]);

  const classesByCourseKey = useMemo(() => {
    const map = new Map<string, CourseClass[]>();
    for (const course of allCourses) {
      const list = map.get(course.courseKey);
      if (list) list.push(course);
      else map.set(course.courseKey, [course]);
    }
    return map;
  }, [allCourses]);

  const requiredEntries = trainingPlan.filter((entry) => entry.required);
  const optionalEntries = trainingPlan.filter((entry) => !entry.required);
  const requiredScheduledCount = requiredEntries.filter((entry) =>
    selectedByCourseKey.has(entry.courseKey),
  ).length;

  const crossYearInPlanStats = useMemo(() => {
    const courseKeys = new Set<string>();
    let advanceCount = 0;
    let retakeCount = 0;
    for (const course of allCourses) {
      if (course.classType !== 'FANKC' || !isCrossYearOrTermPlanScope(course.planScope)) continue;
      if (courseKeys.has(course.courseKey)) continue;
      courseKeys.add(course.courseKey);
      if (course.planScope === 'advance') advanceCount++;
      else if (course.planScope === 'retake') retakeCount++;
    }
    return {
      totalCrossYearCourses: courseKeys.size,
      advanceCount,
      retakeCount,
    };
  }, [allCourses]);

  const { creditSummary } = analysis;
  const { byNature, byPool } = creditSummary;
  const maxReferenceCredits = Math.max(creditGoal.maxCredits, creditSummary.total, 1);
  const requiredTotalCredits = byNature.major_required + byNature.public_required;
  const majorReqPct = Math.min(100, (requiredTotalCredits / maxReferenceCredits) * 100);
  const majorElecPct = Math.min(
    100 - majorReqPct,
    (byNature.major_elective / maxReferenceCredits) * 100,
  );
  const genCorePct = Math.min(
    100 - majorReqPct - majorElecPct,
    (byNature.general_core / maxReferenceCredits) * 100,
  );
  const genElecPct = Math.min(
    100 - majorReqPct - majorElecPct - genCorePct,
    (byNature.general_elective / maxReferenceCredits) * 100,
  );
  const crossPct = Math.min(
    100 - majorReqPct - majorElecPct - genCorePct - genElecPct,
    ((byNature.cross_elective + byNature.unknown) / maxReferenceCredits) * 100,
  );

  const handleAddCustomTarget = () => {
    const trimmedName = draftCourseName.trim();
    if (!trimmedName) return;
    onAddEntry({
      courseKey: `PLAN-CUSTOM-${Date.now()}`,
      courseNumber: '',
      courseName: trimmedName,
      credit: Number(draftCredit) || 2,
      category: draftCategory,
      courseNature: draftNature,
      required: draftNature === 'major_required' || draftNature === 'public_required',
    });
    setDraftCourseName('');
    setIsAddingTarget(false);
  };

  const renderEntryCard = (entry: TrainingPlanEntry) => {
    const picked = selectedByCourseKey.get(entry.courseKey);
    const isConflicted = picked ? analysis.conflictingClassIds.has(picked.teachingClassId) : false;
    const matchedClasses = classesByCourseKey.get(entry.courseKey) ?? [];
    const poolMeta = COURSE_POOL_META[entry.category];
    const resolvedNature = picked
      ? resolveCourseNature(picked)
      : matchedClasses[0]
        ? resolveCourseNature(matchedClasses[0])
        : (entry.courseNature ?? 'unknown');
    const natureMeta = COURSE_NATURE_META[resolvedNature];

    return (
      <div
        key={entry.courseKey}
        className={`p-2.5 rounded-xl border transition bg-white ${
          isConflicted
            ? 'border-rose-300 bg-rose-50/30'
            : picked
              ? 'border-emerald-200/90'
              : 'border-slate-200/80 hover:border-blue-300'
        }`}
      >
        <div className="flex items-start gap-2">
          <div className="mt-0.5 shrink-0">
            {isConflicted ? (
              <AlertCircle className="w-4 h-4 text-rose-500" />
            ) : picked ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-500" />
            ) : (
              <Circle className="w-4 h-4 text-slate-300" />
            )}
          </div>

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
              <span className="text-xs font-semibold text-slate-900 truncate">
                {entry.courseName}
              </span>
              <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                {entry.credit} 分
              </span>
            </div>

            {picked ? (
              <p className="text-[11px] text-slate-600 mt-1 truncate">
                已排：{picked.teacherName} · {picked.classTime}
              </p>
            ) : (
              <p className="text-[11px] text-slate-400 mt-1">
                {matchedClasses.length > 0
                  ? `尚未排入 · 当前目录有 ${matchedClasses.length} 个可选教学班`
                  : '尚未在目录匹配到教学班，可点击检索或手动加课'}
              </p>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => onJumpToCourse(entry.courseName, entry.category)}
              className="px-2 py-1 rounded-md text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 transition cursor-pointer inline-flex items-center gap-0.5"
              title="跳转到选课目录挑班"
            >
              <Search className="w-3 h-3" />
              <span>{picked ? '换班' : '选班'}</span>
            </button>
            <button
              onClick={() => onToggleRequired(entry.courseKey)}
              className="px-1.5 py-1 rounded-md text-[10px] font-medium text-slate-500 hover:bg-slate-100 transition cursor-pointer"
              title={entry.required ? '转为选修/意向' : '设为本学期必排'}
            >
              {entry.required ? '必排' : '意向'}
            </button>
            <button
              onClick={() => onRemoveEntry(entry.courseKey)}
              className="p-1 rounded-md text-slate-300 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
              title="移出培养计划清单"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full min-h-0 overflow-y-auto p-3 space-y-3">
      <div className="p-3.5 rounded-xl bg-gradient-to-br from-slate-900 to-blue-950 text-white shadow-sm space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <BookMarked className="w-4 h-4 text-blue-300" />
            <span className="text-xs font-semibold text-blue-100">本学期学分规划</span>
          </div>
          <div className="flex items-center gap-1 text-[11px] text-blue-200">
            <span>上限</span>
            <input
              type="number"
              min={MIN_CREDIT_LIMIT}
              max={MAX_CREDIT_LIMIT}
              step={1}
              value={creditGoal.maxCredits}
              onChange={(e) =>
                onUpdateCreditGoal({
                  ...creditGoal,
                  maxCredits: Math.max(
                    MIN_CREDIT_LIMIT,
                    Number(e.target.value) || DEFAULT_CREDIT_GOAL.maxCredits,
                  ),
                })
              }
              className="w-11 px-1 py-0.5 text-center rounded bg-white/10 text-white border border-white/20 text-[11px] tabular-nums outline-none"
            />
            <span>分</span>
          </div>
        </div>

        <div className="flex items-baseline justify-between">
          <div>
            <span className="text-2xl font-bold tabular-nums">{creditSummary.total}</span>
            <span className="text-xs text-blue-200 ml-1">/ {creditGoal.maxCredits} 学分</span>
          </div>
          <span
            className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
              creditSummary.total > creditGoal.maxCredits
                ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                : creditSummary.total < creditGoal.minCredits
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                  : 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
            }`}
          >
            {creditSummary.total > creditGoal.maxCredits
              ? '超出学分上限'
              : creditSummary.total < creditGoal.minCredits
                ? `距建议最低 ${creditGoal.minCredits} 分还差 ${(creditGoal.minCredits - creditSummary.total).toFixed(1)}`
                : '学分结构合理'}
          </span>
        </div>

        <div className="h-2 rounded-full bg-white/15 overflow-hidden flex">
          <div
            className="bg-blue-400 transition-all duration-300"
            style={{ width: `${majorReqPct}%` }}
            title={`专业/公共必修: ${requiredTotalCredits.toFixed(1)} 学分`}
          />
          <div
            className="bg-teal-400 transition-all duration-300"
            style={{ width: `${majorElecPct}%` }}
            title={`专业选修: ${byNature.major_elective} 学分`}
          />
          <div
            className="bg-violet-400 transition-all duration-300"
            style={{ width: `${genCorePct}%` }}
            title={`通识核心: ${byNature.general_core} 学分`}
          />
          <div
            className="bg-fuchsia-400 transition-all duration-300"
            style={{ width: `${genElecPct}%` }}
            title={`通识选修: ${byNature.general_elective} 学分`}
          />
          <div
            className="bg-amber-400 transition-all duration-300"
            style={{ width: `${crossPct}%` }}
            title={`跨专业选修: ${byNature.cross_elective} 学分`}
          />
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-[10.5px] pt-0.5">
          <div className="bg-white/8 rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1 text-blue-200">
              <span className="w-2 h-2 rounded-full bg-blue-400" />
              <span>专业必修</span>
            </div>
            <div className="font-semibold tabular-nums mt-0.5">{byNature.major_required} 分</div>
          </div>
          <div className="bg-white/8 rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1 text-teal-200">
              <span className="w-2 h-2 rounded-full bg-teal-400" />
              <span>专业选修</span>
            </div>
            <div className="font-semibold tabular-nums mt-0.5">{byNature.major_elective} 分</div>
          </div>
          <div className="bg-white/8 rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1 text-violet-200">
              <span className="w-2 h-2 rounded-full bg-violet-400" />
              <span>通识核心</span>
            </div>
            <div className="font-semibold tabular-nums mt-0.5">{byNature.general_core} 分</div>
          </div>
          <div className="bg-white/8 rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1 text-fuchsia-200">
              <span className="w-2 h-2 rounded-full bg-fuchsia-400" />
              <span>通识选修</span>
            </div>
            <div className="font-semibold tabular-nums mt-0.5">{byNature.general_elective} 分</div>
          </div>
          <div className="bg-white/8 rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1 text-amber-200">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              <span>跨专业选修</span>
            </div>
            <div className="font-semibold tabular-nums mt-0.5">{byNature.cross_elective} 分</div>
          </div>
          <div className="bg-white/8 rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1 text-sky-200">
              <span className="w-2 h-2 rounded-full bg-sky-400" />
              <span>公共/体育</span>
            </div>
            <div className="font-semibold tabular-nums mt-0.5">{byNature.public_required} 分</div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-1.5 text-[10.5px] pt-1.5 border-t border-white/10 text-blue-100/90 flex-wrap">
          <span className="tabular-nums">
            主修推荐 <strong className="text-white">{byPool.TJKC}</strong>
          </span>
          <span className="text-white/30">|</span>
          <span className="tabular-nums text-emerald-300">
            方案内跨选 <strong>{byPool.FANKC}</strong>
          </span>
          <span className="text-white/30">|</span>
          <span className="tabular-nums text-amber-300">
            跨专业跨选 <strong>{byPool.FAWKC}</strong>
          </span>
          <span className="text-white/30">|</span>
          <span className="tabular-nums text-violet-200">
            通识 <strong>{byPool.XGXK}</strong>
          </span>
        </div>
      </div>

      {(programPlan || isLiveConnected) && (
        <div className="p-3 rounded-xl bg-emerald-50/80 border border-emerald-200/90 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-950">
                <GraduationCap className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="truncate">
                  {programPlan ? programPlan.planName : '完整专业培养方案（跨学年方案内跨选）'}
                </span>
              </div>
              <p className="text-[11px] text-emerald-800/90 mt-0.5 leading-relaxed">
                {programPlan
                  ? `已载入全学年 ${programPlan.courses.length} 门培养方案课程 · 本学期匹配到 ${crossYearInPlanStats.totalCrossYearCourses} 门可跨学年/跨学期修读方案课${
                      crossYearInPlanStats.advanceCount > 0
                        ? `（含提前修 ${crossYearInPlanStats.advanceCount} 门）`
                        : ''
                    }`
                  : '同步教务系统个人培养方案后，可将本学期开设的高/低年级本专业方案课自动归入「方案内跨选」'}
              </p>
            </div>
            {onSyncTrainingPlan && (
              <button
                type="button"
                disabled={isSyncingProgramPlan}
                onClick={() => void onSyncTrainingPlan()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-emerald-100/70 text-emerald-800 border border-emerald-300 text-[11px] font-semibold shrink-0 cursor-pointer transition disabled:opacity-60"
              >
                {isSyncingProgramPlan ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <RefreshCw className="w-3 h-3" />
                )}
                <span>{programPlan ? '刷新' : '同步方案'}</span>
              </button>
            )}
          </div>

          {programPlan && onJumpToFankc && (
            <button
              type="button"
              onClick={() => onJumpToFankc(crossYearInPlanStats.totalCrossYearCourses > 0)}
              className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition cursor-pointer"
            >
              <span>
                {crossYearInPlanStats.totalCrossYearCourses > 0
                  ? `浏览 ${crossYearInPlanStats.totalCrossYearCourses} 门跨学年方案内跨选课`
                  : '浏览方案内跨选目录'}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() =>
            onAutoScheduleFromPlan(
              requiredEntries
                .filter((entry) => (classesByCourseKey.get(entry.courseKey)?.length ?? 0) > 0)
                .map((entry) => entry.courseKey),
            )
          }
          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>用培养计划必排课智能排班</span>
        </button>

        <button
          onClick={() => setIsAddingTarget((prev) => !prev)}
          className="inline-flex items-center gap-1 py-2 px-2.5 rounded-lg text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>添加目标</span>
        </button>
      </div>

      {isAddingTarget && (
        <div className="p-3 rounded-xl bg-white border border-blue-200 shadow-xs space-y-2">
          <div className="text-xs font-semibold text-slate-800">添加个人计划目标课程</div>
          <input
            value={draftCourseName}
            onChange={(e) => setDraftCourseName(e.target.value)}
            placeholder="例如：概率论与数理统计 / 量化金融"
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg outline-none focus:border-blue-400"
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              value={draftCategory}
              onChange={(e) => setDraftCategory(e.target.value as CoursePoolType)}
              className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white outline-none"
            >
              <option value="TJKC">主修推荐</option>
              <option value="FANKC">方案内跨选</option>
              <option value="FAWKC">跨专业跨选（方案外）</option>
              <option value="XGXK">基础通识</option>
              <option value="TYKC">体育专项</option>
            </select>
            <select
              value={draftNature}
              onChange={(e) => setDraftNature(e.target.value as CourseNature)}
              className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white outline-none"
            >
              <option value="major_required">专业必修</option>
              <option value="major_elective">专业选修</option>
              <option value="general_core">通识核心</option>
              <option value="general_elective">通识选修</option>
              <option value="public_required">公共/体育必修</option>
              <option value="cross_elective">跨专业选修</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              step="0.5"
              min="0.5"
              max="10"
              value={draftCredit}
              onChange={(e) => setDraftCredit(e.target.value)}
              className="w-20 px-2 py-1.5 text-xs border border-slate-200 rounded-lg outline-none tabular-nums"
              placeholder="学分"
            />
            <span className="text-xs text-slate-400 flex-1">学分</span>
            <button
              onClick={handleAddCustomTarget}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 cursor-pointer"
            >
              添加
            </button>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-bold text-slate-700">
            本学期必排计划 ({requiredScheduledCount}/{requiredEntries.length})
          </span>
          <span className="text-[11px] text-slate-400">主修推荐 / 体育必修</span>
        </div>
        {requiredEntries.length === 0 ? (
          <p className="text-xs text-slate-400 px-1 py-2">暂无必排课程</p>
        ) : (
          requiredEntries.map(renderEntryCard)
        )}
      </div>

      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-bold text-slate-700">
            方案内选修 & 跨专业跨选意向 ({optionalEntries.length})
          </span>
          <span className="text-[11px] text-slate-400">可点击书签随时增减</span>
        </div>
        {optionalEntries.length === 0 ? (
          <p className="text-xs text-slate-400 px-1 py-2">
            在「选课目录」点击课程右侧书签图标，即可把心仪的方案内跨选/跨专业跨选课加入此清单
          </p>
        ) : (
          optionalEntries.map(renderEntryCard)
        )}
      </div>
    </div>
  );
});
