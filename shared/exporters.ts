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
import { buildNormalizedCourseKey, classifyCourseNature } from './courseClassification.js';
import { hasTimeConflict } from './conflictEngine.js';
import {
  extractCourseSchedule,
  formatLocationsSummary,
  formatSessionsSummary,
  formatWeeks,
} from './scheduleParser.js';

const VALID_POOL_TYPES = new Set<CoursePoolType>([
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
  'MANUAL',
]);

const VALID_NATURES = new Set<CourseNature>([
  'major_required',
  'major_elective',
  'general_core',
  'general_elective',
  'public_required',
  'cross_elective',
  'unknown',
]);

const VALID_DATA_SOURCES = new Set<CourseDataSource>(['xkfw', 'jwxt', 'manual', 'demo']);
const VALID_NATURE_SOURCES = new Set<CourseNatureSource>(['xkfw', 'jwxt', 'inferred', 'manual']);
const VALID_PLAN_SCOPES = new Set<PlanScopeType>([
  'current_term',
  'advance',
  'retake',
  'cross_term',
  'in_plan',
]);

const MAX_SNAPSHOT_COURSES = 20000;
const MAX_SESSIONS_PER_COURSE = 24;
const MAX_PROGRAM_PLAN_COURSES = 1000;
const MAX_SNAPSHOT_REPARSES = 500; // 单次导入快照最多触发二次时间重解析条数，防止恶意构造 2 万条畸形串阻塞主线程
const POSSIBLE_SCHEDULE_DAY_REGEX = /(?:星期|礼拜|周\s*[一二三四五六日天七1-7])/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const utf8Encoder = new TextEncoder();

function escapeICS(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * RFC 5545 Section 3.1 行折叠：单行不超过 75 UTF-8 字节，按完整 Unicode 码点安全切分，
 * 避免拆断多字节中文字符，折行以 CRLF + 单空格续接。
 */
function foldICSLine(line: string, maxOctets = 75): string {
  if (utf8Encoder.encode(line).length <= maxOctets) return line;
  const out: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = maxOctets;

  for (const ch of line) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      out.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = maxOctets;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) out.push(current);
  return out.join('\r\n');
}

function sanitizeICSIdentifier(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'course';
}

