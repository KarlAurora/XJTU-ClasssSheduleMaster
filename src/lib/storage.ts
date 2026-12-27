import type {
  CatalogSnapshot,
  CourseClass,
  CourseNature,
  CoursePoolType,
  SchedulePlan,
  SeasonSchedule,
  TrainingPlanEntry,
} from '@shared/types';
import { createDemoSnapshot, deriveTrainingPlanFromCatalog } from '@shared/demoData';
import { sanitizeCourseClass, validateCatalogSnapshot } from '@shared/exporters';

const LEGACY_STORAGE_KEY = 'xjtu_schedule_master_state_v1';
const STORAGE_KEY_USER = 'xjtu_schedule_master_user_v2';
const STORAGE_KEY_CATALOG = 'xjtu_schedule_master_catalog_v2';
const STORAGE_KEY_CROSS = 'xjtu_schedule_master_cross_v2';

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
  /** 用户对教学班选课归属的手动标注覆盖（teachingClassId -> CoursePoolType，用于区分方案内跨选/跨专业跨选） */
  poolOverrides: Record<string, CoursePoolType>;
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

const VALID_POOLS = new Set<CoursePoolType>([
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
  'MANUAL',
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

export function sanitizePoolOverrides(raw: unknown): Record<string, CoursePoolType> {
  const result: Record<string, CoursePoolType> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'string' && VALID_POOLS.has(v as CoursePoolType)) {
      result[k.slice(0, 120)] = v as CoursePoolType;
    }
  }
  return result;
}

/**
 * 统一的白名单工作区数据清洗函数：同时服务于 localStorage 加载与外部存档 JSON 恢复，
 * 防御脏数据/原型污染导致的渲染崩溃，并保留 trainingPlan[].courseNature 与唯一 plan.id。
 */
