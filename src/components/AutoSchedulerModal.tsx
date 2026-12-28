import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CopyPlus,
  Loader2,
  Lock,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CampusInfo,
  type CourseClass,
  type CourseGroup,
  type SchedulerPreferences,
  type SchedulerResult,
  type SchedulerSolution,
} from '@shared/types';
import {
  collectInPlanPeCourseKeys,
  formatPeGroupName,
  resolveCourseNature,
} from '@shared/courseClassification';
import type { SchedulerRequest, SchedulerResponse } from '../lib/scheduler.worker';

const DEFAULT_SCHEDULER_PREFERENCES: SchedulerPreferences = {
  avoidEarlyMorning: true,
  avoidEvening: false,
  minimizeCrossCampus: true,
  preferCompactDays: true,
  avoidFullClasses: false,
  preferredCampus: '',
  maxResults: 6,
};

type BooleanPreferenceKey = keyof Pick<
  SchedulerPreferences,
  | 'avoidEarlyMorning'
  | 'avoidEvening'
  | 'minimizeCrossCampus'
  | 'preferCompactDays'
  | 'avoidFullClasses'
>;

const PREFERENCE_TOGGLE_ITEMS: ReadonlyArray<{ key: BooleanPreferenceKey; label: string }> = [
  { key: 'avoidEarlyMorning', label: '尽量避开早八（第 1-2 节）' },
  { key: 'avoidEvening', label: '尽量避开晚课（第 9-11 节）' },
  { key: 'minimizeCrossCampus', label: '尽量避免同日跨校区紧邻' },
  { key: 'preferCompactDays', label: '尽量集中排课，留出整天空闲' },
  { key: 'avoidFullClasses', label: '尽量避开当前已满的教学班' },
];

interface AutoSchedulerModalProps {
  allCourses: CourseClass[];
  lockedClasses: CourseClass[];
  campuses: CampusInfo[];
  initialCourseKeys: string[];
  onClose: () => void;
  onApplyToCurrent: (classes: CourseClass[]) => void;
  onSaveAsNewPlan: (name: string, classes: CourseClass[]) => void;
}

function buildInitialSelectedCourseKeys(
  initialCourseKeys: string[],
  lockedKeys: ReadonlySet<string>,
  groups: readonly CourseGroup[],
  inStudentPlanPeKeys: ReadonlySet<string>,
): Set<string> {
  const initialSet = new Set(initialCourseKeys.filter((key) => !lockedKeys.has(key)));
  if (initialSet.size > 0) return initialSet;

  for (const group of groups) {
    if (
      group.classType === 'TJKC' ||
      (group.classType === 'TYKC' && inStudentPlanPeKeys.has(group.courseKey))
    ) {
      initialSet.add(group.courseKey);
    }
  }
  return initialSet;
}

