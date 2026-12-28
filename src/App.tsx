import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookMarked, Compass, ListChecks } from 'lucide-react';
import type {
  CatalogSnapshot,
  CourseClass,
  CourseNature,
  CoursePoolType,
  ScheduleOverride,
  SchedulePlan,
  SeasonSchedule,
  TrainingPlanEntry,
} from '@shared/types';
import { COURSE_NATURE_META, COURSE_POOL_META } from '@shared/types';
import {
  buildNormalizedCourseKey,
  formatPeGroupName,
  resolveCourseNature,
  type CoursePoolFilter,
} from '@shared/courseClassification';
import {
  applyProgramPlanToCourses,
  resolveSelectionTermCode,
} from '@shared/programPlan';
import { formatLocationsSummary, formatSessionsSummary } from '@shared/scheduleParser';
import { analyzePlan } from '@shared/conflictEngine';
import { addCourseSelection } from '@shared/planSelections';
import { selectionsForSchedule } from '@shared/scheduleSelections';
import { deriveTrainingPlanFromCatalog } from '@shared/demoData';
import {
  createDefaultWorkspace,
  applyCatalogSync,
  flushHotUserToLocalStorage,
  hasIndexedDbCatalogHint,
  loadWorkspace,
  loadWorkspaceAsync,
  saveWorkspaceAsync,
  type CreditGoalConfig,
  type PersistedWorkspace,
  type WorkspaceSaveRefs,
} from './lib/storage';
import { xkfwApi, type UnifiedSyncResponse } from './lib/api';
import { HeaderBar } from './components/HeaderBar';
import { CourseExplorer, type SlotFilter } from './components/CourseExplorer';
import { TrainingPlanPanel } from './components/TrainingPlanPanel';
import { SelectedListPanel } from './components/SelectedListPanel';
import { TimetableGrid } from './components/TimetableGrid';

// 按需懒加载重型弹窗，大幅削减首屏 JS 体积，且未打开时零 Hook 开销
const CourseDetailModal = lazy(() =>
  import('./components/CourseDetailModal').then((m) => ({ default: m.CourseDetailModal })),
);
const ConnectXkfwModal = lazy(() =>
  import('./components/ConnectXkfwModal').then((m) => ({ default: m.ConnectXkfwModal })),
);
const SchoolCourseSearchModal = lazy(() =>
  import('./components/SchoolCourseSearchModal').then((m) => ({
    default: m.SchoolCourseSearchModal,
  })),
);
const AutoSchedulerModal = lazy(() =>
  import('./components/AutoSchedulerModal').then((m) => ({ default: m.AutoSchedulerModal })),
);
const ManualCourseModal = lazy(() =>
  import('./components/ManualCourseModal').then((m) => ({ default: m.ManualCourseModal })),
);
const ImportExportModal = lazy(() =>
  import('./components/ImportExportModal').then((m) => ({ default: m.ImportExportModal })),
);

type LeftTab = 'explorer' | 'plan' | 'selected';

