import type {
  CatalogSnapshot,
  CourseClass,
  CourseNature,
  CoursePoolType,
  ScheduleOverride,
  SchedulePlan,
  SeasonSchedule,
  TeachingSession,
  TrainingPlanEntry,
} from '@shared/types';
import {
  DEFAULT_CREDIT_GOAL,
  DEFAULT_TERM_START_MONDAY,
  VALID_COURSE_NATURES,
  VALID_COURSE_POOLS,
} from '@shared/constants';
import { extractBatchTermCodes, extractTermCodeFromCourses } from '@shared/termCode';
import {
  applyProgramPlanToCourses,
  deriveTrainingPlanFromCatalog,
  isCrossYearOrTermPlanScope,
  resolveSelectionTermCode,
} from '@shared/programPlan';
import { buildPreselectedSelections } from '@shared/planSelections';
import { createDemoSnapshot } from '@shared/demoData';
import {
  sanitizeCourseClass,
  sanitizeCourseForSharing,
  sanitizeSnapshotForSharing,
  sanitizeTeachingSession,
  validateCatalogSnapshot,
} from '@shared/exporters';

const LEGACY_STORAGE_KEY = 'xjtu_schedule_master_state_v1';
const STORAGE_KEY_USER = 'xjtu_schedule_master_user_v2';
const STORAGE_KEY_CATALOG = 'xjtu_schedule_master_catalog_v2';
const STORAGE_KEY_CROSS = 'xjtu_schedule_master_cross_v2';
const STORAGE_KEY_PENDING = 'xjtu_schedule_master_pending_v2';

const IDB_NAME = 'xjtu_schedule_master_db';
const IDB_VERSION = 1;
const IDB_STORE = 'workspace_kv';
const IDB_KEY_USER = 'user';
const IDB_KEY_CATALOG = 'catalog';
const IDB_KEY_CROSS = 'cross';

/**
 * 课程数低于阈值时可镜像到 localStorage 实现首帧同步读取；
 * 超过阈值（如万级双源课表）仅写入 IndexedDB 以绕开 5MB 硬配额。
 */
const LOCAL_STORAGE_CATALOG_COURSE_LIMIT = 1500;
const LOCAL_STORAGE_CROSS_COURSE_LIMIT = 500;
const MAX_CROSS_SELECT_COURSES = 25_000;
const MAX_CROSS_REPARSES = 500;
const MAX_MANUAL_COURSES = 500;
const MAX_PLANS = 50;
const MAX_SELECTIONS_PER_PLAN = 200;
const MAX_TRAINING_PLAN_ENTRIES = 500;
const MAX_OVERRIDE_SESSIONS = 24;
const MAX_CREDIT_VALUE = 30;
const MAX_SAFE_CREDIT_GOAL = 60;
const TRUSTED_IDB_SCHEMA_VERSION = 3;

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const DEMO_EXTRA_SELECTIONS: ReadonlyArray<{
  teachingClassId: string;
  locked: boolean;
  volunteerRank: string;
}> = [
  { teachingClassId: '202520262COMP303501', locked: false, volunteerRank: '1' },
  { teachingClassId: '202520262COMP410201', locked: false, volunteerRank: '1' },
  { teachingClassId: '202520262PHYS320801', locked: false, volunteerRank: '2' },
  { teachingClassId: '202520262CORE101501', locked: false, volunteerRank: '1' },
  { teachingClassId: '202520262GENL208801', locked: false, volunteerRank: '2' },
];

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
  /** 用户对教学班选课归属的手动标注覆盖（teachingClassId -> CoursePoolType） */
  poolOverrides: Record<string, CoursePoolType>;
  /** 用户对教学班排课时间/地点的手动补录覆盖（teachingClassId -> ScheduleOverride） */
  scheduleOverrides: Record<string, ScheduleOverride>;
  plans: SchedulePlan[];
  activePlanId: string;
  trainingPlan: TrainingPlanEntry[];
  creditGoal: CreditGoalConfig;
  season: SeasonSchedule;
  showWeekend: boolean;
  termStartMonday: string;
}

export interface WorkspaceSaveRefs {
  catalog?: CatalogSnapshot;
  crossSelectCourses?: CourseClass[];
  coldRevision?: string;
  localFallbackRefs?: WorkspaceSaveRefs;
  failedCatalog?: CatalogSnapshot;
  failedCross?: CourseClass[];
}

interface SaveWorkspaceResult {
  ok: boolean;
  quotaExceeded: boolean;
  storedInIndexedDb?: boolean;
}

interface StoredUserHotPayload {
  version: number;
  savedAt: number;
  catalogKey?: string;
  coldRevision?: string;
  schemaSanitizedVersion?: number;
  catalogStoredInIdb?: boolean;
  crossStoredInIdb?: boolean;
  manualCourses: CourseClass[];
  natureOverrides: Record<string, CourseNature>;
  poolOverrides: Record<string, CoursePoolType>;
  scheduleOverrides: Record<string, ScheduleOverride>;
  plans: SchedulePlan[];
  activePlanId: string;
  trainingPlan: TrainingPlanEntry[];
  creditGoal: CreditGoalConfig;
  season: SeasonSchedule;
  showWeekend: boolean;
  termStartMonday: string;
}

type PendingStorageEntry =
  | { savedAt: number; workspace: PersistedWorkspace }
  | {
      savedAt: number;
      baseColdRevision: string;
      user: StoredUserHotPayload;
      crossSelectCourses: CourseClass[];
    };

let lastSavedAt = 0;
let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
let saveQueue: Promise<void> = Promise.resolve();
let pendingColdWrites = 0;

function nextSavedAt(): number {
  lastSavedAt = Math.max(Date.now(), lastSavedAt + 1);
  return lastSavedAt;
}

