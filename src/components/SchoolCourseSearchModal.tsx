import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CalendarPlus,
  Check,
  Clock,
  Filter,
  Globe,
  Loader2,
  MapPin,
  Plus,
  Search,
  Sparkles,
  User,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import {
  COURSE_NATURE_META,
  type CampusInfo,
  type CourseClass,
  type DepartmentOption,
  type ElectiveCategoryOption,
  type MajorProgramPlan,
  type TermOption,
} from '@shared/types';
import { resolveCourseNature } from '@shared/courseClassification';
import {
  buildProgramPlanCourseIndex,
  classifyPlanScope,
  PLAN_SCOPE_META,
} from '@shared/programPlan';
import { evaluateCandidateAgainstPlan } from '@shared/conflictEngine';
import { createDemoSchoolCourses } from '@shared/demoData';
import { DAY_LABELS } from '@shared/scheduleParser';
import { xkfwApi } from '../lib/api';
import { inferTermCodeFromBatch } from '@shared/termCode';
import type { SlotFilter } from './CourseExplorer';

interface SchoolCourseSearchModalProps {
  open: boolean;
  allowDemoImport: boolean;
  batchName: string;
  batchCode: string;
  defaultTermCode?: string;
  selectedClasses: CourseClass[];
  existingCourseIds: Set<string>;
  inPlanCourseNumbers: Set<string>;
  programPlan?: MajorProgramPlan;
  slotFilter: SlotFilter | null;
  onClose: () => void;
  onOpenConnectJwxt: () => void;
  onImportCrossCourse: (
    cls: CourseClass,
    addToPlan: boolean,
    targetPool?: 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC',
  ) => void;
}

type CategoryFilter = 'all' | 'non_public' | 'pe' | '07' | '06' | '08';

const DEMO_TERMS: TermOption[] = [
  { code: '2025-2026-2', name: '2025-2026学年 第二学期（演示全校课表）' },
];

const DEMO_CAMPUSES: CampusInfo[] = [
  { code: '1', name: '兴庆校区' },
  { code: '2', name: '雁塔校区' },
  { code: '3', name: '曲江校区' },
  { code: '5', name: '创新港校区' },
];