export function sanitizeWorkspaceData(raw: unknown): PersistedWorkspace {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('不是有效的完整工作区备份文件');
  }
  const obj = raw as Record<string, unknown>;
  const rawCatalogObj =
    obj.catalog && typeof obj.catalog === 'object' && !Array.isArray(obj.catalog)
      ? (obj.catalog as Record<string, unknown>)
      : null;

  const validatedCatalog = validateCatalogSnapshot(obj.catalog);
  const rawSource = rawCatalogObj?.source;
  const preservedSource: CatalogSnapshot['source'] =
    rawSource === 'xkfw' || rawSource === 'demo' || rawSource === 'snapshot'
      ? rawSource
      : 'snapshot';
  const catalog: CatalogSnapshot = {
    ...validatedCatalog,
    source: preservedSource,
  };

  const crossSelectCourses = Array.isArray(obj.crossSelectCourses)
    ? obj.crossSelectCourses
        .slice(0, 5000)
        .map(sanitizeCourseClass)
        .filter((c): c is CourseClass => Boolean(c))
    : [];

  const manualCourses = Array.isArray(obj.manualCourses)
    ? obj.manualCourses
        .slice(0, 500)
        .map(sanitizeCourseClass)
        .filter((c): c is CourseClass => Boolean(c))
    : [];

  const rawPlans = Array.isArray(obj.plans) ? obj.plans.slice(0, 50) : [];
  const usedPlanIds = new Set<string>();
  const plans: SchedulePlan[] = rawPlans
    .map((p, idx) => {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
      const pr = p as Record<string, unknown>;
      const baseId =
        typeof pr.id === 'string' && pr.id.trim()
          ? pr.id.trim().slice(0, 64)
          : `plan-${idx + 1}`;
      let id = baseId;
      let suffix = 2;
      while (usedPlanIds.has(id)) {
        id = `${baseId.slice(0, 56)}-${suffix++}`;
      }
      usedPlanIds.add(id);

      const name =
        typeof pr.name === 'string' && pr.name.trim()
          ? pr.name.trim().slice(0, 60)
          : `方案 ${idx + 1}`;
      const rawSels = Array.isArray(pr.selections) ? pr.selections.slice(0, 200) : [];
      const seenSelectionIds = new Set<string>();
      const selections = rawSels
        .map((s) => {
          if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
          const sr = s as Record<string, unknown>;
          const tid =
            typeof sr.teachingClassId === 'string'
              ? sr.teachingClassId.trim().slice(0, 100)
              : '';
          if (!tid || seenSelectionIds.has(tid)) return null;
          seenSelectionIds.add(tid);
          return {
            teachingClassId: tid,
            locked: Boolean(sr.locked),
            volunteerRank:
              typeof sr.volunteerRank === 'string' ? sr.volunteerRank.slice(0, 16) : '',
            note: typeof sr.note === 'string' ? sr.note.slice(0, 200) : undefined,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      return {
        id,
        name,
        description:
          typeof pr.description === 'string' ? pr.description.slice(0, 200) : undefined,
        createdAt:
          typeof pr.createdAt === 'string'
            ? pr.createdAt.slice(0, 40)
            : new Date().toISOString(),
        updatedAt:
          typeof pr.updatedAt === 'string'
            ? pr.updatedAt.slice(0, 40)
            : new Date().toISOString(),
        selections,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  if (plans.length === 0) {
    throw new Error('工作区备份缺少有效的排课方案列表');
  }

  const trainingPlan: TrainingPlanEntry[] = Array.isArray(obj.trainingPlan)
    ? obj.trainingPlan
        .slice(0, 500)
        .map((t) => {
          if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
          const tr = t as Record<string, unknown>;
          const courseKey =
            typeof tr.courseKey === 'string' ? tr.courseKey.trim().slice(0, 120) : '';
          const courseName =
            typeof tr.courseName === 'string' ? tr.courseName.trim().slice(0, 140) : '';
          if (!courseKey || !courseName) return null;
          const cat =
            typeof tr.category === 'string' && VALID_POOLS.has(tr.category as CoursePoolType)
              ? (tr.category as CoursePoolType)
              : 'TJKC';
          const courseNature =
            typeof tr.courseNature === 'string' &&
            VALID_NATURES.has(tr.courseNature as CourseNature)
              ? (tr.courseNature as CourseNature)
              : undefined;
          return {
            courseKey,
            courseNumber:
              typeof tr.courseNumber === 'string' ? tr.courseNumber.slice(0, 40) : '',
            courseName,
            credit:
              typeof tr.credit === 'number' && Number.isFinite(tr.credit)
                ? Math.max(0, Math.min(30, tr.credit))
                : 0,
            category: cat,
            courseNature,
            required: Boolean(tr.required),
            completed: Boolean(tr.completed),
            note: typeof tr.note === 'string' ? tr.note.slice(0, 200) : undefined,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
    : deriveTrainingPlanFromCatalog(catalog.courses);

  const activePlanId =
    typeof obj.activePlanId === 'string' && plans.some((p) => p.id === obj.activePlanId)
      ? obj.activePlanId
      : plans[0].id;

  const rawGoal = (
    obj.creditGoal && typeof obj.creditGoal === 'object' ? obj.creditGoal : {}
  ) as Record<string, unknown>;
  const toSafeCredit = (v: unknown, def: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 60 ? v : def;

  const termStart =
    typeof obj.termStartMonday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.termStartMonday)
      ? obj.termStartMonday
      : '2026-03-02';

  return {
    version: 2,
    catalog,
    crossSelectCourses,
    manualCourses,
    natureOverrides: sanitizeNatureOverrides(obj.natureOverrides),
    poolOverrides: sanitizePoolOverrides(obj.poolOverrides),
    plans,
    activePlanId,
    trainingPlan,
    creditGoal: {
      minCredits: toSafeCredit(rawGoal.minCredits, 16),
      targetCredits: toSafeCredit(rawGoal.targetCredits, 22),
      maxCredits: toSafeCredit(rawGoal.maxCredits, 28),
    },
    season: obj.season === 'summer' ? 'summer' : 'winter',
    showWeekend: Boolean(obj.showWeekend),
    termStartMonday: termStart,
  };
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
    poolOverrides: {},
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
    // 优先读取 v2 冷热分片存储
    const rawUser = localStorage.getItem(STORAGE_KEY_USER);
    const rawCatalog = localStorage.getItem(STORAGE_KEY_CATALOG);
    if (rawUser && rawCatalog) {
      const userObj = JSON.parse(rawUser) as Record<string, unknown>;
      const catalogObj = JSON.parse(rawCatalog) as unknown;
      const rawCross = localStorage.getItem(STORAGE_KEY_CROSS);
      const crossObj = rawCross ? (JSON.parse(rawCross) as unknown) : [];
      return sanitizeWorkspaceData({
        ...userObj,
        catalog: catalogObj,
        crossSelectCourses: crossObj,
      });
    }

    // 兼容迁移旧版 v1 单键存储
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!legacyRaw) return createDefaultWorkspace();
    const migrated = sanitizeWorkspaceData(JSON.parse(legacyRaw));
    saveWorkspaceSplit(migrated);
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // ignore cleanup errors
    }
    return migrated;
  } catch {
    return createDefaultWorkspace();
  }
}

export interface WorkspaceSaveRefs {
  catalog?: CatalogSnapshot;
  crossSelectCourses?: CourseClass[];
}

export interface SaveWorkspaceResult {
  ok: boolean;
  quotaExceeded: boolean;
}

/**
 * 冷热分片持久化：
 * - 日常排课（选课/换班/志愿/锁定/培养计划）仅序列化 ~10KB 热数据键，不重写数 MB 的课程池目录；
 * - 仅当 catalog 或 crossSelectCourses 引用变化时才更新对应冷数据键；
 * - 遇到配额溢出显式返回 quotaExceeded 供 UI 告警，绝不静默丢档。
 */
export function saveWorkspaceSplit(
  ws: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): SaveWorkspaceResult {
  try {
    const userPayload = {
      version: ws.version,
      manualCourses: ws.manualCourses,
      natureOverrides: ws.natureOverrides,
      poolOverrides: ws.poolOverrides,
      plans: ws.plans,
      activePlanId: ws.activePlanId,
      trainingPlan: ws.trainingPlan,
      creditGoal: ws.creditGoal,
      season: ws.season,
      showWeekend: ws.showWeekend,
      termStartMonday: ws.termStartMonday,
    };
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(userPayload));

    if (!prevRefs || prevRefs.catalog !== ws.catalog) {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(ws.catalog));
      if (prevRefs) prevRefs.catalog = ws.catalog;
    }

    if (!prevRefs || prevRefs.crossSelectCourses !== ws.crossSelectCourses) {
      localStorage.setItem(STORAGE_KEY_CROSS, JSON.stringify(ws.crossSelectCourses));
      if (prevRefs) prevRefs.crossSelectCourses = ws.crossSelectCourses;
    }

    return { ok: true, quotaExceeded: false };
  } catch (err) {
    const isQuota =
      err instanceof DOMException &&
      (err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        err.code === 22 ||
        err.code === 1014);
    return { ok: false, quotaExceeded: isQuota };
  }
}

export function saveWorkspace(ws: PersistedWorkspace): SaveWorkspaceResult {
  return saveWorkspaceSplit(ws);
}