export function sanitizeFilename(name: string, fallback = 'schedule'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function formatICSDateTime(date: Date, hhmm: string): string {
  const [h, m] = hhmm.split(':').map((x) => parseInt(x, 10));
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}T${pad2(h)}${pad2(m)}00`;
}

/**
 * 导出为标准 RFC 5545 iCalendar (.ics) 文件，兼容 Apple 日历 / Google 日历 / Outlook / WakeUp 课程表
 */
export function exportToICS(
  planName: string,
  classes: CourseClass[],
  termStartMonday: string, // YYYY-MM-DD (第一周周一)
  season: SeasonSchedule = 'winter',
): string {
  const bell = XJTU_BELL_SCHEDULE[season];
  const [yr, mo, dy] = termStartMonday.split('-').map((x) => parseInt(x, 10));
  const baseMonday = new Date(yr || 2026, (mo || 3) - 1, dy || 2);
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

  let seq = 0;
  for (const c of classes) {
    const safeId = sanitizeICSIdentifier(c.teachingClassId);
    for (const s of c.sessions) {
      const startTime = bell[s.startPeriod - 1]?.start ?? '08:00';
      const endTime = bell[s.endPeriod - 1]?.end ?? '09:50';

      for (const week of s.weeks) {
        seq++;
        const offsetDays = (week - 1) * 7 + (s.dayOfWeek - 1);
        const eventDate = new Date(baseMonday.getTime());
        eventDate.setDate(baseMonday.getDate() + offsetDays);

        const uid = `${safeId}-w${week}-d${s.dayOfWeek}-p${s.startPeriod}-${seq}@xjtu-schedule-master`;
        const desc = [
          `教师: ${c.teacherName || '待定'}`,
          `教学班号: ${c.teachingClassId}`,
          `课程类别: ${c.courseTypeName || c.classType}`,
          `学分: ${c.credit}`,
          `校区: ${c.campusName || c.campus}`,
          `周次: 第${week}周 (${s.weekText})`,
        ].join('\n');

        lines.push(
          'BEGIN:VEVENT',
          `UID:${uid}`,
          `DTSTAMP:${nowStamp}`,
          `DTSTART;TZID=Asia/Shanghai:${formatICSDateTime(eventDate, startTime)}`,
          `DTEND;TZID=Asia/Shanghai:${formatICSDateTime(eventDate, endTime)}`,
          `SUMMARY:${escapeICS(c.courseName)}`,
          `LOCATION:${escapeICS([c.campusName, s.location].filter(Boolean).join(' '))}`,
          `DESCRIPTION:${escapeICS(desc)}`,
          'END:VEVENT',
        );
      }
    }
  }

  lines.push('END:VCALENDAR');
  return lines.map((line) => foldICSLine(line)).join('\r\n');
}

export interface CourseGeniusConfig {
  course: string[][];
  delcourses: string[][];
}

/** 排除自建、演示和缺少真实教学班号的课程。 */
export function isCourseGeniusExportable(c: CourseClass): boolean {
  return c.dataSource !== 'manual' && c.dataSource !== 'demo' && c.classType !== 'MANUAL' &&
    !c.teachingClassId.startsWith('MANUAL-') && !c.teachingClassId.startsWith('JWXT-');
}

/**
 * 导出为 Hz162/XJTU-Course-Genius 兼容的 config.json 格式：
 * course: [[teachingClassId, courseName, teacherName, teachingPlace, classType, campus, volunteerRank]]
 * delcourses: 与每门待选课冲突、需在抢课前自动退选的系统已选教学班 ID 列表
 */
export function exportToCourseGeniusConfig(
  selections: PlanSelection[],
  courseMap: Map<string, CourseClass>,
  preselectedClasses: CourseClass[] = [],
): CourseGeniusConfig {
  const course: string[][] = [];
  const delcourses: string[][] = [];
  const exportablePreselected = preselectedClasses.filter(isCourseGeniusExportable);
  const preselectedIds = new Set(exportablePreselected.map((c) => c.teachingClassId));
  const retainedIds = new Set(selections.map((s) => s.teachingClassId));

  for (const sel of selections) {
    const c = courseMap.get(sel.teachingClassId);
    if (!c) continue;
    // 跳过手动自建课程以及系统中本来就已选中的课程
    if (!isCourseGeniusExportable(c) || preselectedIds.has(c.teachingClassId)) continue;

    const volunteerRank =
      sel.volunteerRank && sel.volunteerRank !== 'backup' ? sel.volunteerRank : '';

    course.push([
      c.teachingClassId,
      c.courseName,
      c.teacherName,
      c.teachingPlace || c.classTime,
      c.classType,
      c.campus || '1',
      volunteerRank,
    ]);

    // 找出已预置/已选课程中与该课时间冲突或同门不同班的课，填入 delcourses
    const toDelete = exportablePreselected
      .filter(
        (pre) =>
          pre.teachingClassId !== c.teachingClassId &&
          (pre.courseKey === c.courseKey || hasTimeConflict(c, pre)),
      )
      .map((pre) => pre.teachingClassId);

    const retained = toDelete.find((id) => retainedIds.has(id));
    if (retained) {
      const pre = preselectedClasses.find((item) => item.teachingClassId === retained)!;
      throw new Error(`《${c.courseName}》需要退选方案中仍保留的《${pre.courseName}》，请先调整方案`);
    }
    delcourses.push(toDelete);
  }

  return { course, delcourses };
}

/**
 * 单条课程脱敏：移除系统已选标记以及由个人培养方案 / 行政班自动推导产生的年级、专业模块与本班指纹。
 */
export function sanitizeCourseForSharing(c: CourseClass): CourseClass {
  let sanitizedTypeName = c.courseTypeName;
  if (
    sanitizedTypeName === '方案内跨选（面向本班）' ||
    sanitizedTypeName.startsWith('方案内跨选 · ')
  ) {
    sanitizedTypeName = '方案内跨选';
  } else if (sanitizedTypeName.startsWith('培养方案本学期')) {
    sanitizedTypeName = '主修推荐';
  }

  let sanitizedRemark = c.remark;
  if (
    sanitizedRemark &&
    /(?:面向本行政班|命中培养方案|计划修读：|模块：)/.test(sanitizedRemark)
  ) {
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
      if (/(?:面向本行政班|命中培养方案|模块：)/.test(part)) {
        continue;
      }
      kept.push(part);
    }
    sanitizedRemark = kept.join(' · ').trim() || undefined;
  }

  return {
    ...c,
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
 * 脱敏导出课程池快照：移除学号、个人已选列表、个人培养方案以及因本人行政班/培养方案自动推导产生的年级与专业指纹，安全分享给同学。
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

function asSafeStr(v: unknown, maxLen: number): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/\r\n|\r/g, ' ')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function asSafeOptNumber(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  if (v < min || v > max) return undefined;
  return v;
}

export function sanitizeTeachingSession(raw: unknown): TeachingSession | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const day = Number(obj.dayOfWeek);
  const startP = Number(obj.startPeriod);
  const endP = Number(obj.endPeriod);
  if (!Number.isInteger(day) || day < 1 || day > 7) return null;
  if (!Number.isInteger(startP) || startP < 1 || startP > 11) return null;
  const safeEnd = Number.isInteger(endP) ? Math.max(startP, Math.min(11, endP)) : startP;

  const rawWeeks = Array.isArray(obj.weeks) ? obj.weeks : [];
  const weeks = Array.from(
    new Set(
      rawWeeks
        .map((w) => Number(w))
        .filter((w) => Number.isInteger(w) && w >= 1 && w <= 30),
    ),
  ).sort((a, b) => a - b);

  if (weeks.length === 0) return null;

  return {
    dayOfWeek: day,
    startPeriod: startP,
    endPeriod: safeEnd,
    weeks,
    weekText: asSafeStr(obj.weekText, 64) || formatWeeks(weeks),
    location: asSafeStr(obj.location, 120),
  };
}

export interface SanitizeCourseOptions {
  allowReparse?: boolean;
  onReparseAttempt?: () => void;
}

export function sanitizeCourseClass(
  raw: unknown,
  options?: SanitizeCourseOptions,
): CourseClass | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const teachingClassId = asSafeStr(obj.teachingClassId, 100);
  const courseName = asSafeStr(obj.courseName, 140);
  if (!teachingClassId || !courseName) return null;

  const rawPool = asSafeStr(obj.classType, 16) as CoursePoolType;
  const classType: CoursePoolType = VALID_POOL_TYPES.has(rawPool) ? rawPool : 'FAWKC';

  const courseNumber = asSafeStr(obj.courseNumber, 40);
  const departmentName = asSafeStr(obj.departmentName, 80) || undefined;
  const sportName = asSafeStr(obj.sportName, 40) || undefined;
  // 对体育课统一重算 courseKey，自动修复旧缓存中按 ::NO 或截断课名导致的跨源分裂
  const courseKey =
    classType === 'TYKC'
      ? buildNormalizedCourseKey(courseNumber, courseName, 'TYKC', sportName)
      : asSafeStr(obj.courseKey, 120) ||
        buildNormalizedCourseKey(courseNumber, courseName, classType, sportName);

  const rawSessions = Array.isArray(obj.sessions) ? obj.sessions.slice(0, MAX_SESSIONS_PER_COURSE) : [];
  const sessions = rawSessions
    .map(sanitizeTeachingSession)
    .filter((s): s is TeachingSession => Boolean(s));

  const courseTypeName = asSafeStr(obj.courseTypeName, 80) || classType;
  const courseTypeCode = asSafeStr(obj.courseTypeCode, 32) || undefined;
  const rawNatureLabel = asSafeStr(obj.rawNatureLabel, 100) || undefined;
  const rawDataSource = asSafeStr(obj.dataSource, 16) as CourseDataSource;
  const dataSource = VALID_DATA_SOURCES.has(rawDataSource) ? rawDataSource : undefined;

  const rawNature = asSafeStr(obj.courseNature, 32) as CourseNature;
  const rawNatureSource = asSafeStr(obj.courseNatureSource, 16) as CourseNatureSource;

  let courseNature: CourseNature;
  let courseNatureSource: CourseNatureSource;
  if (VALID_NATURES.has(rawNature)) {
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

  const campus = asSafeStr(obj.campus, 16) || '1';
  const campusName = asSafeStr(obj.campusName, 40) || campus;
  const teacherName = asSafeStr(obj.teacherName, 80);
  const rawSchedule = asSafeStr(obj.rawSchedule, 400) || undefined;
  const rawTeachingPlace = asSafeStr(obj.teachingPlace, 200);
  const rawClassTime = asSafeStr(obj.classTime, 240);

  // 对历史缓存中未能解析的斜杠分隔时间串（如 "1-4周/星期三/第5节-第8节/教师/测量室"）按需触发二次解析修复；
  // 仅当文本确实含星期特征且未超限流预算时执行，跳过 "时间待定" 与纯地点文本以防主线程阻塞。
  let resolvedSessions = sessions;
  let teachingPlace = rawTeachingPlace || formatLocationsSummary(sessions);
  let classTime = rawClassTime || formatSessionsSummary(sessions);
  const allowReparse = options?.allowReparse !== false;
  if (
    allowReparse &&
    resolvedSessions.length === 0 &&
    (POSSIBLE_SCHEDULE_DAY_REGEX.test(rawSchedule || '') ||
      POSSIBLE_SCHEDULE_DAY_REGEX.test(rawClassTime) ||
      POSSIBLE_SCHEDULE_DAY_REGEX.test(rawTeachingPlace))
  ) {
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

  const rawPlanScope = asSafeStr(obj.planScope, 24) as PlanScopeType;
  const planScope = VALID_PLAN_SCOPES.has(rawPlanScope) ? rawPlanScope : undefined;
  const plannedSemester = asSafeOptNumber(obj.plannedSemester, 1, 12);

  return {
    teachingClassId,
    courseNumber,
    courseKey,
    courseName,
    teacherName,
    credit: asSafeOptNumber(obj.credit, 0, 30) ?? 0,
    hours: asSafeOptNumber(obj.hours, 0, 500),
    classType,
    courseTypeName,
    courseTypeCode,
    courseNature,
    courseNatureSource,
    rawNatureLabel,
    dataSource,
    sectionNumber: asSafeStr(obj.sectionNumber, 24) || undefined,
    classGroup: asSafeStr(obj.classGroup, 160) || undefined,
    departmentName,
    campus,
    campusName,
    sportName,
    teachingPlace,
    classTime,
    rawSchedule,
    sessions: resolvedSessions,
    capacity: asSafeOptNumber(obj.capacity, 0, 10000),
    selectedCount: asSafeOptNumber(obj.selectedCount, 0, 10000),
    firstVolunteerCount: asSafeOptNumber(obj.firstVolunteerCount, 0, 50000),
    isPreselected: Boolean(obj.isPreselected),
    isPracticeCourse: obj.isPracticeCourse === true ? true : undefined,
    planScope,
    planTermLabel: asSafeStr(obj.planTermLabel, 80) || undefined,
    planGroupName: asSafeStr(obj.planGroupName, 100) || undefined,
    plannedSemester:
      plannedSemester !== undefined && Number.isInteger(plannedSemester)
        ? plannedSemester
        : undefined,
    conflictDesc: asSafeStr(obj.conflictDesc, 160) || undefined,
    remark: asSafeStr(obj.remark, 300) || undefined,
  };
}

export function sanitizeProgramPlan(raw: unknown): MajorProgramPlan | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const planCode = asSafeStr(obj.planCode, 80);
  const planName = asSafeStr(obj.planName, 160);
  if (!planCode && !planName) return undefined;
  if (!Array.isArray(obj.courses)) return undefined;

  const courses: ProgramPlanCourse[] = [];
  for (const item of obj.courses.slice(0, MAX_PROGRAM_PLAN_COURSES)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const courseNumber = asSafeStr(r.courseNumber, 40).toUpperCase();
    const courseName = asSafeStr(r.courseName, 140);
    if (!courseNumber && !courseName) continue;
    const rawNature = asSafeStr(r.courseNature, 32) as CourseNature;
    const sem = asSafeOptNumber(r.plannedSemester, 1, 12);
    courses.push({
      courseNumber,
      courseName,
      credit: asSafeOptNumber(r.credit, 0, 30),
      groupId: asSafeStr(r.groupId, 80) || undefined,
      groupName: asSafeStr(r.groupName, 100) || undefined,
      groupPath: asSafeStr(r.groupPath, 180) || undefined,
      natureName: asSafeStr(r.natureName, 60) || undefined,
      categoryName: asSafeStr(r.categoryName, 60) || undefined,
      courseNature: VALID_NATURES.has(rawNature) ? rawNature : undefined,
      plannedYear: asSafeStr(r.plannedYear, 40) || undefined,
      plannedTerm: asSafeStr(r.plannedTerm, 40) || undefined,
      plannedTermCode: asSafeStr(r.plannedTermCode, 32) || undefined,
      plannedSemester: sem !== undefined && Number.isInteger(sem) ? sem : undefined,
      plannedTermLabel: asSafeStr(r.plannedTermLabel, 80) || undefined,
      departmentName: asSafeStr(r.departmentName, 80) || undefined,
      required: typeof r.required === 'boolean' ? r.required : undefined,
    });
  }

  return {
    planCode: planCode || planName,
    planName: planName || planCode,
    grade: asSafeStr(obj.grade, 24) || undefined,
    majorName: asSafeStr(obj.majorName, 100) || undefined,
    departmentName: asSafeStr(obj.departmentName, 100) || undefined,
    routeName: asSafeStr(obj.routeName, 40) || undefined,
    requiredCredits: asSafeOptNumber(obj.requiredCredits, 0, 500),
    fetchedAt: asSafeStr(obj.fetchedAt, 40) || new Date().toISOString(),
    courses,
  };
}

export function validateCatalogSnapshot(raw: unknown): CatalogSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('快照文件格式无效：不是有效的 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.courses)) {
    throw new Error('快照文件缺少 courses 课程数组');
  }
  if (obj.courses.length > MAX_SNAPSHOT_COURSES) {
    throw new Error(`快照课程数量超过安全上限 (${MAX_SNAPSHOT_COURSES})`);
  }

  const courses: CourseClass[] = [];
  const seenIds = new Set<string>();
  let reparseCount = 0;
  for (const item of obj.courses) {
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

  const campuses: CampusInfo[] = Array.isArray(obj.campuses)
    ? obj.campuses
        .slice(0, 30)
        .map((cp) => {
          if (!cp || typeof cp !== 'object') return null;
          const r = cp as Record<string, unknown>;
          const code = asSafeStr(r.code, 16);
          const name = asSafeStr(r.name, 40);
          return code && name ? { code, name } : null;
        })
        .filter((x): x is CampusInfo => Boolean(x))
    : [];

  const selectedIds = Array.isArray(obj.selectedIds)
    ? Array.from(
        new Set(
          obj.selectedIds
            .slice(0, 200)
            .map((id) => asSafeStr(id, 100))
            .filter(Boolean),
        ),
      )
    : [];

  const programPlan = sanitizeProgramPlan(obj.programPlan);
  const rawTermCode = asSafeStr(obj.termCode, 32);
  const termCode = /^\d{4}-\d{4}-[1234]$/.test(rawTermCode) ? rawTermCode : undefined;

  return {
    version: typeof obj.version === 'number' && Number.isFinite(obj.version) ? obj.version : 1,
    exportedAt: asSafeStr(obj.exportedAt, 40) || new Date().toISOString(),
    source: 'snapshot',
    termLabel: asSafeStr(obj.termLabel, 100) || '导入快照',
    ...(termCode ? { termCode } : {}),
    batchCode: asSafeStr(obj.batchCode, 64) || undefined,
    batchName: asSafeStr(obj.batchName, 120) || undefined,
    studentCode: asSafeStr(obj.studentCode, 32) || undefined,
    defaultCampus: asSafeStr(obj.defaultCampus, 16) || '1',
    campuses,
    courses,
    selectedIds,
    ...(programPlan ? { programPlan } : {}),
  };
}
