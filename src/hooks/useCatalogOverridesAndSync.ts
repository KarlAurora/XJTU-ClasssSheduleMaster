import {
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CatalogSnapshot,
  type CourseClass,
  type CourseNature,
  type CoursePoolType,
  type ScheduleOverride,
  type TrainingPlanEntry,
} from '@shared/types';
import { formatPeGroupName, resolveCourseNature } from '@shared/courseClassification';
import { addCourseSelection, normalizeImportedCrossCourse } from '@shared/planSelections';
import { applyProgramPlanToCourses, resolveSelectionTermCode } from '@shared/programPlan';
import { formatLocationsSummary, formatSessionsSummary } from '@shared/scheduleParser';
import { plannerApi, type UnifiedSyncResponse } from '../lib/api';
import {
  applyCatalogSync,
  createDefaultWorkspace,
  getActivePlan,
  type PersistedWorkspace,
} from '../lib/storage';

function applyUserCourseOverrides(
  course: CourseClass,
  poolOverride: CoursePoolType | undefined,
  natureOverride: CourseNature | undefined,
  scheduleOverride: ScheduleOverride | undefined,
): CourseClass {
  const nextPool = poolOverride ?? course.classType;
  let nextNature = natureOverride ?? course.courseNature;
  let nextNatureSource = natureOverride ? ('manual' as const) : course.courseNatureSource;

  if (!natureOverride && poolOverride) {
    if (poolOverride === 'FANKC' && course.courseNature === 'cross_elective') {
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

  const nextSessions = scheduleOverride ? scheduleOverride.sessions : course.sessions;
  const nextClassTime = scheduleOverride
    ? formatSessionsSummary(scheduleOverride.sessions)
    : course.classTime;
  const nextTeachingPlace = scheduleOverride
    ? scheduleOverride.teachingPlace ||
      formatLocationsSummary(scheduleOverride.sessions, course.teachingPlace)
    : course.teachingPlace;

  return {
    ...course,
    classType: nextPool,
    courseNature: nextNature,
    courseNatureSource: nextNatureSource,
    sessions: nextSessions,
    classTime: nextClassTime,
    teachingPlace: nextTeachingPlace,
    ...(scheduleOverride ? { hasManualSchedule: true } : {}),
  };
}

interface CatalogHookDeps {
  workspace: PersistedWorkspace;
  setWorkspace: Dispatch<SetStateAction<PersistedWorkspace>>;
  workspaceRef: MutableRefObject<PersistedWorkspace>;
  courseMapRef: MutableRefObject<Map<string, CourseClass>>;
  setInspectedClass: Dispatch<SetStateAction<CourseClass | null>>;
  onRequireJwxtLogin: () => void;
  onResetExplorerFilters: () => void;
  showToast: (message: string) => void;
}

/**
 * 封装课程目录融合（应用性质/归属池/补录时间覆盖）、培养方案同步、跨选导入与容量刷新。
 */
export function useCatalogOverridesAndSync({
  workspace,
  setWorkspace,
  workspaceRef,
  courseMapRef,
  setInspectedClass,
  onRequireJwxtLogin,
  onResetExplorerFilters,
  showToast,
}: CatalogHookDeps) {
  const [isSyncingProgramPlan, setIsSyncingProgramPlan] = useState(false);

  const allCourses = useMemo(() => {
    const merged: CourseClass[] = [];
    const seenIds = new Set<string>();
    const sources = [
      workspace.catalog.courses,
      workspace.crossSelectCourses,
      workspace.manualCourses,
    ];

    for (const list of sources) {
      for (const course of list) {
        if (seenIds.has(course.teachingClassId)) continue;
        seenIds.add(course.teachingClassId);
        const poolOverride = workspace.poolOverrides[course.teachingClassId];
        const natureOverride = workspace.natureOverrides[course.courseKey];
        const scheduleOverride = workspace.scheduleOverrides[course.teachingClassId];
        if (!poolOverride && !natureOverride && !scheduleOverride) {
          merged.push(course);
          continue;
        }
        merged.push(
          applyUserCourseOverrides(course, poolOverride, natureOverride, scheduleOverride),
        );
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

  const inPlanCourseNumbers = useMemo(() => {
    const numbers = new Set<string>();
    for (const course of allCourses) {
      if ((course.classType === 'TJKC' || course.classType === 'FANKC') && course.courseNumber) {
        numbers.add(course.courseNumber.trim().toUpperCase());
      }
    }
    for (const entry of workspace.trainingPlan) {
      if ((entry.category === 'TJKC' || entry.category === 'FANKC') && entry.courseNumber) {
        numbers.add(entry.courseNumber.trim().toUpperCase());
      }
    }
    for (const planCourse of workspace.catalog.programPlan?.courses ?? []) {
      if (planCourse.courseNumber) {
        numbers.add(planCourse.courseNumber.trim().toUpperCase());
      }
    }
    return numbers;
  }, [allCourses, workspace.trainingPlan, workspace.catalog.programPlan]);

  const handleToggleTrainingPlan = useCallback(
    (cls: CourseClass) => {
      setWorkspace((prev) => {
        const exists = prev.trainingPlan.some((entry) => entry.courseKey === cls.courseKey);
        if (exists) {
          return {
            ...prev,
            trainingPlan: prev.trainingPlan.filter((entry) => entry.courseKey !== cls.courseKey),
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
        return { ...prev, trainingPlan: [...prev.trainingPlan, entry] };
      });
    },
    [setWorkspace],
  );

  const handleSetCourseNature = useCallback(
    (courseKey: string, nature: CourseNature | null) => {
      setWorkspace((prev) => {
        const nextOverrides = { ...prev.natureOverrides };
        if (nature) nextOverrides[courseKey] = nature;
        else delete nextOverrides[courseKey];

        const nextTrainingPlan = prev.trainingPlan.map((entry) => {
          if (entry.courseKey !== courseKey || !nature) return entry;
          return {
            ...entry,
            courseNature: nature,
            required: nature === 'major_required' || nature === 'public_required',
          };
        });
        return { ...prev, natureOverrides: nextOverrides, trainingPlan: nextTrainingPlan };
      });
      setInspectedClass((cur) =>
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
    [setInspectedClass, setWorkspace, showToast],
  );

  const handleSetCoursePool = useCallback(
    (teachingClassIds: string[], courseKey: string, pool: CoursePoolType | null) => {
      if (teachingClassIds.length === 0) return;
      setWorkspace((prev) => {
        const nextPoolOverrides = { ...prev.poolOverrides };
        for (const tid of teachingClassIds) {
          if (pool) nextPoolOverrides[tid] = pool;
          else delete nextPoolOverrides[tid];
        }
        const nextTrainingPlan = pool
          ? prev.trainingPlan.map((entry) =>
              entry.courseKey === courseKey ? { ...entry, category: pool } : entry,
            )
          : prev.trainingPlan;
        return { ...prev, poolOverrides: nextPoolOverrides, trainingPlan: nextTrainingPlan };
      });
      showToast(
        pool ? `已将选课归属调整为「${COURSE_POOL_META[pool].label}」` : '已恢复默认选课归属',
      );
    },
    [setWorkspace, showToast],
  );

  const handleSetCourseSchedule = useCallback(
    (teachingClassId: string, override: ScheduleOverride | null) => {
      setWorkspace((prev) => {
        const nextScheduleOverrides = { ...prev.scheduleOverrides };
        if (override && override.sessions.length > 0) {
          nextScheduleOverrides[teachingClassId] = override;
        } else {
          delete nextScheduleOverrides[teachingClassId];
        }
        return { ...prev, scheduleOverrides: nextScheduleOverrides };
      });
      showToast(
        override && override.sessions.length > 0
          ? '已保存手动补录的上课时间，课程将按此显示在周课表并参与冲突检测'
          : '已恢复该课程的系统原始排课时间',
      );
    },
    [setWorkspace, showToast],
  );

  const handleSyncTrainingPlan = useCallback(async () => {
    if (isSyncingProgramPlan) return;
    setIsSyncingProgramPlan(true);
    try {
      const res = await plannerApi.fetchJwxtTrainingPlan({ refresh: true });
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
      const catApplied = applyProgramPlanToCourses(ws.catalog.courses, plan, targetTermCode, {
        promoteCurrentTermToTjkc: Boolean(ws.catalog.batchCode?.startsWith('JWXT-')),
      });
      const crossApplied = applyProgramPlanToCourses(ws.crossSelectCourses, plan, targetTermCode);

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
        onRequireJwxtLogin();
      }
      showToast(msg);
    } finally {
      setIsSyncingProgramPlan(false);
    }
  }, [isSyncingProgramPlan, onRequireJwxtLogin, setWorkspace, showToast, workspaceRef]);

  const handleImportCrossCourse = useCallback(
    (cls: CourseClass, addToPlan: boolean, targetPool?: 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC') => {
      if (cls.dataSource === 'demo' && workspaceRef.current.catalog.source !== 'demo') {
        showToast('演示课程不能加入真实工作区');
        return;
      }

      const { course: normalizedCls } = normalizeImportedCrossCourse(cls, {
        inPlanCourseNumbers,
        targetPool,
        sourceLabel: '教务全校课表',
      });
      const defaultVolunteerRank = normalizedCls.isPreselected ? '' : '1';
      const currentPlan = getActivePlan(workspaceRef.current);
      const selection = addToPlan
        ? addCourseSelection(
            currentPlan.selections,
            normalizedCls,
            courseMapRef.current,
            defaultVolunteerRank,
          )
        : null;

      setWorkspace((prev) => {
        const isInCross = prev.crossSelectCourses.some(
          (item) => item.teachingClassId === normalizedCls.teachingClassId,
        );
        const isInCatalog = prev.catalog.courses.some(
          (item) => item.teachingClassId === normalizedCls.teachingClassId,
        );
        const nextCross = isInCatalog
          ? prev.crossSelectCourses
          : isInCross
            ? prev.crossSelectCourses.map((item) =>
                item.teachingClassId === normalizedCls.teachingClassId ? normalizedCls : item,
              )
            : [normalizedCls, ...prev.crossSelectCourses];

        const nextPoolOverrides =
          isInCatalog && targetPool
            ? { ...prev.poolOverrides, [normalizedCls.teachingClassId]: normalizedCls.classType }
            : prev.poolOverrides;

        let liveCourseMap = courseMapRef.current;
        if (addToPlan) {
          const missingFromRef = [...prev.crossSelectCourses, ...prev.manualCourses].filter(
            (item) => !liveCourseMap.has(item.teachingClassId),
          );
          if (missingFromRef.length > 0) {
            liveCourseMap = new Map(liveCourseMap);
            for (const item of missingFromRef) liveCourseMap.set(item.teachingClassId, item);
          }
        }

        const targetId = getActivePlan(prev).id;
        const nextPlans = addToPlan
          ? prev.plans.map((plan) => {
              if (plan.id !== targetId) return plan;
              const result = addCourseSelection(
                plan.selections,
                normalizedCls,
                liveCourseMap,
                defaultVolunteerRank,
              );
              return result.selections === plan.selections
                ? plan
                : { ...plan, updatedAt: new Date().toISOString(), selections: result.selections };
            })
          : prev.plans;

        return {
          ...prev,
          crossSelectCourses: nextCross,
          poolOverrides: nextPoolOverrides,
          plans: nextPlans,
        };
      });

      const poolLabel = COURSE_POOL_META[normalizedCls.classType].label;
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
    [courseMapRef, inPlanCourseNumbers, setWorkspace, showToast, workspaceRef],
  );

  const handleDeleteCrossCourse = useCallback(
    (teachingClassId: string) => {
      const isLockedInAnyPlan = workspaceRef.current.plans.some((plan) =>
        plan.selections.some((sel) => sel.teachingClassId === teachingClassId && sel.locked),
      );
      if (isLockedInAnyPlan) {
        showToast('该跨选课程在某套方案中已锁定，请先解锁后再移出');
        return;
      }
      setWorkspace((prev) => ({
        ...prev,
        crossSelectCourses: prev.crossSelectCourses.filter(
          (item) => item.teachingClassId !== teachingClassId,
        ),
        plans: prev.plans.map((plan) => ({
          ...plan,
          selections: plan.selections.filter((sel) => sel.teachingClassId !== teachingClassId),
        })),
      }));
      showToast('已移出教务跨选候选课程');
    },
    [setWorkspace, showToast, workspaceRef],
  );

  const handleMergeCrossSnapshot = useCallback(
    (snapshot: CatalogSnapshot) => {
      let addedInPlan = 0;
      let addedCross = 0;
      setWorkspace((prev) => {
        const existingIds = new Set<string>([
          ...prev.catalog.courses.map((item) => item.teachingClassId),
          ...prev.crossSelectCourses.map((item) => item.teachingClassId),
        ]);
        const incoming: CourseClass[] = [];
        for (const item of snapshot.courses) {
          if (existingIds.has(item.teachingClassId)) continue;
          existingIds.add(item.teachingClassId);
          const { course, isInPlan } = normalizeImportedCrossCourse(item, {
            inPlanCourseNumbers,
            clearPreselected: true,
          });
          if (isInPlan) addedInPlan++;
          else addedCross++;
          incoming.push(course);
        }
        return { ...prev, crossSelectCourses: [...incoming, ...prev.crossSelectCourses] };
      });
      showToast(
        addedInPlan > 0
          ? `已从快照合并 ${addedInPlan} 个方案内跨选班与 ${addedCross} 个跨专业/通识班`
          : `已从快照追加合并 ${addedCross} 个跨选候选教学班`,
      );
    },
    [inPlanCourseNumbers, setWorkspace, showToast],
  );

  const handleCatalogSynced = useCallback(
    (snapshot: CatalogSnapshot, meta?: UnifiedSyncResponse) => {
      setWorkspace((prev) => applyCatalogSync(prev, snapshot));
      onResetExplorerFilters();

      if (meta?.syncWarnings?.length || meta?.jwxtWarning) {
        const missing = meta.syncWarnings?.length
          ? `未获取 ${meta.syncWarnings.length} 个课程池（${meta.syncWarnings.join('、')}）`
          : '';
        showToast(
          [`已同步 ${snapshot.courses.length} 个教学班`, missing, meta.jwxtWarning]
            .filter(Boolean)
            .join('；'),
        );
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
    [onResetExplorerFilters, setWorkspace, showToast],
  );

  const handleRefreshCapacity = useCallback(
    async (teachingClassId: string) => {
      try {
        const cap = await plannerApi.checkCapacity(teachingClassId);
        setWorkspace((prev) => ({
          ...prev,
          catalog: {
            ...prev.catalog,
            courses: prev.catalog.courses.map((item) =>
              item.teachingClassId === teachingClassId
                ? { ...item, capacity: cap.capacity, selectedCount: cap.selectedCount }
                : item,
            ),
          },
        }));
        setInspectedClass((cur) =>
          cur && cur.teachingClassId === teachingClassId
            ? { ...cur, capacity: cap.capacity, selectedCount: cap.selectedCount }
            : cur,
        );
        showToast(`容量已更新：${cap.selectedCount}/${cap.capacity}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '容量刷新失败');
      }
    },
    [setInspectedClass, setWorkspace, showToast],
  );

  const handleAddManualCourse = useCallback(
    (cls: CourseClass, addToPlan: boolean) => {
      setWorkspace((prev) => {
        const targetId = getActivePlan(prev).id;
        return {
          ...prev,
          manualCourses: [cls, ...prev.manualCourses],
          plans: addToPlan
            ? prev.plans.map((plan) =>
                plan.id === targetId
                  ? {
                      ...plan,
                      selections: [
                        ...plan.selections,
                        { teachingClassId: cls.teachingClassId, locked: false, volunteerRank: '' },
                      ],
                    }
                  : plan,
              )
            : prev.plans,
        };
      });
      showToast(`已添加自定义课程《${cls.courseName}》`);
    },
    [setWorkspace, showToast],
  );

  const handleDeleteManualCourse = useCallback(
    (teachingClassId: string) => {
      const isLockedInAnyPlan = workspaceRef.current.plans.some((plan) =>
        plan.selections.some((sel) => sel.teachingClassId === teachingClassId && sel.locked),
      );
      if (isLockedInAnyPlan) {
        showToast('该自定义课程在某套方案中已锁定，请先解锁后再删除');
        return;
      }
      setWorkspace((prev) => ({
        ...prev,
        manualCourses: prev.manualCourses.filter((item) => item.teachingClassId !== teachingClassId),
        plans: prev.plans.map((plan) => ({
          ...plan,
          selections: plan.selections.filter((sel) => sel.teachingClassId !== teachingClassId),
        })),
      }));
      showToast('已删除自定义课程');
    },
    [setWorkspace, showToast, workspaceRef],
  );

  const handleImportSnapshot = useCallback(
    (snapshot: CatalogSnapshot) => {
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
      }));
    },
    [setWorkspace],
  );

  return {
    allCourses,
    inPlanCourseNumbers,
    isSyncingProgramPlan,
    handleToggleTrainingPlan,
    handleSetCourseNature,
    handleSetCoursePool,
    handleSetCourseSchedule,
    handleSyncTrainingPlan,
    handleImportCrossCourse,
    handleDeleteCrossCourse,
    handleMergeCrossSnapshot,
    handleCatalogSynced,
    handleRefreshCapacity,
    handleAddManualCourse,
    handleDeleteManualCourse,
    handleImportSnapshot,
  };
}