function createColdRevision(savedAt: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${savedAt}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildCatalogKey(catalog: CatalogSnapshot): string {
  return `${catalog.source}|${catalog.batchCode || ''}|${catalog.exportedAt}|${catalog.courses.length}`;
}

function buildUserHotPayload(
  workspace: PersistedWorkspace,
  opts: {
    savedAt: number;
    catalogStoredInIdb: boolean;
    crossStoredInIdb: boolean;
    coldRevision?: string;
    schemaSanitizedVersion?: number;
  },
): StoredUserHotPayload {
  return {
    version: workspace.version,
    savedAt: opts.savedAt,
    catalogKey: buildCatalogKey(workspace.catalog),
    coldRevision: opts.coldRevision,
    ...(opts.schemaSanitizedVersion !== undefined
      ? { schemaSanitizedVersion: opts.schemaSanitizedVersion }
      : {}),
    catalogStoredInIdb: opts.catalogStoredInIdb,
    crossStoredInIdb: opts.crossStoredInIdb,
    manualCourses: workspace.manualCourses,
    natureOverrides: workspace.natureOverrides,
    poolOverrides: workspace.poolOverrides,
    scheduleOverrides: workspace.scheduleOverrides,
    plans: workspace.plans,
    activePlanId: workspace.activePlanId,
    trainingPlan: workspace.trainingPlan,
    creditGoal: workspace.creditGoal,
    season: workspace.season,
    showWeekend: workspace.showWeekend,
    termStartMonday: workspace.termStartMonday,
  };
}

/**
 * 获取工作区当前激活的排课方案（前置不变量保障 plans 永不为空）。
 */
export function getActivePlan(workspace: PersistedWorkspace): SchedulePlan {
  return workspace.plans.find((plan) => plan.id === workspace.activePlanId) ?? workspace.plans[0];
}

function readPendingWorkspace(): PendingStorageEntry | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PENDING);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingStorageEntry> | null;
    if (!parsed || typeof parsed.savedAt !== 'number') return null;
    if ('workspace' in parsed && parsed.workspace) {
      return parsed as { savedAt: number; workspace: PersistedWorkspace };
    }
    if (
      'baseColdRevision' in parsed &&
      typeof parsed.baseColdRevision === 'string' &&
      'user' in parsed &&
      parsed.user &&
      Array.isArray(parsed.crossSelectCourses)
    ) {
      return parsed as {
        savedAt: number;
        baseColdRevision: string;
        user: StoredUserHotPayload;
        crossSelectCourses: CourseClass[];
      };
    }
    return null;
  } catch {
    return null;
  }
}

function clearCommittedPending(savedAt: number): void {
  try {
    const pending = readPendingWorkspace();
    if (pending && pending.savedAt <= savedAt) {
      localStorage.removeItem(STORAGE_KEY_PENDING);
    }
  } catch {
    // 已提交的 IndexedDB 快照仍保持权威
  }
}

function isQuotaError(err: unknown): boolean {
  return (
    err instanceof DOMException &&
    (err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014)
  );
}

function hasIndexedDbSupport(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

function openWorkspaceDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDbSupport()) return Promise.resolve(null);
  if (cachedDbPromise) return cachedDbPromise;

  cachedDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

function idbReadMany(db: IDBDatabase, keys: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const req = store.get(key);
      req.onsuccess = () => {
        out[key] = req.result;
      };
    }
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB read failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read aborted'));
  });
}

function idbWriteEntries(db: IDBDatabase, entries: Array<[string, unknown]>): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    for (const [key, val] of entries) {
      store.put(val, key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
  });
}

function sanitizeEnumRecord<T extends string>(
  raw: unknown,
  validValues: ReadonlySet<T>,
): Record<string, T> {
  const result: Record<string, T> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
    if (typeof val === 'string' && validValues.has(val as T)) {
      result[key.slice(0, 120)] = val as T;
    }
  }
  return result;
}

/**
 * 白名单清洗用户手动补录的排课时间覆盖字典，防御原型污染与非法节次。
 */
export function sanitizeScheduleOverrides(raw: unknown): Record<string, ScheduleOverride> {
  const result: Record<string, ScheduleOverride> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;

  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_RECORD_KEYS.has(key) || !val || typeof val !== 'object' || Array.isArray(val)) {
      continue;
    }
    const rawOverride = val as Record<string, unknown>;
    if (!Array.isArray(rawOverride.sessions)) continue;
    const sessions = rawOverride.sessions
      .slice(0, MAX_OVERRIDE_SESSIONS)
      .map(sanitizeTeachingSession)
      .filter((session): session is TeachingSession => Boolean(session));
    if (sessions.length === 0) continue;

    const teachingPlace =
      typeof rawOverride.teachingPlace === 'string'
        ? rawOverride.teachingPlace.trim().slice(0, 160)
        : undefined;
    const note =
      typeof rawOverride.note === 'string' ? rawOverride.note.trim().slice(0, 200) : undefined;
    result[key.slice(0, 120)] = {
      sessions,
      ...(teachingPlace ? { teachingPlace } : {}),
      ...(note ? { note } : {}),
    };
  }
  return result;
}

function hasInvalidTjkcPlanScope(list: readonly CourseClass[]): boolean {
  return list.some((course) => course.classType === 'TJKC' && isCrossYearOrTermPlanScope(course.planScope));
}

