import type {
  CatalogSnapshot,
  CourseClass,
  PlanSelection,
  SeasonSchedule,
} from './types.js';
import { XJTU_BELL_SCHEDULE } from './types.js';
import { hasTimeConflict } from './conflictEngine.js';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function escapeICS(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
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
  ];

  let seq = 0;
  for (const c of classes) {
    for (const s of c.sessions) {
      const startTime = bell[s.startPeriod - 1]?.start ?? '08:00';
      const endTime = bell[s.endPeriod - 1]?.end ?? '09:50';

      for (const week of s.weeks) {
        seq++;
        const offsetDays = (week - 1) * 7 + (s.dayOfWeek - 1);
        const eventDate = new Date(baseMonday.getTime());
        eventDate.setDate(baseMonday.getDate() + offsetDays);

        const uid = `${c.teachingClassId}-w${week}-d${s.dayOfWeek}-p${s.startPeriod}-${seq}@xjtu-schedule-master`;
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
  return lines.join('\r\n');
}

export interface CourseGeniusConfig {
  course: string[][];
  delcourses: string[][];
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
  const preselectedIds = new Set(preselectedClasses.map((c) => c.teachingClassId));

  for (const sel of selections) {
    const c = courseMap.get(sel.teachingClassId);
    if (!c) continue;
    // 跳过手动自建课程以及系统中本来就已选中的课程
    if (c.classType === 'MANUAL' || preselectedIds.has(c.teachingClassId)) continue;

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
    const toDelete = preselectedClasses
      .filter(
        (pre) =>
          pre.teachingClassId !== c.teachingClassId &&
          (pre.courseKey === c.courseKey || hasTimeConflict(c, pre)),
      )
      .map((pre) => pre.teachingClassId);

    delcourses.push(toDelete);
  }

  return { course, delcourses };
}

export function validateCatalogSnapshot(raw: unknown): CatalogSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('快照文件格式无效：不是有效的 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.courses)) {
    throw new Error('快照文件缺少 courses 课程数组');
  }
  return {
    version: typeof obj.version === 'number' ? obj.version : 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    source: 'snapshot',
    termLabel: typeof obj.termLabel === 'string' ? obj.termLabel : '导入快照',
    batchCode: typeof obj.batchCode === 'string' ? obj.batchCode : undefined,
    batchName: typeof obj.batchName === 'string' ? obj.batchName : undefined,
    studentCode: typeof obj.studentCode === 'string' ? obj.studentCode : undefined,
    defaultCampus: typeof obj.defaultCampus === 'string' ? obj.defaultCampus : '1',
    campuses: Array.isArray(obj.campuses) ? (obj.campuses as CatalogSnapshot['campuses']) : [],
    courses: obj.courses as CourseClass[],
    selectedIds: Array.isArray(obj.selectedIds) ? (obj.selectedIds as string[]) : [],
  };
}
