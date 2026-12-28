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
import { extractBatchTermCodes, extractTermCodeFromCourses } from '@shared/termCode';
import { applyProgramPlanToCourses, resolveSelectionTermCode } from '@shared/programPlan';
import { createDemoSnapshot, deriveTrainingPlanFromCatalog } from '@shared/demoData';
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
 * 目录/跨选池课程数低于阈值时可顺带镜像到 localStorage 以便首帧零延迟同步加载；
 * 超过阈值（如双源合并 10,000+ 门课 ~19.9MB UTF-16）时仅存入 IndexedDB，彻底绕开 5MB 硬配额。
 */
const LOCAL_STORAGE_CATALOG_COURSE_LIMIT = 1500;
const LOCAL_STORAGE_CROSS_COURSE_LIMIT = 500;
const MAX_CROSS_SELECT_COURSES = 25000;
const MAX_CROSS_REPARSES = 500;
const TRUSTED_IDB_SCHEMA_VERSION = 3;

interface StoredUserHotPayload {
  version: number;
  savedAt?: number;
  catalogKey?: string;
  /** Identifies the exact committed catalog and cross-selection snapshot. */
  coldRevision?: string;
  /** 内部 IndexedDB 清洗版本号：同版本自恢复可跳过万级冷数据的重复全量正则清洗 */
  schemaSanitizedVersion?: number;
  catalogStoredInIdb?: boolean;
  crossStoredInIdb?: boolean;
  manualCourses: CourseClass[];
  natureOverrides: Record<string, CourseNature>;
  poolOverrides: Record<string, CoursePoolType>;
  scheduleOverrides?: Record<string, ScheduleOverride>;
  plans: SchedulePlan[];
  activePlanId: string;
  trainingPlan: TrainingPlanEntry[];
  creditGoal: CreditGoalConfig;
  season: SeasonSchedule;
  showWeekend: boolean;
  termStartMonday: string;
}

function buildCatalogKey(catalog: CatalogSnapshot): string {
  return `${catalog.source}|${catalog.batchCode || ''}|${catalog.exportedAt}|${catalog.courses.length}`;
}

function buildUserHotPayload(
  ws: PersistedWorkspace,
  opts: {
    savedAt: number;
    catalogStoredInIdb: boolean;
    crossStoredInIdb: boolean;
    coldRevision?: string;
    schemaSanitizedVersion?: number;
  },
): StoredUserHotPayload {
  return {
    version: ws.version,
    savedAt: opts.savedAt,
    catalogKey: buildCatalogKey(ws.catalog),
    coldRevision: opts.coldRevision,
    ...(opts.schemaSanitizedVersion !== undefined
      ? { schemaSanitizedVersion: opts.schemaSanitizedVersion }
      : {}),
    catalogStoredInIdb: opts.catalogStoredInIdb,
    crossStoredInIdb: opts.crossStoredInIdb,
    manualCourses: ws.manualCourses,
    natureOverrides: ws.natureOverrides,
    poolOverrides: ws.poolOverrides,
    scheduleOverrides: ws.scheduleOverrides,
    plans: ws.plans,
    activePlanId: ws.activePlanId,
    trainingPlan: ws.trainingPlan,
    creditGoal: ws.creditGoal,
    season: ws.season,
    showWeekend: ws.showWeekend,
    termStartMonday: ws.termStartMonday,
  };
}

let lastSavedAt = 0;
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