export function SchoolCourseSearchModal({
  open,
  allowDemoImport,
  batchName,
  batchCode,
  defaultTermCode,
  selectedClasses,
  existingCourseIds,
  inPlanCourseNumbers,
  programPlan,
  slotFilter,
  onClose,
  onOpenConnectJwxt,
  onImportCrossCourse,
}: SchoolCourseSearchModalProps) {
  const [mode, setMode] = useState<'checking' | 'live' | 'demo'>('checking');
  const demoPreviewOnly = mode === 'demo' && !allowDemoImport;
  const [needsSafetyVerify, setNeedsSafetyVerify] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [poolChoiceById, setPoolChoiceById] = useState<Record<string, 'FANKC' | 'FAWKC'>>({});

  // 元数据
  const [terms, setTerms] = useState<TermOption[]>(DEMO_TERMS);
  const [termCode, setTermCode] = useState('2025-2026-2');
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [campuses, setCampuses] = useState<CampusInfo[]>(DEMO_CAMPUSES);
  const [electiveCategories, setElectiveCategories] = useState<ElectiveCategoryOption[]>([
    { code: '07', name: '基础通识类核心课' },
    { code: '06', name: '基础通识类选修课' },
    { code: '08', name: '钱学森学院特色课' },
  ]);

  // 检索条件
  const [courseName, setCourseName] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [teacher, setTeacher] = useState('');
  const [className, setClassName] = useState('');
  const [departmentCode, setDepartmentCode] = useState('');
  const [campusCode, setCampusCode] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [weekday, setWeekday] = useState<number>(0);
  const [startSection, setStartSection] = useState<number>(0);
  const [endSection, setEndSection] = useState<number>(0);
  const [onlyConflictFree, setOnlyConflictFree] = useState(false);

  // 结果与分页
  const [results, setResults] = useState<CourseClass[]>([]);
  const [totalSize, setTotalSize] = useState(0);
  const [page, setPage] = useState(1);
  const [hasSearched, setHasSearched] = useState(false);
  const pageSize = 30;

  const demoCatalog = useMemo(() => createDemoSchoolCourses(), []);
  const programPlanIndex = useMemo(
    () => buildProgramPlanCourseIndex(programPlan),
    [programPlan],
  );

  // 关键：所有 Hooks 必须声明在任何条件 return 之前，避免 React Hooks 数量变化引发白屏
  const displayedResults = useMemo(() => {
    if (!onlyConflictFree) return results;
    return results.filter((cls) => {
      const ev = evaluateCandidateAgainstPlan(cls, selectedClasses, true);
      return ev.isSelected || ev.conflictsWith.length === 0;
    });
  }, [results, onlyConflictFree, selectedClasses]);

  // 打开弹窗时探测教务系统 SSO 状态（如果已通过统一认证登录，可免密自动 SSO 进入 jwxt！）
  useEffect(() => {
    if (!open) return;
    setError('');
    setNeedsSafetyVerify(false);
    setMode('checking');
    if (slotFilter) {
      setWeekday(slotFilter.dayOfWeek);
      setStartSection(slotFilter.period);
      setEndSection(slotFilter.period);
    }

    let cancelled = false;
    (async () => {
      try {
        const st = await xkfwApi.jwxtEnsureSso();
        if (cancelled) return;
        if (st.needsSafetyVerify) {
          setNeedsSafetyVerify(true);
        }
        if (st.ready) {
          const meta = await xkfwApi.jwxtMeta();
          if (cancelled) return;
          setTerms(meta.terms.length > 0 ? meta.terms : DEMO_TERMS);
          const preferredTerm =
            defaultTermCode &&
            (meta.terms.length === 0 || meta.terms.some((t) => t.code === defaultTermCode))
              ? defaultTermCode
              : inferTermCodeFromBatch(batchName, batchCode, meta.terms, meta.currentTerm);
          setTermCode(preferredTerm || meta.terms[0]?.code || '2025-2026-2');
          setDepartments(meta.departments);
          setCampuses(meta.campuses.length > 0 ? meta.campuses : DEMO_CAMPUSES);
          if (meta.electiveCategories.length > 0) {
            setElectiveCategories(meta.electiveCategories);
          }
          setMode('live');
          return;
        }
      } catch {
        // 后端未登录或未启动 -> 自动提供演示模式预览 + 一键登录入口
      }

      if (!cancelled) {
        setTerms(DEMO_TERMS);
        setTermCode(DEMO_TERMS[0].code);
        const demoDepts = Array.from(
          new Set(demoCatalog.map((c) => c.departmentName).filter(Boolean) as string[]),
        )
          .sort((a, b) => a.localeCompare(b, 'zh-CN'))
          .map((name) => ({ code: name, name }));
        setDepartments(demoDepts);
        setCampuses(DEMO_CAMPUSES);
        setMode('demo');
        setResults(demoCatalog);
        setTotalSize(demoCatalog.length);
        setHasSearched(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, slotFilter, demoCatalog, batchName, batchCode, defaultTermCode]);

  if (!open) return null;

  const runDemoSearch = () => {
    const kwName = courseName.trim().toLowerCase();
    const kwCode = courseCode.trim().toLowerCase();
    const kwTeacher = teacher.trim().toLowerCase();
    const kwClass = className.trim().toLowerCase();

    const filtered = demoCatalog.filter((c) => {
      if (kwName && !c.courseName.toLowerCase().includes(kwName)) return false;
      if (kwCode && !c.courseNumber.toLowerCase().includes(kwCode)) return false;
      if (kwTeacher && !c.teacherName.toLowerCase().includes(kwTeacher)) return false;
      if (kwClass && !(c.classGroup || '').toLowerCase().includes(kwClass)) return false;
      if (departmentCode && c.departmentName !== departmentCode) return false;
      if (campusCode && c.campus !== campusCode) return false;
      if (categoryFilter === 'non_public' && (c.classType === 'XGXK' || c.classType === 'TYKC')) {
        return false;
      }
      if (categoryFilter === 'pe' && c.classType !== 'TYKC') return false;
      if (categoryFilter === '07' && resolveCourseNature(c) !== 'general_core') return false;
      if (categoryFilter === '06' && resolveCourseNature(c) !== 'general_elective') return false;
      if (weekday > 0) {
        const hit = c.sessions.some((s) => {
          if (s.dayOfWeek !== weekday) return false;
          if (startSection > 0 && s.endPeriod < startSection) return false;
          if (endSection > 0 && s.startPeriod > endSection) return false;
          return true;
        });
        if (!hit) return false;
      }
      return true;
    });

    setResults(filtered);
    setTotalSize(filtered.length);
    setPage(1);
    setHasSearched(true);
  };

  const runLiveSearch = async (targetPage = 1) => {
    if (!termCode) {
      setError('请选择查询学期');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const isPublicElective =
        categoryFilter === 'non_public'
          ? false
          : categoryFilter === 'all' || categoryFilter === 'pe'
            ? null
            : true;
      const electiveCategoryCode =
        categoryFilter === '06' || categoryFilter === '07' || categoryFilter === '08'
          ? categoryFilter
          : undefined;
      const matchedPeDept =
        categoryFilter === 'pe' && !departmentCode
          ? departments.find((d) => /体育/.test(d.name))?.code
          : undefined;

      const res = await xkfwApi.jwxtSearchCourses({
        termCode,
        courseName:
          courseName.trim() ||
          (categoryFilter === 'pe' && !departmentCode && !matchedPeDept ? '体育' : undefined),
        courseCode: courseCode.trim() || undefined,
        teacher: teacher.trim() || undefined,
        departmentCode: departmentCode || matchedPeDept || undefined,
        className: className.trim() || undefined,
        campusCode: campusCode || undefined,
        isPublicElective,
        electiveCategoryCode,
        weekday: weekday || undefined,
        startSection: startSection || undefined,
        endSection: endSection || undefined,
        page: targetPage,
        pageSize,
      });

      setResults(res.courses);
      setTotalSize(res.totalSize);
      setPage(res.pageNumber);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '全校开课查询失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'live') {
      void runLiveSearch(1);
    } else {
      runDemoSearch();
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalSize / pageSize));

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Globe className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-slate-900">
                  全校开课检索 · 提前跨选规划
                </h2>
                {mode === 'live' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <Wifi className="w-3 h-3" />
                    已直连教务系统 (jwxt.xjtu.edu.cn)
                  </span>
                )}
                {mode === 'demo' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                    演示全校课表
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                直查本科教务系统全校开课表，支持自由选择按「方案内跨选」或「跨专业跨选」导入目录并提前检验时间冲突
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 未实连教务系统时的引导条 */}
        {mode === 'demo' && (
          <div className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-between gap-3 flex-wrap text-xs text-blue-900 shrink-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600 shrink-0" />
              <span>
                {needsSafetyVerify ? (
                  <>
                    您已完成统一身份认证，但教务全校课表需要<strong>一次短信/邮箱二次验证（免重输密码）</strong>即可解锁真实全校开课检索。
                  </>
                ) : (
                  <>
                    当前为<strong>演示全校课表</strong>。通过统一身份认证登录后，即可自动打通选课系统与教务全校课表，直接合并并检索下学期全校开课。
                  </>
                )}
              </span>
              {demoPreviewOnly && <span>演示课程不可加入真实工作区。</span>}
            </div>
            <button
              onClick={() => {
                onClose();
                onOpenConnectJwxt();
              }}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
            >
              {needsSafetyVerify ? '完成教务二次验证' : '统一登录并同步课表'}
            </button>
          </div>
        )}

        {error && (
          <div className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-xs text-rose-700 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* 检索表单 */}
        <form
          onSubmit={handleSubmit}
          className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/70 space-y-2.5 shrink-0"
        >
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
            <select
              value={termCode}
              onChange={(e) => setTermCode(e.target.value)}
              className="col-span-2 md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400 font-medium text-slate-800"
              title="选择查询学期（可提前选下学期）"
            >
              <option value="" disabled>请选择查询学期</option>
              {terms.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.name}
                </option>
              ))}
            </select>

            <input
              value={courseName}
              onChange={(e) => setCourseName(e.target.value)}
              placeholder="课程名称（如：随机过程 / 金融）"
              className="col-span-2 md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400"
            />

            <input
              value={teacher}
              onChange={(e) => setTeacher(e.target.value)}
              placeholder="授课教师"
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400"
            />

            <input
              value={courseCode}
              onChange={(e) => setCourseCode(e.target.value)}
              placeholder="课程号（选填）"
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400 font-mono"
            />
          </div>

          <div className="grid grid-cols-2 md:grid-cols-12 gap-2 items-center">
            <select
              value={departmentCode}
              onChange={(e) => setDepartmentCode(e.target.value)}
              className="col-span-2 md:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400 text-slate-700"
            >
              <option value="">全部开课学院</option>
              {departments.map((d) => (
                <option key={d.code} value={d.code}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              value={campusCode}
              onChange={(e) => setCampusCode(e.target.value)}
              className="md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400 text-slate-700"
            >
              <option value="">全部校区</option>
              {campuses.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
              className="md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400 text-slate-700"
            >
              <option value="all">全部课程类别</option>
              <option value="non_public">专业课（跨专业首选）</option>
              <option value="pe">体育专项（体育中心/学院）</option>
              {electiveCategories.map((ec) => (
                <option key={ec.code} value={ec.code}>
                  {ec.name}
                </option>
              ))}
            </select>

            <div className="col-span-2 md:col-span-3 flex items-center gap-1">
              <select
                value={weekday}
                onChange={(e) => setWeekday(Number(e.target.value))}
                className="flex-1 px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none"
              >
                <option value={0}>任意星期</option>
                {DAY_LABELS.map((lbl, idx) => (
                  <option key={idx} value={idx + 1}>
                    {lbl}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={0}
                max={11}
                value={startSection || ''}
                onChange={(e) => setStartSection(Number(e.target.value) || 0)}
                placeholder="起节"
                className="w-12 px-1.5 py-1.5 text-xs text-center bg-white border border-slate-200 rounded-lg outline-none tabular-nums"
              />
              <span className="text-xs text-slate-400">-</span>
              <input
                type="number"
                min={0}
                max={11}
                value={endSection || ''}
                onChange={(e) => setEndSection(Number(e.target.value) || 0)}
                placeholder="止节"
                className="w-12 px-1.5 py-1.5 text-xs text-center bg-white border border-slate-200 rounded-lg outline-none tabular-nums"
              />
            </div>

            <button
              type="submit"
              disabled={loading || mode === 'checking'}
              className="col-span-2 md:col-span-2 py-1.5 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
            >
              {loading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Search className="w-3.5 h-3.5" />
              )}
              <span>检索全校开课</span>
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5 text-[11px]">
            <div className="flex items-center gap-2">
              <input
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                placeholder="按面向行政班筛选（如：数学 / 计算机23）"
                className="w-56 px-2.5 py-1 text-[11px] bg-white border border-slate-200 rounded-md outline-none focus:border-blue-400"
              />
              <button
                type="button"
                onClick={() => setOnlyConflictFree((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium border transition cursor-pointer ${
                  onlyConflictFree
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Filter className="w-3 h-3" />
                <span>仅看与当前课表无冲突</span>
              </button>
            </div>

            {hasSearched && (
              <span className="text-slate-500 tabular-nums">
                匹配 <strong>{totalSize}</strong> 个教学班（本页显示 {displayedResults.length} 条）
              </span>
            )}
          </div>
        </form>

        {/* 结果列表 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2 bg-white">
          {mode === 'checking' ? (
            <div className="py-16 flex flex-col items-center justify-center text-slate-500 gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
              <span className="text-xs">正在尝试复用统一认证会话连接教务系统...</span>
            </div>
          ) : !hasSearched ? (
            <div className="py-16 text-center text-slate-500 space-y-1.5">
              <p className="text-sm font-semibold text-slate-700">
                输入课程名、学院或星期节次，点击「检索全校开课」
              </p>
              <p className="text-xs text-slate-400">
                已直连教务系统，可提前查询第二轮才开放跨选的任意专业课程与通识课
              </p>
            </div>
          ) : displayedResults.length === 0 ? (
            <div className="py-16 text-center text-slate-500 space-y-1">
              <p className="text-sm font-medium">未查询到符合条件的教学班</p>
              <p className="text-xs text-slate-400">
                可放宽筛选条件、切换学期或关闭「仅看无冲突」重试
              </p>
            </div>
          ) : (
            displayedResults.map((cls) => {
              const isPe = cls.classType === 'TYKC';
              const isGeneral = cls.classType === 'XGXK';
              const normalizedCno = cls.courseNumber ? cls.courseNumber.trim().toUpperCase() : '';
              const matchedPlanCourse = normalizedCno ? programPlanIndex.get(normalizedCno) : undefined;
              const matchedScopeInfo = matchedPlanCourse
                ? classifyPlanScope(matchedPlanCourse, termCode, programPlan?.grade)
                : null;
              const isAutoInPlan =
                !isPe &&
                !isGeneral &&
                Boolean(
                  matchedPlanCourse ||
                    (normalizedCno && inPlanCourseNumbers.has(normalizedCno)),
                );
              const selectedTargetPool: 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC' = isPe
                ? 'TYKC'
                : isGeneral
                  ? 'XGXK'
                  : poolChoiceById[cls.teachingClassId] ?? (isAutoInPlan ? 'FANKC' : 'FAWKC');
              const nature = resolveCourseNature(cls);
              const natureMeta = COURSE_NATURE_META[nature];
              const ev = evaluateCandidateAgainstPlan(cls, selectedClasses, true);
              const inCatalog = existingCourseIds.has(cls.teachingClassId);
              const hasConflict = !ev.isSelected && ev.conflictsWith.length > 0;
              const hasCrossCampus = !ev.isSelected && ev.crossCampusWith.length > 0;

              return (
                <div
                  key={cls.teachingClassId}
                  className={`p-3 rounded-xl border transition ${
                    ev.isSelected
                      ? 'bg-blue-50/60 border-blue-300'
                      : hasConflict
                        ? 'bg-rose-50/30 border-rose-200/80'
                        : 'bg-white border-slate-200 hover:border-blue-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isPe ? (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700 border border-cyan-200">
                            体育专项
                          </span>
                        ) : isGeneral ? (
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
                        ) : selectedTargetPool === 'FANKC' ? (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                            {matchedScopeInfo
                              ? `方案内跨选 · ${PLAN_SCOPE_META[matchedScopeInfo.planScope].shortLabel}${
                                  matchedScopeInfo.planTermLabel
                                    ? `（${matchedScopeInfo.planTermLabel.split(' · ')[0]}）`
                                    : ''
                                }`
                              : isAutoInPlan
                                ? '方案内跨选（命中培养方案）'
                                : '方案内跨选'}
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                            跨专业跨选（方案外）
                          </span>
                        )}
                        {cls.sportName && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-100/70 text-cyan-800">
                            {cls.sportName}
                          </span>
                        )}
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          教务课表
                        </span>
                        <span className="text-sm font-bold text-slate-900">
                          {cls.courseName}
                        </span>
                        <span className="text-xs font-semibold text-slate-600 tabular-nums">
                          {cls.credit} 学分
                        </span>
                        {cls.courseNumber && (
                          <span className="text-[11px] font-mono text-slate-400">
                            {cls.courseNumber}
                            {cls.sectionNumber ? `-${cls.sectionNumber}` : ''}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 flex-wrap text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                          <User className="w-3.5 h-3.5 text-slate-400" />
                          {cls.teacherName || '待定'}
                        </span>
                        {cls.departmentName && (
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5 text-slate-400" />
                            {cls.departmentName}
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
                          {cls.campusName || cls.campus}
                        </span>
                        {typeof cls.capacity === 'number' && cls.capacity > 0 && (
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            容量 {cls.selectedCount ?? 0}/{cls.capacity}
                          </span>
                        )}
                        {cls.classGroup && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 truncate max-w-[260px]">
                            <Users className="w-3 h-3 text-slate-400 shrink-0" />
                            {cls.classGroup}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 flex-wrap text-[11.5px] text-slate-600">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          {cls.classTime}
                        </span>
                        {cls.teachingPlace && (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            {cls.teachingPlace}
                          </span>
                        )}
                      </div>

                      {hasConflict && (
                        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>
                            与当前课表《{ev.conflictsWith[0].courseName}》
                            {ev.conflictsWith.length > 1
                              ? `等 ${ev.conflictsWith.length} 门课`
                              : ''}
                            时间冲突
                          </span>
                        </div>
                      )}
                      {!hasConflict && hasCrossCampus && (
                        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>与当前课表存在同日跨校区紧邻</span>
                        </div>
                      )}
                    </div>

                    {/* 右侧操作：支持按「方案内跨选」或「跨专业跨选」分类导入（体育与通识自动保持专属池） */}
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      {!isGeneral && !isPe && (
                        <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 text-[10.5px]">
                          <button
                            type="button"
                            onClick={() =>
                              setPoolChoiceById((prev) => ({
                                ...prev,
                                [cls.teachingClassId]: 'FANKC',
                              }))
                            }
                            className={`px-2 py-0.5 rounded-md font-semibold transition cursor-pointer ${
                              selectedTargetPool === 'FANKC'
                                ? 'bg-emerald-600 text-white shadow-2xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            方案内跨选
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPoolChoiceById((prev) => ({
                                ...prev,
                                [cls.teachingClassId]: 'FAWKC',
                              }))
                            }
                            className={`px-2 py-0.5 rounded-md font-semibold transition cursor-pointer ${
                              selectedTargetPool === 'FAWKC'
                                ? 'bg-amber-600 text-white shadow-2xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            跨专业跨选
                          </button>
                        </div>
                      )}

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={inCatalog || demoPreviewOnly}
                          onClick={() => {
                            const enrichedCls: CourseClass =
                              matchedScopeInfo && selectedTargetPool === 'FANKC'
                                ? {
                                    ...cls,
                                    planScope: matchedScopeInfo.planScope,
                                    planTermLabel: matchedScopeInfo.planTermLabel || undefined,
                                    planGroupName:
                                      matchedPlanCourse?.groupName ||
                                      matchedPlanCourse?.groupPath ||
                                      undefined,
                                    plannedSemester: matchedScopeInfo.plannedSemester,
                                    courseNature:
                                      matchedPlanCourse?.courseNature &&
                                      matchedPlanCourse.courseNature !== 'unknown'
                                        ? matchedPlanCourse.courseNature
                                        : cls.courseNature,
                                  }
                                : cls;
                            onImportCrossCourse(enrichedCls, false, selectedTargetPool);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                            inCatalog || demoPreviewOnly
                              ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-default'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 cursor-pointer'
                          }`}
                          title="加入左侧「选课目录」对应分类池，方便后续对比与智能排课"
                        >
                          {inCatalog ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>已在目录</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>加入目录</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={ev.isSelected || demoPreviewOnly}
                          onClick={() => {
                            const enrichedCls: CourseClass =
                              matchedScopeInfo && selectedTargetPool === 'FANKC'
                                ? {
                                    ...cls,
                                    planScope: matchedScopeInfo.planScope,
                                    planTermLabel: matchedScopeInfo.planTermLabel || undefined,
                                    planGroupName:
                                      matchedPlanCourse?.groupName ||
                                      matchedPlanCourse?.groupPath ||
                                      undefined,
                                    plannedSemester: matchedScopeInfo.plannedSemester,
                                    courseNature:
                                      matchedPlanCourse?.courseNature &&
                                      matchedPlanCourse.courseNature !== 'unknown'
                                        ? matchedPlanCourse.courseNature
                                        : cls.courseNature,
                                  }
                                : cls;
                            onImportCrossCourse(enrichedCls, true, selectedTargetPool);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                            demoPreviewOnly
                              ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                              : ev.isSelected
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                              : hasConflict
                                ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer'
                                : 'bg-blue-600 text-white hover:bg-blue-700 shadow-2xs cursor-pointer'
                          }`}
                        >
                          {ev.isSelected ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>已排入课表</span>
                            </>
                          ) : (
                            <>
                              <CalendarPlus className="w-3.5 h-3.5" />
                              <span>{hasConflict ? '试排入课表' : '直接排入课表'}</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 底部分页 */}
        {mode === 'live' && totalSize > pageSize && (
          <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between text-xs shrink-0">
            <span className="text-slate-500 tabular-nums">
              第 {page} / {totalPages} 页 · 共 {totalSize} 条
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading || page <= 1}
                onClick={() => void runLiveSearch(page - 1)}
                className="px-3 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={loading || page >= totalPages}
                onClick={() => void runLiveSearch(page + 1)}
                className="px-3 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
