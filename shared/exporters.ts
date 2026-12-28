import type {
  CampusInfo,
  CatalogSnapshot,
  CourseClass,
  CourseDataSource,
  CourseNature,
  CourseNatureSource,
  CoursePoolType,
  MajorProgramPlan,
  PlanScopeType,
  PlanSelection,
  ProgramPlanCourse,
  SeasonSchedule,
  TeachingSession,
} from './types.js';
import { XJTU_BELL_SCHEDULE } from './types.js';
import {
  DAYS_PER_WEEK,
  DEFAULT_TERM_START_MONDAY,
  MAX_SUPPORTED_WEEK,
  MAX_TIMETABLE_VIEW_WEEK,
  PERIODS_PER_DAY,
  VALID_COURSE_NATURES,
  VALID_COURSE_POOLS,
  VALID_DATA_SOURCES,
  VALID_NATURE_SOURCES,
  VALID_PLAN_SCOPES,
} from './constants.js';
import { buildNormalizedCourseKey, classifyCourseNature } from './courseClassification.js';
import { hasTimeConflict } from './conflictEngine.js';
import {
  extractCourseSchedule,
  formatLocationsSummary,
  formatSessionsSummary,
  formatWeeks,
} from './scheduleParser.js';
import { asBoundedInt, asBoundedNumber, asSafeText } from './valueParsers.js';

const MAX_SNAPSHOT_COURSES = 20_000;
const MAX_SESSIONS_PER_COURSE = 24;
const MAX_PROGRAM_PLAN_COURSES = 1000;
/** 单次导入快照最多触发二次时间重解析条数，防止构造畸形大快照阻塞主线程 */
const MAX_SNAPSHOT_REPARSES = 500;
const MAX_CAMPUSES = 30;
const MAX_SELECTED_IDS = 200;

const ICS_MAX_LINE_OCTETS = 75;
const MAX_ICS_IDENTIFIER_LENGTH = 120;
const MAX_FILENAME_LENGTH = 80;
const DEFAULT_FALLBACK_START_TIME = '08:00';
const DEFAULT_FALLBACK_END_TIME = '09:50';

const WAKEUP_TIME_TABLE_ID = 1;
const WAKEUP_TABLE_ID = 1;
const WAKEUP_TOTAL_TIME_NODES = 30;
const WAKEUP_COURSE_LEN_MINUTES = 50;
const WAKEUP_BREAK_LEN_MINUTES = 10;
const WAKEUP_CSV_HEADER = '课程名称,星期,开始节数,结束节数,老师,地点,周数';
const WAKEUP_COURSE_COLORS = [
  '#ff2563eb',
  '#ff0d9488',
  '#ffd97706',
  '#ff7c3aed',
  '#ffdb2777',
  '#ff0284c7',
  '#ffdc2626',
  '#ff4f46e5',
  '#ff059669',
  '#ffea580c',
  '#ff9333ea',
  '#ffe11d48',
  '#ff0891b2',
  '#ff65a30d',
  '#ff475569',
  '#ffc026d3',
] as const;

export interface WakeUpWeekSpan {
  startWeek: number;
  endWeek: number;
  /** WakeUp 周次类型：0 = 每周，1 = 单周，2 = 双周 */
  type: 0 | 1 | 2;
}

export interface WakeUpScheduleOptions {
  showWeekend?: boolean;
}

const MAX_CREDIT_VALUE = 30;
const MAX_HOURS_VALUE = 500;
const MAX_CAPACITY_VALUE = 10_000;
const MAX_FIRST_VOLUNTEER_VALUE = 50_000;
const MAX_PLAN_SEMESTER = 12;
const MAX_REQUIRED_CREDITS = 500;

const POSSIBLE_SCHEDULE_DAY_REGEX = /(?:星期|礼拜|周\s*[一二三四五六日天七1-7])/;
const TERM_CODE_REGEX = /^\d{4}-\d{4}-[1234]$/;

const utf8Encoder = new TextEncoder();

interface CourseGeniusConfig {
  course: string[][];
  delcourses: string[][];
}

interface SanitizeCourseOptions {
  allowReparse?: boolean;
  onReparseAttempt?: () => void;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function escapeICS(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * RFC 5545 Section 3.1 行折叠：单行不超过 75 UTF-8 字节，按完整 Unicode 码点安全切分。
 */
function foldICSLine(line: string, maxOctets = ICS_MAX_LINE_OCTETS): string {
  if (utf8Encoder.encode(line).length <= maxOctets) return line;
  const lines: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (currentBytes + chBytes > maxOctets && current.length > 0) {
      lines.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) lines.push(current);
  return lines.join('\r\n');
}

function sanitizeICSIdentifier(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, MAX_ICS_IDENTIFIER_LENGTH) || 'course';
}

/**
 * 清理下载文件名中的非法路径/控制字符并限制长度。
 */
export function sanitizeFilename(name: string, fallback = 'schedule'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, MAX_FILENAME_LENGTH);
  return cleaned || fallback;
}