type PendingStorageEntry =
  | { savedAt: number; workspace: PersistedWorkspace }
  | {
      savedAt: number;
      baseColdRevision: string;
      user: StoredUserHotPayload;
      crossSelectCourses: CourseClass[];
    };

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
    if (pending && pending.savedAt <= savedAt) localStorage.removeItem(STORAGE_KEY_PENDING);
  } catch {
    // The committed IndexedDB snapshot remains authoritative.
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

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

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

function idbReadMany(
  db: IDBDatabase,
  keys: string[],
): Promise<Record<string, unknown>> {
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

function idbWriteEntries(
  db: IDBDatabase,
  entries: Array<[string, unknown]>,
): Promise<void> {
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
  /** 用户对教学班排课时间/地点的手动补录覆盖（teachingClassId -> ScheduleOverride，用于实习/实践等未排节次课程） */
  scheduleOverrides: Record<string, ScheduleOverride>;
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

export function sanitizeScheduleOverrides(raw: unknown): Record<string, ScheduleOverride> {
  const result: Record<string, ScheduleOverride> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    if (!Array.isArray(rec.sessions)) continue;
    const sessions = rec.sessions
      .slice(0, 24)
      .map(sanitizeTeachingSession)
      .filter((s): s is TeachingSession => Boolean(s));
    if (sessions.length === 0) continue;
    const teachingPlace =
      typeof rec.teachingPlace === 'string' ? rec.teachingPlace.trim().slice(0, 160) : undefined;
    const note = typeof rec.note === 'string' ? rec.note.trim().slice(0, 200) : undefined;
    result[k.slice(0, 120)] = {
      sessions,
      ...(teachingPlace ? { teachingPlace } : {}),
      ...(note ? { note } : {}),
    };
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
  let catalog: CatalogSnapshot = {
    ...validatedCatalog,
    source: preservedSource,
  };

  let crossSelectCourses: CourseClass[] = [];
  if (Array.isArray(obj.crossSelectCourses)) {
    const seenCrossIds = new Set<string>();
    const bounded = obj.crossSelectCourses.slice(0, MAX_CROSS_SELECT_COURSES);
    let crossReparseCount = 0;
    for (const rawItem of bounded) {
      const clean = sanitizeCourseClass(rawItem, {
        allowReparse: crossReparseCount < MAX_CROSS_REPARSES,
        onReparseAttempt: () => {
          crossReparseCount++;
        },
      });
      if (!clean || seenCrossIds.has(clean.teachingClassId)) continue;
      seenCrossIds.add(clean.teachingClassId);
      crossSelectCourses.push(clean);
    }
  }

  // 自动修复旧版本缓存中被误以「当前在读学期」而非「选课目标学期」标注的 planScope（如本轮主修课被误标跨学期）
  const hasBadTjkcScope = (list: CourseClass[]) =>
    list.some(
      (c) =>
        c.classType === 'TJKC' &&
        (c.planScope === 'advance' || c.planScope === 'retake' || c.planScope === 'cross_term'),
    );

  if (catalog.programPlan && catalog.programPlan.courses.length > 0) {
    const resolvedTerm = resolveSelectionTermCode({
      explicitTermCode: catalog.termCode,
      batchName: catalog.batchName || catalog.termLabel,
      batchCode: catalog.batchCode,
      courses: catalog.courses,
      programPlan: catalog.programPlan,
    });
    const needsScopeRepair =
      hasBadTjkcScope(catalog.courses) ||
      hasBadTjkcScope(crossSelectCourses) ||
      (!catalog.termCode && Boolean(resolvedTerm));
    if (needsScopeRepair) {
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
      catalog = {
        ...catalog,
        ...(resolvedTerm ? { termCode: resolvedTerm } : {}),
        courses: repairedCatalog.courses,
      };
      crossSelectCourses = repairedCross;
    }
  } else {
    if (hasBadTjkcScope(catalog.courses)) {
      catalog = {
        ...catalog,
        courses: catalog.courses.map((c) =>
          c.classType === 'TJKC' &&
          (c.planScope === 'advance' || c.planScope === 'retake' || c.planScope === 'cross_term')
            ? { ...c, planScope: 'current_term' }
            : c,
        ),
      };
    }
    if (hasBadTjkcScope(crossSelectCourses)) {
      crossSelectCourses = crossSelectCourses.map((c) =>
        c.classType === 'TJKC' &&
        (c.planScope === 'advance' || c.planScope === 'retake' || c.planScope === 'cross_term')
          ? { ...c, planScope: 'current_term' }
          : c,
      );
    }
  }

  const manualCourses = Array.isArray(obj.manualCourses)
    ? obj.manualCourses
        .slice(0, 500)
        .map((item) => sanitizeCourseClass(item))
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
    scheduleOverrides: sanitizeScheduleOverrides(obj.scheduleOverrides),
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

/**
 * 脱敏导出完整工作区备份：同步清理主目录 (catalog) 与跨选候选池 (crossSelectCourses) 中的学号、
 * 系统已选标记、个人完整培养方案及年级/专业模块/本班指纹，同时保留全部多套模拟方案与个人设置。
 */
export function sanitizeWorkspaceForSharing(ws: PersistedWorkspace): PersistedWorkspace {
  return {
    ...ws,
    catalog: sanitizeSnapshotForSharing(ws.catalog),
    crossSelectCourses: ws.crossSelectCourses.map(sanitizeCourseForSharing),
  };
}

/**
 * 针对已由本机同版本校验落盘的 IndexedDB 冷数据，执行轻量快速水合：
 * 仅深度校验体积小巧的热数据 (plans/overrides/trainingPlan)，跳过对万级冷课程的 20 万次重复正则清洗。
 */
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
    !Array.isArray(idbCross)
  ) {
    return null;
  }
  const hasBadTjkc = (list: CourseClass[]) =>
    list.some(
      (c) =>
        c?.classType === 'TJKC' &&
        (c.planScope === 'advance' || c.planScope === 'retake' || c.planScope === 'cross_term'),
    );
  if (hasBadTjkc(idbCatalog.courses) || hasBadTjkc(idbCross)) {
    return null;
  }

  try {
    // 借用 sanitizeWorkspaceData 严格校验全部热字段，传入空壳目录以实现 O(1) 零正则跳过万级冷数据
    const sanitizedHot = sanitizeWorkspaceData({
      ...activeHot,
      catalog: {
        ...idbCatalog,
        courses: [],
      },
      crossSelectCourses: [],
    });
    return {
      ...sanitizedHot,
      catalog: {
        ...sanitizedHot.catalog,
        courses: idbCatalog.courses,
      },
      crossSelectCourses: idbCross,
    };
  } catch {
    return null;
  }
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
    scheduleOverrides: {},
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

/** 已明确切换学期或账户时才重新建立方案；同学期的不同选课轮次仍保留方案。 */
export function applyCatalogSync(ws: PersistedWorkspace, catalog: CatalogSnapshot): PersistedWorkspace {
  const previous = ws.catalog;
  const previousTerms = resolveCatalogTermCodes(previous);
  const nextTerms = resolveCatalogTermCodes(catalog);
  const changedTerm = previousTerms.length > 0 && nextTerms.length > 0 &&
    !previousTerms.some(term => nextTerms.includes(term));
  const changedStudent = Boolean(previous.studentCode && catalog.studentCode &&
    previous.studentCode !== catalog.studentCode);
  const switchingFromAnonymousSnapshot =
    previous.source === 'snapshot' && !previous.studentCode && catalog.source === 'xkfw';

  if (
    previous.source === 'demo' ||
    catalog.source === 'demo' ||
    changedTerm ||
    changedStudent ||
    switchingFromAnonymousSnapshot
  ) {
    // 保留原版重同步时就会保留的自建课程、跨选候选和个人设置。
    return {
      ...ws,
      ...createDefaultWorkspace(catalog),
      crossSelectCourses: ws.crossSelectCourses,
      manualCourses: ws.manualCourses,
      natureOverrides: ws.natureOverrides,
      poolOverrides: ws.poolOverrides,
      scheduleOverrides: ws.scheduleOverrides,
      season: ws.season,
      showWeekend: ws.showWeekend,
      creditGoal: ws.creditGoal,
      termStartMonday: ws.termStartMonday,
    };
  }

  // 只同步教务目录时，教务不提供系统已选列表。
  const jwxtOnly = catalog.batchCode?.startsWith('JWXT-');
  const selectedIds = jwxtOnly ? previous.selectedIds : catalog.selectedIds;
  const selectedSet = new Set(selectedIds);
  const courses = jwxtOnly ? catalog.courses.map(c =>
    selectedSet.has(c.teachingClassId) ? { ...c, isPreselected: true } : c,
  ) : catalog.courses;
  const catalogIdSet = new Set(courses.map((c) => c.teachingClassId));
  // 清理此前因部分同步暂存至 crossSelectCourses、如今已重新回到主目录的教学班，避免被误标为可移除跨选课
  const dedupedCross = ws.crossSelectCourses.some((c) => catalogIdSet.has(c.teachingClassId))
    ? ws.crossSelectCourses.filter((c) => !catalogIdSet.has(c.teachingClassId))
    : ws.crossSelectCourses;

  const available = new Map([
    ...ws.manualCourses, ...dedupedCross, ...courses,
  ].map(c => [c.teachingClassId, c]));
  const referenced = new Set([
    ...selectedIds,
    ...ws.plans.flatMap(plan => plan.selections.map(s => s.teachingClassId)),
  ]);
  // 部分校区、课程池同步可能没有返回原先已选的课；保留原教学班供规划，而不是删掉方案。
  const retained = previous.courses.filter(c =>
    referenced.has(c.teachingClassId) && !available.has(c.teachingClassId),
  ).map(c => ({ ...c, isPreselected: selectedSet.has(c.teachingClassId) }));
  for (const c of retained) available.set(c.teachingClassId, c);

  const previouslySelected = new Set(previous.selectedIds);
  const newlySelected = selectedIds.filter(id => !previouslySelected.has(id));
  const plans = newlySelected.length === 0 ? ws.plans : ws.plans.map(plan => {
    const keys = new Set(plan.selections.map(s => available.get(s.teachingClassId)?.courseKey));
    const additions: SchedulePlan['selections'] = [];
    for (const id of newlySelected) {
      const c = available.get(id);
      // 用户已在此方案安排同门课的其他班时，不覆盖模拟选择。
      if (!c || keys.has(c.courseKey)) continue;
      additions.push({ teachingClassId: id, locked: true, volunteerRank: '' });
      keys.add(c.courseKey);
    }
    return additions.length ? { ...plan, selections: [...plan.selections, ...additions] } : plan;
  });

  // 增量补全培养计划（例如同学期内先拉纯教务全校课表导致 trainingPlan 为空，随后再同步选课系统时自动补齐主修与体育）
  const existingTrainingKeys = new Set(ws.trainingPlan.map((entry) => entry.courseKey));
  const newTrainingEntries = deriveTrainingPlanFromCatalog(courses).filter(
    (entry) => !existingTrainingKeys.has(entry.courseKey),
  );
  const trainingPlan =
    newTrainingEntries.length > 0
      ? [...ws.trainingPlan, ...newTrainingEntries]
      : ws.trainingPlan;

  const crossSelectCourses = retained.length ? [...dedupedCross, ...retained] : dedupedCross;

  return {
    ...ws,
    catalog: {
      ...catalog,
      ...(catalog.termCode || previous.termCode
        ? { termCode: catalog.termCode || previous.termCode }
        : {}),
      courses,
      selectedIds,
      studentCode: catalog.studentCode || previous.studentCode,
      ...(!catalog.programPlan && previous.programPlan
        ? { programPlan: previous.programPlan }
        : {}),
    },
    crossSelectCourses,
    plans,
    trainingPlan,
  };
}

/**
 * 检测本地是否存在仅保存于 IndexedDB 的大容量目录（用于首屏等待异步水合，避免误用演示数据覆盖）。
 */
export function hasIndexedDbCatalogHint(): boolean {
  try {
    if (localStorage.getItem(STORAGE_KEY_PENDING)) return true;
    const rawUser = localStorage.getItem(STORAGE_KEY_USER);
    if (!rawUser) return false;
    const parsed = JSON.parse(rawUser) as Partial<StoredUserHotPayload>;
    if (parsed.catalogStoredInIdb || parsed.crossStoredInIdb) return true;
    // 若仅有 user_v2 而 localStorage 无 catalog_v2，同样说明大目录存于 IndexedDB
    return !localStorage.getItem(STORAGE_KEY_CATALOG);
  } catch {
    return false;
  }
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

/**
 * 异步优先从 IndexedDB 恢复完整工作区（支持 10,000+ 门双源课程无配额压力），
 * 并自动融合 pagehide 期间同步落盘到 localStorage 的最新热数据 user_v2，兼容无缝迁移旧版 localStorage 数据。
 */
export async function loadWorkspaceAsync(refs?: WorkspaceSaveRefs): Promise<PersistedWorkspace> {
  const pending = readPendingWorkspace();
  let lsUser: Partial<StoredUserHotPayload> | null = null;
  try {
    const rawUser = localStorage.getItem(STORAGE_KEY_USER);
    if (rawUser) {
      lsUser = JSON.parse(rawUser) as Partial<StoredUserHotPayload>;
    }
  } catch {
    lsUser = null;
  }

  try {
    const db = await openWorkspaceDb();
    if (db) {
      const data = await idbReadMany(db, [IDB_KEY_USER, IDB_KEY_CATALOG, IDB_KEY_CROSS]);
      const idbUser = data[IDB_KEY_USER] as Partial<StoredUserHotPayload> | undefined;
      const idbCatalog = data[IDB_KEY_CATALOG] as CatalogSnapshot | undefined;
      const idbCross = Array.isArray(data[IDB_KEY_CROSS]) ? data[IDB_KEY_CROSS] : [];

      if (idbCatalog && idbUser) {
        if (pending && pending.savedAt > (idbUser.savedAt ?? 0)) {
          if ('workspace' in pending) {
            const recovered = sanitizeWorkspaceData(pending.workspace);
            lastSavedAt = Math.max(lastSavedAt, pending.savedAt);
            await saveWorkspaceAsync(recovered, refs);
            return recovered;
          }
          if (
            'baseColdRevision' in pending &&
            idbUser.coldRevision &&
            pending.baseColdRevision === idbUser.coldRevision
          ) {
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
        // 若浏览器关闭瞬间 pagehide 往 localStorage 写入了更新且同目录版本的 user_v2，优先采纳较新热状态
        const useLsHot =
          Boolean(lsUser) &&
          typeof lsUser?.savedAt === 'number' &&
          lsUser.savedAt > (idbUser.savedAt ?? 0) &&
          (idbUser.coldRevision
            ? lsUser.coldRevision === idbUser.coldRevision
            : !lsUser.coldRevision && Boolean(idbUser.catalogKey) && lsUser.catalogKey === idbUser.catalogKey);

        const activeHot = useLsHot ? lsUser! : idbUser;
        lastSavedAt = Math.max(lastSavedAt, activeHot.savedAt ?? 0);
        const fastRestored =
          idbUser.schemaSanitizedVersion === TRUSTED_IDB_SCHEMA_VERSION
            ? tryHydrateTrustedIdbWorkspace(
                activeHot,
                idbCatalog,
                idbCross as CourseClass[],
              )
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
    }
  } catch {
    // IndexedDB 不可用或损坏时安全回退到 localStorage
  }

  // IndexedDB 尚无记录：从 localStorage（v2 或 v1）加载，并后台静默迁移进 IndexedDB
  const usePending = Boolean(
    pending && 'workspace' in pending && pending.savedAt > (lsUser?.savedAt ?? 0),
  );
  const fallback =
    usePending && pending && 'workspace' in pending
      ? sanitizeWorkspaceData(pending.workspace)
      : loadWorkspace();
  if (usePending && pending) lastSavedAt = Math.max(lastSavedAt, pending.savedAt);
  if (usePending || lsUser || localStorage.getItem(STORAGE_KEY_CATALOG)) {
    await saveWorkspaceAsync(fallback, refs).catch(() => undefined);
  }
  return fallback;
}

export interface WorkspaceSaveRefs {
  catalog?: CatalogSnapshot;
  crossSelectCourses?: CourseClass[];
  coldRevision?: string;
  localFallbackRefs?: WorkspaceSaveRefs;
  /** 记录已尝试但触发配额上限的冷数据引用，避免后续每次 250ms 点击重复 JSON.stringify 大对象 */
  failedCatalog?: CatalogSnapshot;
  failedCross?: CourseClass[];
}

export interface SaveWorkspaceResult {
  ok: boolean;
  quotaExceeded: boolean;
  storedInIndexedDb?: boolean;
}

/**
 * 仅在 pagehide 等同步卸载钩子中调用：毫秒级同步落盘 ~10KB 热数据（plans/selections/trainingPlan），
 * 防止用户选完课立即关闭标签页时异步 IndexedDB 写入尚未提交而丢改动。
 */
export function flushHotUserToLocalStorage(
  ws: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): void {
  if (!hasIndexedDbSupport()) {
    saveWorkspaceSplit(ws, prevRefs ? (prevRefs.localFallbackRefs ??= {}) : undefined);
    return;
  }
  try {
    const catalogNeedsIdb = ws.catalog.courses.length > LOCAL_STORAGE_CATALOG_COURSE_LIMIT;
    const crossNeedsIdb = ws.crossSelectCourses.length > LOCAL_STORAGE_CROSS_COURSE_LIMIT;
    const sameCatalog = prevRefs?.catalog === ws.catalog;
    const sameCold = sameCatalog && prevRefs?.crossSelectCourses === ws.crossSelectCourses;
    if (!sameCold || pendingColdWrites > 0) {
      // 小工作区可在退出时一次性写入临时完整快照，不冒充已提交的冷数据。
      // 大目录未变动但小体量跨选/方案变动时，写入轻量增量 pending 避免卸载丢改动。
      if (!catalogNeedsIdb && !crossNeedsIdb) {
        localStorage.setItem(STORAGE_KEY_PENDING, JSON.stringify({ savedAt: nextSavedAt(), workspace: ws }));
        return;
      }
      if (sameCatalog && !crossNeedsIdb && prevRefs?.coldRevision) {
        const savedAt = nextSavedAt();
        const hotPayload = buildUserHotPayload(ws, {
          savedAt,
          catalogStoredInIdb: catalogNeedsIdb,
          crossStoredInIdb: crossNeedsIdb,
          coldRevision: prevRefs.coldRevision,
        });
        localStorage.setItem(
          STORAGE_KEY_PENDING,
          JSON.stringify({
            savedAt,
            baseColdRevision: prevRefs.coldRevision,
            user: hotPayload,
            crossSelectCourses: ws.crossSelectCourses,
          }),
        );
        return;
      }
      if (!sameCold) return;
    }
    const hotPayload = buildUserHotPayload(ws, {
      savedAt: nextSavedAt(),
      catalogStoredInIdb: catalogNeedsIdb,
      crossStoredInIdb: crossNeedsIdb,
      coldRevision: prevRefs?.coldRevision,
    });
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(hotPayload));
    clearCommittedPending(hotPayload.savedAt!);
  } catch {
    // 卸载期尽力刷盘，不抛未捕获异常
  }
}

/**
 * 同步冷热分片持久化（保留给无 IndexedDB 环境降级与单元测试）：
 * - 分键独立捕获异常，防止 catalog 触发配额溢出时阻断 cross 或 user 写入；
 * - 遇到配额溢出记录 failedCatalog/failedCross 引用，绝不在后续每次点击反复序列化未变大目录。
 */
export function saveWorkspaceSplit(
  ws: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): SaveWorkspaceResult {
  let quotaExceeded = false;
  let ok = true;

  try {
    const userPayload = buildUserHotPayload(ws, {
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
    (prevRefs.catalog !== ws.catalog && prevRefs.failedCatalog !== ws.catalog)
  ) {
    try {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(ws.catalog));
      if (prevRefs) {
        prevRefs.catalog = ws.catalog;
        prevRefs.failedCatalog = undefined;
      }
    } catch (err) {
      ok = false;
      if (isQuotaError(err)) {
        quotaExceeded = true;
        if (prevRefs) prevRefs.failedCatalog = ws.catalog;
      }
    }
  }

  if (
    !prevRefs ||
    (prevRefs.crossSelectCourses !== ws.crossSelectCourses &&
      prevRefs.failedCross !== ws.crossSelectCourses)
  ) {
    try {
      localStorage.setItem(STORAGE_KEY_CROSS, JSON.stringify(ws.crossSelectCourses));
      if (prevRefs) {
        prevRefs.crossSelectCourses = ws.crossSelectCourses;
        prevRefs.failedCross = undefined;
      }
    } catch (err) {
      ok = false;
      if (isQuotaError(err)) {
        quotaExceeded = true;
        if (prevRefs) prevRefs.failedCross = ws.crossSelectCourses;
      }
    }
  }

  return { ok, quotaExceeded, storedInIndexedDb: false };
}

/**
 * 推荐的异步混合持久化架构：
 * - 大容量冷数据（catalog / crossSelectCourses）经单一原子事务写入 IndexedDB，彻底解除 5MB 限制且不卡主线程；
 * - 热数据 user_v2 同步镜像至 localStorage，pagehide 镜像同一冷数据版本，或临时保存小工作区完整快照；
 * - 若运行环境禁用 IndexedDB，自动优雅降级至 saveWorkspaceSplit。
 */
// 同一页面的写入按调用顺序执行；脏引用仅代表已经提交的事务。
let saveQueue: Promise<void> = Promise.resolve();
let pendingColdWrites = 0;

export function saveWorkspaceAsync(
  ws: PersistedWorkspace,
  prevRefs?: WorkspaceSaveRefs,
): Promise<SaveWorkspaceResult> {
  const savedAt = nextSavedAt();
  const coldChanged = prevRefs?.catalog !== ws.catalog || prevRefs.crossSelectCourses !== ws.crossSelectCourses;
  if (coldChanged) pendingColdWrites++;
  const next = saveQueue.then(() => persistWorkspace(ws, prevRefs, savedAt)).finally(() => {
    if (coldChanged) pendingColdWrites--;
  });
  saveQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function persistWorkspace(
  ws: PersistedWorkspace,
  prevRefs: WorkspaceSaveRefs | undefined,
  savedAt: number,
): Promise<SaveWorkspaceResult> {
  const db = await openWorkspaceDb();
  if (!db) {
    const result = saveWorkspaceSplit(ws, prevRefs ? (prevRefs.localFallbackRefs ??= {}) : undefined);
    if (result.ok) clearCommittedPending(savedAt);
    return result;
  }

  const catalogDirty = !prevRefs?.coldRevision || prevRefs.catalog !== ws.catalog;
  const crossDirty = !prevRefs?.coldRevision || prevRefs.crossSelectCourses !== ws.crossSelectCourses;
  const catalogNeedsIdb = ws.catalog.courses.length > LOCAL_STORAGE_CATALOG_COURSE_LIMIT;
  const crossNeedsIdb = ws.crossSelectCourses.length > LOCAL_STORAGE_CROSS_COURSE_LIMIT;
  const coldRevision = catalogDirty || crossDirty ? createColdRevision(savedAt) : prevRefs!.coldRevision;

  const hotPayload = buildUserHotPayload(ws, {
    savedAt,
    catalogStoredInIdb: catalogNeedsIdb,
    crossStoredInIdb: crossNeedsIdb,
    coldRevision,
    schemaSanitizedVersion: TRUSTED_IDB_SCHEMA_VERSION,
  });

  const entries: Array<[string, unknown]> = [[IDB_KEY_USER, hotPayload]];
  if (catalogDirty) entries.push([IDB_KEY_CATALOG, ws.catalog]);
  if (crossDirty) entries.push([IDB_KEY_CROSS, ws.crossSelectCourses]);

  try {
    await idbWriteEntries(db, entries);
  } catch (err) {
    if (isQuotaError(err)) {
      if (prevRefs) {
        if (catalogDirty) prevRefs.failedCatalog = ws.catalog;
        if (crossDirty) prevRefs.failedCross = ws.crossSelectCourses;
      }
      return { ok: false, quotaExceeded: true, storedInIndexedDb: false };
    }
    // 浏览器后台回收连接等非配额异常：重置句柄缓存并重连重试一次
    cachedDbPromise = null;
    try {
      const reopened = await openWorkspaceDb();
      if (!reopened) {
        return { ok: false, quotaExceeded: false, storedInIndexedDb: false };
      }
      await idbWriteEntries(reopened, entries);
    } catch (retryErr) {
      if (isQuotaError(retryErr)) {
        if (prevRefs) {
          if (catalogDirty) prevRefs.failedCatalog = ws.catalog;
          if (crossDirty) prevRefs.failedCross = ws.crossSelectCourses;
        }
        return { ok: false, quotaExceeded: true, storedInIndexedDb: false };
      }
      // 已有 IndexedDB 记录时不另写一份互相冲突的成功存档。
      return { ok: false, quotaExceeded: false, storedInIndexedDb: false };
    }
  }

  if (prevRefs) {
    prevRefs.coldRevision = coldRevision;
    if (catalogDirty) {
      prevRefs.catalog = ws.catalog;
      prevRefs.failedCatalog = undefined;
    }
    if (crossDirty) {
      prevRefs.crossSelectCourses = ws.crossSelectCourses;
      prevRefs.failedCross = undefined;
    }
  }

  // 同步更新轻量 localStorage 热镜像，并清理超阈值时遗留的旧大键以释放配额
  try {
    if (catalogNeedsIdb) {
      localStorage.removeItem(STORAGE_KEY_CATALOG);
    } else if (catalogDirty) {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(ws.catalog));
    }

    if (crossNeedsIdb) {
      localStorage.removeItem(STORAGE_KEY_CROSS);
    } else if (crossDirty) {
      localStorage.setItem(STORAGE_KEY_CROSS, JSON.stringify(ws.crossSelectCourses));
    }

    const mirror = JSON.parse(localStorage.getItem(STORAGE_KEY_USER) ?? 'null') as Partial<StoredUserHotPayload> | null;
    if (!mirror?.savedAt || mirror.savedAt <= savedAt || mirror.coldRevision !== coldRevision) {
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(hotPayload));
    }
    clearCommittedPending(savedAt);
  } catch {
    // IndexedDB 已完整提交，localStorage 镜像失败不影响数据持久性
  }

  return { ok: true, quotaExceeded: false, storedInIndexedDb: true };
}

export function saveWorkspace(ws: PersistedWorkspace): SaveWorkspaceResult {
  return saveWorkspaceSplit(ws);
}
