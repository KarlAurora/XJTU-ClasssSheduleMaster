import type {
  CampusInfo,
  CourseDataSource,
  CourseNature,
  CourseNatureSource,
  CoursePoolType,
  ElectiveCategoryOption,
  PlanScopeType,
} from './types.js';

/** 默认本地只读代理监听端口与前端开发服务器端口 */
export const DEFAULT_SERVER_PORT = 18721;
export const DEFAULT_DEV_FRONTEND_PORT = 18720;
export const MIN_SAFE_PORT = 1024;
export const MAX_SAFE_PORT = 65535;
export const MAX_PORTABLE_CLI_PORT = 65500;

/** 课表网格、节次与周次常量 */
export const WORKDAYS_COUNT = 5;
export const DAYS_PER_WEEK = 7;
export const PERIODS_PER_DAY = 11;
export const TOTAL_WEEK_SLOTS = DAYS_PER_WEEK * PERIODS_PER_DAY;

export const DEFAULT_START_WEEK = 1;
export const DEFAULT_END_WEEK = 16;
export const MAX_TIMETABLE_VIEW_WEEK = 20;
export const MAX_SUPPORTED_WEEK = 30;

export const EARLY_MORNING_MAX_PERIOD = 2;
export const AFTERNOON_START_PERIOD = 5;
export const AFTERNOON_MID_END_PERIOD = 6;
export const AFTERNOON_END_PERIOD = 8;
export const EVENING_MIN_PERIOD = 9;

/** 默认学期第一周周一与学分规划目标 */
export const DEFAULT_TERM_START_MONDAY = '2026-03-02';
export const DEFAULT_CREDIT_GOAL = {
  minCredits: 16,
  targetCredits: 22,
  maxCredits: 28,
} as const;

/** 西安交通大学教务系统标准校区列表 */
export const XJTU_CAMPUSES: readonly CampusInfo[] = [
  { code: '1', name: '兴庆校区' },
  { code: '2', name: '雁塔校区' },
  { code: '3', name: '曲江校区' },
  { code: '4', name: '苏州校区' },
  { code: '5', name: '创新港校区' },
];

/** 西安交通大学教务系统校公选课类别选项 */
export const XJTU_ELECTIVE_CATEGORIES: readonly ElectiveCategoryOption[] = [
  { code: '07', name: '基础通识类核心课' },
  { code: '06', name: '基础通识类选修课' },
  { code: '08', name: '钱学森学院特色课' },
];

/** 预选志愿标注选项列表 */
export const VOLUNTEER_RANK_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '未标志愿' },
  { value: '1', label: '第一志愿' },
  { value: '2', label: '第二志愿' },
  { value: '3', label: '第三志愿' },
  { value: '4', label: '第四志愿' },
  { value: '5', label: '第五志愿' },
  { value: 'backup', label: '捡漏备选' },
];

/** 运行时白名单校验枚举集合 */
export const VALID_COURSE_POOLS: ReadonlySet<CoursePoolType> = new Set<CoursePoolType>([
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
  'MANUAL',
]);

export const VALID_XKFW_POOLS: ReadonlySet<Exclude<CoursePoolType, 'MANUAL'>> = new Set<
  Exclude<CoursePoolType, 'MANUAL'>
>(['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC']);

export const VALID_COURSE_NATURES: ReadonlySet<CourseNature> = new Set<CourseNature>([
  'major_required',
  'major_elective',
  'general_core',
  'general_elective',
  'public_required',
  'cross_elective',
  'unknown',
]);

export const VALID_DATA_SOURCES: ReadonlySet<CourseDataSource> = new Set<CourseDataSource>([
  'xkfw',
  'jwxt',
  'manual',
  'demo',
]);

export const VALID_NATURE_SOURCES: ReadonlySet<CourseNatureSource> = new Set<CourseNatureSource>([
  'xkfw',
  'jwxt',
  'inferred',
  'manual',
]);

export const VALID_PLAN_SCOPES: ReadonlySet<PlanScopeType> = new Set<PlanScopeType>([
  'current_term',
  'advance',
  'retake',
  'cross_term',
  'in_plan',
]);
