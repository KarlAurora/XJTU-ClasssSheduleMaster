import { lazy, Suspense, useCallback, useMemo, useRef, useState } from 'react';
import { BookMarked, Compass, ListChecks } from 'lucide-react';
import type {
  CourseClass,
  CoursePoolType,
  SeasonSchedule,
  TrainingPlanEntry,
} from '@shared/types';
import type { CoursePoolFilter } from '@shared/courseClassification';
import { resolveSelectionTermCode } from '@shared/programPlan';
import { analyzePlan } from '@shared/conflictEngine';
import {
  createDefaultWorkspace,
  getActivePlan,
  type CreditGoalConfig,
} from './lib/storage';
import { useCatalogOverridesAndSync } from './hooks/useCatalogOverridesAndSync';
import { usePersistedWorkspace } from './hooks/usePersistedWorkspace';
import { useSchedulePlanActions } from './hooks/useSchedulePlanActions';
import { useToast } from './hooks/useToast';
import { HeaderBar } from './components/HeaderBar';
import { CourseExplorer, type SlotFilter } from './components/CourseExplorer';
import { TrainingPlanPanel } from './components/TrainingPlanPanel';
import { SelectedListPanel } from './components/SelectedListPanel';
import { TimetableGrid } from './components/TimetableGrid';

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
  const { toast, showToast } = useToast();
  const { workspace, setWorkspace, workspaceRef, isHydratingStorage } =
    usePersistedWorkspace(showToast);

  const [leftTab, setLeftTab] = useState<LeftTab>('explorer');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [slotFilter, setSlotFilter] = useState<SlotFilter | null>(null);
  const [explorerJump, setExplorerJump] = useState<{
    pool: CoursePoolFilter;
    crossYearOnly?: boolean;
    nonce: number;
  } | null>(null);
  const [selectedWeek, setSelectedWeek] = useState<number | 'all'>('all');
  const [hoveredClass, setHoveredClass] = useState<CourseClass | null>(null);
  const [inspectedClass, setInspectedClass] = useState<CourseClass | null>(null);
  const [shouldAutoEditSchedule, setShouldAutoEditSchedule] = useState(false);

  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  const [shouldPreferJwxtVerify, setShouldPreferJwxtVerify] = useState(false);
  const [isSchoolSearchModalOpen, setIsSchoolSearchModalOpen] = useState(false);
  const [isAutoScheduleModalOpen, setIsAutoScheduleModalOpen] = useState(false);
  const [autoScheduleInitialKeys, setAutoScheduleInitialKeys] = useState<string[]>([]);
  const [isManualCourseModalOpen, setIsManualCourseModalOpen] = useState(false);
  const [isImportExportModalOpen, setIsImportExportModalOpen] = useState(false);

  const courseMapRef = useRef<Map<string, CourseClass>>(new Map());

  const handleRequireJwxtLogin = useCallback(() => {
    setShouldPreferJwxtVerify(true);
    setIsConnectModalOpen(true);
  }, []);

  const handleResetExplorerFilters = useCallback(() => {
    setSlotFilter(null);
    setSearchKeyword('');
  }, []);

  const {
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
  } = useCatalogOverridesAndSync({
    workspace,
    setWorkspace,
    workspaceRef,
    courseMapRef,
    setInspectedClass,
    onRequireJwxtLogin: handleRequireJwxtLogin,
    onResetExplorerFilters: handleResetExplorerFilters,
    showToast,
  });

  const existingCourseIds = useMemo(
    () => new Set(allCourses.map((course) => course.teachingClassId)),
    [allCourses],
  );

  const crossSelectIdSet = useMemo(
    () => new Set(workspace.crossSelectCourses.map((course) => course.teachingClassId)),
    [workspace.crossSelectCourses],
  );

  const courseMap = useMemo(() => {
    const map = new Map<string, CourseClass>();
    for (const course of allCourses) map.set(course.teachingClassId, course);
    return map;
  }, [allCourses]);
  courseMapRef.current = courseMap;

  const activePlan = useMemo(() => getActivePlan(workspace), [workspace]);

  const activeClasses = useMemo(
    () =>
      activePlan.selections
        .map((sel) => courseMap.get(sel.teachingClassId))
        .filter((course): course is CourseClass => Boolean(course)),
    [activePlan.selections, courseMap],
  );

  const lockedClasses = useMemo(
    () =>
      activePlan.selections
        .filter((sel) => sel.locked)
        .map((sel) => courseMap.get(sel.teachingClassId))
        .filter((course): course is CourseClass => Boolean(course)),
    [activePlan.selections, courseMap],
  );

  const analysis = useMemo(() => analyzePlan(activeClasses), [activeClasses]);

  const trainingPlanKeys = useMemo(
    () => new Set(workspace.trainingPlan.map((entry) => entry.courseKey)),
    [workspace.trainingPlan],
  );

  const {
    handleToggleCourseClass,
    handleToggleLock,
    handleSetVolunteerRank,
    handleRemoveClass,
    handleClearUnlocked,
    handleSelectPlan,
    handleCreatePlan,
    handleDuplicatePlan,
    handleRenamePlan,
    handleDeletePlan,
    handleApplyAutoSchedule,
    handleSaveAutoScheduleAsNew,
  } = useSchedulePlanActions(setWorkspace, workspaceRef, courseMapRef, showToast);

  const handleExportPng = useCallback(async () => {
    const { exportTimetablePng } = await import('./lib/exportPng');
    const ws = workspaceRef.current;
    const plan = getActivePlan(ws);
    const cmap = courseMapRef.current;
    const classes = plan.selections
      .map((sel) => cmap.get(sel.teachingClassId))
      .filter((course): course is CourseClass => Boolean(course));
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
  }, [selectedWeek, showToast, workspaceRef]);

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
    setShouldPreferJwxtVerify(false);
    setIsConnectModalOpen(true);
  }, []);
  const handleOpenSchoolSearch = useCallback(() => setIsSchoolSearchModalOpen(true), []);
  const handleOpenAutoSchedule = useCallback(() => {
    setAutoScheduleInitialKeys([]);
    setIsAutoScheduleModalOpen(true);
  }, []);
  const handleOpenManualCourse = useCallback(() => setIsManualCourseModalOpen(true), []);
  const handleOpenImportExport = useCallback(() => setIsImportExportModalOpen(true), []);

  const handleChangeSeason = useCallback(
    (season: SeasonSchedule) => setWorkspace((prev) => ({ ...prev, season })),
    [setWorkspace],
  );

  const handleToggleWeekend = useCallback(
    () => setWorkspace((prev) => ({ ...prev, showWeekend: !prev.showWeekend })),
    [setWorkspace],
  );

  const handleUpdateCreditGoal = useCallback(
    (creditGoal: CreditGoalConfig) => setWorkspace((prev) => ({ ...prev, creditGoal })),
    [setWorkspace],
  );

  const handleToggleRequired = useCallback(
    (courseKey: string) =>
      setWorkspace((prev) => ({
        ...prev,
        trainingPlan: prev.trainingPlan.map((entry) =>
          entry.courseKey === courseKey ? { ...entry, required: !entry.required } : entry,
        ),
      })),
    [setWorkspace],
  );

  const handleRemoveTrainingEntry = useCallback(
    (courseKey: string) =>
      setWorkspace((prev) => ({
        ...prev,
        trainingPlan: prev.trainingPlan.filter((entry) => entry.courseKey !== courseKey),
      })),
    [setWorkspace],
  );

  const handleAddTrainingEntry = useCallback(
    (entry: TrainingPlanEntry) =>
      setWorkspace((prev) => ({ ...prev, trainingPlan: [entry, ...prev.trainingPlan] })),
    [setWorkspace],
  );

  const handleJumpToCourse = useCallback((keyword: string, category?: CoursePoolType) => {
    setSearchKeyword(keyword);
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
    setShouldAutoEditSchedule(false);
    setInspectedClass(cls);
  }, []);

  const handleEditCourseSchedule = useCallback((cls: CourseClass) => {
    setShouldAutoEditSchedule(true);
    setInspectedClass(cls);
  }, []);

  const handleAutoScheduleFromPlan = useCallback((keys: string[]) => {
    setAutoScheduleInitialKeys(keys);
    setIsAutoScheduleModalOpen(true);
  }, []);

  const catalogIdentity = `${workspace.catalog.source}|${workspace.catalog.batchCode || ''}|${workspace.catalog.exportedAt}`;

  if (isHydratingStorage) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#F6F8FB]">
        <div className="px-5 py-4 rounded-2xl bg-white border border-slate-200 shadow-sm text-center space-y-1.5">
          <div className="text-sm font-bold text-slate-800">
            正在从本地 IndexedDB 恢复课表工作区...
          </div>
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

      <main className="flex-1 min-h-0 flex overflow-hidden">
        <aside className="w-[380px] xl:w-[420px] shrink-0 bg-white border-r border-slate-200/90 flex flex-col min-h-0">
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
              const isActive = leftTab === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setLeftTab(tab.key)}
                  className={`py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    isActive
                      ? 'bg-white text-blue-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                      isActive ? 'bg-blue-50 text-blue-600' : 'bg-slate-200/70 text-slate-500'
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
                isSyncingProgramPlan={isSyncingProgramPlan}
                searchKeyword={searchKeyword}
                onSearchChange={setSearchKeyword}
                slotFilter={slotFilter}
                onClearSlotFilter={handleClearSlotFilter}
                isLiveConnected={workspace.catalog.source === 'xkfw'}
                onToggleCourseClass={handleToggleCourseClass}
                onToggleTrainingPlan={handleToggleTrainingPlan}
                onHoverClass={setHoveredClass}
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
                isSyncingProgramPlan={isSyncingProgramPlan}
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
                onHoverClass={setHoveredClass}
                onClearUnlocked={handleClearUnlocked}
              />
            )}
          </div>
        </aside>

        <section className="flex-1 min-w-0 min-h-0">
          <TimetableGrid
            planName={activePlan.name}
            classes={activeClasses}
            selections={activePlan.selections}
            analysis={analysis}
            hoveredClass={hoveredClass}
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

      <Suspense fallback={null}>
        {inspectedClass && (
          <CourseDetailModal
            course={courseMap.get(inspectedClass.teachingClassId) ?? inspectedClass}
            allCourses={allCourses}
            selectedClasses={activeClasses}
            selectionMeta={activePlan.selections.find(
              (sel) => sel.teachingClassId === inspectedClass.teachingClassId,
            )}
            isInTrainingPlan={trainingPlanKeys.has(inspectedClass.courseKey)}
            isLiveConnected={workspace.catalog.source === 'xkfw'}
            isRemovableCrossCourse={crossSelectIdSet.has(inspectedClass.teachingClassId)}
            manualNatureOverride={workspace.natureOverrides[inspectedClass.courseKey]}
            manualPoolOverride={workspace.poolOverrides[inspectedClass.teachingClassId]}
            manualScheduleOverride={workspace.scheduleOverrides[inspectedClass.teachingClassId]}
            shouldStartEditingSchedule={shouldAutoEditSchedule}
            onClose={() => {
              setInspectedClass(null);
              setShouldAutoEditSchedule(false);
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

        {isConnectModalOpen && (
          <ConnectXkfwModal
            shouldPreferJwxtVerify={shouldPreferJwxtVerify}
            onClose={() => {
              setIsConnectModalOpen(false);
              setShouldPreferJwxtVerify(false);
            }}
            onCatalogSynced={handleCatalogSynced}
            onJwxtVerified={() => {
              showToast('教务全校课表二次认证已通过，可直接检索或合并跨选课程');
              setIsSchoolSearchModalOpen(true);
            }}
          />
        )}

        {isSchoolSearchModalOpen && (
          <SchoolCourseSearchModal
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
            onClose={() => setIsSchoolSearchModalOpen(false)}
            onOpenConnectJwxt={handleRequireJwxtLogin}
            onImportCrossCourse={handleImportCrossCourse}
          />
        )}

        {isAutoScheduleModalOpen && (
          <AutoSchedulerModal
            allCourses={allCourses}
            lockedClasses={lockedClasses}
            campuses={workspace.catalog.campuses}
            initialCourseKeys={autoScheduleInitialKeys}
            onClose={() => setIsAutoScheduleModalOpen(false)}
            onApplyToCurrent={handleApplyAutoSchedule}
            onSaveAsNewPlan={handleSaveAutoScheduleAsNew}
          />
        )}

        {isManualCourseModalOpen && (
          <ManualCourseModal
            campuses={workspace.catalog.campuses}
            onClose={() => setIsManualCourseModalOpen(false)}
            onAddManualCourse={handleAddManualCourse}
          />
        )}

        {isImportExportModalOpen && (
          <ImportExportModal
            workspace={workspace}
            activePlan={activePlan}
            activeClasses={activeClasses}
            courseMap={courseMap}
            onClose={() => setIsImportExportModalOpen(false)}
            onExportPng={handleExportPng}
            onUpdateTermStartMonday={(termStartMonday) =>
              setWorkspace((prev) => ({ ...prev, termStartMonday }))
            }
            onImportSnapshot={handleImportSnapshot}
            onMergeCrossSnapshot={handleMergeCrossSnapshot}
            onImportWorkspace={(ws) => setWorkspace(ws)}
            onResetToDemo={() => setWorkspace(createDefaultWorkspace())}
          />
        )}
      </Suspense>

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-900/95 text-white text-xs font-medium shadow-xl border border-slate-700 animate-fade-in">
          {toast}
        </div>
      )}
    </div>
  );
}
