import { useEffect, useMemo, useState } from 'react';
import { BookMarked, Compass, ListChecks } from 'lucide-react';
import type {
  CatalogSnapshot,
  CourseClass,
  CourseNature,
  SchedulePlan,
  SeasonSchedule,
  TrainingPlanEntry,
} from '@shared/types';
import { COURSE_NATURE_META } from '@shared/types';
import { resolveCourseNature } from '@shared/courseClassification';
import { analyzePlan } from '@shared/conflictEngine';
import { deriveTrainingPlanFromCatalog } from '@shared/demoData';
import {
  createDefaultWorkspace,
  loadWorkspace,
  saveWorkspace,
  type CreditGoalConfig,
  type PersistedWorkspace,
} from './lib/storage';
import { exportTimetablePng } from './lib/exportPng';
import { xkfwApi, type UnifiedSyncResponse } from './lib/api';
import { HeaderBar } from './components/HeaderBar';
import { CourseExplorer, type SlotFilter } from './components/CourseExplorer';
import { TrainingPlanPanel } from './components/TrainingPlanPanel';
import { SelectedListPanel } from './components/SelectedListPanel';
import { TimetableGrid } from './components/TimetableGrid';
import { CourseDetailModal } from './components/CourseDetailModal';
import { ConnectXkfwModal } from './components/ConnectXkfwModal';
import { SchoolCourseSearchModal } from './components/SchoolCourseSearchModal';
import { AutoSchedulerModal } from './components/AutoSchedulerModal';
import { ManualCourseModal } from './components/ManualCourseModal';
import { ImportExportModal } from './components/ImportExportModal';

type LeftTab = 'explorer' | 'plan' | 'selected';