export default function App() {
  const [workspace, setWorkspace] = useState<PersistedWorkspace>(() => loadWorkspace());
  const [hydratingStorage, setHydratingStorage] = useState<boolean>(() =>
    hasIndexedDbCatalogHint(),
  );
  const [leftTab, setLeftTab] = useState<LeftTab>('explorer');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [slotFilter, setSlotFilter] = useState<SlotFilter | null>(null);
  const [explorerJump, setExplorerJump] = useState<{
    pool: CoursePoolFilter;
    crossYearOnly?: boolean;
    nonce: number;
  } | null>(null);
  const [syncingProgramPlan, setSyncingProgramPlan] = useState(false);
  const [selectedWeek, setSelectedWeek] = useState<number | 'all'>('all');
  const [hoverClass, setHoverClass] = useState<CourseClass | null>(null);
  const [inspectClass, setInspectClass] = useState<CourseClass | null>(null);
  const [inspectAutoEditSchedule, setInspectAutoEditSchedule] = useState(false);

  // Modals
  const [connectOpen, setConnectOpen] = useState(false);
  const [preferJwxtVerify, setPreferJwxtVerify] = useState(false);
  const [schoolSearchOpen, setSchoolSearchOpen] = useState(false);
  const [autoScheduleOpen, setAutoScheduleOpen] = useState(false);
  const [autoScheduleInitialKeys, setAutoScheduleInitialKeys] = useState<string[]>([]);
  const [manualOpen, setManualOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);

  // Toast（使用 ref 管理定时器，消除连续同文案提示提前消失竞态）
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 冷热混合持久化（IndexedDB 承载大容量目录/跨选池 + localStorage 同步镜像热状态）+ pagehide 兜底刷盘
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const saveRefsRef = useRef<WorkspaceSaveRefs>({});
  const quotaWarnedRef = useRef(false);
  const storageHydratedRef = useRef(!hasIndexedDbCatalogHint());
  const skipNextSaveRef = useRef(true);
  const userMutatedBeforeHydrateRef = useRef(false);

  // 首屏异步从 IndexedDB 水合大容量目录（支持 10,000+ 双源课程零丢档）
  useEffect(() => {
    let cancelled = false;
    const neededIdb = hasIndexedDbCatalogHint();

    (async () => {
      try {
        const loadedRefs: WorkspaceSaveRefs = {};
        const loaded = await loadWorkspaceAsync(loadedRefs);
        if (cancelled) return;
        if (neededIdb || !userMutatedBeforeHydrateRef.current) {
          // 仅采用恢复函数确认属于已提交版本的引用。
          saveRefsRef.current = loadedRefs;
          skipNextSaveRef.current = true;
          storageHydratedRef.current = true;
          setWorkspace(loaded);
        }
      } finally {
        if (!cancelled) {
          storageHydratedRef.current = true;
          setHydratingStorage(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!storageHydratedRef.current) {
      userMutatedBeforeHydrateRef.current = true;
      return;
    }
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      void saveWorkspaceAsync(workspaceRef.current, saveRefsRef.current).then((res) => {
        if (res.quotaExceeded && !quotaWarnedRef.current) {
          quotaWarnedRef.current = true;
          showToast('浏览器本地存储空间已满，请前往「导入导出」备份存档或清理冗余跨选课程');
        } else if (!res.ok && !quotaWarnedRef.current) {
          quotaWarnedRef.current = true;
          showToast('工作区保存失败，请先导出备份');
        } else if (res.ok) {
          quotaWarnedRef.current = false;
        }
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [workspace, showToast]);

  useEffect(() => {
    const flushOnHide = () => {
      if (!storageHydratedRef.current) return;
      // 卸载期仅执行毫秒级同步热刷盘（localStorage），不启动会被浏览器中断且破坏 BFCache 的异步 IDB 事务
      flushHotUserToLocalStorage(workspaceRef.current, saveRefsRef.current);
    };
    window.addEventListener('pagehide', flushOnHide);
    return () => window.removeEventListener('pagehide', flushOnHide);
  }, []);

  // 合并系统/快照课程 + 教务全校跨选候选课程 + 手动自建课程，并统一应用用户手动归属池、性质与补录排课时间覆盖
  const allCourses = useMemo(() => {
    const merged: CourseClass[] = [];
    const seenIds = new Set<string>();
    const sources = [
      workspace.catalog.courses,
      workspace.crossSelectCourses,
      workspace.manualCourses,
    ];
    for (const list of sources) {
      for (const c of list) {
        if (seenIds.has(c.teachingClassId)) continue;
        seenIds.add(c.teachingClassId);
        const poolOverride = workspace.poolOverrides[c.teachingClassId];
        const natureOverride = workspace.natureOverrides[c.courseKey];
        const scheduleOverride = workspace.scheduleOverrides?.[c.teachingClassId];
        if (poolOverride || natureOverride || scheduleOverride) {
          const nextPool = poolOverride ?? c.classType;
          let nextNature = natureOverride ?? c.courseNature;
          let nextNatureSource = natureOverride ? ('manual' as const) : c.courseNatureSource;
          if (!natureOverride && poolOverride) {
            if (poolOverride === 'FANKC' && c.courseNature === 'cross_elective') {
              nextNature = 'major_elective';
              nextNatureSource = 'manual';
            } else if (poolOverride === 'FAWKC') {
              nextNature = 'cross_elective';
              nextNatureSource = 'manual';
            } else if (poolOverride === 'TYKC') {
              nextNature = 'public_required';
              nextNatureSource = 'manual';
            }
          }
          const nextSessions = scheduleOverride ? scheduleOverride.sessions : c.sessions;
          const nextClassTime = scheduleOverride
            ? formatSessionsSummary(scheduleOverride.sessions)
            : c.classTime;
          const nextTeachingPlace = scheduleOverride
            ? scheduleOverride.teachingPlace ||
              formatLocationsSummary(scheduleOverride.sessions, c.teachingPlace)
            : c.teachingPlace;
          merged.push({
            ...c,
            classType: nextPool,
            courseNature: nextNature,
            courseNatureSource: nextNatureSource,
            sessions: nextSessions,
            classTime: nextClassTime,
            teachingPlace: nextTeachingPlace,
            ...(scheduleOverride ? { hasManualSchedule: true } : {}),
          });
        } else {
          merged.push(c);
        }
      }
    }
    return merged;
  }, [
    workspace.catalog.courses,
    workspace.crossSelectCourses,
    workspace.manualCourses,
    workspace.natureOverrides,
    workspace.poolOverrides,
    workspace.scheduleOverrides,
  ]);

  // 本专业培养方案内已知课程号集合（覆盖当前学期推荐/方案内 + 个人完整专业培养方案的全部跨学年课程号）
  const inPlanCourseNumbers = useMemo(() => {
    const set = new Set<string>();
    for (const c of allCourses) {
      if (
        (c.classType === 'TJKC' || c.classType === 'FANKC') &&
        c.courseNumber
      ) {
        set.add(c.courseNumber.trim().toUpperCase());
      }
    }
    for (const t of workspace.trainingPlan) {
      if (
        (t.category === 'TJKC' || t.category === 'FANKC') &&
        t.courseNumber
      ) {
        set.add(t.courseNumber.trim().toUpperCase());
      }
    }
    for (const pc of workspace.catalog.programPlan?.courses ?? []) {
      if (pc.courseNumber) {
        set.add(pc.courseNumber.trim().toUpperCase());
      }
    }
    return set;
  }, [allCourses, workspace.trainingPlan, workspace.catalog.programPlan]);

  const existingCourseIds = useMemo(
    () => new Set(allCourses.map((c) => c.teachingClassId)),
    [allCourses],
  );

  const crossSelectIdSet = useMemo(
    () => new Set(workspace.crossSelectCourses.map((c) => c.teachingClassId)),
    [workspace.crossSelectCourses],
  );

  const courseMap = useMemo(() => {
    const map = new Map<string, CourseClass>();
    for (const c of allCourses) {
      map.set(c.teachingClassId, c);
    }
    return map;
  }, [allCourses]);

  const courseMapRef = useRef(courseMap);
  courseMapRef.current = courseMap;

  const activePlan = useMemo(
    () => workspace.plans.find((p) => p.id === workspace.activePlanId) ?? workspace.plans[0],
    [workspace.plans, workspace.activePlanId],
  );

  const activeClasses = useMemo(
    () =>
      activePlan.selections
        .map((sel) => courseMap.get(sel.teachingClassId))
        .filter((c): c is CourseClass => Boolean(c)),
    [activePlan.selections, courseMap],
  );

  const lockedClasses = useMemo(
    () =>
      activePlan.selections
        .filter((sel) => sel.locked)
        .map((sel) => courseMap.get(sel.teachingClassId))
        .filter((c): c is CourseClass => Boolean(c)),
    [activePlan.selections, courseMap],
  );

  const analysis = useMemo(() => analyzePlan(activeClasses), [activeClasses]);

  const trainingPlanKeys = useMemo(
    () => new Set(workspace.trainingPlan.map((t) => t.courseKey)),
    [workspace.trainingPlan],
  );

  // 更新当前激活方案的稳定辅助函数（直接读取最新 prev.activePlanId，零闭包依赖）
  const updateActivePlan = useCallback((updater: (plan: SchedulePlan) => SchedulePlan) => {
    setWorkspace((prev) => {
      const targetId = prev.plans.some((p) => p.id === prev.activePlanId)
        ? prev.activePlanId
        : prev.plans[0]?.id;
      return {
        ...prev,
        plans: prev.plans.map((p) =>
          p.id === targetId
            ? { ...updater(p), updatedAt: new Date().toISOString() }
            : p,
        ),
      };
    });
  }, []);

  // 选入 / 换班 / 移除教学班
  const handleToggleCourseClass = useCallback(
    (cls: CourseClass) => {
      const prevWs = workspaceRef.current;
      const curPlan =
        prevWs.plans.find((p) => p.id === prevWs.activePlanId) ?? prevWs.plans[0];
      const existing = curPlan.selections.find(
        (s) => s.teachingClassId === cls.teachingClassId,
      );

      if (existing) {
        if (existing.locked) {
          showToast(`「${cls.courseName}」已锁定，请先解锁后再移出`);
          return;
        }
        updateActivePlan((plan) => ({
          ...plan,
          selections: plan.selections.filter(
            (s) => s.teachingClassId !== cls.teachingClassId,
          ),
        }));
        showToast(`已从「${curPlan.name}」移出《${cls.courseName}》`);
        return;
      }

      const result = addCourseSelection(curPlan.selections, cls, courseMapRef.current, cls.isPreselected ? '' : '1');
      if (result.status === 'locked') {
        showToast('同门课已有锁定教学班，请先解锁后再换班');
        return;
      }
      updateActivePlan((plan) => ({
        ...plan,
        selections: addCourseSelection(plan.selections, cls, courseMapRef.current, cls.isPreselected ? '' : '1').selections,
      }));
      showToast(result.status === 'replaced'
        ? `已将《${cls.courseName}》切换至 ${cls.teacherName} 教学班`
        : `已加入《${cls.courseName}》（${cls.teacherName}）`);
    },
    [showToast, updateActivePlan],
  );

  const handleToggleLock = useCallback(
    (teachingClassId: string) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.map((s) =>
          s.teachingClassId === teachingClassId ? { ...s, locked: !s.locked } : s,
        ),
      }));
    },
    [updateActivePlan],
  );

  const handleSetVolunteerRank = useCallback(
    (teachingClassId: string, rank: string) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.map((s) =>
          s.teachingClassId === teachingClassId ? { ...s, volunteerRank: rank } : s,
        ),
      }));
    },
    [updateActivePlan],
  );

  const handleRemoveClass = useCallback(
    (teachingClassId: string) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.filter((s) => s.teachingClassId !== teachingClassId),
      }));
    },
    [updateActivePlan],
  );

  const handleClearUnlocked = useCallback(() => {
    updateActivePlan((plan) => ({
      ...plan,
      selections: plan.selections.filter((s) => s.locked),
    }));
    showToast('已清空所有未锁定课程');
  }, [showToast, updateActivePlan]);

  // 多方案管理
  const handleSelectPlan = useCallback((id: string) => {
    setWorkspace((prev) => ({ ...prev, activePlanId: id }));
  }, []);

  const handleCreatePlan = useCallback(() => {
    const now = new Date().toISOString();
    const id = `plan-${Date.now()}`;
    let createdName = '';
    setWorkspace((prev) => {
      const nextIdx = prev.plans.length + 1;
      createdName = `方案 ${nextIdx}`;
      const preselected = prev.catalog.selectedIds.map((cid) => ({
        teachingClassId: cid,
        locked: true,
        volunteerRank: '',
      }));
      const newPlan: SchedulePlan = {
        id,
        name: createdName,
        createdAt: now,
        updatedAt: now,
        selections: preselected,
      };
      return {
        ...prev,
        plans: [...prev.plans, newPlan],
        activePlanId: id,
      };
    });
    showToast(`已新建「${createdName || '新方案'}」`);
  }, [showToast]);

  const handleDuplicatePlan = useCallback(
    (sourceId: string) => {
      const now = new Date().toISOString();
      const id = `plan-${Date.now()}`;
      let copyName = '';
      setWorkspace((prev) => {
        const src = prev.plans.find((p) => p.id === sourceId);
        if (!src) return prev;
        copyName = `${src.name} 副本`;
        const copy: SchedulePlan = {
          ...src,
          id,
          name: copyName,
          createdAt: now,
          updatedAt: now,
          selections: src.selections.map((s) => ({ ...s })),
        };
        return {
          ...prev,
          plans: [...prev.plans, copy],
          activePlanId: id,
        };
      });
      if (copyName) showToast(`已复制出「${copyName}」用于方案对比`);
    },
    [showToast],
  );

  const handleRenamePlan = useCallback((id: string, name: string) => {
    setWorkspace((prev) => ({
      ...prev,
      plans: prev.plans.map((p) => (p.id === id ? { ...p, name } : p)),
    }));
  }, []);

  const handleDeletePlan = useCallback((id: string) => {
    setWorkspace((prev) => {
      if (prev.plans.length <= 1) return prev;
      const rest = prev.plans.filter((p) => p.id !== id);
      return {
        ...prev,
        plans: rest,
        activePlanId: prev.activePlanId === id ? rest[0].id : prev.activePlanId,
      };
    });
  }, []);

  // 培养计划管理
  const handleToggleTrainingPlan = useCallback((cls: CourseClass) => {
    setWorkspace((prev) => {
      const exists = prev.trainingPlan.some((t) => t.courseKey === cls.courseKey);
      if (exists) {
        return {
          ...prev,
          trainingPlan: prev.trainingPlan.filter((t) => t.courseKey !== cls.courseKey),
        };
      }
      const nature = resolveCourseNature(cls, prev.natureOverrides);
      const entry: TrainingPlanEntry = {
        courseKey: cls.courseKey,
        courseNumber: cls.courseNumber,
        courseName:
          cls.classType === 'TYKC'
            ? formatPeGroupName(cls.courseNumber, cls.courseName, cls.sportName) || cls.courseName
            : cls.courseName,
        credit: cls.credit,
        category: cls.classType,
        courseNature: nature,
        required: nature === 'major_required' || nature === 'public_required',
      };
      return {
        ...prev,
        trainingPlan: [...prev.trainingPlan, entry],
      };
    });
  }, []);

  const handleSetCourseNature = useCallback(
    (courseKey: string, nature: CourseNature | null) => {
      setWorkspace((prev) => {
        const nextOverrides = { ...prev.natureOverrides };
        if (nature) {
          nextOverrides[courseKey] = nature;
        } else {
          delete nextOverrides[courseKey];
        }
        const nextTrainingPlan = prev.trainingPlan.map((entry) => {
          if (entry.courseKey !== courseKey) return entry;
          if (!nature) return entry;
          return {
            ...entry,
            courseNature: nature,
            required: nature === 'major_required' || nature === 'public_required',
          };
        });
        return {
          ...prev,
          natureOverrides: nextOverrides,
          trainingPlan: nextTrainingPlan,
        };
      });
      setInspectClass((cur) =>
        cur && cur.courseKey === courseKey
          ? {
              ...cur,
              courseNature: nature ?? undefined,
              courseNatureSource: nature ? 'manual' : cur.courseNatureSource,
            }
          : cur,
      );
      showToast(
        nature
          ? `已将课程性质标注为「${COURSE_NATURE_META[nature].label}」`
          : '已恢复课程默认性质分类',
      );
    },
    [showToast],
  );

  const handleSetCoursePool = useCallback(
    (teachingClassIds: string[], courseKey: string, pool: CoursePoolType | null) => {
      if (teachingClassIds.length === 0) return;
      setWorkspace((prev) => {
        const nextPoolOverrides = { ...prev.poolOverrides };
        for (const tid of teachingClassIds) {
          if (pool) {
            nextPoolOverrides[tid] = pool;
          } else {
            delete nextPoolOverrides[tid];
          }
        }
        const nextTrainingPlan = pool
          ? prev.trainingPlan.map((entry) =>
              entry.courseKey === courseKey ? { ...entry, category: pool } : entry,
            )
          : prev.trainingPlan;
        return {
          ...prev,
          poolOverrides: nextPoolOverrides,
          trainingPlan: nextTrainingPlan,
        };
      });
      showToast(
        pool
          ? `已将选课归属调整为「${COURSE_POOL_META[pool].label}」`
          : '已恢复默认选课归属',
      );
    },
    [showToast],
  );

  const handleSetCourseSchedule = useCallback(
    (teachingClassId: string, override: ScheduleOverride | null) => {
      setWorkspace((prev) => {
        const nextScheduleOverrides = { ...(prev.scheduleOverrides ?? {}) };
        if (override && override.sessions.length > 0) {
          nextScheduleOverrides[teachingClassId] = override;
        } else {
          delete nextScheduleOverrides[teachingClassId];
        }
        return {
          ...prev,
          scheduleOverrides: nextScheduleOverrides,
        };
      });
      showToast(
        override && override.sessions.length > 0
          ? '已保存手动补录的上课时间，课程将按此显示在周课表并参与冲突检测'
          : '已恢复该课程的系统原始排课时间',
      );
    },
    [showToast],
  );

  const handleSyncTrainingPlan = useCallback(async () => {
    if (syncingProgramPlan) return;
    setSyncingProgramPlan(true);
    try {
      const res = await xkfwApi.jwxtTrainingPlan({ refresh: true });
      if (!res.plan || res.plan.courses.length === 0) {
        showToast('教务系统暂未返回个人培养方案，请确认已用本科生身份连接教务系统');
        return;
      }
      const plan = res.plan;
      const ws = workspaceRef.current;
      const targetTermCode =
        resolveSelectionTermCode({
          explicitTermCode: ws.catalog.termCode,
          batchName: ws.catalog.batchName || ws.catalog.termLabel,
          batchCode: ws.catalog.batchCode,
          courses: ws.catalog.courses,
          programPlan: plan,
        }) || undefined;
      const catApplied = applyProgramPlanToCourses(
        ws.catalog.courses,
        plan,
        targetTermCode,
        { promoteCurrentTermToTjkc: Boolean(ws.catalog.batchCode?.startsWith('JWXT-')) },
      );
      const crossApplied = applyProgramPlanToCourses(
        ws.crossSelectCourses,
        plan,
        targetTermCode,
      );
      setWorkspace((prev) => ({
        ...prev,
        catalog: {
          ...prev.catalog,
          ...(targetTermCode ? { termCode: targetTermCode } : {}),
          courses: catApplied.courses,
          programPlan: plan,
        },
        crossSelectCourses: crossApplied.courses,
      }));
      const totalPromoted = catApplied.promotedCount + crossApplied.promotedCount;
      const totalCrossYear = catApplied.crossYearCount + crossApplied.crossYearCount;
      showToast(
        `已同步「${plan.planName}」（${plan.courses.length} 门）：新识别方案内跨选 ${totalPromoted} 个班（含跨学年/跨学期 ${totalCrossYear} 个班）`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '读取个人培养方案失败';
      if (msg.includes('未登录') || msg.includes('二次认证')) {
        setPreferJwxtVerify(true);
        setConnectOpen(true);
      }
      showToast(msg);
    } finally {
      setSyncingProgramPlan(false);
    }
  }, [syncingProgramPlan, showToast]);

  const handleImportCrossCourse = useCallback(
    (cls: CourseClass, addToPlan: boolean, targetPool?: 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC') => {
      if (cls.dataSource === 'demo' && workspaceRef.current.catalog.source !== 'demo') {
        showToast('演示课程不能加入真实工作区');
        return;
      }
      const resolvedPool: CoursePoolType =
        targetPool ??
        (cls.classType === 'TYKC'
          ? 'TYKC'
          : cls.classType === 'XGXK'
            ? 'XGXK'
            : cls.courseNumber && inPlanCourseNumbers.has(cls.courseNumber.trim().toUpperCase())
              ? 'FANKC'
              : 'FAWKC');
      const resolvedNature = resolveCourseNature(cls);
      const normalizedCls: CourseClass = {
        ...cls,
        classType: resolvedPool,
        courseKey:
          resolvedPool === 'TYKC'
            ? buildNormalizedCourseKey(cls.courseNumber, cls.courseName, 'TYKC', cls.sportName)
            : cls.courseKey,
        courseNature:
          resolvedPool === 'TYKC'
            ? resolvedNature === 'general_elective'
              ? 'general_elective'
              : 'public_required'
            : resolvedPool === 'XGXK'
              ? resolvedNature
              : resolvedPool === 'FANKC'
                ? cls.courseNature === 'cross_elective' || !cls.courseNature
                  ? 'major_elective'
                  : cls.courseNature
                : 'cross_elective',
        courseTypeName:
          resolvedPool === 'TYKC'
            ? cls.courseTypeName || '公共体育（教务全校课表）'
            : resolvedPool === 'FANKC'
              ? '方案内跨选（教务全校课表）'
              : resolvedPool === 'FAWKC'
                ? '跨专业跨选（教务全校课表）'
                : cls.courseTypeName,
      };
      const defaultVolunteerRank = normalizedCls.isPreselected ? '' : '1';
      const current = workspaceRef.current;
      const currentPlan = current.plans.find((p) => p.id === current.activePlanId) ?? current.plans[0];
      const selection = addToPlan
        ? addCourseSelection(
            currentPlan.selections,
            normalizedCls,
            courseMapRef.current,
            defaultVolunteerRank,
          )
        : null;
      setWorkspace((prev) => {
        const alreadyInCross = prev.crossSelectCourses.some(
          (c) => c.teachingClassId === normalizedCls.teachingClassId,
        );
        const alreadyInCatalog = prev.catalog.courses.some(
          (c) => c.teachingClassId === normalizedCls.teachingClassId,
        );
        const nextCross = alreadyInCatalog
          ? prev.crossSelectCourses
          : alreadyInCross
            ? prev.crossSelectCourses.map((c) =>
                c.teachingClassId === normalizedCls.teachingClassId ? normalizedCls : c,
              )
            : [normalizedCls, ...prev.crossSelectCourses];

        const nextPoolOverrides =
          alreadyInCatalog && targetPool
            ? { ...prev.poolOverrides, [normalizedCls.teachingClassId]: resolvedPool }
            : prev.poolOverrides;

        const targetId = prev.plans.some((p) => p.id === prev.activePlanId)
          ? prev.activePlanId
          : prev.plans[0]?.id;

        let liveCourseMap = courseMapRef.current;
        if (addToPlan) {
          // 补充 prev 中刚新增但尚未提交到 courseMapRef 的跨选/自建课，避免连续快点同门课两班时误双选
          const missingFromRef = [...prev.crossSelectCourses, ...prev.manualCourses].filter(
            (c) => !liveCourseMap.has(c.teachingClassId),
          );
          if (missingFromRef.length > 0) {
            liveCourseMap = new Map(liveCourseMap);
            for (const c of missingFromRef) {
              liveCourseMap.set(c.teachingClassId, c);
            }
          }
        }

        const nextPlans = addToPlan
          ? prev.plans.map((p) => {
              if (p.id !== targetId) return p;
              const result = addCourseSelection(
                p.selections,
                normalizedCls,
                liveCourseMap,
                defaultVolunteerRank,
              );
              return result.selections === p.selections
                ? p
                : {
                    ...p,
                    updatedAt: new Date().toISOString(),
                    selections: result.selections,
                  };
            })
          : prev.plans;

        return {
          ...prev,
          crossSelectCourses: nextCross,
          poolOverrides: nextPoolOverrides,
          plans: nextPlans,
        };
      });
      const poolLabel = COURSE_POOL_META[resolvedPool].label;
      showToast(
        selection?.status === 'locked'
          ? '已加入目录；同门课已有锁定教学班，请先解锁后再换班'
          : selection?.status === 'replaced'
            ? `已将《${normalizedCls.courseName}》切换至 ${normalizedCls.teacherName} 教学班`
            : addToPlan
              ? `已按「${poolLabel}」导入并排入《${normalizedCls.courseName}》`
              : `已将《${normalizedCls.courseName}》加入「${poolLabel}」目录`,
      );
    },
    [inPlanCourseNumbers, showToast],
  );

  const handleDeleteCrossCourse = useCallback(
    (teachingClassId: string) => {
      const ws = workspaceRef.current;
      const isLockedInAnyPlan = ws.plans.some((p) =>
        p.selections.some((s) => s.teachingClassId === teachingClassId && s.locked),
      );
      if (isLockedInAnyPlan) {
        showToast('该跨选课程在某套方案中已锁定，请先解锁后再移出');
        return;
      }
      setWorkspace((prev) => ({
        ...prev,
        crossSelectCourses: prev.crossSelectCourses.filter(
          (c) => c.teachingClassId !== teachingClassId,
        ),
        plans: prev.plans.map((p) => ({
          ...p,
          selections: p.selections.filter((s) => s.teachingClassId !== teachingClassId),
        })),
      }));
      showToast('已移出教务跨选候选课程');
    },
    [showToast],
  );

  const handleMergeCrossSnapshot = useCallback(
    (snapshot: CatalogSnapshot) => {
      let addedInPlan = 0;
      let addedCross = 0;
      setWorkspace((prev) => {
        const existing = new Set<string>([
          ...prev.catalog.courses.map((c) => c.teachingClassId),
          ...prev.crossSelectCourses.map((c) => c.teachingClassId),
        ]);
        const incoming: CourseClass[] = [];
        for (const c of snapshot.courses) {
          if (existing.has(c.teachingClassId)) continue;
          existing.add(c.teachingClassId);
          const isPe = c.classType === 'TYKC';
          const isGeneral = c.classType === 'XGXK';
          const isInPlan =
            !isPe &&
            !isGeneral &&
            Boolean(c.courseNumber && inPlanCourseNumbers.has(c.courseNumber.trim().toUpperCase()));
          if (isPe || isInPlan) addedInPlan++;
          else addedCross++;
          const nextPool: CoursePoolType = isPe
            ? 'TYKC'
            : isGeneral
              ? 'XGXK'
              : isInPlan
                ? 'FANKC'
                : 'FAWKC';
          incoming.push({
            ...c,
            classType: nextPool,
            courseKey: isPe
              ? buildNormalizedCourseKey(c.courseNumber, c.courseName, 'TYKC', c.sportName)
              : c.courseKey,
            courseNature: isPe
              ? resolveCourseNature(c) === 'general_elective'
                ? 'general_elective'
                : 'public_required'
              : isGeneral
                ? resolveCourseNature(c)
                : isInPlan
                  ? c.courseNature && c.courseNature !== 'cross_elective'
                    ? c.courseNature
                    : 'major_elective'
                  : 'cross_elective',
            dataSource: c.dataSource ?? 'jwxt',
            isPreselected: false,
          });
        }
        return {
          ...prev,
          crossSelectCourses: [...incoming, ...prev.crossSelectCourses],
        };
      });
      showToast(
        addedInPlan > 0
          ? `已从快照合并 ${addedInPlan} 个方案内跨选班与 ${addedCross} 个跨专业/通识班`
          : `已从快照追加合并 ${addedCross} 个跨选候选教学班`,
      );
    },
    [inPlanCourseNumbers, showToast],
  );

  const handleCatalogSynced = useCallback(
    (snapshot: CatalogSnapshot, meta?: UnifiedSyncResponse) => {
      setWorkspace(prev => applyCatalogSync(prev, snapshot));
      setSlotFilter(null);
      setSearchKeyword('');
      if (meta?.syncWarnings?.length || meta?.jwxtWarning) {
        const missing = meta.syncWarnings?.length
          ? `未获取 ${meta.syncWarnings.length} 个课程池（${meta.syncWarnings.join('、')}）`
          : '';
        showToast([`已同步 ${snapshot.courses.length} 个教学班`, missing, meta.jwxtWarning].filter(Boolean).join('；'));
      } else if (meta?.jwxtIncluded && meta.mergeStats) {
        const {
          xkfwCount,
          jwxtAddedInPlanCount = 0,
          jwxtAddedCrossYearInPlanCount = 0,
          jwxtAddedCrossCount,
          enrichedCount,
        } = meta.mergeStats;
        const planSummary = meta.programPlanIncluded
          ? `（已关联培养方案，识别跨学年/跨学期方案内 ${jwxtAddedCrossYearInPlanCount} 班）`
          : meta.programPlanWarning
            ? `（${meta.programPlanWarning}）`
            : '';
        showToast(
          `已合并 ${snapshot.courses.length} 个教学班（选课系统 ${xkfwCount} + 方案内跨选 ${jwxtAddedInPlanCount} + 跨专业 ${jwxtAddedCrossCount}，补全 ${enrichedCount} 门）${planSummary}`,
        );
      } else {
        showToast(`已同步 ${snapshot.courses.length} 个教学班（来自 ${snapshot.termLabel}）`);
      }
    },
    [showToast],
  );

  const handleRefreshCapacity = useCallback(
    async (teachingClassId: string) => {
      try {
        const cap = await xkfwApi.checkCapacity(teachingClassId);
        setWorkspace((prev) => ({
          ...prev,
          catalog: {
            ...prev.catalog,
            courses: prev.catalog.courses.map((c) =>
              c.teachingClassId === teachingClassId
                ? { ...c, capacity: cap.capacity, selectedCount: cap.selectedCount }
                : c,
            ),
          },
        }));
        setInspectClass((cur) =>
          cur && cur.teachingClassId === teachingClassId
            ? { ...cur, capacity: cap.capacity, selectedCount: cap.selectedCount }
            : cur,
        );
        showToast(`容量已更新：${cap.selectedCount}/${cap.capacity}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '容量刷新失败');
      }
    },
    [showToast],
  );

  const handleApplyAutoSchedule = useCallback(
    (classes: CourseClass[]) => {
      updateActivePlan((plan) => {
        return {
          ...plan,
          selections: selectionsForSchedule(classes, plan.selections),
        };
      });
      showToast(`已应用智能无冲突方案（共 ${classes.length} 门课）`);
    },
    [showToast, updateActivePlan],
  );

  const handleSaveAutoScheduleAsNew = useCallback(
    (name: string, classes: CourseClass[]) => {
      const now = new Date().toISOString();
      const id = `plan-${Date.now()}`;
      setWorkspace((prev) => {
        const curPlan = prev.plans.find((p) => p.id === prev.activePlanId) ?? prev.plans[0];
        const newPlan: SchedulePlan = {
          id,
          name,
          createdAt: now,
          updatedAt: now,
          selections: selectionsForSchedule(classes, curPlan.selections),
        };
        return {
          ...prev,
          plans: [...prev.plans, newPlan],
          activePlanId: id,
        };
      });
      showToast(`已保存新方案「${name}」`);
    },
    [showToast],
  );

  const handleAddManualCourse = useCallback(
    (cls: CourseClass, addToPlan: boolean) => {
      setWorkspace((prev) => {
        const targetId = prev.plans.some((p) => p.id === prev.activePlanId)
          ? prev.activePlanId
          : prev.plans[0]?.id;
        return {
          ...prev,
          manualCourses: [cls, ...prev.manualCourses],
          plans: addToPlan
            ? prev.plans.map((p) =>
                p.id === targetId
                  ? {
                      ...p,
                      selections: [
                        ...p.selections,
                        { teachingClassId: cls.teachingClassId, locked: false, volunteerRank: '' },
                      ],
                    }
                  : p,
              )
            : prev.plans,
        };
      });
      showToast(`已添加自定义课程《${cls.courseName}》`);
    },
    [showToast],
  );

  const handleDeleteManualCourse = useCallback(
    (teachingClassId: string) => {
      const ws = workspaceRef.current;
      const isLockedInAnyPlan = ws.plans.some((p) =>
        p.selections.some((s) => s.teachingClassId === teachingClassId && s.locked),
      );
      if (isLockedInAnyPlan) {
        showToast('该自定义课程在某套方案中已锁定，请先解锁后再删除');
        return;
      }
      setWorkspace((prev) => ({
        ...prev,
        manualCourses: prev.manualCourses.filter((c) => c.teachingClassId !== teachingClassId),
        plans: prev.plans.map((p) => ({
          ...p,
          selections: p.selections.filter((s) => s.teachingClassId !== teachingClassId),
        })),
      }));
      showToast('已删除自定义课程');
    },
    [showToast],
  );

  const handleExportPng = useCallback(async () => {
    const { exportTimetablePng } = await import('./lib/exportPng');
    const ws = workspaceRef.current;
    const plan = ws.plans.find((p) => p.id === ws.activePlanId) ?? ws.plans[0];
    const cmap = courseMapRef.current;
    const classes = plan.selections
      .map((sel) => cmap.get(sel.teachingClassId))
      .filter((c): c is CourseClass => Boolean(c));
    try {
      await exportTimetablePng({
        planName: plan.name,
        termLabel: ws.catalog.termLabel,
        classes,
        selectedWeek,
        season: ws.season,
        showWeekend: ws.showWeekend,
      });
      showToast('已导出高清课表 PNG 图片');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'PNG 导出失败');
    }
  }, [selectedWeek, showToast]);

  const handleClickEmptySlot = useCallback((dayOfWeek: number, period: number) => {
    setSlotFilter((prev) =>
      prev && prev.dayOfWeek === dayOfWeek && prev.period === period
        ? null
        : { dayOfWeek, period },
    );
    setLeftTab('explorer');
  }, []);

  const handleClearSlotFilter = useCallback(() => setSlotFilter(null), []);
  const handleOpenConnectXkfw = useCallback(() => {
    setPreferJwxtVerify(false);
    setConnectOpen(true);
  }, []);
  const handleOpenSchoolSearch = useCallback(() => setSchoolSearchOpen(true), []);
  const handleOpenAutoSchedule = useCallback(() => {
    setAutoScheduleInitialKeys([]);
    setAutoScheduleOpen(true);
  }, []);
  const handleOpenManualCourse = useCallback(() => setManualOpen(true), []);
  const handleOpenImportExport = useCallback(() => setImportExportOpen(true), []);

  const handleChangeSeason = useCallback((season: SeasonSchedule) => {
    setWorkspace((prev) => ({ ...prev, season }));
  }, []);

  const handleToggleWeekend = useCallback(() => {
    setWorkspace((prev) => ({ ...prev, showWeekend: !prev.showWeekend }));
  }, []);

  const handleUpdateCreditGoal = useCallback((creditGoal: CreditGoalConfig) => {
    setWorkspace((prev) => ({ ...prev, creditGoal }));
  }, []);

  const handleToggleRequired = useCallback((courseKey: string) => {
    setWorkspace((prev) => ({
      ...prev,
      trainingPlan: prev.trainingPlan.map((t) =>
        t.courseKey === courseKey ? { ...t, required: !t.required } : t,
      ),
    }));
  }, []);

  const handleRemoveTrainingEntry = useCallback((courseKey: string) => {
    setWorkspace((prev) => ({
      ...prev,
      trainingPlan: prev.trainingPlan.filter((t) => t.courseKey !== courseKey),
    }));
  }, []);

  const handleAddTrainingEntry = useCallback((entry: TrainingPlanEntry) => {
    setWorkspace((prev) => ({
      ...prev,
      trainingPlan: [entry, ...prev.trainingPlan],
    }));
  }, []);

  const handleJumpToCourse = useCallback((kw: string, category?: CoursePoolType) => {
    setSearchKeyword(kw);
    setSlotFilter(null);
    if (category && category !== 'TJKC' && category !== 'FANKC') {
      setExplorerJump({ pool: 'ALL', nonce: Date.now() });
    }
    setLeftTab('explorer');
  }, []);

  const handleJumpToFankc = useCallback((crossYearOnly = true) => {
    setSearchKeyword('');
    setSlotFilter(null);
    setExplorerJump({ pool: 'FANKC', crossYearOnly, nonce: Date.now() });
    setLeftTab('explorer');
  }, []);

  const handleInspectCourseDetail = useCallback((cls: CourseClass) => {
    setInspectAutoEditSchedule(false);
    setInspectClass(cls);
  }, []);

  const handleEditCourseSchedule = useCallback((cls: CourseClass) => {
    setInspectAutoEditSchedule(true);
    setInspectClass(cls);
  }, []);

  const catalogIdentity = `${workspace.catalog.source}|${workspace.catalog.batchCode || ''}|${workspace.catalog.exportedAt}`;

  const handleAutoScheduleFromPlan = useCallback((keys: string[]) => {
    setAutoScheduleInitialKeys(keys);
    setAutoScheduleOpen(true);
  }, []);

  if (hydratingStorage) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#F6F8FB]">
        <div className="px-5 py-4 rounded-2xl bg-white border border-slate-200 shadow-sm text-center space-y-1.5">
          <div className="text-sm font-bold text-slate-800">正在从本地 IndexedDB 恢复课表工作区...</div>
          <div className="text-xs text-slate-500">支持万级双源全校课程目录，无需重复同步</div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F6F8FB]">
      <HeaderBar
        catalog={workspace.catalog}
        plans={workspace.plans}
        activePlanId={activePlan.id}
        onSelectPlan={handleSelectPlan}
        onCreatePlan={handleCreatePlan}
        onDuplicatePlan={handleDuplicatePlan}
        onRenamePlan={handleRenamePlan}
        onDeletePlan={handleDeletePlan}
        onOpenConnect={handleOpenConnectXkfw}
        onOpenSchoolCourseSearch={handleOpenSchoolSearch}
        onOpenAutoSchedule={handleOpenAutoSchedule}
        onOpenManualCourse={handleOpenManualCourse}
        onOpenImportExport={handleOpenImportExport}
      />

      {/* 主工作区：左选课与培养计划面板 + 右实时交互课表 */}
      <main className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左侧边栏 */}
        <aside className="w-[380px] xl:w-[420px] shrink-0 bg-white border-r border-slate-200/90 flex flex-col min-h-0">
          {/* 三段式导航 */}
          <div className="grid grid-cols-3 p-1.5 bg-slate-100/80 border-b border-slate-200/80 gap-1 shrink-0">
            {[
              {
                key: 'explorer' as LeftTab,
                label: '选课目录',
                icon: <Compass className="w-3.5 h-3.5" />,
                badge: allCourses.length,
              },
              {
                key: 'plan' as LeftTab,
                label: '培养计划',
                icon: <BookMarked className="w-3.5 h-3.5" />,
                badge: workspace.trainingPlan.length,
              },
              {
                key: 'selected' as LeftTab,
                label: '已排清单',
                icon: <ListChecks className="w-3.5 h-3.5" />,
                badge: activeClasses.length,
              },
            ].map((tab) => {
              const active = leftTab === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setLeftTab(tab.key)}
                  className={`py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    active
                      ? 'bg-white text-blue-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                      active ? 'bg-blue-50 text-blue-600' : 'bg-slate-200/70 text-slate-500'
                    }`}
                  >
                    {tab.badge}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            {leftTab === 'explorer' && (
              <CourseExplorer
                allCourses={allCourses}
                catalogIdentity={catalogIdentity}
                selectedClasses={activeClasses}
                campuses={workspace.catalog.campuses}
                trainingPlanKeys={trainingPlanKeys}
                programPlan={workspace.catalog.programPlan}
                explorerJump={explorerJump}
                syncingProgramPlan={syncingProgramPlan}
                searchKeyword={searchKeyword}
                onSearchChange={setSearchKeyword}
                slotFilter={slotFilter}
                onClearSlotFilter={handleClearSlotFilter}
                isLiveConnected={workspace.catalog.source === 'xkfw'}
                onToggleCourseClass={handleToggleCourseClass}
                onToggleTrainingPlan={handleToggleTrainingPlan}
                onHoverClass={setHoverClass}
                onInspectClass={handleInspectCourseDetail}
                onRefreshCapacity={handleRefreshCapacity}
                onOpenSchoolCourseSearch={handleOpenSchoolSearch}
                onSyncTrainingPlan={handleSyncTrainingPlan}
              />
            )}

            {leftTab === 'plan' && (
              <TrainingPlanPanel
                trainingPlan={workspace.trainingPlan}
                programPlan={workspace.catalog.programPlan}
                selectedClasses={activeClasses}
                allCourses={allCourses}
                analysis={analysis}
                creditGoal={workspace.creditGoal}
                isLiveConnected={workspace.catalog.source === 'xkfw'}
                syncingProgramPlan={syncingProgramPlan}
                onUpdateCreditGoal={handleUpdateCreditGoal}
                onToggleRequired={handleToggleRequired}
                onRemoveEntry={handleRemoveTrainingEntry}
                onAddEntry={handleAddTrainingEntry}
                onJumpToCourse={handleJumpToCourse}
                onJumpToFankc={handleJumpToFankc}
                onSyncTrainingPlan={handleSyncTrainingPlan}
                onAutoScheduleFromPlan={handleAutoScheduleFromPlan}
              />
            )}

            {leftTab === 'selected' && (
              <SelectedListPanel
                selections={activePlan.selections}
                courseMap={courseMap}
                allCourses={allCourses}
                analysis={analysis}
                onToggleLock={handleToggleLock}
                onSetVolunteerRank={handleSetVolunteerRank}
                onRemoveClass={handleRemoveClass}
                onInspectClass={handleInspectCourseDetail}
                onEditClassSchedule={handleEditCourseSchedule}
                onHoverClass={setHoverClass}
                onClearUnlocked={handleClearUnlocked}
              />
            )}
          </div>
        </aside>

        {/* 右侧：交互式周课表 */}
        <section className="flex-1 min-w-0 min-h-0">
          <TimetableGrid
            planName={activePlan.name}
            classes={activeClasses}
            selections={activePlan.selections}
            analysis={analysis}
            hoverClass={hoverClass}
            selectedWeek={selectedWeek}
            onSelectWeek={setSelectedWeek}
            season={workspace.season}
            onChangeSeason={handleChangeSeason}
            showWeekend={workspace.showWeekend}
            onToggleWeekend={handleToggleWeekend}
            activeSlotFilter={slotFilter}
            onClickEmptySlot={handleClickEmptySlot}
            onClickCourseBlock={handleInspectCourseDetail}
            onEditCourseSchedule={handleEditCourseSchedule}
            onExportPng={handleExportPng}
          />
        </section>
      </main>

      {/* 按需懒加载弹窗集合：未打开时不挂载、不执行内部 useMemo */}
      <Suspense fallback={null}>
        {inspectClass && (
          <CourseDetailModal
            course={courseMap.get(inspectClass.teachingClassId) ?? inspectClass}
            allCourses={allCourses}
            selectedClasses={activeClasses}
            selectionMeta={activePlan.selections.find(
              (s) => s.teachingClassId === inspectClass.teachingClassId,
            )}
            inTrainingPlan={trainingPlanKeys.has(inspectClass.courseKey)}
            isLiveConnected={workspace.catalog.source === 'xkfw'}
            isRemovableCrossCourse={crossSelectIdSet.has(inspectClass.teachingClassId)}
            manualNatureOverride={workspace.natureOverrides[inspectClass.courseKey]}
            manualPoolOverride={workspace.poolOverrides[inspectClass.teachingClassId]}
            manualScheduleOverride={workspace.scheduleOverrides?.[inspectClass.teachingClassId]}
            initialEditingSchedule={inspectAutoEditSchedule}
            onClose={() => {
              setInspectClass(null);
              setInspectAutoEditSchedule(false);
            }}
            onToggleClass={handleToggleCourseClass}
            onToggleLock={handleToggleLock}
            onSetVolunteerRank={handleSetVolunteerRank}
            onToggleTrainingPlan={handleToggleTrainingPlan}
            onSetCourseNature={handleSetCourseNature}
            onSetCoursePool={handleSetCoursePool}
            onSetCourseSchedule={handleSetCourseSchedule}
            onDeleteManualCourse={handleDeleteManualCourse}
            onDeleteCrossCourse={handleDeleteCrossCourse}
            onRefreshCapacity={handleRefreshCapacity}
          />
        )}

        {connectOpen && (
          <ConnectXkfwModal
            open={connectOpen}
            preferJwxtVerify={preferJwxtVerify}
            onClose={() => {
              setConnectOpen(false);
              setPreferJwxtVerify(false);
            }}
            onCatalogSynced={handleCatalogSynced}
            onJwxtVerified={() => {
              showToast('教务全校课表二次认证已通过，可直接检索或合并跨选课程');
              setSchoolSearchOpen(true);
            }}
          />
        )}

        {schoolSearchOpen && (
          <SchoolCourseSearchModal
            open={schoolSearchOpen}
            allowDemoImport={workspace.catalog.source === 'demo'}
            batchName={workspace.catalog.batchName || workspace.catalog.termLabel}
            batchCode={workspace.catalog.batchCode || ''}
            defaultTermCode={resolveSelectionTermCode({
              explicitTermCode: workspace.catalog.termCode,
              batchName: workspace.catalog.batchName || workspace.catalog.termLabel,
              batchCode: workspace.catalog.batchCode,
              courses: workspace.catalog.courses,
              programPlan: workspace.catalog.programPlan,
            })}
            selectedClasses={activeClasses}
            existingCourseIds={existingCourseIds}
            inPlanCourseNumbers={inPlanCourseNumbers}
            programPlan={workspace.catalog.programPlan}
            slotFilter={slotFilter}
            onClose={() => setSchoolSearchOpen(false)}
            onOpenConnectJwxt={() => {
              setPreferJwxtVerify(true);
              setConnectOpen(true);
            }}
            onImportCrossCourse={handleImportCrossCourse}
          />
        )}

        {autoScheduleOpen && (
          <AutoSchedulerModal
            open={autoScheduleOpen}
            allCourses={allCourses}
            lockedClasses={lockedClasses}
            campuses={workspace.catalog.campuses}
            initialCourseKeys={autoScheduleInitialKeys}
            onClose={() => setAutoScheduleOpen(false)}
            onApplyToCurrent={handleApplyAutoSchedule}
            onSaveAsNewPlan={handleSaveAutoScheduleAsNew}
          />
        )}

        {manualOpen && (
          <ManualCourseModal
            open={manualOpen}
            campuses={workspace.catalog.campuses}
            onClose={() => setManualOpen(false)}
            onAddManualCourse={handleAddManualCourse}
          />
        )}

        {importExportOpen && (
          <ImportExportModal
            open={importExportOpen}
            workspace={workspace}
            activePlan={activePlan}
            activeClasses={activeClasses}
            courseMap={courseMap}
            onClose={() => setImportExportOpen(false)}
            onExportPng={handleExportPng}
            onUpdateTermStartMonday={(termStartMonday) =>
              setWorkspace((prev) => ({ ...prev, termStartMonday }))
            }
            onImportSnapshot={(snapshot) => {
              setWorkspace((prev) => ({
                ...createDefaultWorkspace(snapshot),
                crossSelectCourses: prev.crossSelectCourses,
                manualCourses: prev.manualCourses,
                natureOverrides: prev.natureOverrides,
                poolOverrides: prev.poolOverrides,
                scheduleOverrides: prev.scheduleOverrides,
                season: prev.season,
                showWeekend: prev.showWeekend,
                creditGoal: prev.creditGoal,
                termStartMonday: prev.termStartMonday,
                trainingPlan: deriveTrainingPlanFromCatalog(snapshot.courses),
              }));
            }}
            onMergeCrossSnapshot={handleMergeCrossSnapshot}
            onImportWorkspace={(ws) => setWorkspace(ws)}
            onResetToDemo={() => setWorkspace(createDefaultWorkspace())}
          />
        )}
      </Suspense>

      {/* 轻提示 Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-900/95 text-white text-xs font-medium shadow-xl border border-slate-700 animate-fade-in">
          {toast}
        </div>
      )}
    </div>
  );
}
