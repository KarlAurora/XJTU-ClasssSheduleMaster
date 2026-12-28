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

export interface TrainingPlanOptionItem {
  planCode: string;
  planName: string;
  routeCode?: string;
  routeName?: string;
  grade?: string;
  majorName?: string;
  departmentName?: string;
  requiredCredits?: number;
}

export interface JwxtTrainingPlanResponse {
  plan: MajorProgramPlan | null;
  availablePlans: TrainingPlanOptionItem[];
}

export interface JwxtMetadataResponse {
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
  const data = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok && data?.error) {
    throw new Error(data.error);
  }
  if (!resp.ok) {
    throw new Error(`请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

export const xkfwApi = {
  health: () =>
    requestJson<{ ok: boolean; session: { loggedIn: boolean; jwxtLoggedIn: boolean } }>(
      '/api/health',
    ),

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
   * 携带自定义客户端请求头拉取图形验证码并转换为本地 Blob URL（调用方需负责 URL.revokeObjectURL）
   */
  fetchCaptchaBlobUrl: async (): Promise<string> => {
    const resp = await fetch(`/api/auth/captcha?t=${Date.now()}`, {
      method: 'GET',
      headers: CLIENT_HEADERS,
      cache: 'no-store',
    });
    if (!resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || `获取验证码失败 (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    return URL.createObjectURL(blob);
  },

  mfaInit: (method: 'securephone' | 'secureemail') =>
    requestJson<{ target: string; type: string }>('/api/auth/mfa/init', {
      method: 'POST',
      body: JSON.stringify({ method }),
    }),

  mfaSend: () =>
    requestJson<{ status: string }>('/api/auth/mfa/send', {
      method: 'POST',
    }),

  mfaVerify: (code: string) =>
    requestJson<LoginResponse>('/api/auth/mfa/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  chooseAccount: (accountType: 'undergraduate' | 'postgraduate', choiceLabel?: string) =>
    requestJson<LoginResponse>('/api/auth/account/choose', {
      method: 'POST',
      body: JSON.stringify({ accountType, ...(choiceLabel ? { choiceLabel } : {}) }),
    }),

  session: () => requestJson<SessionStatusResponse>('/api/auth/session'),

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

  jwxtStatus: () =>
    requestJson<{ ready: boolean; needsSafetyVerify: boolean; studentCode: string }>(
      '/api/jwxt/status',
    ),

  jwxtEnsureSso: () =>
    requestJson<{ ready: boolean; needsSafetyVerify: boolean; studentCode: string }>(
      '/api/jwxt/sso',
      { method: 'POST' },
    ),

  jwxtMeta: () => requestJson<JwxtMetadataResponse>('/api/jwxt/meta'),

  jwxtTrainingPlan: (options?: { planCode?: string; refresh?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.planCode) params.set('planCode', options.planCode);
    if (options?.refresh) params.set('refresh', '1');
    const qs = params.toString();
    return requestJson<JwxtTrainingPlanResponse>(
      `/api/jwxt/training-plan${qs ? `?${qs}` : ''}`,
    );
  },

  jwxtSyncStandalone: (options: {
    termCode?: string;
    campuses?: string[];
    departments?: string[];
  }) =>
    requestJson<{ snapshot: CatalogSnapshot }>('/api/jwxt/sync', {
      method: 'POST',
      body: JSON.stringify(options),
    }),

  jwxtSearchCourses: (params: SchoolCourseSearchParams) =>
    requestJson<SchoolCourseSearchResult>('/api/jwxt/courses/search', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
};
