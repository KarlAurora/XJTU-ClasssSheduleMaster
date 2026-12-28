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
  PERIODS_PER_DAY,
  XJTU_CAMPUSES,
  XJTU_ELECTIVE_CATEGORIES,
} from '@shared/constants';
import {
  COURSE_NATURE_META,
  type CampusInfo,
  type CourseClass,
  type DepartmentOption,
  type ElectiveCategoryOption,
  type MajorProgramPlan,
  type ProgramPlanCourse,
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
import { inferTermCodeFromBatch } from '@shared/termCode';
import { plannerApi } from '../lib/api';
import type { SlotFilter } from './CourseExplorer';

const SEARCH_PAGE_SIZE = 30;
const DEFAULT_DEMO_TERM_CODE = '2025-2026-2';
const DEMO_TERMS: TermOption[] = [
  { code: DEFAULT_DEMO_TERM_CODE, name: '2025-2026学年 第二学期（演示全校课表）' },
];
const DEMO_CAMPUSES: CampusInfo[] = XJTU_CAMPUSES.filter((campus) => campus.code !== '4');

type CategoryFilter = 'all' | 'non_public' | 'pe' | '07' | '06' | '08';
type ImportTargetPool = 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC';

interface SchoolCourseSearchModalProps {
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
    targetPool?: ImportTargetPool,
  ) => void;
}

interface DemoFilterCriteria {
  courseName: string;
  courseCode: string;
  teacher: string;
  className: string;
  departmentCode: string;
  campusCode: string;
  categoryFilter: CategoryFilter;
  weekday: number;
  startSection: number;
  endSection: number;
}

function matchesDemoSearchQuery(course: CourseClass, criteria: DemoFilterCriteria): boolean {
  const kwName = criteria.courseName.trim().toLowerCase();
  const kwCode = criteria.courseCode.trim().toLowerCase();
  const kwTeacher = criteria.teacher.trim().toLowerCase();
  const kwClass = criteria.className.trim().toLowerCase();

  if (kwName && !course.courseName.toLowerCase().includes(kwName)) return false;
  if (kwCode && !course.courseNumber.toLowerCase().includes(kwCode)) return false;
  if (kwTeacher && !course.teacherName.toLowerCase().includes(kwTeacher)) return false;
  if (kwClass && !(course.classGroup || '').toLowerCase().includes(kwClass)) return false;
  if (criteria.departmentCode && course.departmentName !== criteria.departmentCode) return false;
  if (criteria.campusCode && course.campus !== criteria.campusCode) return false;

  if (
    criteria.categoryFilter === 'non_public' &&
    (course.classType === 'XGXK' || course.classType === 'TYKC')
  ) {
    return false;
  }
  if (criteria.categoryFilter === 'pe' && course.classType !== 'TYKC') return false;
  if (criteria.categoryFilter === '07' && resolveCourseNature(course) !== 'general_core') {
    return false;
  }
  if (criteria.categoryFilter === '06' && resolveCourseNature(course) !== 'general_elective') {
    return false;
  }

  if (criteria.weekday > 0) {
    const matchesTime = course.sessions.some((session) => {
      if (session.dayOfWeek !== criteria.weekday) return false;
      if (criteria.startSection > 0 && session.endPeriod < criteria.startSection) return false;
      if (criteria.endSection > 0 && session.startPeriod > criteria.endSection) return false;
      return true;
    });
    if (!matchesTime) return false;
  }

  return true;
}

function buildEnrichedImportCourse(
  course: CourseClass,
  targetPool: ImportTargetPool,
  matchedPlanCourse: ProgramPlanCourse | undefined,
  matchedScopeInfo: ReturnType<typeof classifyPlanScope> | null,
): CourseClass {
  if (!matchedScopeInfo || targetPool !== 'FANKC') return course;
  return {
    ...course,
    planScope: matchedScopeInfo.planScope,
    planTermLabel: matchedScopeInfo.planTermLabel || undefined,
    planGroupName: matchedPlanCourse?.groupName || matchedPlanCourse?.groupPath || undefined,
    plannedSemester: matchedScopeInfo.plannedSemester,
    courseNature:
      matchedPlanCourse?.courseNature && matchedPlanCourse.courseNature !== 'unknown'
        ? matchedPlanCourse.courseNature
        : course.courseNature,
  };
}

