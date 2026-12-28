export type CoursePoolType = 'TJKC' | 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC' | 'MANUAL';

export type CourseNature =
  | 'major_required'
  | 'major_elective'
  | 'general_core'
  | 'general_elective'
  | 'public_required'
  | 'cross_elective'
  | 'unknown';

export type CourseNatureSource = 'xkfw' | 'jwxt' | 'inferred' | 'manual';

export type CourseDataSource = 'xkfw' | 'jwxt' | 'manual' | 'demo';

export type PlanScopeType = 'current_term' | 'advance' | 'retake' | 'cross_term' | 'in_plan';

export interface ProgramPlanCourse {
  courseNumber: string;
  courseName: string;
  credit?: number;
  groupId?: string;
  groupName?: string;
  groupPath?: string;
  natureName?: string;
  categoryName?: string;
  courseNature?: CourseNature;
  plannedYear?: string;
  plannedTerm?: string;
  plannedTermCode?: string;
  plannedSemester?: number;
  plannedTermLabel?: string;
  departmentName?: string;
  required?: boolean;
}

export interface MajorProgramPlan {
  planCode: string;
  planName: string;
  grade?: string;
  majorName?: string;
  departmentName?: string;
  routeName?: string;
  requiredCredits?: number;
  fetchedAt: string;
  courses: ProgramPlanCourse[];
}

export interface ScheduleOverride {
  sessions: TeachingSession[];
  teachingPlace?: string;
  note?: string;
}

export type SeasonSchedule = 'winter' | 'summer';

export interface CourseNatureMeta {
  code: CourseNature;
  label: string;
  shortLabel: string;
  description: string;
  isRequired: boolean;
  color: string;
  bgLight: string;
  borderLight: string;
  textDark: string;
}

export const COURSE_NATURE_META: Record<CourseNature, CourseNatureMeta> = {
  major_required: {
    code: 'major_required',
    label: '专业必修',
    shortLabel: '专必',
    description: '专业核心课、学科大类基础必修及培养方案必选主干课',
    isRequired: true,
    color: '#1D4ED8',
    bgLight: '#EFF6FF',
    borderLight: '#93C5FD',
    textDark: '#1E3A8A',
  },
  major_elective: {
    code: 'major_elective',
    label: '专业选修',
    shortLabel: '专选',
    description: '专业模块选修、专业方向选修及方案内专业任选/限选课',
    isRequired: false,
    color: '#0D9488',
    bgLight: '#F0FDFA',
    borderLight: '#99F6E4',
    textDark: '#115E59',
  },
  general_core: {
    code: 'general_core',
    label: '通识核心',
    shortLabel: '通核',
    description: '基础通识类核心课（如人文/艺术/哲学/科学素养核心模块）',
    isRequired: false,
    color: '#7C3AED',
    bgLight: '#F5F3FF',
    borderLight: '#C4B5FD',
    textDark: '#5B21B6',
  },
  general_elective: {
    code: 'general_elective',
    label: '通识选修',
    shortLabel: '通选',
    description: '基础通识类选修课、通识拓展课及钱学森学院特色课',
    isRequired: false,
    color: '#C026D3',
    bgLight: '#FDF4FF',
    borderLight: '#F0ABFC',
    textDark: '#86198F',
  },
  public_required: {
    code: 'public_required',
    label: '公共必修',
    shortLabel: '公必',
    description: '公共基础必修课、思想政治理论课及公共体育必修课',
    isRequired: true,
    color: '#0284C7',
    bgLight: '#F0F9FF',
    borderLight: '#BAE6FD',
    textDark: '#075985',
  },
  cross_elective: {
    code: 'cross_elective',
    label: '跨专业选修',
    shortLabel: '跨选',
    description: '方案外跨专业选修课或来自教务全校课表的提前跨选规划课',
    isRequired: false,
    color: '#D97706',
    bgLight: '#FFFBEB',
    borderLight: '#FCD34D',
    textDark: '#92400E',
  },
  unknown: {
    code: 'unknown',
    label: '待细分性质',
    shortLabel: '待分',
    description: '教务/选课接口未提供明确必修/选修或核心/选修标识，可在详情中一键标注',
    isRequired: false,
    color: '#64748B',
    bgLight: '#F8FAFC',
    borderLight: '#CBD5E1',
    textDark: '#475569',
  },
};