function sanitizeCrossSelectCourses(rawList: unknown): CourseClass[] {
  if (!Array.isArray(rawList)) return [];
  const courses: CourseClass[] = [];
  const seenIds = new Set<string>();
  let reparseCount = 0;

  for (const rawItem of rawList.slice(0, MAX_CROSS_SELECT_COURSES)) {
    const clean = sanitizeCourseClass(rawItem, {
      allowReparse: reparseCount < MAX_CROSS_REPARSES,
      onReparseAttempt: () => {
        reparseCount++;
      },
    });
    if (!clean || seenIds.has(clean.teachingClassId)) continue;
    seenIds.add(clean.teachingClassId);
    courses.push(clean);
  }
  return courses;
}

function repairLegacyPlanScopes(
  catalog: CatalogSnapshot,
  crossSelectCourses: CourseClass[],
): { catalog: CatalogSnapshot; crossSelectCourses: CourseClass[] } {
  const hasBadCatalogScope = hasInvalidTjkcPlanScope(catalog.courses);
  const hasBadCrossScope = hasInvalidTjkcPlanScope(crossSelectCourses);

  if (catalog.programPlan && catalog.programPlan.courses.length > 0) {
    const resolvedTerm = resolveSelectionTermCode({
      explicitTermCode: catalog.termCode,
      batchName: catalog.batchName || catalog.termLabel,
      batchCode: catalog.batchCode,
      courses: catalog.courses,
      programPlan: catalog.programPlan,
    });
    if (!hasBadCatalogScope && !hasBadCrossScope && (catalog.termCode || !resolvedTerm)) {
      return { catalog, crossSelectCourses };
    }
    const repairedCatalog = applyProgramPlanToCourses(
      catalog.courses,
      catalog.programPlan,
      resolvedTerm || undefined,
      { promoteCurrentTermToTjkc: Boolean(catalog.batchCode?.startsWith('JWXT-')) },
    );
    const repairedCross =
      crossSelectCourses.length > 0
        ? applyProgramPlanToCourses(
            crossSelectCourses,
            catalog.programPlan,
            resolvedTerm || undefined,
          ).courses
        : crossSelectCourses;

    return {
      catalog: {
        ...catalog,
        ...(resolvedTerm ? { termCode: resolvedTerm } : {}),
        courses: repairedCatalog.courses,
      },
      crossSelectCourses: repairedCross,
    };
  }

  const fixTjkc = (list: CourseClass[]) =>
    list.map((course) =>
      course.classType === 'TJKC' && isCrossYearOrTermPlanScope(course.planScope)
        ? { ...course, planScope: 'current_term' as const }
        : course,
    );

  return {
    catalog: hasBadCatalogScope ? { ...catalog, courses: fixTjkc(catalog.courses) } : catalog,
    crossSelectCourses: hasBadCrossScope ? fixTjkc(crossSelectCourses) : crossSelectCourses,
  };
}