function formatICSDateTime(date: Date, hhmm: string): string {
  const [hour, minute] = hhmm.split(':').map((part) => parseInt(part, 10));
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}T${pad2(hour)}${pad2(minute)}00`;
}

function normalizeIsoDate(raw: string, fallback = DEFAULT_TERM_START_MONDAY): string {
  const match = String(raw || '')
    .trim()
    .match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return fallback;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const probe = new Date(year, month - 1, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return fallback;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function sanitizeSingleLineText(text: string): string {
  return text
    .replace(/[\r\n\t\x00-\x1F]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatCourseLocation(campusName: string, location: string): string {
  const cleanCampus = sanitizeSingleLineText(campusName || '');
  const cleanLocation = sanitizeSingleLineText(location || '');
  if (!cleanLocation) return cleanCampus;
  if (!cleanCampus || cleanLocation.includes(cleanCampus)) return cleanLocation;
  return `${cleanCampus} ${cleanLocation}`;
}

function sanitizeWakeUpCsvCell(
  text: string,
  fallback: string,
  commaReplacement = '，',
): string {
  const cleaned = sanitizeSingleLineText(text)
    .replace(/\s*,\s*/g, commaReplacement)
    .replace(/"/g, '”')
    .replace(/^[=+@]+/, '')
    .trim();
  return cleaned || fallback;
}

/**
 * 将任意升序周次数组压缩为 WakeUp 兼容的连续/单双周区间段（与原周次集合严格等价）。
 */
export function splitWeeksIntoWakeUpSpans(weeks: readonly number[]): WakeUpWeekSpan[] {
  const sorted = Array.from(
    new Set(
      weeks
        .map((week) => Number(week))
        .filter((week) => Number.isInteger(week) && week >= 1 && week <= MAX_SUPPORTED_WEEK),
    ),
  ).sort((a, b) => a - b);

  const spans: WakeUpWeekSpan[] = [];
  let i = 0;
  while (i < sorted.length) {
    let run1 = 1;
    while (i + run1 < sorted.length && sorted[i + run1] === sorted[i + run1 - 1] + 1) {
      run1++;
    }
    if (run1 >= 2) {
      spans.push({
        startWeek: sorted[i],
        endWeek: sorted[i + run1 - 1],
        type: 0,
      });
      i += run1;
      continue;
    }

    let run2 = 1;
    while (i + run2 < sorted.length && sorted[i + run2] === sorted[i + run2 - 1] + 2) {
      run2++;
    }
    // 仅两周步长为 2 且末周紧邻连续段（如 [1,3,4,5]）时，先拆出首周让后续合并为 3-5
    if (
      run2 >= 2 &&
      !(run2 === 2 && i + 2 < sorted.length && sorted[i + 2] === sorted[i + 1] + 1)
    ) {
      spans.push({
        startWeek: sorted[i],
        endWeek: sorted[i + run2 - 1],
        type: sorted[i] % 2 === 1 ? 1 : 2,
      });
      i += run2;
      continue;
    }

    spans.push({
      startWeek: sorted[i],
      endWeek: sorted[i],
      type: 0,
    });
    i += 1;
  }

  return spans;
}

/**
 * 将周次数组格式化为 WakeUp 官方 CSV 模板语法（中文顿号分隔、单双周后缀、单周纯数字）。
 */
export function formatWakeUpCsvWeeks(weeks: readonly number[]): string {
  const spans = splitWeeksIntoWakeUpSpans(weeks);
  return spans
    .map((span) => {
      if (span.startWeek === span.endWeek) return String(span.startWeek);
      const suffix = span.type === 1 ? '单' : span.type === 2 ? '双' : '';
      return `${span.startWeek}-${span.endWeek}${suffix}`;
    })
    .join('、');
}

/**
 * 导出为 WakeUp 课程表 6.x 原生 `.wakeup_schedule` 备份/导入格式（5 行换行分隔 JSON）。
 * 完整包含西交冬春/夏秋 11 节作息时间表、开学第一周周一日期、颜色、学分与课程明细，适用于 Android 端直接导入。
 */
export function exportToWakeUpSchedule(
  planName: string,
  classes: CourseClass[],
  termStartMonday: string,
  season: SeasonSchedule = 'winter',
  options?: WakeUpScheduleOptions,
): string {
  const bell = XJTU_BELL_SCHEDULE[season];
  const startDate = normalizeIsoDate(termStartMonday, DEFAULT_TERM_START_MONDAY);
  const tableName = sanitizeSingleLineText(planName) || '仙交课表';

  const timeTableBean = {
    courseLen: WAKEUP_COURSE_LEN_MINUTES,
    id: WAKEUP_TIME_TABLE_ID,
    name: season === 'summer' ? '西交夏秋作息' : '西交冬春作息',
    sameBreakLen: false,
    sameLen: true,
    theBreakLen: WAKEUP_BREAK_LEN_MINUTES,
  };

  const timeDetailBeans = Array.from({ length: WAKEUP_TOTAL_TIME_NODES }, (_, idx) => {
    const node = idx + 1;
    const slot = bell[idx];
    return {
      endTime: slot?.end ?? '00:00',
      node,
      startTime: slot?.start ?? '00:00',
      timeTable: WAKEUP_TIME_TABLE_ID,
    };
  });

  const courseBaseBeans: Array<{
    color: string;
    courseName: string;
    credit: number;
    id: number;
    note: string;
    tableId: number;
  }> = [];

  const courseDetailBeans: Array<{
    day: number;
    endTime: string;
    endWeek: number;
    id: number;
    level: number;
    ownTime: boolean;
    room: string;
    startNode: number;
    startTime: string;
    startWeek: number;
    step: number;
    tableId: number;
    teacher: string;
    type: 0 | 1 | 2;
  }> = [];

  let nextCourseId = 1;
  let maxWeekFound = MAX_TIMETABLE_VIEW_WEEK;
  let maxEndPeriodFound = PERIODS_PER_DAY;
  let hasSaturday = false;
  let hasSunday = false;

  for (const course of classes) {
    const teacher = sanitizeSingleLineText(course.teacherName || '');
    const pendingDetails: typeof courseDetailBeans = [];

    for (const session of course.sessions) {
      if (
        !Number.isInteger(session.dayOfWeek) ||
        session.dayOfWeek < 1 ||
        session.dayOfWeek > DAYS_PER_WEEK ||
        !Number.isInteger(session.startPeriod) ||
        session.startPeriod < 1 ||
        session.startPeriod > WAKEUP_TOTAL_TIME_NODES
      ) {
        continue;
      }

      const endPeriod = Number.isInteger(session.endPeriod)
        ? Math.max(session.startPeriod, Math.min(WAKEUP_TOTAL_TIME_NODES, session.endPeriod))
        : session.startPeriod;
      const spans = splitWeeksIntoWakeUpSpans(session.weeks);
      if (spans.length === 0) continue;

      const room = formatCourseLocation(course.campusName, session.location);
      if (session.dayOfWeek === 6) hasSaturday = true;
      if (session.dayOfWeek === 7) hasSunday = true;
      if (endPeriod > maxEndPeriodFound) maxEndPeriodFound = endPeriod;

      for (const span of spans) {
        if (span.endWeek > maxWeekFound) maxWeekFound = span.endWeek;
        pendingDetails.push({
          day: session.dayOfWeek,
          endTime: '',
          endWeek: span.endWeek,
          id: nextCourseId,
          level: 0,
          ownTime: false,
          room,
          startNode: session.startPeriod,
          startTime: '',
          startWeek: span.startWeek,
          step: endPeriod - session.startPeriod + 1,
          tableId: WAKEUP_TABLE_ID,
          teacher,
          type: span.type,
        });
      }
    }

    if (pendingDetails.length === 0) continue;

    const note = sanitizeSingleLineText(
      [
        course.courseNumber,
        course.courseTypeName || course.classType,
        course.teachingClassId,
      ]
        .filter(Boolean)
        .join(' · '),
    );

    courseBaseBeans.push({
      color: WAKEUP_COURSE_COLORS[(nextCourseId - 1) % WAKEUP_COURSE_COLORS.length],
      courseName: sanitizeSingleLineText(course.courseName) || '未命名课程',
      credit: Number.isFinite(course.credit) ? course.credit : 0,
      id: nextCourseId,
      note,
      tableId: WAKEUP_TABLE_ID,
    });
    courseDetailBeans.push(...pendingDetails);
    nextCourseId++;
  }

  const tableBean = {
    background: '',
    courseTextColor: -1,
    id: WAKEUP_TABLE_ID,
    itemAlpha: 60,
    itemHeight: 64,
    itemTextSize: 12,
    maxWeek: Math.min(MAX_SUPPORTED_WEEK, Math.max(MAX_TIMETABLE_VIEW_WEEK, maxWeekFound)),
    nodes: Math.min(WAKEUP_TOTAL_TIME_NODES, Math.max(PERIODS_PER_DAY, maxEndPeriodFound)),
    showOtherWeekCourse: true,
    showSat: Boolean(options?.showWeekend || hasSaturday),
    showSun: Boolean(options?.showWeekend || hasSunday),
    showTime: true,
    startDate,
    strokeColor: -2130706433,
    sundayFirst: false,
    tableName,
    textColor: -16777216,
    timeTable: WAKEUP_TIME_TABLE_ID,
    type: 0,
    widgetCourseTextColor: -1,
    widgetItemAlpha: 60,
    widgetItemHeight: 64,
    widgetItemTextSize: 12,
    widgetStrokeColor: -2130706433,
    widgetTextColor: -16777216,
  };

  return [
    JSON.stringify(timeTableBean),
    JSON.stringify(timeDetailBeans),
    JSON.stringify(tableBean),
    JSON.stringify(courseBaseBeans),
    JSON.stringify(courseDetailBeans),
  ].join('\n');
}

/**
 * 导出为 WakeUp 课程表官方 7 列 CSV 表格导入格式（UTF-8 with BOM），兼容 Android 与 iOS 端「从 Excel / CSV 导入」。
 */
export function exportToWakeUpCSV(classes: CourseClass[]): string {
  const rows: string[] = [WAKEUP_CSV_HEADER];

  for (const course of classes) {
    const courseName = sanitizeWakeUpCsvCell(course.courseName, '未命名课程');
    const teacher = sanitizeWakeUpCsvCell(course.teacherName, '无', '、');

    for (const session of course.sessions) {
      if (
        !Number.isInteger(session.dayOfWeek) ||
        session.dayOfWeek < 1 ||
        session.dayOfWeek > DAYS_PER_WEEK ||
        !Number.isInteger(session.startPeriod) ||
        session.startPeriod < 1 ||
        session.startPeriod > WAKEUP_TOTAL_TIME_NODES
      ) {
        continue;
      }

      const endPeriod = Number.isInteger(session.endPeriod)
        ? Math.max(session.startPeriod, Math.min(WAKEUP_TOTAL_TIME_NODES, session.endPeriod))
        : session.startPeriod;
      const weekStr = formatWakeUpCsvWeeks(session.weeks);
      if (!weekStr) continue;

      const location = sanitizeWakeUpCsvCell(
        formatCourseLocation(course.campusName, session.location),
        '无',
      );

      rows.push(
        [
          courseName,
          String(session.dayOfWeek),
          String(session.startPeriod),
          String(endPeriod),
          teacher,
          location,
          weekStr,
        ].join(','),
      );
    }
  }

  return `\uFEFF${rows.join('\r\n')}`;
}

/**
 * 导出为标准 RFC 5545 iCalendar (.ics) 文本，兼容 Apple / Google / Outlook / 飞书等系统日历。
 */
export function exportToICS(
  planName: string,
  classes: CourseClass[],
  termStartMonday: string,
  season: SeasonSchedule = 'winter',
): string {
  const bell = XJTU_BELL_SCHEDULE[season];
  const normalizedStart = normalizeIsoDate(termStartMonday, DEFAULT_TERM_START_MONDAY);
  const [year, month, day] = normalizedStart.split('-').map((part) => parseInt(part, 10));
  const baseMonday = new Date(year, month - 1, day);
  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//XJTU-ClasssSheduleMaster//Schedule Planner//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeICS(planName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  let sequence = 0;
  for (const course of classes) {
    const safeId = sanitizeICSIdentifier(course.teachingClassId);
    for (const session of course.sessions) {
      const startTime = bell[session.startPeriod - 1]?.start ?? DEFAULT_FALLBACK_START_TIME;
      const endTime = bell[session.endPeriod - 1]?.end ?? DEFAULT_FALLBACK_END_TIME;

      for (const week of session.weeks) {
        sequence++;
        const offsetDays = (week - 1) * DAYS_PER_WEEK + (session.dayOfWeek - 1);
        const eventDate = new Date(baseMonday.getTime());
        eventDate.setDate(baseMonday.getDate() + offsetDays);

        const uid = `${safeId}-w${week}-d${session.dayOfWeek}-p${session.startPeriod}-${sequence}@xjtu-schedule-master`;
        const description = [
          `教师: ${course.teacherName || '待定'}`,
          `教学班号: ${course.teachingClassId}`,
          `课程类别: ${course.courseTypeName || course.classType}`,
          `学分: ${course.credit}`,
          `校区: ${course.campusName || course.campus}`,
          `周次: 第${week}周 (${session.weekText})`,
        ].join('\n');

        lines.push(
          'BEGIN:VEVENT',
          `UID:${uid}`,
          `DTSTAMP:${nowStamp}`,
          `DTSTART;TZID=Asia/Shanghai:${formatICSDateTime(eventDate, startTime)}`,
          `DTEND;TZID=Asia/Shanghai:${formatICSDateTime(eventDate, endTime)}`,
          `SUMMARY:${escapeICS(course.courseName)}`,
          `LOCATION:${escapeICS(formatCourseLocation(course.campusName, session.location))}`,
          `DESCRIPTION:${escapeICS(description)}`,
          'END:VEVENT',
        );
      }
    }
  }

  lines.push('END:VCALENDAR');
  return lines.map((line) => foldICSLine(line)).join('\r\n');
}

/**
 * 判断课程是否可导出至 XJTU-Course-Genius（排除自建、演示与合成 JWXT 编号课程）。
 */
export function isCourseGeniusExportable(course: CourseClass): boolean {
  return (
    course.dataSource !== 'manual' &&
    course.dataSource !== 'demo' &&
    course.classType !== 'MANUAL' &&
    !course.teachingClassId.startsWith('MANUAL-') &&
    !course.teachingClassId.startsWith('JWXT-')
  );
}

/**
 * 导出为 Hz162/XJTU-Course-Genius 兼容的 config.json，自动推导需退选的冲突系统已选教学班。
 * 若待选课与方案中明确保留的已选课冲突，则抛出错误提示先调整方案。
 */
export function exportToCourseGeniusConfig(
  selections: PlanSelection[],
  courseMap: Map<string, CourseClass>,
  preselectedClasses: CourseClass[] = [],
): CourseGeniusConfig {
  const courseRows: string[][] = [];
  const delcourses: string[][] = [];
  const exportablePreselected = preselectedClasses.filter(isCourseGeniusExportable);
  const preselectedIds = new Set(exportablePreselected.map((cls) => cls.teachingClassId));
  const retainedIds = new Set(selections.map((sel) => sel.teachingClassId));

  for (const selection of selections) {
    const course = courseMap.get(selection.teachingClassId);
    if (!course || !isCourseGeniusExportable(course) || preselectedIds.has(course.teachingClassId)) {
      continue;
    }

    const volunteerRank =
      selection.volunteerRank && selection.volunteerRank !== 'backup'
        ? selection.volunteerRank
        : '';

    courseRows.push([
      course.teachingClassId,
      course.courseName,
      course.teacherName,
      course.teachingPlace || course.classTime,
      course.classType,
      course.campus || '1',
      volunteerRank,
    ]);

    const conflictingPreselectedIds = exportablePreselected
      .filter(
        (pre) =>
          pre.teachingClassId !== course.teachingClassId &&
          (pre.courseKey === course.courseKey || hasTimeConflict(course, pre)),
      )
      .map((pre) => pre.teachingClassId);

    const retainedConflictId = conflictingPreselectedIds.find((id) => retainedIds.has(id));
    if (retainedConflictId) {
      const retainedPreselected = preselectedClasses.find(
        (item) => item.teachingClassId === retainedConflictId,
      )!;
      throw new Error(
        `《${course.courseName}》需要退选方案中仍保留的《${retainedPreselected.courseName}》，请先调整方案`,
      );
    }
    delcourses.push(conflictingPreselectedIds);
  }

  return { course: courseRows, delcourses };
}

/**
 * 单条课程脱敏：移除系统已选标记及个人培养方案/行政班自动推导产生的年级、专业模块与本班指纹。
 */
export function sanitizeCourseForSharing(course: CourseClass): CourseClass {
  let sanitizedTypeName = course.courseTypeName;
  if (
    sanitizedTypeName === '方案内跨选（面向本班）' ||
    sanitizedTypeName.startsWith('方案内跨选 · ')
  ) {
    sanitizedTypeName = '方案内跨选';
  } else if (sanitizedTypeName.startsWith('培养方案本学期')) {
    sanitizedTypeName = '主修推荐';
  }

  let sanitizedRemark = course.remark;
  if (sanitizedRemark && /(?:面向本行政班|命中培养方案|计划修读：|模块：)/.test(sanitizedRemark)) {
    const parts = sanitizedRemark.split(' · ');
    const kept: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (/计划修读：/.test(part)) {
        if (i + 1 < parts.length && /^\d{4}-\d{4}-[123]$/.test(parts[i + 1].trim())) {
          i++;
        }
        continue;
      }
      if (/(?:面向本行政班|命中培养方案|模块：)/.test(part)) continue;
      kept.push(part);
    }
    sanitizedRemark = kept.join(' · ').trim() || undefined;
  }

  return {
    ...course,
    courseTypeName: sanitizedTypeName,
    remark: sanitizedRemark,
    isPreselected: false,
    planScope: undefined,
    planTermLabel: undefined,
    planGroupName: undefined,
    plannedSemester: undefined,
  };
}

/**
 * 脱敏导出课程池快照：移除学号、个人已选列表、个人完整培养方案及年级/专业指纹。
 */
export function sanitizeSnapshotForSharing(snapshot: CatalogSnapshot): CatalogSnapshot {
  return {
    ...snapshot,
    studentCode: undefined,
    selectedIds: [],
    programPlan: undefined,
    courses: snapshot.courses.map(sanitizeCourseForSharing),
  };
}

/**
 * 白名单校验并清洗单条上课会话对象，不合法时返回 null。
 */
export function sanitizeTeachingSession(raw: unknown): TeachingSession | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const day = asBoundedInt(record.dayOfWeek, 1, DAYS_PER_WEEK);
  const startPeriod = asBoundedInt(record.startPeriod, 1, PERIODS_PER_DAY);
  if (day === undefined || startPeriod === undefined) return null;

  const rawEnd = Number(record.endPeriod);
  const endPeriod = Number.isInteger(rawEnd)
    ? Math.max(startPeriod, Math.min(PERIODS_PER_DAY, rawEnd))
    : startPeriod;

  const rawWeeks = Array.isArray(record.weeks) ? record.weeks : [];
  const weeks = Array.from(
    new Set(
      rawWeeks
        .map((week) => Number(week))
        .filter((week) => Number.isInteger(week) && week >= 1 && week <= MAX_SUPPORTED_WEEK),
    ),
  ).sort((a, b) => a - b);

  if (weeks.length === 0) return null;

  return {
    dayOfWeek: day,
    startPeriod,
    endPeriod,
    weeks,
    weekText: asSafeText(record.weekText, 64) || formatWeeks(weeks),
    location: asSafeText(record.location, 120),
  };
}

/**
 * 白名单校验并清洗单条教学班记录，兼容旧缓存的体育键归并与受限流保护的二次时间重解析。
 */
export function sanitizeCourseClass(
  raw: unknown,
  options?: SanitizeCourseOptions,
): CourseClass | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const teachingClassId = asSafeText(record.teachingClassId, 100);
  const courseName = asSafeText(record.courseName, 140);
  if (!teachingClassId || !courseName) return null;

  const rawPool = asSafeText(record.classType, 16) as CoursePoolType;
  const classType: CoursePoolType = VALID_COURSE_POOLS.has(rawPool) ? rawPool : 'FAWKC';

  const courseNumber = asSafeText(record.courseNumber, 40);
  const departmentName = asSafeText(record.departmentName, 80) || undefined;
  const sportName = asSafeText(record.sportName, 40) || undefined;
  const courseKey =
    classType === 'TYKC'
      ? buildNormalizedCourseKey(courseNumber, courseName, 'TYKC', sportName)
      : asSafeText(record.courseKey, 120) ||
        buildNormalizedCourseKey(courseNumber, courseName, classType, sportName);

  const rawSessions = Array.isArray(record.sessions)
    ? record.sessions.slice(0, MAX_SESSIONS_PER_COURSE)
    : [];
  const sessions = rawSessions
    .map(sanitizeTeachingSession)
    .filter((session): session is TeachingSession => Boolean(session));

  const courseTypeName = asSafeText(record.courseTypeName, 80) || classType;
  const courseTypeCode = asSafeText(record.courseTypeCode, 32) || undefined;
  const rawNatureLabel = asSafeText(record.rawNatureLabel, 100) || undefined;
  const rawDataSource = asSafeText(record.dataSource, 16) as CourseDataSource;
  const dataSource = VALID_DATA_SOURCES.has(rawDataSource) ? rawDataSource : undefined;

  const rawNature = asSafeText(record.courseNature, 32) as CourseNature;
  const rawNatureSource = asSafeText(record.courseNatureSource, 16) as CourseNatureSource;

  let courseNature: CourseNature;
  let courseNatureSource: CourseNatureSource;
  if (VALID_COURSE_NATURES.has(rawNature)) {
    courseNature = rawNature;
    courseNatureSource = VALID_NATURE_SOURCES.has(rawNatureSource) ? rawNatureSource : 'inferred';
  } else {
    const classified = classifyCourseNature({
      classType,
      courseTypeName,
      courseTypeCode,
      courseNatureName: rawNatureLabel,
      courseNumber,
      courseName,
      departmentName,
      sportName,
      fromJwxt: dataSource === 'jwxt',
    });
    courseNature = classified.nature;
    courseNatureSource = classified.source;
  }

  const campus = asSafeText(record.campus, 16) || '1';
  const campusName = asSafeText(record.campusName, 40) || campus;
  const teacherName = asSafeText(record.teacherName, 80);
  const rawSchedule = asSafeText(record.rawSchedule, 400) || undefined;
  const rawTeachingPlace = asSafeText(record.teachingPlace, 200);
  const rawClassTime = asSafeText(record.classTime, 240);

  let resolvedSessions = sessions;
  let teachingPlace = rawTeachingPlace || formatLocationsSummary(sessions);
  let classTime = rawClassTime || formatSessionsSummary(sessions);

  const shouldReparse =
    options?.allowReparse !== false &&
    resolvedSessions.length === 0 &&
    (POSSIBLE_SCHEDULE_DAY_REGEX.test(rawSchedule || '') ||
      POSSIBLE_SCHEDULE_DAY_REGEX.test(rawClassTime) ||
      POSSIBLE_SCHEDULE_DAY_REGEX.test(rawTeachingPlace));

  if (shouldReparse) {
    options?.onReparseAttempt?.();
    const reparsed = extractCourseSchedule({
      teachingPlace: rawSchedule || rawTeachingPlace,
      timeText: rawClassTime,
      locationText: rawTeachingPlace,
      teacherName,
    });
    if (reparsed.sessions.length > 0) {
      resolvedSessions = reparsed.sessions;
      teachingPlace = reparsed.teachingPlace;
      classTime = reparsed.classTime;
    }
  }

  const rawPlanScope = asSafeText(record.planScope, 24) as PlanScopeType;
  const planScope = VALID_PLAN_SCOPES.has(rawPlanScope) ? rawPlanScope : undefined;
  const plannedSemester =
    typeof record.plannedSemester === 'number'
      ? asBoundedInt(record.plannedSemester, 1, MAX_PLAN_SEMESTER)
      : undefined;

  return {
    teachingClassId,
    courseNumber,
    courseKey,
    courseName,
    teacherName,
    credit: asBoundedNumber(record.credit, 0, MAX_CREDIT_VALUE) ?? 0,
    hours: asBoundedNumber(record.hours, 0, MAX_HOURS_VALUE),
    classType,
    courseTypeName,
    courseTypeCode,
    courseNature,
    courseNatureSource,
    rawNatureLabel,
    dataSource,
    sectionNumber: asSafeText(record.sectionNumber, 24) || undefined,
    classGroup: asSafeText(record.classGroup, 160) || undefined,
    departmentName,
    campus,
    campusName,
    sportName,
    teachingPlace,
    classTime,
    rawSchedule,
    sessions: resolvedSessions,
    capacity: asBoundedNumber(record.capacity, 0, MAX_CAPACITY_VALUE),
    selectedCount: asBoundedNumber(record.selectedCount, 0, MAX_CAPACITY_VALUE),
    firstVolunteerCount: asBoundedNumber(record.firstVolunteerCount, 0, MAX_FIRST_VOLUNTEER_VALUE),
    isPreselected: Boolean(record.isPreselected),
    isPracticeCourse: record.isPracticeCourse === true ? true : undefined,
    planScope,
    planTermLabel: asSafeText(record.planTermLabel, 80) || undefined,
    planGroupName: asSafeText(record.planGroupName, 100) || undefined,
    plannedSemester,
    conflictDesc: asSafeText(record.conflictDesc, 160) || undefined,
    remark: asSafeText(record.remark, 300) || undefined,
  };
}

function sanitizeProgramPlan(raw: unknown): MajorProgramPlan | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const planCode = asSafeText(record.planCode, 80);
  const planName = asSafeText(record.planName, 160);
  if ((!planCode && !planName) || !Array.isArray(record.courses)) return undefined;

  const courses: ProgramPlanCourse[] = [];
  for (const item of record.courses.slice(0, MAX_PROGRAM_PLAN_COURSES)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rawCourse = item as Record<string, unknown>;
    const courseNumber = asSafeText(rawCourse.courseNumber, 40).toUpperCase();
    const courseName = asSafeText(rawCourse.courseName, 140);
    if (!courseNumber && !courseName) continue;

    const rawNature = asSafeText(rawCourse.courseNature, 32) as CourseNature;
    const plannedSemester =
      typeof rawCourse.plannedSemester === 'number'
        ? asBoundedInt(rawCourse.plannedSemester, 1, MAX_PLAN_SEMESTER)
        : undefined;

    courses.push({
      courseNumber,
      courseName,
      credit: asBoundedNumber(rawCourse.credit, 0, MAX_CREDIT_VALUE),
      groupId: asSafeText(rawCourse.groupId, 80) || undefined,
      groupName: asSafeText(rawCourse.groupName, 100) || undefined,
      groupPath: asSafeText(rawCourse.groupPath, 180) || undefined,
      natureName: asSafeText(rawCourse.natureName, 60) || undefined,
      categoryName: asSafeText(rawCourse.categoryName, 60) || undefined,
      courseNature: VALID_COURSE_NATURES.has(rawNature) ? rawNature : undefined,
      plannedYear: asSafeText(rawCourse.plannedYear, 40) || undefined,
      plannedTerm: asSafeText(rawCourse.plannedTerm, 40) || undefined,
      plannedTermCode: asSafeText(rawCourse.plannedTermCode, 32) || undefined,
      plannedSemester,
      plannedTermLabel: asSafeText(rawCourse.plannedTermLabel, 80) || undefined,
      departmentName: asSafeText(rawCourse.departmentName, 80) || undefined,
      required: typeof rawCourse.required === 'boolean' ? rawCourse.required : undefined,
    });
  }

  return {
    planCode: planCode || planName,
    planName: planName || planCode,
    grade: asSafeText(record.grade, 24) || undefined,
    majorName: asSafeText(record.majorName, 100) || undefined,
    departmentName: asSafeText(record.departmentName, 100) || undefined,
    routeName: asSafeText(record.routeName, 40) || undefined,
    requiredCredits: asBoundedNumber(record.requiredCredits, 0, MAX_REQUIRED_CREDITS),
    fetchedAt: asSafeText(record.fetchedAt, 40) || new Date().toISOString(),
    courses,
  };
}

/**
 * 校验并清洗导入的课程目录快照 JSON；格式不合法或超出安全数量上限时抛出异常。
 */
export function validateCatalogSnapshot(raw: unknown): CatalogSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('快照文件格式无效：不是有效的 JSON 对象');
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.courses)) {
    throw new Error('快照文件缺少 courses 课程数组');
  }
  if (record.courses.length > MAX_SNAPSHOT_COURSES) {
    throw new Error(`快照课程数量超过安全上限 (${MAX_SNAPSHOT_COURSES})`);
  }

  const courses: CourseClass[] = [];
  const seenIds = new Set<string>();
  let reparseCount = 0;

  for (const item of record.courses) {
    const clean = sanitizeCourseClass(item, {
      allowReparse: reparseCount < MAX_SNAPSHOT_REPARSES,
      onReparseAttempt: () => {
        reparseCount++;
      },
    });
    if (!clean || seenIds.has(clean.teachingClassId)) continue;
    seenIds.add(clean.teachingClassId);
    courses.push(clean);
  }

  const campuses: CampusInfo[] = Array.isArray(record.campuses)
    ? record.campuses
        .slice(0, MAX_CAMPUSES)
        .map((cp) => {
          if (!cp || typeof cp !== 'object') return null;
          const campusRecord = cp as Record<string, unknown>;
          const code = asSafeText(campusRecord.code, 16);
          const name = asSafeText(campusRecord.name, 40);
          return code && name ? { code, name } : null;
        })
        .filter((item): item is CampusInfo => Boolean(item))
    : [];

  const selectedIds = Array.isArray(record.selectedIds)
    ? Array.from(
        new Set(
          record.selectedIds
            .slice(0, MAX_SELECTED_IDS)
            .map((id) => asSafeText(id, 100))
            .filter(Boolean),
        ),
      )
    : [];

  const programPlan = sanitizeProgramPlan(record.programPlan);
  const rawTermCode = asSafeText(record.termCode, 32);
  const termCode = TERM_CODE_REGEX.test(rawTermCode) ? rawTermCode : undefined;

  return {
    version:
      typeof record.version === 'number' && Number.isFinite(record.version) ? record.version : 1,
    exportedAt: asSafeText(record.exportedAt, 40) || new Date().toISOString(),
    source: 'snapshot',
    termLabel: asSafeText(record.termLabel, 100) || '导入快照',
    ...(termCode ? { termCode } : {}),
    batchCode: asSafeText(record.batchCode, 64) || undefined,
    batchName: asSafeText(record.batchName, 120) || undefined,
    studentCode: asSafeText(record.studentCode, 32) || undefined,
    defaultCampus: asSafeText(record.defaultCampus, 16) || '1',
    campuses,
    courses,
    selectedIds,
    ...(programPlan ? { programPlan } : {}),
  };
}
