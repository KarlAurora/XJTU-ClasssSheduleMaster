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
import { formatPeGroupName, resolveCourseNature } from '@shared/courseClassification';
import type { SchedulerRequest, SchedulerResponse } from '../lib/scheduler.worker';

interface AutoSchedulerModalProps {
  open: boolean;
  allCourses: CourseClass[];
  lockedClasses: CourseClass[];
  campuses: CampusInfo[];
  initialCourseKeys: string[];
  onClose: () => void;
  onApplyToCurrent: (classes: CourseClass[]) => void;
  onSaveAsNewPlan: (name: string, classes: CourseClass[]) => void;
}

export function AutoSchedulerModal({
  open,
  allCourses,
  lockedClasses,
  campuses,
  initialCourseKeys,
  onClose,
  onApplyToCurrent,
  onSaveAsNewPlan,
}: AutoSchedulerModalProps) {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [prefs, setPrefs] = useState<SchedulerPreferences>({
    avoidEarlyMorning: true,
    avoidEvening: false,
    minimizeCrossCampus: true,
    preferCompactDays: true,
    avoidFullClasses: false,
    preferredCampus: '',
    maxResults: 6,
  });
  const [result, setResult] = useState<SchedulerResult | null>(null);
  const [solving, setSolving] = useState(false);
  const [solveError, setSolveError] = useState('');
  const workerRef = useRef<Worker | null>(null);

  const lockedKeys = useMemo(
    () => new Set(lockedClasses.map((c) => c.courseKey)),
    [lockedClasses],
  );

  // 记录本轮非纯教务来源的体育课程键，避免自动全选教务全校课表的跨年级 体育1~体育4
  const inStudentPlanPeKeys = useMemo(() => {
    const set = new Set<string>();
    for (const c of allCourses) {
      if (c.classType === 'TYKC' && (c.dataSource !== 'jwxt' || c.isPreselected)) {
        set.add(c.courseKey);
      }
    }
    return set;
  }, [allCourses]);

  // 所有可供排课器自动挑班的课程组
  const groups = useMemo(() => {
    const map = new Map<string, CourseGroup>();
    for (const c of allCourses) {
      if (lockedKeys.has(c.courseKey)) continue;
      const existing = map.get(c.courseKey);
      if (existing) {
        existing.classes.push(c);
      } else {
        map.set(c.courseKey, {
          courseKey: c.courseKey,
          courseNumber: c.courseNumber,
          courseName:
            c.classType === 'TYKC'
              ? formatPeGroupName(c.courseNumber, c.courseName, c.sportName) || c.courseName
              : c.courseName,
          credit: c.credit,
          classType: c.classType,
          courseTypeName: c.courseTypeName,
          courseNature: resolveCourseNature(c),
          departmentName: c.departmentName || '',
          classes: [c],
        });
      }
    }
    return Array.from(map.values());
  }, [allCourses, lockedKeys]);

  useEffect(() => {
    if (!open) return;
    const init = new Set(initialCourseKeys.filter((k) => !lockedKeys.has(k)));
    if (init.size === 0) {
      for (const g of groups) {
        if (
          g.classType === 'TJKC' ||
          (g.classType === 'TYKC' && inStudentPlanPeKeys.has(g.courseKey))
        ) {
          init.add(g.courseKey);
        }
      }
    }
    setSelectedKeys(init);
    setResult(null);
    setSolving(false);
  }, [open, initialCourseKeys, lockedKeys, groups, inStudentPlanPeKeys]);

  // Terminate a running search when the modal closes or its inputs change,
  // while keeping previously computed recommendations visible until re-run or modal reopen.
  useEffect(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setSolving(false);
    setSolveError('');
    if (!open) {
      setResult(null);
    }
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [open, groups, lockedClasses, selectedKeys, prefs]);

  if (!open) return null;

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSolve = () => {
    if (workerRef.current) return;
    const targetGroups = groups.filter((g) => selectedKeys.has(g.courseKey));
    setSolving(true);
    setResult(null);
    setSolveError('');
    try {
      const worker = new Worker(new URL('../lib/scheduler.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;
      const finish = () => {
        worker.terminate();
        if (workerRef.current !== worker) return false;
        workerRef.current = null;
        setSolving(false);
        return true;
      };
      worker.onmessage = ({ data }: MessageEvent<SchedulerResponse>) => {
        if (!finish()) return;
        if ('result' in data) setResult(data.result);
        else setSolveError(data.error);
      };
      worker.onerror = () => {
        if (finish()) setSolveError('排课计算失败，请重试');
      };
      worker.onmessageerror = () => {
        if (finish()) setSolveError('无法读取排课结果，请重试');
      };
      worker.postMessage({ lockedClasses, targetGroups, prefs } satisfies SchedulerRequest);
    } catch (err) {
      workerRef.current?.terminate();
      workerRef.current = null;
      setSolving(false);
      setSolveError(err instanceof Error ? err.message : '无法启动排课计算');
    }
  };

  const renderSolutionCard = (sol: SchedulerSolution, idx: number) => {
    const totalCredits =
      Math.round(sol.classes.reduce((acc, c) => acc + c.credit, 0) * 100) / 100;
    return (
      <div
        key={sol.id}
        className="p-3.5 rounded-xl border border-slate-200 bg-white hover:border-indigo-300 transition space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[11px] font-bold">
              推荐 #{idx + 1}
            </span>
            <span className="text-xs font-bold text-slate-800 tabular-nums">
              综合评分 {sol.score}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              · {sol.classes.length} 门 / {totalCredits} 学分
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => {
                onApplyToCurrent(sol.classes);
                onClose();
              }}
              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition cursor-pointer"
            >
              应用到当前方案
            </button>
            <button
              onClick={() => {
                onSaveAsNewPlan(`智能推荐 #${idx + 1}`, sol.classes);
                onClose();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition cursor-pointer"
            >
              <CopyPlus className="w-3.5 h-3.5" />
              <span>存为新方案</span>
            </button>
          </div>
        </div>

        {/* 指标徽章 */}
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span
            className={`px-2 py-0.5 rounded-md font-medium tabular-nums ${
              sol.metrics.earlyMorningCount === 0
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            早八 {sol.metrics.earlyMorningCount} 次
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-medium tabular-nums">
            晚课 {sol.metrics.eveningCount} 次
          </span>
          <span
            className={`px-2 py-0.5 rounded-md font-medium tabular-nums ${
              sol.metrics.crossCampusCount === 0
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-800'
            }`}
          >
            跨校区紧邻 {sol.metrics.crossCampusCount} 次
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-medium tabular-nums">
            每周上课 {sol.metrics.activeDays} 天
          </span>
          {sol.metrics.fullClassCount > 0 && (
            <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 font-medium tabular-nums">
              含 {sol.metrics.fullClassCount} 个已满班
            </span>
          )}
        </div>

        {/* 教学班组合清单 */}
        <div className="grid sm:grid-cols-2 gap-1.5 pt-1">
          {sol.classes.map((c) => {
            const meta = COURSE_POOL_META[c.classType];
            const isLocked = lockedClasses.some((l) => l.teachingClassId === c.teachingClassId);
            return (
              <div
                key={c.teachingClassId}
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-100 text-[11px]"
              >
                <div className="flex items-center gap-1 font-semibold text-slate-800">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: meta.color }}
                  />
                  <span className="truncate">{c.courseName}</span>
                  {isLocked && <Lock className="w-2.5 h-2.5 text-amber-600 shrink-0" />}
                </div>
                <div className="text-slate-500 truncate mt-0.5">
                  {c.teacherName} · {c.classTime}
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
          {/* 左侧：课程选择 + 偏好配置 */}
          <div className="md:col-span-5 p-4 overflow-y-auto space-y-4 bg-slate-50/50">
            {lockedClasses.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                  <Lock className="w-3.5 h-3.5" />
                  <span>已固定保留 {lockedClasses.length} 门锁定课程</span>
                </div>
                <div className="text-[11px] text-amber-800">
                  {lockedClasses.map((c) => `${c.courseName}(${c.teacherName})`).join('、')}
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
                {groups.map((g) => {
                  const checked = selectedKeys.has(g.courseKey);
                  const meta = COURSE_POOL_META[g.classType];
                  return (
                    <button
                      key={g.courseKey}
                      type="button"
                      onClick={() => toggleKey(g.courseKey)}
                      className={`w-full px-2.5 py-2 rounded-lg border text-left transition flex items-center justify-between gap-2 cursor-pointer ${
                        checked
                          ? 'bg-indigo-50/80 border-indigo-300'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                            checked
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {g.courseName}
                          </div>
                          <div className="text-[10.5px] text-slate-500">
                            {COURSE_NATURE_META[g.courseNature].shortLabel} · {meta.shortLabel} ·{' '}
                            {g.credit}分 · {g.classes.length}个班
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 排课偏好 */}
            <div className="space-y-2 pt-2 border-t border-slate-200">
              <div className="text-xs font-bold text-slate-800">排课评分偏好</div>
              <div className="space-y-1.5 text-xs">
                {[
                  { key: 'avoidEarlyMorning', label: '尽量避开早八（第 1-2 节）' },
                  { key: 'avoidEvening', label: '尽量避开晚课（第 9-11 节）' },
                  { key: 'minimizeCrossCampus', label: '尽量避免同日跨校区紧邻' },
                  { key: 'preferCompactDays', label: '尽量集中排课，留出整天空闲' },
                  { key: 'avoidFullClasses', label: '尽量避开当前已满的教学班' },
                ].map((item) => {
                  const k = item.key as keyof Pick<
                    SchedulerPreferences,
                    | 'avoidEarlyMorning'
                    | 'avoidEvening'
                    | 'minimizeCrossCampus'
                    | 'preferCompactDays'
                    | 'avoidFullClasses'
                  >;
                  return (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 text-slate-700 cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={prefs[k]}
                        onChange={(e) => setPrefs((p) => ({ ...p, [k]: e.target.checked }))}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}

                {campuses.length > 1 && (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-slate-600">优先校区</span>
                    <select
                      value={prefs.preferredCampus || ''}
                      onChange={(e) =>
                        setPrefs((p) => ({ ...p, preferredCampus: e.target.value }))
                      }
                      className="px-2 py-1 text-xs bg-white border border-slate-200 rounded-lg outline-none"
                    >
                      <option value="">不限校区</option>
                      {campuses.map((cp) => (
                        <option key={cp.code} value={cp.code}>
                          {cp.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            <button
              onClick={handleSolve}
              disabled={solving || (selectedKeys.size === 0 && lockedClasses.length === 0)}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition flex items-center justify-center gap-2 cursor-pointer"
            >
              {solving ? (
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

          {/* 右侧：求解结果 */}
          <div className="md:col-span-7 p-4 overflow-y-auto bg-white">
            {solveError ? (
              <div role="alert" className="p-4 text-sm text-rose-700">{solveError}</div>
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
                {result.solutions.map((sol, idx) => renderSolutionCard(sol, idx))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