function sanitizeSchedulePlans(rawPlansInput: unknown): SchedulePlan[] {
  const rawPlans = Array.isArray(rawPlansInput) ? rawPlansInput.slice(0, MAX_PLANS) : [];
  const usedPlanIds = new Set<string>();

  const plans: SchedulePlan[] = rawPlans
    .map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const rawPlan = item as Record<string, unknown>;
      const baseId =
        typeof rawPlan.id === 'string' && rawPlan.id.trim()
          ? rawPlan.id.trim().slice(0, 64)
          : `plan-${idx + 1}`;
      let id = baseId;
      let suffix = 2;
      while (usedPlanIds.has(id)) {
        id = `${baseId.slice(0, 56)}-${suffix++}`;
      }
      usedPlanIds.add(id);

      const name =
        typeof rawPlan.name === 'string' && rawPlan.name.trim()
          ? rawPlan.name.trim().slice(0, 60)
          : `方案 ${idx + 1}`;
      const rawSelections = Array.isArray(rawPlan.selections)
        ? rawPlan.selections.slice(0, MAX_SELECTIONS_PER_PLAN)
        : [];
      const seenSelectionIds = new Set<string>();
      const selections = rawSelections
        .map((selItem) => {
          if (!selItem || typeof selItem !== 'object' || Array.isArray(selItem)) return null;
          const rawSelection = selItem as Record<string, unknown>;
          const tid =
            typeof rawSelection.teachingClassId === 'string'
              ? rawSelection.teachingClassId.trim().slice(0, 100)
              : '';
          if (!tid || seenSelectionIds.has(tid)) return null;
          seenSelectionIds.add(tid);
          return {
            teachingClassId: tid,
            locked: Boolean(rawSelection.locked),
            volunteerRank:
              typeof rawSelection.volunteerRank === 'string'
                ? rawSelection.volunteerRank.slice(0, 16)
                : '',
            note: typeof rawSelection.note === 'string' ? rawSelection.note.slice(0, 200) : undefined,
          };
        })
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

      return {
        id,
        name,
        description:
          typeof rawPlan.description === 'string' ? rawPlan.description.slice(0, 200) : undefined,
        createdAt:
          typeof rawPlan.createdAt === 'string'
            ? rawPlan.createdAt.slice(0, 40)
            : new Date().toISOString(),
        updatedAt:
          typeof rawPlan.updatedAt === 'string'
            ? rawPlan.updatedAt.slice(0, 40)
            : new Date().toISOString(),
        selections,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  if (plans.length === 0) {
    throw new Error('工作区备份缺少有效的排课方案列表');
  }
  return plans;
}

function sanitizeTrainingPlanEntries(
  rawTrainingPlan: unknown,
  fallbackCourses: CourseClass[],
): TrainingPlanEntry[] {
  if (!Array.isArray(rawTrainingPlan)) {
    return deriveTrainingPlanFromCatalog(fallbackCourses);
  }
  return rawTrainingPlan
    .slice(0, MAX_TRAINING_PLAN_ENTRIES)
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const rawEntry = item as Record<string, unknown>;
      const courseKey =
        typeof rawEntry.courseKey === 'string' ? rawEntry.courseKey.trim().slice(0, 120) : '';
      const courseName =
        typeof rawEntry.courseName === 'string' ? rawEntry.courseName.trim().slice(0, 140) : '';
      if (!courseKey || !courseName) return null;

      const category =
        typeof rawEntry.category === 'string' &&
        VALID_COURSE_POOLS.has(rawEntry.category as CoursePoolType)
          ? (rawEntry.category as CoursePoolType)
          : 'TJKC';
      const courseNature =
        typeof rawEntry.courseNature === 'string' &&
        VALID_COURSE_NATURES.has(rawEntry.courseNature as CourseNature)
          ? (rawEntry.courseNature as CourseNature)
          : undefined;
      return {
        courseKey,
        courseNumber:
          typeof rawEntry.courseNumber === 'string' ? rawEntry.courseNumber.slice(0, 40) : '',
        courseName,
        credit:
          typeof rawEntry.credit === 'number' && Number.isFinite(rawEntry.credit)
            ? Math.max(0, Math.min(MAX_CREDIT_VALUE, rawEntry.credit))
            : 0,
        category,
        courseNature,
        required: Boolean(rawEntry.required),
        completed: Boolean(rawEntry.completed),
        note: typeof rawEntry.note === 'string' ? rawEntry.note.slice(0, 200) : undefined,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
}

/**
 * 统一的白名单工作区清洗函数：服务于本地存储恢复与外部存档 JSON 导入，
 * 防御脏数据/原型污染并自动修复历史版本的培养方案跨度标注。
 */
export function sanitizeWorkspaceData(raw: unknown): PersistedWorkspace {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('不是有效的完整工作区备份文件');
  }
  const rawWorkspace = raw as Record<string, unknown>;
  const rawCatalogObj =
    rawWorkspace.catalog &&
    typeof rawWorkspace.catalog === 'object' &&
    !Array.isArray(rawWorkspace.catalog)
      ? (rawWorkspace.catalog as Record<string, unknown>)
      : null;

  const validatedCatalog = validateCatalogSnapshot(rawWorkspace.catalog);
  const rawSource = rawCatalogObj?.source;
  const preservedSource: CatalogSnapshot['source'] =
    rawSource === 'xkfw' || rawSource === 'demo' || rawSource === 'snapshot'
      ? rawSource
      : 'snapshot';

  const repaired = repairLegacyPlanScopes(
    { ...validatedCatalog, source: preservedSource },
    sanitizeCrossSelectCourses(rawWorkspace.crossSelectCourses),
  );

  const manualCourses = Array.isArray(rawWorkspace.manualCourses)
    ? rawWorkspace.manualCourses
        .slice(0, MAX_MANUAL_COURSES)
        .map((item) => sanitizeCourseClass(item))
        .filter((course): course is CourseClass => Boolean(course))
    : [];

  const plans = sanitizeSchedulePlans(rawWorkspace.plans);
  const trainingPlan = sanitizeTrainingPlanEntries(
    rawWorkspace.trainingPlan,
    repaired.catalog.courses,
  );
  const activePlanId =
    typeof rawWorkspace.activePlanId === 'string' &&
    plans.some((plan) => plan.id === rawWorkspace.activePlanId)
      ? rawWorkspace.activePlanId
      : plans[0].id;

  const rawGoal = (
    rawWorkspace.creditGoal && typeof rawWorkspace.creditGoal === 'object'
      ? rawWorkspace.creditGoal
      : {}
  ) as Record<string, unknown>;
  const toSafeCredit = (val: unknown, def: number) =>
    typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= MAX_SAFE_CREDIT_GOAL
      ? val
      : def;

  const termStartMonday =
    typeof rawWorkspace.termStartMonday === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(rawWorkspace.termStartMonday)
      ? rawWorkspace.termStartMonday
      : DEFAULT_TERM_START_MONDAY;

  return {
    version: 2,
    catalog: repaired.catalog,
    crossSelectCourses: repaired.crossSelectCourses,
    manualCourses,
    natureOverrides: sanitizeEnumRecord(rawWorkspace.natureOverrides, VALID_COURSE_NATURES),
    poolOverrides: sanitizeEnumRecord(rawWorkspace.poolOverrides, VALID_COURSE_POOLS),
    scheduleOverrides: sanitizeScheduleOverrides(rawWorkspace.scheduleOverrides),
    plans,
    activePlanId,
    trainingPlan,
    creditGoal: {
      minCredits: toSafeCredit(rawGoal.minCredits, DEFAULT_CREDIT_GOAL.minCredits),
      targetCredits: toSafeCredit(rawGoal.targetCredits, DEFAULT_CREDIT_GOAL.targetCredits),
      maxCredits: toSafeCredit(rawGoal.maxCredits, DEFAULT_CREDIT_GOAL.maxCredits),
    },
    season: rawWorkspace.season === 'summer' ? 'summer' : 'winter',
    showWeekend: Boolean(rawWorkspace.showWeekend),
    termStartMonday,
  };
}

/**
 * 脱敏导出完整工作区备份：清理主目录与跨选池中的学号、个人已选与培养方案指纹，保留全部模拟方案与设置。
 */
export function sanitizeWorkspaceForSharing(workspace: PersistedWorkspace): PersistedWorkspace {
  return {
    ...workspace,
    catalog: sanitizeSnapshotForSharing(workspace.catalog),
    crossSelectCourses: workspace.crossSelectCourses.map(sanitizeCourseForSharing),
  };
}

function tryHydrateTrustedIdbWorkspace(
  activeHot: Partial<StoredUserHotPayload>,
  idbCatalog: CatalogSnapshot,
  idbCross: CourseClass[],
): PersistedWorkspace | null {
  if (
    !idbCatalog ||
    typeof idbCatalog !== 'object' ||
    !Array.isArray(idbCatalog.courses) ||
    !Array.isArray(idbCatalog.campuses) ||
    !Array.isArray(idbCatalog.selectedIds) ||
    !Array.isArray(idbCross) ||
    hasInvalidTjkcPlanScope(idbCatalog.courses) ||
    hasInvalidTjkcPlanScope(idbCross)
  ) {
    return null;
  }

  try {
    // 复用 sanitizeWorkspaceData 校验全部热数据，跳过同版本冷数据的万级正则重洗
    const sanitizedHot = sanitizeWorkspaceData({
      ...activeHot,
      catalog: { ...idbCatalog, courses: [] },
      crossSelectCourses: [],
    });
    return {
      ...sanitizedHot,
      catalog: { ...sanitizedHot.catalog, courses: idbCatalog.courses },
      crossSelectCourses: idbCross,
    };
  } catch {
    return null;
  }
}

/**
 * 基于给定课程目录快照（缺省时使用内置演示数据集）构建初始工作区与两套默认模拟方案。
 */
export function createDefaultWorkspace(catalogInput?: CatalogSnapshot): PersistedWorkspace {
  const catalog = catalogInput ?? createDemoSnapshot();
  const now = new Date().toISOString();
  const preselected = buildPreselectedSelections(catalog.selectedIds);
  const demoExtras = catalog.source === 'demo' ? DEMO_EXTRA_SELECTIONS.map((s) => ({ ...s })) : [];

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
    scheduleOverrides: {},
    plans: [planA, planB],
    activePlanId: planA.id,
    trainingPlan: deriveTrainingPlanFromCatalog(catalog.courses),
    creditGoal: { ...DEFAULT_CREDIT_GOAL },
    season: 'winter',
    showWeekend: false,
    termStartMonday: DEFAULT_TERM_START_MONDAY,
  };
}