export default function App() {
  const [workspace, setWorkspace] = useState<PersistedWorkspace>(() => loadWorkspace());
  const [leftTab, setLeftTab] = useState<LeftTab>('explorer');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [slotFilter, setSlotFilter] = useState<SlotFilter | null>(null);
  const [selectedWeek, setSelectedWeek] = useState<number | 'all'>('all');
  const [hoverClass, setHoverClass] = useState<CourseClass | null>(null);
  const [inspectClass, setInspectClass] = useState<CourseClass | null>(null);

  // Modals
  const [connectOpen, setConnectOpen] = useState(false);
  const [preferJwxtVerify, setPreferJwxtVerify] = useState(false);
  const [schoolSearchOpen, setSchoolSearchOpen] = useState(false);
  const [autoScheduleOpen, setAutoScheduleOpen] = useState(false);
  const [autoScheduleInitialKeys, setAutoScheduleInitialKeys] = useState<string[]>([]);
  const [manualOpen, setManualOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);

  // Toast
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    saveWorkspace(workspace);
  }, [workspace]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 2800);
  };

  // 合并系统/快照课程 + 教务全校跨选候选课程 + 手动自建课程，并统一应用用户手动性质覆盖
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
        const override = workspace.natureOverrides[c.courseKey];
        if (override) {
          merged.push({
            ...c,
            courseNature: override,
            courseNatureSource: 'manual',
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
  ]);

  const existingCourseIds = useMemo(
    () => new Set(allCourses.map((c) => c.teachingClassId)),
    [allCourses],
  );

  const courseMap = useMemo(() => {
    const map = new Map<string, CourseClass>();
    for (const c of allCourses) {
      map.set(c.teachingClassId, c);
    }
    return map;
  }, [allCourses]);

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

  // 更新当前激活方案的辅助函数
  const updateActivePlan = (updater: (plan: SchedulePlan) => SchedulePlan) => {
    setWorkspace((prev) => ({
      ...prev,
      plans: prev.plans.map((p) =>
        p.id === activePlan.id
          ? { ...updater(p), updatedAt: new Date().toISOString() }
          : p,
      ),
    }));
  };

  // 选入 / 换班 / 移除教学班
  const handleToggleCourseClass = (cls: CourseClass) => {
    const existing = activePlan.selections.find(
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
      showToast(`已从「${activePlan.name}」移出《${cls.courseName}》`);
      return;
    }

    // 检查是否已选同门课的其他教学班 -> 一键平滑换班
    const sameCourseSelection = activePlan.selections.find((s) => {
      const c = courseMap.get(s.teachingClassId);
      return c && c.courseKey === cls.courseKey;
    });

    if (sameCourseSelection) {
      if (sameCourseSelection.locked) {
        showToast(`同门课已有锁定教学班，请先解锁后再换班`);
        return;
      }
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.map((s) =>
          s.teachingClassId === sameCourseSelection.teachingClassId
            ? { ...s, teachingClassId: cls.teachingClassId }
            : s,
        ),
      }));
      showToast(`已将《${cls.courseName}》切换至 ${cls.teacherName} 教学班`);
      return;
    }

    updateActivePlan((plan) => ({
      ...plan,
      selections: [
        ...plan.selections,
        {
          teachingClassId: cls.teachingClassId,
          locked: false,
          volunteerRank: cls.isPreselected ? '' : '1',
        },
      ],
    }));
    showToast(`已加入《${cls.courseName}》（${cls.teacherName}）`);
  };

  const handleToggleLock = (teachingClassId: string) => {
    updateActivePlan((plan) => ({
      ...plan,
      selections: plan.selections.map((s) =>
        s.teachingClassId === teachingClassId ? { ...s, locked: !s.locked } : s,
      ),
    }));
  };

  const handleSetVolunteerRank = (teachingClassId: string, rank: string) => {
    updateActivePlan((plan) => ({
      ...plan,
      selections: plan.selections.map((s) =>
        s.teachingClassId === teachingClassId ? { ...s, volunteerRank: rank } : s,
      ),
    }));
  };

  const handleRemoveClass = (teachingClassId: string) => {
    updateActivePlan((plan) => ({
      ...plan,
      selections: plan.selections.filter((s) => s.teachingClassId !== teachingClassId),
    }));
  };

  const handleClearUnlocked = () => {
    updateActivePlan((plan) => ({
      ...plan,
      selections: plan.selections.filter((s) => s.locked),
    }));
    showToast('已清空所有未锁定课程');
  };

  // 多方案管理
  const handleCreatePlan = () => {
    const now = new Date().toISOString();
    const id = `plan-${Date.now()}`;
    const nextIdx = workspace.plans.length + 1;
    const preselected = workspace.catalog.selectedIds.map((cid) => ({
      teachingClassId: cid,
      locked: true,
      volunteerRank: '',
    }));
    const newPlan: SchedulePlan = {
      id,
      name: `方案 ${nextIdx}`,
      createdAt: now,
      updatedAt: now,
      selections: preselected,
    };
    setWorkspace((prev) => ({
      ...prev,
      plans: [...prev.plans, newPlan],
      activePlanId: id,
    }));
    showToast(`已新建「${newPlan.name}」`);
  };

  const handleDuplicatePlan = (sourceId: string) => {
    const src = workspace.plans.find((p) => p.id === sourceId);
    if (!src) return;
    const now = new Date().toISOString();
    const id = `plan-${Date.now()}`;
    const copy: SchedulePlan = {
      ...src,
      id,
      name: `${src.name} 副本`,
      createdAt: now,
      updatedAt: now,
      selections: src.selections.map((s) => ({ ...s })),
    };
    setWorkspace((prev) => ({
      ...prev,
      plans: [...prev.plans, copy],
      activePlanId: id,
    }));
    showToast(`已复制出「${copy.name}」用于方案对比`);
  };

  const handleRenamePlan = (id: string, name: string) => {
    setWorkspace((prev) => ({
      ...prev,
      plans: prev.plans.map((p) => (p.id === id ? { ...p, name } : p)),
    }));
  };

  const handleDeletePlan = (id: string) => {
    if (workspace.plans.length <= 1) return;
    setWorkspace((prev) => {
      const rest = prev.plans.filter((p) => p.id !== id);
      return {
        ...prev,
        plans: rest,
        activePlanId: prev.activePlanId === id ? rest[0].id : prev.activePlanId,
      };
    });
  };

  // 培养计划管理
  const handleToggleTrainingPlan = (cls: CourseClass) => {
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
          cls.classType === 'TYKC' ? cls.courseName.split('-')[0] || cls.courseName : cls.courseName,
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
  };

  const handleSetCourseNature = (courseKey: string, nature: CourseNature | null) => {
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
      nature ? `已将课程性质标注为「${COURSE_NATURE_META[nature].label}」` : '已恢复课程默认性质分类',
    );
  };

  const handleImportCrossCourse = (cls: CourseClass, addToPlan: boolean) => {
    setWorkspace((prev) => {
      const alreadyInCross = prev.crossSelectCourses.some(
        (c) => c.teachingClassId === cls.teachingClassId,
      );
      const alreadyInCatalog = prev.catalog.courses.some(
        (c) => c.teachingClassId === cls.teachingClassId,
      );
      const nextCross =
        alreadyInCross || alreadyInCatalog
          ? prev.crossSelectCourses
          : [cls, ...prev.crossSelectCourses];

      const nextPlans = addToPlan
        ? prev.plans.map((p) => {
            if (p.id !== activePlan.id) return p;
            if (p.selections.some((s) => s.teachingClassId === cls.teachingClassId)) {
              return p;
            }
            return {
              ...p,
              updatedAt: new Date().toISOString(),
              selections: [
                ...p.selections,
                { teachingClassId: cls.teachingClassId, locked: false, volunteerRank: '' },
              ],
            };
          })
        : prev.plans;

      return {
        ...prev,
        crossSelectCourses: nextCross,
        plans: nextPlans,
      };
    });
    showToast(
      addToPlan
        ? `已从全校开课导入并排入《${cls.courseName}》（提前跨选规划）`
        : `已将《${cls.courseName}》加入跨选规划目录`,
    );
  };

  const handleDeleteCrossCourse = (teachingClassId: string) => {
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
  };

  const handleMergeCrossSnapshot = (snapshot: CatalogSnapshot) => {
    let addedCount = 0;
    setWorkspace((prev) => {
      const existing = new Set<string>([
        ...prev.catalog.courses.map((c) => c.teachingClassId),
        ...prev.crossSelectCourses.map((c) => c.teachingClassId),
      ]);
      const incoming: CourseClass[] = [];
      for (const c of snapshot.courses) {
        if (existing.has(c.teachingClassId)) continue;
        existing.add(c.teachingClassId);
        const isGeneral = c.classType === 'XGXK';
        incoming.push({
          ...c,
          classType: isGeneral ? 'XGXK' : 'FAWKC',
          courseNature: isGeneral ? resolveCourseNature(c) : 'cross_elective',
          dataSource: c.dataSource ?? 'jwxt',
          isPreselected: false,
        });
      }
      addedCount = incoming.length;
      return {
        ...prev,
        crossSelectCourses: [...incoming, ...prev.crossSelectCourses],
      };
    });
    showToast(`已从快照追加合并 ${addedCount} 个跨选候选教学班`);
  };

  const handleCatalogSynced = (snapshot: CatalogSnapshot, meta?: UnifiedSyncResponse) => {
    setWorkspace((prev) => {
      const fresh = createDefaultWorkspace(snapshot);
      return {
        ...fresh,
        crossSelectCourses: prev.crossSelectCourses,
        manualCourses: prev.manualCourses,
        natureOverrides: prev.natureOverrides,
        season: prev.season,
        showWeekend: prev.showWeekend,
        creditGoal: prev.creditGoal,
      };
    });
    setSlotFilter(null);
    setSearchKeyword('');
    if (meta?.jwxtIncluded && meta.mergeStats) {
      const { xkfwCount, jwxtAddedCount, enrichedCount } = meta.mergeStats;
      showToast(
        `已统一合并 ${snapshot.courses.length} 个教学班（选课系统 ${xkfwCount} + 教务跨选补齐 ${jwxtAddedCount}，补全性质 ${enrichedCount} 门）`,
      );
    } else {
      showToast(`已同步 ${snapshot.courses.length} 个教学班（来自 ${snapshot.termLabel}）`);
    }
  };

  const handleRefreshCapacity = async (teachingClassId: string) => {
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
  };

  const handleApplyAutoSchedule = (classes: CourseClass[]) => {
    const lockedIdSet = new Set(
      activePlan.selections.filter((s) => s.locked).map((s) => s.teachingClassId),
    );
    updateActivePlan((plan) => ({
      ...plan,
      selections: classes.map((c) => ({
        teachingClassId: c.teachingClassId,
        locked: lockedIdSet.has(c.teachingClassId),
        volunteerRank: c.isPreselected ? '' : '1',
      })),
    }));
    showToast(`已应用智能无冲突方案（共 ${classes.length} 门课）`);
  };

  const handleSaveAutoScheduleAsNew = (name: string, classes: CourseClass[]) => {
    const now = new Date().toISOString();
    const id = `plan-${Date.now()}`;
    const lockedIdSet = new Set(
      activePlan.selections.filter((s) => s.locked).map((s) => s.teachingClassId),
    );
    const newPlan: SchedulePlan = {
      id,
      name,
      createdAt: now,
      updatedAt: now,
      selections: classes.map((c) => ({
        teachingClassId: c.teachingClassId,
        locked: lockedIdSet.has(c.teachingClassId),
        volunteerRank: c.isPreselected ? '' : '1',
      })),
    };
    setWorkspace((prev) => ({
      ...prev,
      plans: [...prev.plans, newPlan],
      activePlanId: id,
    }));
    showToast(`已保存新方案「${name}」`);
  };

  const handleAddManualCourse = (cls: CourseClass, addToPlan: boolean) => {
    setWorkspace((prev) => ({
      ...prev,
      manualCourses: [cls, ...prev.manualCourses],
      plans: addToPlan
        ? prev.plans.map((p) =>
            p.id === activePlan.id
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
    }));
    showToast(`已添加自定义课程《${cls.courseName}》`);
  };

  const handleDeleteManualCourse = (teachingClassId: string) => {
    setWorkspace((prev) => ({
      ...prev,
      manualCourses: prev.manualCourses.filter((c) => c.teachingClassId !== teachingClassId),
      plans: prev.plans.map((p) => ({
        ...p,
        selections: p.selections.filter((s) => s.teachingClassId !== teachingClassId),
      })),
    }));
    showToast('已删除自定义课程');
  };

  const handleExportPng = () => {
    exportTimetablePng({
      planName: activePlan.name,
      termLabel: workspace.catalog.termLabel,
      classes: activeClasses,
      selectedWeek,
      season: workspace.season,
      showWeekend: workspace.showWeekend,
    });
    showToast('已导出高清课表 PNG 图片');
  };

  const handleClickEmptySlot = (dayOfWeek: number, period: number) => {
    setSlotFilter((prev) =>
      prev && prev.dayOfWeek === dayOfWeek && prev.period === period
        ? null
        : { dayOfWeek, period },
    );
    setLeftTab('explorer');
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F6F8FB]">
      <HeaderBar
        catalog={workspace.catalog}
        plans={workspace.plans}
        activePlanId={activePlan.id}
        onSelectPlan={(id) => setWorkspace((prev) => ({ ...prev, activePlanId: id }))}
        onCreatePlan={handleCreatePlan}
        onDuplicatePlan={handleDuplicatePlan}
        onRenamePlan={handleRenamePlan}
        onDeletePlan={handleDeletePlan}
        onOpenConnect={() => {
          setPreferJwxtVerify(false);
          setConnectOpen(true);
        }}
        onOpenSchoolCourseSearch={() => setSchoolSearchOpen(true)}
        onOpenAutoSchedule={() => {
          setAutoScheduleInitialKeys([]);
          setAutoScheduleOpen(true);
        }}
        onOpenManualCourse={() => setManualOpen(true)}
        onOpenImportExport={() => setImportExportOpen(true)}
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
                selectedClasses={activeClasses}
                campuses={workspace.catalog.campuses}
                trainingPlanKeys={trainingPlanKeys}
                searchKeyword={searchKeyword}
                onSearchChange={setSearchKeyword}
                slotFilter={slotFilter}
                onClearSlotFilter={() => setSlotFilter(null)}
                isLiveConnected={workspace.catalog.source === 'xkfw'}
                onToggleCourseClass={handleToggleCourseClass}
                onToggleTrainingPlan={handleToggleTrainingPlan}
                onHoverClass={setHoverClass}
                onInspectClass={setInspectClass}
                onRefreshCapacity={handleRefreshCapacity}
                onOpenSchoolCourseSearch={() => setSchoolSearchOpen(true)}
              />
            )}

            {leftTab === 'plan' && (
              <TrainingPlanPanel
                trainingPlan={workspace.trainingPlan}
                selectedClasses={activeClasses}
                allCourses={allCourses}
                analysis={analysis}
                creditGoal={workspace.creditGoal}
                onUpdateCreditGoal={(creditGoal: CreditGoalConfig) =>
                  setWorkspace((prev) => ({ ...prev, creditGoal }))
                }
                onToggleRequired={(courseKey) =>
                  setWorkspace((prev) => ({
                    ...prev,
                    trainingPlan: prev.trainingPlan.map((t) =>
                      t.courseKey === courseKey ? { ...t, required: !t.required } : t,
                    ),
                  }))
                }
                onRemoveEntry={(courseKey) =>
                  setWorkspace((prev) => ({
                    ...prev,
                    trainingPlan: prev.trainingPlan.filter((t) => t.courseKey !== courseKey),
                  }))
                }
                onAddEntry={(entry) =>
                  setWorkspace((prev) => ({
                    ...prev,
                    trainingPlan: [entry, ...prev.trainingPlan],
                  }))
                }
                onJumpToCourse={(kw) => {
                  setSearchKeyword(kw);
                  setSlotFilter(null);
                  setLeftTab('explorer');
                }}
                onAutoScheduleFromPlan={(keys) => {
                  setAutoScheduleInitialKeys(keys);
                  setAutoScheduleOpen(true);
                }}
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
                onInspectClass={setInspectClass}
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
            onChangeSeason={(season: SeasonSchedule) =>
              setWorkspace((prev) => ({ ...prev, season }))
            }
            showWeekend={workspace.showWeekend}
            onToggleWeekend={() =>
              setWorkspace((prev) => ({ ...prev, showWeekend: !prev.showWeekend }))
            }
            activeSlotFilter={slotFilter}
            onClickEmptySlot={handleClickEmptySlot}
            onClickCourseBlock={setInspectClass}
            onExportPng={handleExportPng}
          />
        </section>
      </main>

      {/* 弹窗集合 */}
      <CourseDetailModal
        course={inspectClass ? courseMap.get(inspectClass.teachingClassId) ?? inspectClass : null}
        allCourses={allCourses}
        selectedClasses={activeClasses}
        selectionMeta={
          inspectClass
            ? activePlan.selections.find((s) => s.teachingClassId === inspectClass.teachingClassId)
            : undefined
        }
        inTrainingPlan={inspectClass ? trainingPlanKeys.has(inspectClass.courseKey) : false}
        isLiveConnected={workspace.catalog.source === 'xkfw'}
        manualNatureOverride={
          inspectClass ? workspace.natureOverrides[inspectClass.courseKey] : undefined
        }
        onClose={() => setInspectClass(null)}
        onToggleClass={handleToggleCourseClass}
        onToggleLock={handleToggleLock}
        onSetVolunteerRank={handleSetVolunteerRank}
        onToggleTrainingPlan={handleToggleTrainingPlan}
        onSetCourseNature={handleSetCourseNature}
        onDeleteManualCourse={handleDeleteManualCourse}
        onDeleteCrossCourse={handleDeleteCrossCourse}
        onRefreshCapacity={handleRefreshCapacity}
      />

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

      <SchoolCourseSearchModal
        open={schoolSearchOpen}
        selectedClasses={activeClasses}
        existingCourseIds={existingCourseIds}
        slotFilter={slotFilter}
        onClose={() => setSchoolSearchOpen(false)}
        onOpenConnectJwxt={() => {
          setPreferJwxtVerify(true);
          setConnectOpen(true);
        }}
        onImportCrossCourse={handleImportCrossCourse}
      />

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

      <ManualCourseModal
        open={manualOpen}
        campuses={workspace.catalog.campuses}
        onClose={() => setManualOpen(false)}
        onAddManualCourse={handleAddManualCourse}
      />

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
            trainingPlan: deriveTrainingPlanFromCatalog(snapshot.courses),
          }));
        }}
        onMergeCrossSnapshot={handleMergeCrossSnapshot}
        onImportWorkspace={(ws) => setWorkspace(ws)}
        onResetToDemo={() => setWorkspace(createDefaultWorkspace())}
      />

      {/* 轻提示 Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-900/95 text-white text-xs font-medium shadow-xl border border-slate-700 animate-fade-in">
          {toast}
        </div>
      )}
    </div>
  );
}
