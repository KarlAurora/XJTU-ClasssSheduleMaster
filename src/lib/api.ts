import type {
  BatchInfo,
  CampusInfo,
  CatalogSnapshot,
  CoursePoolType,
  DepartmentOption,
  ElectiveCategoryOption,
  MajorProgramPlan,
  SchoolCourseSearchParams,
  SchoolCourseSearchResult,
  TermOption,
} from '@shared/types';

export interface LoginResponse {
  success?: boolean;
  studentCode?: string;
  campus?: string;
  target?: 'xkfw' | 'jwxt';
  jwxtLoggedIn?: boolean;
  jwxtNeedsSafetyVerify?: boolean;
  captcha_required?: boolean;
  mfa_required?: boolean;
  state?: string;
  isSafetyVerify?: boolean;
  account_choice_required?: boolean;
  choices?: Array<{ name: string; label: string }>;
  error?: string;
}

export interface SessionStatusResponse {
  alive: boolean;
  jwxtAlive: boolean;
  loggedIn: boolean;
  jwxtLoggedIn: boolean;
  jwxtNeedsSafetyVerify: boolean;
  studentCode: string;
  campus: string;
  batchCode: string;
  batchType: string;
  hasToken: boolean;
}

export interface UnifiedSyncResponse {
  snapshot: CatalogSnapshot;
  mergeStats?: {
    xkfwCount: number;
    jwxtAddedCount: number;
    jwxtAddedInPlanCount?: number;
    jwxtAddedCrossYearInPlanCount?: number;
    jwxtAddedPeCount?: number;
    jwxtAddedCrossCount: number;
    jwxtAddedGeneralCount: number;
    enrichedCount: number;
  };
  jwxtIncluded?: boolean;
  jwxtNeedsSafetyVerify?: boolean;
  jwxtTermCode?: string;
  jwxtWarning?: string;
  programPlanIncluded?: boolean;
  programPlanName?: string;
  programPlanWarning?: string;
  syncWarnings?: string[];
}

interface TrainingPlanOptionItem {
  planCode: string;
  planName: string;
  routeCode?: string;
  routeName?: string;
  grade?: string;
  majorName?: string;
  departmentName?: string;
  requiredCredits?: number;
}

interface JwxtTrainingPlanResponse {
  plan: MajorProgramPlan | null;
  availablePlans: TrainingPlanOptionItem[];
}

interface JwxtMetadataResponse {
  currentTerm: string;
  terms: TermOption[];
  departments: DepartmentOption[];
  campuses: CampusInfo[];
  electiveCategories: ElectiveCategoryOption[];
}

const CLIENT_HEADERS: Record<string, string> = {
  'X-XJTU-Planner': '1',
};

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...CLIENT_HEADERS,
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(payload?.error || `请求失败 (HTTP ${resp.status})`);
  }
  return payload;
}

/**
 * 本地只读代理服务前端 HTTP API 客户端（统一携带防 CSRF 自定义请求头）。
 */
export const plannerApi = {
  login: (
    account: string,
    password: string,
    captcha = '',
    target: 'xkfw' | 'jwxt' = 'xkfw',
  ) =>
    requestJson<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account, password, captcha, target }),
    }),

  /**
   * 拉取图形验证码并转换为本地 Blob URL（调用方负责 URL.revokeObjectURL）。
   */
  fetchCaptchaBlobUrl: async (): Promise<string> => {
    const resp = await fetch(`/api/auth/captcha?t=${Date.now()}`, {
      method: 'GET',
      headers: CLIENT_HEADERS,
      cache: 'no-store',
    });
    if (!resp.ok) {
      const payload = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(payload.error || `获取验证码失败 (HTTP ${resp.status})`);
    }
    return URL.createObjectURL(await resp.blob());
  },

  initMfa: (method: 'securephone' | 'secureemail') =>
    requestJson<{ target: string; type: string }>('/api/auth/mfa/init', {
      method: 'POST',
      body: JSON.stringify({ method }),
    }),

  sendMfaCode: () =>
    requestJson<{ status: string }>('/api/auth/mfa/send', {
      method: 'POST',
    }),

  verifyMfaCode: (code: string) =>
    requestJson<LoginResponse>('/api/auth/mfa/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  chooseAccount: (accountType: 'undergraduate' | 'postgraduate', choiceLabel?: string) =>
    requestJson<LoginResponse>('/api/auth/account/choose', {
      method: 'POST',
      body: JSON.stringify({ accountType, ...(choiceLabel ? { choiceLabel } : {}) }),
    }),

  getSessionStatus: () => requestJson<SessionStatusResponse>('/api/auth/session'),

  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getBatches: () => requestJson<{ batches: BatchInfo[] }>('/api/xkfw/batches'),

  enterRound: (batchCode: string) =>
    requestJson<{
      success: boolean;
      campus: string;
      campuses: CampusInfo[];
      batchName: string;
      batchType: string;
    }>('/api/xkfw/batches/enter', {
      method: 'POST',
      body: JSON.stringify({ batchCode }),
    }),

  syncCatalog: (
    campuses: string[],
    pools: Array<Exclude<CoursePoolType, 'MANUAL'>>,
    options?: {
      includeJwxt?: boolean;
      jwxtTermCode?: string;
      jwxtDepartments?: string[];
    },
  ) =>
    requestJson<UnifiedSyncResponse>('/api/xkfw/sync', {
      method: 'POST',
      body: JSON.stringify({
        campuses,
        pools,
        includeJwxt: options?.includeJwxt ?? true,
        jwxtTermCode: options?.jwxtTermCode,
        jwxtDepartments: options?.jwxtDepartments,
      }),
    }),

  checkCapacity: (teachingClassId: string) =>
    requestJson<{ teachingClassId: string; selectedCount: number; capacity: number }>(
      `/api/xkfw/capacity/${encodeURIComponent(teachingClassId)}`,
    ),

  ensureJwxtSso: () =>
    requestJson<{ ready: boolean; needsSafetyVerify: boolean; studentCode: string }>(
      '/api/jwxt/sso',
      { method: 'POST' },
    ),

  fetchJwxtMetadata: () => requestJson<JwxtMetadataResponse>('/api/jwxt/meta'),

  fetchJwxtTrainingPlan: (options?: { planCode?: string; refresh?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.planCode) params.set('planCode', options.planCode);
    if (options?.refresh) params.set('refresh', '1');
    const qs = params.toString();
    return requestJson<JwxtTrainingPlanResponse>(
      `/api/jwxt/training-plan${qs ? `?${qs}` : ''}`,
    );
  },

  syncJwxtStandalone: (options: {
    termCode?: string;
    campuses?: string[];
    departments?: string[];
  }) =>
    requestJson<{ snapshot: CatalogSnapshot }>('/api/jwxt/sync', {
      method: 'POST',
      body: JSON.stringify(options),
    }),

  searchJwxtCourses: (params: SchoolCourseSearchParams) =>
    requestJson<SchoolCourseSearchResult>('/api/jwxt/courses/search', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
};