function resolveCatalogTermCodes(
  catalog: Pick<CatalogSnapshot, 'termCode' | 'termLabel' | 'batchName' | 'batchCode' | 'courses'>,
): string[] {
  const primary = extractBatchTermCodes(catalog.termLabel, catalog.batchCode ?? '');
  if (primary.length > 0) return primary;
  if (catalog.batchName) {
    const fromBatchName = extractBatchTermCodes(catalog.batchName, '');
    if (fromBatchName.length > 0) return fromBatchName;
  }
  if (catalog.termCode) {
    const fromTermCode = extractBatchTermCodes('', catalog.termCode);
    if (fromTermCode.length > 0) return fromTermCode;
  }
  const fromCourses = extractTermCodeFromCourses(catalog.courses);
  return fromCourses ? [fromCourses] : [];
}

/**
 * 将新同步的课程目录快照合入现有工作区：
 * 同学期换轮次时完整保留模拟方案并增量合并系统新已选课；切换学期或切换学生账户时重置方案并保留自建/跨选/设置。
 */
export function applyCatalogSync(
  workspace: PersistedWorkspace,
  catalog: CatalogSnapshot,
): PersistedWorkspace {
  const previous = workspace.catalog;
  const previousTerms = resolveCatalogTermCodes(previous);
  const nextTerms = resolveCatalogTermCodes(catalog);
  const hasTermChanged =
    previousTerms.length > 0 &&
    nextTerms.length > 0 &&
    !previousTerms.some((term) => nextTerms.includes(term));
  const hasStudentChanged = Boolean(
    previous.studentCode && catalog.studentCode && previous.studentCode !== catalog.studentCode,
  );
  const isSwitchingFromAnonymousSnapshot =
    previous.source === 'snapshot' && !previous.studentCode && catalog.source === 'xkfw';

  if (
    previous.source === 'demo' ||
    catalog.source === 'demo' ||
    hasTermChanged ||
    hasStudentChanged ||
    isSwitchingFromAnonymousSnapshot
  ) {
    return {
      ...workspace,
      ...createDefaultWorkspace(catalog),
      crossSelectCourses: workspace.crossSelectCourses,
      manualCourses: workspace.manualCourses,
      natureOverrides: workspace.natureOverrides,
      poolOverrides: workspace.poolOverrides,
      scheduleOverrides: workspace.scheduleOverrides,
      season: workspace.season,
      showWeekend: workspace.showWeekend,
      creditGoal: workspace.creditGoal,
      termStartMonday: workspace.termStartMonday,
    };
  }

  const isJwxtOnlyCatalog = Boolean(catalog.batchCode?.startsWith('JWXT-'));
  const selectedIds = isJwxtOnlyCatalog ? previous.selectedIds : catalog.selectedIds;
  const selectedSet = new Set(selectedIds);
  const courses = isJwxtOnlyCatalog
    ? catalog.courses.map((course) =>
        selectedSet.has(course.teachingClassId) ? { ...course, isPreselected: true } : course,
      )
    : catalog.courses;

  const catalogIdSet = new Set(courses.map((course) => course.teachingClassId));
  const dedupedCross = workspace.crossSelectCourses.some((course) =>
    catalogIdSet.has(course.teachingClassId),
  )
    ? workspace.crossSelectCourses.filter((course) => !catalogIdSet.has(course.teachingClassId))
    : workspace.crossSelectCourses;

  const available = new Map(
    [...workspace.manualCourses, ...dedupedCross, ...courses].map((course) => [
      course.teachingClassId,
      course,
    ]),
  );
  const referencedIds = new Set([
    ...selectedIds,
    ...workspace.plans.flatMap((plan) => plan.selections.map((sel) => sel.teachingClassId)),
  ]);
  const retained = previous.courses
    .filter((course) => referencedIds.has(course.teachingClassId) && !available.has(course.teachingClassId))
    .map((course) => ({ ...course, isPreselected: selectedSet.has(course.teachingClassId) }));
  for (const course of retained) available.set(course.teachingClassId, course);

  const previouslySelected = new Set(previous.selectedIds);
  const newlySelected = selectedIds.filter((id) => !previouslySelected.has(id));
  const plans =
    newlySelected.length === 0
      ? workspace.plans
      : workspace.plans.map((plan) => {
          const keys = new Set(
            plan.selections.map((sel) => available.get(sel.teachingClassId)?.courseKey),
          );
          const additions: SchedulePlan['selections'] = [];
          for (const id of newlySelected) {
            const course = available.get(id);
            if (!course || keys.has(course.courseKey)) continue;
            additions.push({ teachingClassId: id, locked: true, volunteerRank: '' });
            keys.add(course.courseKey);
          }
          return additions.length > 0
            ? { ...plan, selections: [...plan.selections, ...additions] }
            : plan;
        });

  const existingTrainingKeys = new Set(workspace.trainingPlan.map((entry) => entry.courseKey));
  const newTrainingEntries = deriveTrainingPlanFromCatalog(courses).filter(
    (entry) => !existingTrainingKeys.has(entry.courseKey),
  );
  const trainingPlan =
    newTrainingEntries.length > 0
      ? [...workspace.trainingPlan, ...newTrainingEntries]
      : workspace.trainingPlan;

  return {
    ...workspace,
    catalog: {
      ...catalog,
      ...(catalog.termCode || previous.termCode
        ? { termCode: catalog.termCode || previous.termCode }
        : {}),
      courses,
      selectedIds,
      studentCode: catalog.studentCode || previous.studentCode,
      ...(!catalog.programPlan && previous.programPlan ? { programPlan: previous.programPlan } : {}),
    },
    crossSelectCourses: retained.length > 0 ? [...dedupedCross, ...retained] : dedupedCross,
    plans,
    trainingPlan,
  };
}

