import type {
  CatalogSnapshot,
  CourseClass,
  CourseNature,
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
  /** 从教务全校课表 (jwxt) 或同学快照追加的跨选规划候选课程（重同步 xkfw 时自动保留） */
  crossSelectCourses: CourseClass[];
  manualCourses: CourseClass[];
  /** 用户对课程细分性质的手动标注覆盖（courseKey -> CourseNature） */
  natureOverrides: Record<string, CourseNature>;
  plans: SchedulePlan[];
  activePlanId: string;
  trainingPlan: TrainingPlanEntry[];
  creditGoal: CreditGoalConfig;
  season: SeasonSchedule;
  showWeekend: boolean;
  termStartMonday: string;
}

const VALID_NATURES = new Set<CourseNature>([
  'major_required',
  'major_elective',
  'general_core',
  'general_elective',
  'public_required',
  'cross_elective',
  'unknown',
]);

export function sanitizeNatureOverrides(raw: unknown): Record<string, CourseNature> {
  const result: Record<string, CourseNature> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'string' && VALID_NATURES.has(v as CourseNature)) {
      result[k.slice(0, 120)] = v as CourseNature;
    }
  }
  return result;
}

export function createDefaultWorkspace(catalogInput?: CatalogSnapshot): PersistedWorkspace {
  const catalog = catalogInput ?? createDemoSnapshot();
  const now = new Date().toISOString();

  // 默认方案自动放入系统已选/预置课并加锁定，若为演示数据再精选代表课让用户一进来就能看见精美课表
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
          { teachingClassId: '202520262GENL208801', locked: false, volunteerRank: '2' },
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
    version: 2,
    catalog,
    crossSelectCourses: [],
    manualCourses: [],
    natureOverrides: {},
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
      version: 2,
      catalog: parsed.catalog,
      crossSelectCourses: Array.isArray(parsed.crossSelectCourses)
        ? parsed.crossSelectCourses
        : [],
      manualCourses: Array.isArray(parsed.manualCourses) ? parsed.manualCourses : [],
      natureOverrides: sanitizeNatureOverrides(parsed.natureOverrides),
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
