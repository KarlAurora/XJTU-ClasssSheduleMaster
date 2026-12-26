import type {
  CatalogSnapshot,
  CourseClass,
  SchedulePlan,
  SeasonSchedule,
  TrainingPlanEntry,
} from '@shared/types';
import { createDemoSnapshot, deriveTrainingPlanFromCatalog } from '@shared/demoData';

const STORAGE_KEY = 'xjtu_schedule_master_state_v1';

export interface CreditGoalConfig {
  minCredits: number;
  targetCredits: number;
  maxCredits: number;
}

export interface PersistedWorkspace {
  version: number;
  catalog: CatalogSnapshot;
  manualCourses: CourseClass[];
  plans: SchedulePlan[];
  activePlanId: string;
  trainingPlan: TrainingPlanEntry[];
  creditGoal: CreditGoalConfig;
  season: SeasonSchedule;
  showWeekend: boolean;
  termStartMonday: string;
}

export function createDefaultWorkspace(catalogInput?: CatalogSnapshot): PersistedWorkspace {
  const catalog = catalogInput ?? createDemoSnapshot();
  const now = new Date().toISOString();

  // 默认方案自动放入系统已选/预置课并加锁定，若为演示数据再精选两门代表课让用户一进来就能看见精美课表
  const preselected = catalog.selectedIds.map((id) => ({
    teachingClassId: id,
    locked: true,
    volunteerRank: '',
  }));

  const demoExtras =
    catalog.source === 'demo'
      ? [
          { teachingClassId: '202520262COMP303501', locked: false, volunteerRank: '1' },
          { teachingClassId: '202520262COMP410201', locked: false, volunteerRank: '1' },
          { teachingClassId: '202520262PHYS320801', locked: false, volunteerRank: '2' },
          { teachingClassId: '202520262CORE101501', locked: false, volunteerRank: '1' },
        ]
      : [];

  const planA: SchedulePlan = {
    id: 'plan-1',
    name: '主选方案 A',
    description: '培养计划核心 + 精选跨选与通识',
    createdAt: now,
    updatedAt: now,
    selections: [...preselected, ...demoExtras],
  };

  const planB: SchedulePlan = {
    id: 'plan-2',
    name: '备选方案 B',
    description: '纯预置基础课起点，可自由实验跨选组合',
    createdAt: now,
    updatedAt: now,
    selections: [...preselected],
  };

  return {
    version: 1,
    catalog,
    manualCourses: [],
    plans: [planA, planB],
    activePlanId: planA.id,
    trainingPlan: deriveTrainingPlanFromCatalog(catalog.courses),
    creditGoal: {
      minCredits: 16,
      targetCredits: 22,
      maxCredits: 28,
    },
    season: 'winter',
    showWeekend: false,
    termStartMonday: '2026-03-02',
  };
}

export function loadWorkspace(): PersistedWorkspace {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultWorkspace();
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
    if (!parsed || !parsed.catalog || !Array.isArray(parsed.plans) || parsed.plans.length === 0) {
      return createDefaultWorkspace();
    }
    return {
      version: 1,
      catalog: parsed.catalog,
      manualCourses: Array.isArray(parsed.manualCourses) ? parsed.manualCourses : [],
      plans: parsed.plans,
      activePlanId: parsed.activePlanId || parsed.plans[0].id,
      trainingPlan: Array.isArray(parsed.trainingPlan)
        ? parsed.trainingPlan
        : deriveTrainingPlanFromCatalog(parsed.catalog.courses),
      creditGoal: parsed.creditGoal ?? { minCredits: 16, targetCredits: 22, maxCredits: 28 },
      season: parsed.season === 'summer' ? 'summer' : 'winter',
      showWeekend: Boolean(parsed.showWeekend),
      termStartMonday: parsed.termStartMonday || '2026-03-02',
    };
  } catch {
    return createDefaultWorkspace();
  }
}

export function saveWorkspace(ws: PersistedWorkspace): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ws));
  } catch {
    // storage quota exceeded — fail gracefully
  }
}