/**
 * 检测本地是否存在仅存于 IndexedDB 的大容量目录（用于首屏等待异步水合，防止演示数据误覆盖）。
 */
export function hasIndexedDbCatalogHint(): boolean {
  try {
    if (localStorage.getItem(STORAGE_KEY_PENDING)) return true;
    const rawUser = localStorage.getItem(STORAGE_KEY_USER);
    if (!rawUser) return false;
    const parsed = JSON.parse(rawUser) as Partial<StoredUserHotPayload>;
    return Boolean(
      parsed.catalogStoredInIdb ||
        parsed.crossStoredInIdb ||
        !localStorage.getItem(STORAGE_KEY_CATALOG),
    );
  } catch {
    return false;
  }
}

/**
 * 从 localStorage 同步读取工作区（兼容迁移 v1 单键格式；大容量目录场景需配合 loadWorkspaceAsync 水合）。
 */
export function loadWorkspace(): PersistedWorkspace {
  try {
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

    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!legacyRaw) return createDefaultWorkspace();
    const migrated = sanitizeWorkspaceData(JSON.parse(legacyRaw));
    saveWorkspaceSplit(migrated);
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // 忽略清理旧键失败
    }
    return migrated;
  } catch {
    return createDefaultWorkspace();
  }
}

async function tryRestoreFromIndexedDb(
  pending: PendingStorageEntry | null,
  lsUser: Partial<StoredUserHotPayload> | null,
  refs?: WorkspaceSaveRefs,
): Promise<PersistedWorkspace | null> {
  const db = await openWorkspaceDb();
  if (!db) return null;

  const data = await idbReadMany(db, [IDB_KEY_USER, IDB_KEY_CATALOG, IDB_KEY_CROSS]);
  const idbUser = data[IDB_KEY_USER] as Partial<StoredUserHotPayload> | undefined;
  const idbCatalog = data[IDB_KEY_CATALOG] as CatalogSnapshot | undefined;
  const idbCross = Array.isArray(data[IDB_KEY_CROSS]) ? data[IDB_KEY_CROSS] : [];
  if (!idbCatalog || !idbUser) return null;

  if (pending && pending.savedAt > (idbUser.savedAt ?? 0)) {
    if ('workspace' in pending) {
      const recovered = sanitizeWorkspaceData(pending.workspace);
      lastSavedAt = Math.max(lastSavedAt, pending.savedAt);
      await saveWorkspaceAsync(recovered, refs);
      return recovered;
    }
    if (idbUser.coldRevision && pending.baseColdRevision === idbUser.coldRevision) {
      const recovered = sanitizeWorkspaceData({
        ...pending.user,
        catalog: idbCatalog,
        crossSelectCourses: pending.crossSelectCourses,
      });
      lastSavedAt = Math.max(lastSavedAt, pending.savedAt);
      await saveWorkspaceAsync(recovered, refs);
      return recovered;
    }
  }

  clearCommittedPending(idbUser.savedAt ?? 0);
  const shouldUseLocalHotState =
    Boolean(lsUser) &&
    typeof lsUser?.savedAt === 'number' &&
    lsUser.savedAt > (idbUser.savedAt ?? 0) &&
    (idbUser.coldRevision
      ? lsUser.coldRevision === idbUser.coldRevision
      : !lsUser.coldRevision &&
        Boolean(idbUser.catalogKey) &&
        lsUser.catalogKey === idbUser.catalogKey);

  const activeHot = shouldUseLocalHotState ? lsUser! : idbUser;
  lastSavedAt = Math.max(lastSavedAt, activeHot.savedAt ?? 0);

  const fastRestored =
    idbUser.schemaSanitizedVersion === TRUSTED_IDB_SCHEMA_VERSION
      ? tryHydrateTrustedIdbWorkspace(activeHot, idbCatalog, idbCross as CourseClass[])
      : null;
  const restored =
    fastRestored ??
    sanitizeWorkspaceData({
      ...activeHot,
      catalog: idbCatalog,
      crossSelectCourses: idbCross,
    });

  if (refs) {
    refs.catalog = restored.catalog;
    refs.crossSelectCourses = restored.crossSelectCourses;
    refs.coldRevision = idbUser.coldRevision;
  }
  return restored;
}