export interface PoolMeta {
  code: CoursePoolType;
  label: string;
  shortLabel: string;
  description: string;
  isInPlan: boolean;
  isCrossSelect: boolean;
  color: string;
  bgLight: string;
  borderLight: string;
  textDark: string;
}

export const COURSE_POOL_META: Record<CoursePoolType, PoolMeta> = {
  TJKC: {
    code: 'TJKC',
    label: '主修推荐',
    shortLabel: '主修',
    description: '本学期培养方案推荐课程（必修 / 专业主干）',
    isInPlan: true,
    isCrossSelect: false,
    color: '#2563EB',
    bgLight: '#EFF6FF',
    borderLight: '#BFDBFE',
    textDark: '#1E40AF',
  },
  FANKC: {
    code: 'FANKC',
    label: '方案内跨选',
    shortLabel: '方案内跨选',
    description: '本专业培养方案内的其他教学班、跨年级课程或方案内模块选修',
    isInPlan: true,
    isCrossSelect: true,
    color: '#059669',
    bgLight: '#ECFDF5',
    borderLight: '#A7F3D0',
    textDark: '#065F46',
  },
  FAWKC: {
    code: 'FAWKC',
    label: '跨专业跨选',
    shortLabel: '跨专业跨选',
    description: '非本专业培养方案的跨专业 / 跨学院 / 方案外自由选修课程',
    isInPlan: false,
    isCrossSelect: true,
    color: '#D97706',
    bgLight: '#FFFBEB',
    borderLight: '#FDE68A',
    textDark: '#92400E',
  },
  XGXK: {
    code: 'XGXK',
    label: '基础通识',
    shortLabel: '通识',
    description: '全校通识核心课 / 通识拓展选修课',
    isInPlan: false,
    isCrossSelect: false,
    color: '#7C3AED',
    bgLight: '#F5F3FF',
    borderLight: '#DDD6FE',
    textDark: '#5B21B6',
  },
  TYKC: {
    code: 'TYKC',
    label: '体育专项',
    shortLabel: '体育',
    description: '体育分项教学班',
    isInPlan: true,
    isCrossSelect: false,
    color: '#0891B2',
    bgLight: '#ECFEFF',
    borderLight: '#A5F3FC',
    textDark: '#155E75',
  },
  MANUAL: {
    code: 'MANUAL',
    label: '自定义课程',
    shortLabel: '自定义',
    description: '手动添加的拟修或跨选规划课程',
    isInPlan: false,
    isCrossSelect: true,
    color: '#E11D48',
    bgLight: '#FFF1F2',
    borderLight: '#FECDD3',
    textDark: '#9F1239',
  },
};

export interface PeriodTime {
  period: number;
  start: string; // HH:mm
  end: string;   // HH:mm
  block: 'morning' | 'afternoon' | 'evening';
}

// 西安交通大学作息时间表：冬春季(10.1-4.30)下午14:00起，夏秋季(5.1-9.30)下午14:30起
export const XJTU_BELL_SCHEDULE: Record<SeasonSchedule, PeriodTime[]> = {
  winter: [
    { period: 1, start: '08:00', end: '08:50', block: 'morning' },
    { period: 2, start: '09:00', end: '09:50', block: 'morning' },
    { period: 3, start: '10:10', end: '11:00', block: 'morning' },
    { period: 4, start: '11:10', end: '12:00', block: 'morning' },
    { period: 5, start: '14:00', end: '14:50', block: 'afternoon' },
    { period: 6, start: '15:00', end: '15:50', block: 'afternoon' },
    { period: 7, start: '16:10', end: '17:00', block: 'afternoon' },
    { period: 8, start: '17:10', end: '18:00', block: 'afternoon' },
    { period: 9, start: '19:10', end: '20:00', block: 'evening' },
    { period: 10, start: '20:10', end: '21:00', block: 'evening' },
    { period: 11, start: '21:10', end: '22:00', block: 'evening' },
  ],
  summer: [
    { period: 1, start: '08:00', end: '08:50', block: 'morning' },
    { period: 2, start: '09:00', end: '09:50', block: 'morning' },
    { period: 3, start: '10:10', end: '11:00', block: 'morning' },
    { period: 4, start: '11:10', end: '12:00', block: 'morning' },
    { period: 5, start: '14:30', end: '15:20', block: 'afternoon' },
    { period: 6, start: '15:30', end: '16:20', block: 'afternoon' },
    { period: 7, start: '16:40', end: '17:30', block: 'afternoon' },
    { period: 8, start: '17:40', end: '18:30', block: 'afternoon' },
    { period: 9, start: '19:40', end: '20:30', block: 'evening' },
    { period: 10, start: '20:40', end: '21:30', block: 'evening' },
    { period: 11, start: '21:40', end: '22:30', block: 'evening' },
  ],
};