export function AutoSchedulerModal({
  allCourses,
  lockedClasses,
  campuses,
  initialCourseKeys,
  onClose,
  onApplyToCurrent,
  onSaveAsNewPlan,
}: AutoSchedulerModalProps) {
  const lockedKeys = useMemo(
    () => new Set(lockedClasses.map((course) => course.courseKey)),
    [lockedClasses],
  );
  const lockedIdSet = useMemo(
    () => new Set(lockedClasses.map((course) => course.teachingClassId)),
    [lockedClasses],
  );
  const inStudentPlanPeKeys = useMemo(() => collectInPlanPeCourseKeys(allCourses), [allCourses]);

  const groups = useMemo(() => {
    const groupMap = new Map<string, CourseGroup>();
    for (const course of allCourses) {
      if (lockedKeys.has(course.courseKey)) continue;
      const existing = groupMap.get(course.courseKey);
      if (existing) {
        existing.classes.push(course);
        continue;
      }
      groupMap.set(course.courseKey, {
        courseKey: course.courseKey,
        courseNumber: course.courseNumber,
        courseName:
          course.classType === 'TYKC'
            ? formatPeGroupName(course.courseNumber, course.courseName, course.sportName) ||
              course.courseName
            : course.courseName,
        credit: course.credit,
        classType: course.classType,
        courseTypeName: course.courseTypeName,
        courseNature: resolveCourseNature(course),
        departmentName: course.departmentName || '',
        classes: [course],
      });
    }
    return Array.from(groupMap.values());
  }, [allCourses, lockedKeys]);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() =>
    buildInitialSelectedCourseKeys(initialCourseKeys, lockedKeys, groups, inStudentPlanPeKeys),
  );
  const [preferences, setPreferences] = useState<SchedulerPreferences>(
    DEFAULT_SCHEDULER_PREFERENCES,
  );
  const [result, setResult] = useState<SchedulerResult | null>(null);
  const [isSolving, setIsSolving] = useState(false);
  const [solveError, setSolveError] = useState('');
  const workerRef = useRef<Worker | null>(null);

  // Terminate any active worker when inputs change or modal unmounts, preserving previous results until re-run.
  useEffect(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setIsSolving(false);
    setSolveError('');
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [groups, lockedClasses, selectedKeys, preferences]);

  const toggleCourseKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSolve = () => {
    if (workerRef.current) return;
    const targetGroups = groups.filter((group) => selectedKeys.has(group.courseKey));
    setIsSolving(true);
    setResult(null);
    setSolveError('');
    try {
      const worker = new Worker(new URL('../lib/scheduler.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;
      const finishWorker = () => {
        worker.terminate();
        if (workerRef.current !== worker) return false;
        workerRef.current = null;
        setIsSolving(false);
        return true;
      };
      worker.onmessage = ({ data }: MessageEvent<SchedulerResponse>) => {
        if (!finishWorker()) return;
        if ('result' in data) setResult(data.result);
        else setSolveError(data.error);
      };
      worker.onerror = () => {
        if (finishWorker()) setSolveError('排课计算失败，请重试');
      };
      worker.onmessageerror = () => {
        if (finishWorker()) setSolveError('无法读取排课结果，请重试');
      };
      worker.postMessage({
        lockedClasses,
        targetGroups,
        prefs: preferences,
      } satisfies SchedulerRequest);
    } catch (err) {
      workerRef.current?.terminate();
      workerRef.current = null;
      setIsSolving(false);
      setSolveError(err instanceof Error ? err.message : '无法启动排课计算');
    }
  };

  const renderSolutionCard = (solution: SchedulerSolution, index: number) => {
    const totalCredits =
      Math.round(solution.classes.reduce((sum, course) => sum + course.credit, 0) * 100) / 100;
    return (
      <div
        key={solution.id}
        className="p-3.5 rounded-xl border border-slate-200 bg-white hover:border-indigo-300 transition space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[11px] font-bold">
              推荐 #{index + 1}
            </span>
            <span className="text-xs font-bold text-slate-800 tabular-nums">
              综合评分 {solution.score}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              · {solution.classes.length} 门 / {totalCredits} 学分
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => {
                onApplyToCurrent(solution.classes);
                onClose();
              }}
              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition cursor-pointer"
            >
              应用到当前方案
            </button>
            <button
              onClick={() => {
                onSaveAsNewPlan(`智能推荐 #${index + 1}`, solution.classes);
                onClose();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition cursor-pointer"
            >
              <CopyPlus className="w-3.5 h-3.5" />
              <span>存为新方案</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span
            className={`px-2 py-0.5 rounded-md font-medium tabular-nums ${
              solution.metrics.earlyMorningCount === 0
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            早八 {solution.metrics.earlyMorningCount} 次
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-medium tabular-nums">
            晚课 {solution.metrics.eveningCount} 次
          </span>
          <span
            className={`px-2 py-0.5 rounded-md font-medium tabular-nums ${
              solution.metrics.crossCampusCount === 0
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-800'
            }`}
          >
            跨校区紧邻 {solution.metrics.crossCampusCount} 次
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-medium tabular-nums">
            每周上课 {solution.metrics.activeDays} 天
          </span>
          {solution.metrics.fullClassCount > 0 && (
            <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 font-medium tabular-nums">
              含 {solution.metrics.fullClassCount} 个已满班
            </span>
          )}
        </div>

        <div className="grid sm:grid-cols-2 gap-1.5 pt-1">
          {solution.classes.map((course) => {
            const poolMeta = COURSE_POOL_META[course.classType];
            const isLocked = lockedIdSet.has(course.teachingClassId);
            return (
              <div
                key={course.teachingClassId}
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-100 text-[11px]"
              >
                <div className="flex items-center gap-1 font-semibold text-slate-800">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: poolMeta.color }}
                  />
                  <span className="truncate">{course.courseName}</span>
                  {isLocked && <Lock className="w-2.5 h-2.5 text-amber-600 shrink-0" />}
                </div>
                <div className="text-slate-500 truncate mt-0.5">
                  {course.teacherName} · {course.classTime}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">智能无冲突排课求解器</h2>
              <p className="text-xs text-slate-500">
                勾选培养计划必修与心仪跨选课，自动搜索全部零冲突教学班组合并按作息偏好评分
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-slate-200 overflow-hidden">
          <div className="md:col-span-5 p-4 overflow-y-auto space-y-4 bg-slate-50/50">
            {lockedClasses.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                  <Lock className="w-3.5 h-3.5" />
                  <span>已固定保留 {lockedClasses.length} 门锁定课程</span>
                </div>
                <div className="text-[11px] text-amber-800">
                  {lockedClasses.map((course) => `${course.courseName}(${course.teacherName})`).join('、')}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  选择待排课程（已勾选 {selectedKeys.size} 门）
                </span>
                <button
                  onClick={() => setSelectedKeys(new Set())}
                  className="text-[11px] text-slate-500 hover:text-blue-600 cursor-pointer"
                >
                  清空
                </button>
              </div>

              <div className="space-y-1 max-h-60 overflow-y-auto pr-1">
                {groups.map((group) => {
                  const isChecked = selectedKeys.has(group.courseKey);
                  const poolMeta = COURSE_POOL_META[group.classType];
                  return (
                    <button
                      key={group.courseKey}
                      type="button"
                      onClick={() => toggleCourseKey(group.courseKey)}
                      className={`w-full px-2.5 py-2 rounded-lg border text-left transition flex items-center justify-between gap-2 cursor-pointer ${
                        isChecked
                          ? 'bg-indigo-50/80 border-indigo-300'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                            isChecked
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {isChecked && <Check className="w-3 h-3" />}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {group.courseName}
                          </div>
                          <div className="text-[10.5px] text-slate-500">
                            {COURSE_NATURE_META[group.courseNature].shortLabel} · {poolMeta.shortLabel} ·{' '}
                            {group.credit}分 · {group.classes.length}个班
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-200">
              <div className="text-xs font-bold text-slate-800">排课评分偏好</div>
              <div className="space-y-1.5 text-xs">
                {PREFERENCE_TOGGLE_ITEMS.map((item) => (
                  <label
                    key={item.key}
                    className="flex items-center gap-2 text-slate-700 cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={preferences[item.key]}
                      onChange={(e) =>
                        setPreferences((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>{item.label}</span>
                  </label>
                ))}

                {campuses.length > 1 && (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-slate-600">优先校区</span>
                    <select
                      value={preferences.preferredCampus || ''}
                      onChange={(e) =>
                        setPreferences((prev) => ({ ...prev, preferredCampus: e.target.value }))
                      }
                      className="px-2 py-1 text-xs bg-white border border-slate-200 rounded-lg outline-none"
                    >
                      <option value="">不限校区</option>
                      {campuses.map((campus) => (
                        <option key={campus.code} value={campus.code}>
                          {campus.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            <button
              onClick={handleSolve}
              disabled={isSolving || (selectedKeys.size === 0 && lockedClasses.length === 0)}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSolving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在搜索最优无冲突组合...</span>
                </>
              ) : (
                <>
                  <Wand2 className="w-4 h-4" />
                  <span>立即生成无冲突方案</span>
                </>
              )}
            </button>
          </div>

          <div className="md:col-span-7 p-4 overflow-y-auto bg-white">
            {solveError ? (
              <div role="alert" className="p-4 text-sm text-rose-700">
                {solveError}
              </div>
            ) : !result ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 py-12">
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-500 flex items-center justify-center mb-3">
                  <Wand2 className="w-6 h-6" />
                </div>
                <h3 className="text-sm font-bold text-slate-800">准备就绪</h3>
                <p className="text-xs text-slate-500 mt-1 max-w-sm leading-relaxed">
                  在左侧勾选本学期想一起上的主修课、方案内选修课与方案外跨选课，点击「立即生成无冲突方案」，系统会在毫秒级内为你找出最优排课组合。
                </p>
              </div>
            ) : result.solutions.length === 0 ? (
              <div className="p-5 rounded-xl bg-rose-50 border border-rose-200 space-y-2.5">
                <div className="flex items-center gap-2 text-sm font-bold text-rose-800">
                  <AlertTriangle className="w-5 h-5 text-rose-600" />
                  <span>
                    {result.truncated && !result.conflictPairs?.length
                      ? '已达搜索上限，尚未找到无冲突方案'
                      : '未找到完全无冲突的排课组合'}
                  </span>
                </div>
                <p className="text-xs text-rose-700 leading-relaxed">
                  {result.truncated && !result.conflictPairs?.length
                    ? '搜索空间较大已达安全节点上限，可先减少部分候选课程或放宽条件后重试。'
                    : result.unsolvableReason}
                </p>
                {result.conflictPairs && result.conflictPairs.length > 0 && (
                  <div className="pt-1 space-y-1">
                    <div className="text-[11px] font-semibold text-rose-800">冲突根因诊断：</div>
                    {result.conflictPairs.map((pair, idx) => (
                      <div
                        key={idx}
                        className="text-xs text-rose-700 bg-white/80 px-2.5 py-1.5 rounded-lg border border-rose-200"
                      >
                        《{pair.courseA}》与《{pair.courseB}》的所有候选教学班均存在时间重叠
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>
                    共探索到 <strong className="text-slate-800">{result.totalExplored}</strong>{' '}
                    种合法组合
                    {result.truncated ? '（已达搜索上限）' : ''}，以下为最优 Top{' '}
                    {result.solutions.length}：
                  </span>
                </div>
                {result.solutions.map((solution, idx) => renderSolutionCard(solution, idx))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