/**
 * 异步优先从 IndexedDB 恢复完整工作区（支持 10,000+ 门双源课程无配额压力），
 * 并自动融合 pagehide 期间同步落盘至 localStorage 的热数据与增量 pending 存档。
 */
export async function loadWorkspaceAsync(refs?: WorkspaceSaveRefs): Promise<PersistedWorkspace> {
  const pending = readPendingWorkspace();
  let lsUser: Partial<StoredUserHotPayload> | null = null;
  try {
    const rawUser = localStorage.getItem(STORAGE_KEY_USER);
    if (rawUser) lsUser = JSON.parse(rawUser) as Partial<StoredUserHotPayload>;
  } catch {
    lsUser = null;
  }

  try {
    const restoredFromIdb = await tryRestoreFromIndexedDb(pending, lsUser, refs);
    if (restoredFromIdb) return restoredFromIdb;
  } catch {
    // IndexedDB 不可用或损坏时安全回退至 localStorage
  }

  const shouldUsePendingSnapshot = Boolean(
    pending && 'workspace' in pending && pending.savedAt > (lsUser?.savedAt ?? 0),
  );
  const fallback =
    shouldUsePendingSnapshot && pending && 'workspace' in pending
      ? sanitizeWorkspaceData(pending.workspace)
      : loadWorkspace();
  if (shouldUsePendingSnapshot && pending) {
    lastSavedAt = Math.max(lastSavedAt, pending.savedAt);
  }
  if (shouldUsePendingSnapshot || lsUser || localStorage.getItem(STORAGE_KEY_CATALOG)) {
    await saveWorkspaceAsync(fallback, refs).catch(() => undefined);
  }
  return fallback;
}

/**
 * 在 pagehide 等同步卸载钩子中执行毫秒级热刷盘，防止异步 IndexedDB 写入尚未提交时丢失改动。
 */
export function flushHotUserToLocalStorage(
  workspace: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): void {
  if (!hasIndexedDbSupport()) {
    saveWorkspaceSplit(workspace, prevRefs ? (prevRefs.localFallbackRefs ??= {}) : undefined);
    return;
  }
  try {
    const shouldStoreCatalogInIdb =
      workspace.catalog.courses.length > LOCAL_STORAGE_CATALOG_COURSE_LIMIT;
    const shouldStoreCrossInIdb =
      workspace.crossSelectCourses.length > LOCAL_STORAGE_CROSS_COURSE_LIMIT;
    const isSameCatalog = prevRefs?.catalog === workspace.catalog;
    const isSameCold = isSameCatalog && prevRefs?.crossSelectCourses === workspace.crossSelectCourses;

    if (!isSameCold || pendingColdWrites > 0) {
      if (!shouldStoreCatalogInIdb && !shouldStoreCrossInIdb) {
        localStorage.setItem(
          STORAGE_KEY_PENDING,
          JSON.stringify({ savedAt: nextSavedAt(), workspace }),
        );
        return;
      }
      if (isSameCatalog && !shouldStoreCrossInIdb && prevRefs?.coldRevision) {
        const savedAt = nextSavedAt();
        const hotPayload = buildUserHotPayload(workspace, {
          savedAt,
          catalogStoredInIdb: shouldStoreCatalogInIdb,
          crossStoredInIdb: shouldStoreCrossInIdb,
          coldRevision: prevRefs.coldRevision,
        });
        localStorage.setItem(
          STORAGE_KEY_PENDING,
          JSON.stringify({
            savedAt,
            baseColdRevision: prevRefs.coldRevision,
            user: hotPayload,
            crossSelectCourses: workspace.crossSelectCourses,
          }),
        );
        return;
      }
      if (!isSameCold) return;
    }

    const savedAt = nextSavedAt();
    const hotPayload = buildUserHotPayload(workspace, {
      savedAt,
      catalogStoredInIdb: shouldStoreCatalogInIdb,
      crossStoredInIdb: shouldStoreCrossInIdb,
      coldRevision: prevRefs?.coldRevision,
    });
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(hotPayload));
    clearCommittedPending(savedAt);
  } catch {
    // 卸载期尽力刷盘，不抛未捕获异常
  }
}

/**
 * 同步冷热分片持久化（用于无 IndexedDB 环境降级与单测）：分键独立捕获配额异常并缓存溢出引用。
 */
export function saveWorkspaceSplit(
  workspace: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): SaveWorkspaceResult {
  let quotaExceeded = false;
  let ok = true;

  try {
    const userPayload = buildUserHotPayload(workspace, {
      savedAt: Date.now(),
      catalogStoredInIdb: false,
      crossStoredInIdb: false,
    });
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(userPayload));
  } catch (err) {
    ok = false;
    if (isQuotaError(err)) quotaExceeded = true;
  }

  if (
    !prevRefs ||
    (prevRefs.catalog !== workspace.catalog && prevRefs.failedCatalog !== workspace.catalog)
  ) {
    try {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(workspace.catalog));
      if (prevRefs) {
        prevRefs.catalog = workspace.catalog;
        prevRefs.failedCatalog = undefined;
      }
    } catch (err) {
      ok = false;
      if (isQuotaError(err)) {
        quotaExceeded = true;
        if (prevRefs) prevRefs.failedCatalog = workspace.catalog;
      }
    }
  }

  if (
    !prevRefs ||
    (prevRefs.crossSelectCourses !== workspace.crossSelectCourses &&
      prevRefs.failedCross !== workspace.crossSelectCourses)
  ) {
    try {
      localStorage.setItem(STORAGE_KEY_CROSS, JSON.stringify(workspace.crossSelectCourses));
      if (prevRefs) {
        prevRefs.crossSelectCourses = workspace.crossSelectCourses;
        prevRefs.failedCross = undefined;
      }
    } catch (err) {
      ok = false;
      if (isQuotaError(err)) {
        quotaExceeded = true;
        if (prevRefs) prevRefs.failedCross = workspace.crossSelectCourses;
      }
    }
  }

  return { ok, quotaExceeded, storedInIndexedDb: false };
}