export interface TeachingSession {
  dayOfWeek: number;    // 1 (周一) - 7 (周日)
  startPeriod: number;  // 1 - 11
  endPeriod: number;    // 1 - 11
  weeks: number[];      // sorted unique 1-based week numbers e.g. [1,2,...,16]
  weekText: string;     // human readable e.g. "1-16周" or "1-15周(单)"
  location: string;     // e.g. "中2-1200"
}

export interface CourseClass {
  teachingClassId: string;
  courseNumber: string;        // 课程号，如 "EELC322704"
  courseKey: string;           // 归一化的课程归组键，用于归并同一门课的多个教学班
  courseName: string;
  teacherName: string;
  credit: number;
  hours?: number;
  classType: CoursePoolType;   // TJKC / FANKC / FAWKC / XGXK / TYKC / MANUAL
  courseTypeName: string;      // 如 "专业核心必修" / "通识核心课" / "方案外跨选"
  courseTypeCode?: string;
  courseNature?: CourseNature; // 结构化细分性质：专业必修/专业选修/通识核心/通识选修/公共必修/跨专业选修
  courseNatureSource?: CourseNatureSource; // 性质来源：官方字段 / 启发式推断 / 手动标注
  rawNatureLabel?: string;     // 上游返回的原始性质/类别文本（便于核对）
  dataSource?: CourseDataSource; // 数据来源：xkfw选课系统 / jwxt全校课表 / manual / demo
  sectionNumber?: string;      // 课序号 (KXH)
  classGroup?: string;         // 上课班级 (SKBJ，跨选查看归属专业很有用)
  departmentName?: string;     // 开课学院
  campus: string;              // 校区代码，如 "1"
  campusName: string;          // 校区名，如 "兴庆校区"
  sportName?: string;          // 体育专项名
  teachingPlace: string;       // 归一化后的教室/地点摘要
  classTime: string;           // 人类可读上课时间
  rawSchedule?: string;        // 上游原始时间地点字符串（便于核对排课解析）
  sessions: TeachingSession[]; // 结构化节次与周次
  capacity?: number;           // 课容量
  selectedCount?: number;      // 已选人数
  firstVolunteerCount?: number;// 第一志愿人数
  isPreselected?: boolean;     // 来自 courseResult.do 的已预置/已选课程
  isPracticeCourse?: boolean;  // 实习/实践类等不走本科教务教室排课系统的课程
  hasManualSchedule?: boolean; // 是否已应用用户手动补录的上课时间
  planScope?: PlanScopeType;   // 相对当前学期的培养方案跨度（本学期/跨学年提前修/跨学年补修/跨学期/方案内）
  planTermLabel?: string;      // 培养方案建议修读时段（如 "大三下 · 2026-2027-2"）
  planGroupName?: string;      // 培养方案所属课程组/模块（如 "专业核心课" / "专业方向选修"）
  plannedSemester?: number;    // 培养方案建议修读学期序号（1..8）
  conflictDesc?: string;       // 选课系统自带冲突提示（若有）
  remark?: string;             // 备注/授课语言等
}

export interface CourseGroup {
  courseKey: string;
  courseNumber: string;
  courseName: string;
  credit: number;
  classType: CoursePoolType;
  courseTypeName: string;
  courseNature: CourseNature;
  departmentName: string;
  classes: CourseClass[];
}

export interface PlanSelection {
  teachingClassId: string;
  locked?: boolean;            // 锁定（如系统预置必修课，防止误删或自动排课变动）
  volunteerRank?: string;      // 预选志愿标注: "" | "1" | "2" | "3" | "4" | "5" | "backup"
  note?: string;
}

export interface SchedulePlan {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  selections: PlanSelection[];
}