export function SchoolCourseSearchModal({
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
  const isDemoPreviewOnly = mode === 'demo' && !allowDemoImport;
  const [needsSafetyVerify, setNeedsSafetyVerify] = useState(false);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [poolChoiceById, setPoolChoiceById] = useState<Record<string, 'FANKC' | 'FAWKC'>>({});

  const [terms, setTerms] = useState<TermOption[]>(DEMO_TERMS);
  const [termCode, setTermCode] = useState(DEFAULT_DEMO_TERM_CODE);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [campuses, setCampuses] = useState<CampusInfo[]>(DEMO_CAMPUSES);
  const [electiveCategories, setElectiveCategories] = useState<ElectiveCategoryOption[]>([
    ...XJTU_ELECTIVE_CATEGORIES,
  ]);

  const [courseName, setCourseName] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [teacher, setTeacher] = useState('');
  const [className, setClassName] = useState('');
  const [departmentCode, setDepartmentCode] = useState('');
  const [campusCode, setCampusCode] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [weekday, setWeekday] = useState<number>(() => slotFilter?.dayOfWeek ?? 0);
  const [startSection, setStartSection] = useState<number>(() => slotFilter?.period ?? 0);
  const [endSection, setEndSection] = useState<number>(() => slotFilter?.period ?? 0);
  const [isConflictFreeOnly, setIsConflictFreeOnly] = useState(false);

  const [results, setResults] = useState<CourseClass[]>([]);
  const [totalSize, setTotalSize] = useState(0);
  const [page, setPage] = useState(1);
  const [hasSearched, setHasSearched] = useState(false);

  const demoCatalog = useMemo(() => createDemoSchoolCourses(), []);
  const programPlanIndex = useMemo(
    () => buildProgramPlanCourseIndex(programPlan),
    [programPlan],
  );

  const displayedResults = useMemo(() => {
    if (!isConflictFreeOnly) return results;
    return results.filter((course) => {
      const candidateEvaluation = evaluateCandidateAgainstPlan(course, selectedClasses, true);
      return candidateEvaluation.isSelected || candidateEvaluation.conflictsWith.length === 0;
    });
  }, [results, isConflictFreeOnly, selectedClasses]);

  useEffect(() => {
    setError('');
    setNeedsSafetyVerify(false);
    setMode('checking');
    if (slotFilter) {
      setWeekday(slotFilter.dayOfWeek);
      setStartSection(slotFilter.period);
      setEndSection(slotFilter.period);
    }

    let isCancelled = false;
    (async () => {
      try {
        const ssoStatus = await plannerApi.ensureJwxtSso();
        if (isCancelled) return;
        if (ssoStatus.needsSafetyVerify) {
          setNeedsSafetyVerify(true);
        }
        if (ssoStatus.ready) {
          const meta = await plannerApi.fetchJwxtMetadata();
          if (isCancelled) return;
          setTerms(meta.terms.length > 0 ? meta.terms : DEMO_TERMS);
          const preferredTerm =
            defaultTermCode &&
            (meta.terms.length === 0 || meta.terms.some((term) => term.code === defaultTermCode))
              ? defaultTermCode
              : inferTermCodeFromBatch(batchName, batchCode, meta.terms, meta.currentTerm);
          setTermCode(preferredTerm || meta.terms[0]?.code || DEFAULT_DEMO_TERM_CODE);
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

      if (isCancelled) return;
      setTerms(DEMO_TERMS);
      setTermCode(DEMO_TERMS[0].code);
      const demoDepartments = Array.from(
        new Set(demoCatalog.map((course) => course.departmentName).filter(Boolean) as string[]),
      )
        .sort((a, b) => a.localeCompare(b, 'zh-CN'))
        .map((name) => ({ code: name, name }));
      setDepartments(demoDepartments);
      setCampuses(DEMO_CAMPUSES);
      setMode('demo');
      setResults(demoCatalog);
      setTotalSize(demoCatalog.length);
      setHasSearched(true);
    })();

    return () => {
      isCancelled = true;
    };
  }, [slotFilter, demoCatalog, batchName, batchCode, defaultTermCode]);

  const runDemoSearch = () => {
    const filtered = demoCatalog.filter((course) =>
      matchesDemoSearchQuery(course, {
        courseName,
        courseCode,
        teacher,
        className,
        departmentCode,
        campusCode,
        categoryFilter,
        weekday,
        startSection,
        endSection,
      }),
    );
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
    setIsLoading(true);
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
          ? departments.find((dept) => /体育/.test(dept.name))?.code
          : undefined;

      const res = await plannerApi.searchJwxtCourses({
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
        pageSize: SEARCH_PAGE_SIZE,
      });

      setResults(res.courses);
      setTotalSize(res.totalSize);
      setPage(res.pageNumber);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '全校开课查询失败');
    } finally {
      setIsLoading(false);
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

  const totalPages = Math.max(1, Math.ceil(totalSize / SEARCH_PAGE_SIZE));

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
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

        {mode === 'demo' && (
          <div className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-between gap-3 flex-wrap text-xs text-blue-900 shrink-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600 shrink-0" />
              <span>
                {needsSafetyVerify ? (
                  <>
                    您已完成统一身份认证，但教务全校课表需要
                    <strong>一次短信/邮箱二次验证（免重输密码）</strong>即可解锁真实全校开课检索。
                  </>
                ) : (
                  <>
                    当前为<strong>演示全校课表</strong>
                    。通过统一身份认证登录后，即可自动打通选课系统与教务全校课表，直接合并并检索下学期全校开课。
                  </>
                )}
              </span>
              {isDemoPreviewOnly && <span>演示课程不可加入真实工作区。</span>}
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
              <option value="" disabled>
                请选择查询学期
              </option>
              {terms.map((term) => (
                <option key={term.code} value={term.code}>
                  {term.name}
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
              {departments.map((dept) => (
                <option key={dept.code} value={dept.code}>
                  {dept.name}
                </option>
              ))}
            </select>

            <select
              value={campusCode}
              onChange={(e) => setCampusCode(e.target.value)}
              className="md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-400 text-slate-700"
            >
              <option value="">全部校区</option>
              {campuses.map((campus) => (
                <option key={campus.code} value={campus.code}>
                  {campus.name}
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
              {electiveCategories.map((category) => (
                <option key={category.code} value={category.code}>
                  {category.name}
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
                {DAY_LABELS.map((label, idx) => (
                  <option key={idx} value={idx + 1}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={0}
                max={PERIODS_PER_DAY}
                value={startSection || ''}
                onChange={(e) => setStartSection(Number(e.target.value) || 0)}
                placeholder="起节"
                className="w-12 px-1.5 py-1.5 text-xs text-center bg-white border border-slate-200 rounded-lg outline-none tabular-nums"
              />
              <span className="text-xs text-slate-400">-</span>
              <input
                type="number"
                min={0}
                max={PERIODS_PER_DAY}
                value={endSection || ''}
                onChange={(e) => setEndSection(Number(e.target.value) || 0)}
                placeholder="止节"
                className="w-12 px-1.5 py-1.5 text-xs text-center bg-white border border-slate-200 rounded-lg outline-none tabular-nums"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading || mode === 'checking'}
              className="col-span-2 md:col-span-2 py-1.5 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
            >
              {isLoading ? (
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
                onClick={() => setIsConflictFreeOnly((prev) => !prev)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium border transition cursor-pointer ${
                  isConflictFreeOnly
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
            displayedResults.map((course) => {
              const isPe = course.classType === 'TYKC';
              const isGeneral = course.classType === 'XGXK';
              const normalizedCourseNo = course.courseNumber
                ? course.courseNumber.trim().toUpperCase()
                : '';
              const matchedPlanCourse = normalizedCourseNo
                ? programPlanIndex.get(normalizedCourseNo)
                : undefined;
              const matchedScopeInfo = matchedPlanCourse
                ? classifyPlanScope(matchedPlanCourse, termCode, programPlan?.grade)
                : null;
              const isAutoInPlan =
                !isPe &&
                !isGeneral &&
                Boolean(
                  matchedPlanCourse ||
                    (normalizedCourseNo && inPlanCourseNumbers.has(normalizedCourseNo)),
                );
              const selectedTargetPool: ImportTargetPool = isPe
                ? 'TYKC'
                : isGeneral
                  ? 'XGXK'
                  : (poolChoiceById[course.teachingClassId] ?? (isAutoInPlan ? 'FANKC' : 'FAWKC'));
              const nature = resolveCourseNature(course);
              const natureMeta = COURSE_NATURE_META[nature];
              const candidateEvaluation = evaluateCandidateAgainstPlan(
                course,
                selectedClasses,
                true,
              );
              const isInCatalog = existingCourseIds.has(course.teachingClassId);
              const hasConflict =
                !candidateEvaluation.isSelected && candidateEvaluation.conflictsWith.length > 0;
              const hasCrossCampus =
                !candidateEvaluation.isSelected &&
                candidateEvaluation.crossCampusWith.length > 0;

              const handleImport = (shouldAddToPlan: boolean) => {
                const enrichedCourse = buildEnrichedImportCourse(
                  course,
                  selectedTargetPool,
                  matchedPlanCourse,
                  matchedScopeInfo,
                );
                onImportCrossCourse(enrichedCourse, shouldAddToPlan, selectedTargetPool);
              };

              return (
                <div
                  key={course.teachingClassId}
                  className={`p-3 rounded-xl border transition ${
                    candidateEvaluation.isSelected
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
                        {course.sportName && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-100/70 text-cyan-800">
                            {course.sportName}
                          </span>
                        )}
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          教务课表
                        </span>
                        <span className="text-sm font-bold text-slate-900">
                          {course.courseName}
                        </span>
                        <span className="text-xs font-semibold text-slate-600 tabular-nums">
                          {course.credit} 学分
                        </span>
                        {course.courseNumber && (
                          <span className="text-[11px] font-mono text-slate-400">
                            {course.courseNumber}
                            {course.sectionNumber ? `-${course.sectionNumber}` : ''}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 flex-wrap text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                          <User className="w-3.5 h-3.5 text-slate-400" />
                          {course.teacherName || '待定'}
                        </span>
                        {course.departmentName && (
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5 text-slate-400" />
                            {course.departmentName}
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
                          {course.campusName || course.campus}
                        </span>
                        {typeof course.capacity === 'number' && course.capacity > 0 && (
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            容量 {course.selectedCount ?? 0}/{course.capacity}
                          </span>
                        )}
                        {course.classGroup && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 truncate max-w-[260px]">
                            <Users className="w-3 h-3 text-slate-400 shrink-0" />
                            {course.classGroup}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 flex-wrap text-[11.5px] text-slate-600">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          {course.classTime}
                        </span>
                        {course.teachingPlace && (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            {course.teachingPlace}
                          </span>
                        )}
                      </div>

                      {hasConflict && (
                        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>
                            与当前课表《{candidateEvaluation.conflictsWith[0].courseName}》
                            {candidateEvaluation.conflictsWith.length > 1
                              ? `等 ${candidateEvaluation.conflictsWith.length} 门课`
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

                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      {!isGeneral && !isPe && (
                        <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 text-[10.5px]">
                          <button
                            type="button"
                            onClick={() =>
                              setPoolChoiceById((prev) => ({
                                ...prev,
                                [course.teachingClassId]: 'FANKC',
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
                                [course.teachingClassId]: 'FAWKC',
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
                          disabled={isInCatalog || isDemoPreviewOnly}
                          onClick={() => handleImport(false)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                            isInCatalog || isDemoPreviewOnly
                              ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-default'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 cursor-pointer'
                          }`}
                          title="加入左侧「选课目录」对应分类池，方便后续对比与智能排课"
                        >
                          {isInCatalog ? (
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
                          disabled={candidateEvaluation.isSelected || isDemoPreviewOnly}
                          onClick={() => handleImport(true)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                            isDemoPreviewOnly
                              ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                              : candidateEvaluation.isSelected
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                                : hasConflict
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer'
                                  : 'bg-blue-600 text-white hover:bg-blue-700 shadow-2xs cursor-pointer'
                          }`}
                        >
                          {candidateEvaluation.isSelected ? (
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

        {mode === 'live' && totalSize > SEARCH_PAGE_SIZE && (
          <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between text-xs shrink-0">
            <span className="text-slate-500 tabular-nums">
              第 {page} / {totalPages} 页 · 共 {totalSize} 条
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isLoading || page <= 1}
                onClick={() => void runLiveSearch(page - 1)}
                className="px-3 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={isLoading || page >= totalPages}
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