/**
 * 串行队列化的异步冷热混合持久化：冷数据写入 IndexedDB 单原子事务，热数据同步镜像至 localStorage。
 */
export function saveWorkspaceAsync(
  workspace: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): Promise<SaveWorkspaceResult> {
  const savedAt = nextSavedAt();
  const hasColdChanged =
    prevRefs?.catalog !== workspace.catalog ||
    prevRefs.crossSelectCourses !== workspace.crossSelectCourses;
  if (hasColdChanged) pendingColdWrites++;

  const next = saveQueue
    .then(() => persistWorkspace(workspace, prevRefs, savedAt))
    .finally(() => {
      if (hasColdChanged) pendingColdWrites--;
    });
  saveQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function persistWorkspace(
  workspace: PersistedWorkspace,
  prevRefs: WorkspaceSaveRefs | undefined,
  savedAt: number,
): Promise<SaveWorkspaceResult> {
  const db = await openWorkspaceDb();
  if (!db) {
    const result = saveWorkspaceSplit(
      workspace,
      prevRefs ? (prevRefs.localFallbackRefs ??= {}) : undefined,
    );
    if (result.ok) clearCommittedPending(savedAt);
    return result;
  }

  const isCatalogDirty = !prevRefs?.coldRevision || prevRefs.catalog !== workspace.catalog;
  const isCrossDirty =
    !prevRefs?.coldRevision || prevRefs.crossSelectCourses !== workspace.crossSelectCourses;
  const shouldStoreCatalogInIdb =
    workspace.catalog.courses.length > LOCAL_STORAGE_CATALOG_COURSE_LIMIT;
  const shouldStoreCrossInIdb =
    workspace.crossSelectCourses.length > LOCAL_STORAGE_CROSS_COURSE_LIMIT;
  const coldRevision =
    isCatalogDirty || isCrossDirty ? createColdRevision(savedAt) : prevRefs!.coldRevision;

  const hotPayload = buildUserHotPayload(workspace, {
    savedAt,
    catalogStoredInIdb: shouldStoreCatalogInIdb,
    crossStoredInIdb: shouldStoreCrossInIdb,
    coldRevision,
    schemaSanitizedVersion: TRUSTED_IDB_SCHEMA_VERSION,
  });

  const entries: Array<[string, unknown]> = [[IDB_KEY_USER, hotPayload]];
  if (isCatalogDirty) entries.push([IDB_KEY_CATALOG, workspace.catalog]);
  if (isCrossDirty) entries.push([IDB_KEY_CROSS, workspace.crossSelectCourses]);

  const recordQuotaFailure = () => {
    if (!prevRefs) return;
    if (isCatalogDirty) prevRefs.failedCatalog = workspace.catalog;
    if (isCrossDirty) prevRefs.failedCross = workspace.crossSelectCourses;
  };

  try {
    await idbWriteEntries(db, entries);
  } catch (err) {
    if (isQuotaError(err)) {
      recordQuotaFailure();
      return { ok: false, quotaExceeded: true, storedInIndexedDb: false };
    }
    cachedDbPromise = null;
    try {
      const reopened = await openWorkspaceDb();
      if (!reopened) return { ok: false, quotaExceeded: false, storedInIndexedDb: false };
      await idbWriteEntries(reopened, entries);
    } catch (retryErr) {
      if (isQuotaError(retryErr)) {
        recordQuotaFailure();
        return { ok: false, quotaExceeded: true, storedInIndexedDb: false };
      }
      return { ok: false, quotaExceeded: false, storedInIndexedDb: false };
    }
  }

  if (prevRefs) {
    prevRefs.coldRevision = coldRevision;
    if (isCatalogDirty) {
      prevRefs.catalog = workspace.catalog;
      prevRefs.failedCatalog = undefined;
    }
    if (isCrossDirty) {
      prevRefs.crossSelectCourses = workspace.crossSelectCourses;
      prevRefs.failedCross = undefined;
    }
  }

  try {
    if (shouldStoreCatalogInIdb) {
      localStorage.removeItem(STORAGE_KEY_CATALOG);
    } else if (isCatalogDirty) {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(workspace.catalog));
    }

    if (shouldStoreCrossInIdb) {
      localStorage.removeItem(STORAGE_KEY_CROSS);
    } else if (isCrossDirty) {
      localStorage.setItem(STORAGE_KEY_CROSS, JSON.stringify(workspace.crossSelectCourses));
    }

    const mirror = JSON.parse(
      localStorage.getItem(STORAGE_KEY_USER) ?? 'null',
    ) as Partial<StoredUserHotPayload> | null;
    if (!mirror?.savedAt || mirror.savedAt <= savedAt || mirror.coldRevision !== coldRevision) {
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(hotPayload));
    }
    clearCommittedPending(savedAt);
  } catch {
    // IndexedDB 已提交，忽略 localStorage 热镜像写入失败
  }

  return { ok: true, quotaExceeded: false, storedInIndexedDb: true };
}