export interface TrainingPlanEntry {
  courseKey: string;
  courseNumber: string;
  courseName: string;
  credit: number;
  category: CoursePoolType;
  courseNature?: CourseNature;
  required: boolean;           // true = 必修/计划必排, false = 选修/跨选意向
  completed?: boolean;         // 已往学期已修完（可选标记）
  note?: string;
}

export interface TimeConflict {
  classAId: string;
  classBId: string;
  classAName: string;
  classBName: string;
  dayOfWeek: number;
  overlapPeriods: number[];
  overlapWeeks: number[];
}

export interface CrossCampusWarning {
  classAId: string;
  classBId: string;
  classAName: string;
  classBName: string;
  campusA: string;
  campusB: string;
  dayOfWeek: number;
  periodGap: number; // 0 = 紧邻节次(如2->3或4->5)
  overlapWeeks: number[];
  severity: 'high' | 'medium';
}

export interface CreditSummary {
  total: number;
  inPlan: number;     // TJKC + FANKC + TYKC
  crossSelect: number;// FAWKC + MANUAL
  general: number;    // XGXK
  byPool: Record<CoursePoolType, number>;
  byNature: Record<CourseNature, number>;
  courseCount: number;
}

export interface PlanAnalysis {
  conflicts: TimeConflict[];
  duplicateCourses: Array<{ courseKey: string; courseName: string; classIds: string[] }>;
  crossCampusWarnings: CrossCampusWarning[];
  creditSummary: CreditSummary;
  conflictingClassIds: Set<string>;
}

export interface CampusInfo {
  code: string;
  name: string;
}

export interface TermOption {
  code: string; // e.g. "2025-2026-2"
  name: string; // e.g. "2025-2026学年 第二学期"
}

export interface DepartmentOption {
  code: string;
  name: string;
}

export interface ElectiveCategoryOption {
  code: string;
  name: string;
}

export interface SchoolCourseSearchParams {
  termCode: string;
  courseName?: string;
  courseCode?: string;
  teacher?: string;
  departmentCode?: string;
  className?: string;
  campusCode?: string;
  isPublicElective?: boolean | null;
  electiveCategoryCode?: string;
  weekday?: number;
  startSection?: number;
  endSection?: number;
  page?: number;
  pageSize?: number;
}

export interface SchoolCourseSearchResult {
  totalSize: number;
  pageNumber: number;
  pageSize: number;
  termCode: string;
  courses: CourseClass[];
}

export interface BatchInfo {
  code: string;
  name: string;
  canSelect: string; // "1" 可选, "0" 暂未开放（但模拟工具允许尝试预览拉取）
  typeCode?: string; // "02" 正选, 其他预选
}

export interface CatalogSnapshot {
  version: number;
  exportedAt: string;
  source: 'xkfw' | 'demo' | 'snapshot';
  termLabel: string;
  termCode?: string; // 选课对应的目标学年学期代码（如 "2025-2026-2"）
  batchCode?: string;
  batchName?: string;
  studentCode?: string;
  defaultCampus?: string;
  campuses: CampusInfo[];
  courses: CourseClass[];
  selectedIds: string[]; // 从系统同步的已选/预置教学班 ID
  programPlan?: MajorProgramPlan; // 从教务系统拉取的个人完整专业培养方案（用于跨学年方案内跨选）
}

export interface SchedulerPreferences {
  avoidEarlyMorning: boolean;   // 尽量避开早八 (1-2节)
  avoidEvening: boolean;        // 尽量避开晚课 (9-11节)
  minimizeCrossCampus: boolean; // 尽量避免跨校区连堂
  preferCompactDays: boolean;   // 尽量集中排课（减少每周上课天数）
  avoidFullClasses: boolean;    // 尽量避开已满教学班
  preferredCampus?: string;     // 优先校区代码
  maxResults: number;           // 返回前 K 个最优方案
}

export interface SchedulerSolution {
  id: string;
  classes: CourseClass[];
  score: number;
  metrics: {
    earlyMorningCount: number;
    eveningCount: number;
    crossCampusCount: number;
    activeDays: number;
    fullClassCount: number;
  };
}

export interface SchedulerResult {
  solutions: SchedulerSolution[];
  totalExplored: number;
  truncated: boolean;
  unsolvableReason?: string;
  conflictPairs?: Array<{ courseA: string; courseB: string }>;
}
