import { describe, expect, it } from 'vitest';
import { createDemoSnapshot } from '../shared/demoData';
import {
  exportToWakeUpCSV,
  exportToWakeUpSchedule,
  formatWakeUpCsvWeeks,
  splitWeeksIntoWakeUpSpans,
  type WakeUpWeekSpan,
} from '../shared/exporters';
import { XJTU_BELL_SCHEDULE, type CourseClass } from '../shared/types';

function expandSpansToWeeks(spans: WakeUpWeekSpan[]): number[] {
  const result: number[] = [];
  for (const span of spans) {
    for (let w = span.startWeek; w <= span.endWeek; w++) {
      if (span.type === 1 && w % 2 === 0) continue;
      if (span.type === 2 && w % 2 === 1) continue;
      result.push(w);
    }
  }
  return result;
}

describe('WakeUp week span compression', () => {
  it('compresses continuous, odd, even, single, and mixed week sets accurately', () => {
    expect(splitWeeksIntoWakeUpSpans([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])).toEqual([
      { startWeek: 1, endWeek: 16, type: 0 },
    ]);
    expect(formatWakeUpCsvWeeks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])).toBe('1-16');

    expect(splitWeeksIntoWakeUpSpans([1, 3, 5, 7, 9, 11, 13, 15])).toEqual([
      { startWeek: 1, endWeek: 15, type: 1 },
    ]);
    expect(formatWakeUpCsvWeeks([1, 3, 5, 7, 9, 11, 13, 15])).toBe('1-15单');

    expect(splitWeeksIntoWakeUpSpans([2, 4, 6, 8, 10, 12, 14, 16])).toEqual([
      { startWeek: 2, endWeek: 16, type: 2 },
    ]);
    expect(formatWakeUpCsvWeeks([2, 4, 6, 8, 10, 12, 14, 16])).toBe('2-16双');

    expect(splitWeeksIntoWakeUpSpans([3])).toEqual([{ startWeek: 3, endWeek: 3, type: 0 }]);
    expect(formatWakeUpCsvWeeks([3])).toBe('3');

    expect(formatWakeUpCsvWeeks([1, 2, 3, 4, 5, 7, 9, 11])).toBe('1-5、7-11单');
    expect(formatWakeUpCsvWeeks([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16])).toBe('1-8、10-16');
    expect(formatWakeUpCsvWeeks([1, 3, 4, 5, 6])).toBe('1、3-6');
    expect(formatWakeUpCsvWeeks([1, 4, 7])).toBe('1、4、7');
  });

  it('preserves exact week-set roundtrip equivalence across irregular schedules and filters invalid entries', () => {
    const cases: number[][] = [
      [1, 3],
      [2, 4],
      [1, 3, 5, 6, 7, 8],
      [1, 2, 4, 6, 8, 9, 10],
      [1, 2, 4, 5, 8, 11, 13, 15, 16],
      [2, 3, 5, 7, 9, 12, 14, 16, 18, 20],
      [16, 1, 1, 3, 2, -5, 0, 99, Number.NaN],
    ];

    for (const raw of cases) {
      const expected = Array.from(
        new Set(raw.filter((w) => Number.isInteger(w) && w >= 1 && w <= 30)),
      ).sort((a, b) => a - b);
      const spans = splitWeeksIntoWakeUpSpans(raw);
      const expanded = expandSpansToWeeks(spans);
      expect(expanded).toEqual(expected);
    }
  });
});

describe('WakeUp .wakeup_schedule exporter', () => {
  const demo = createDemoSnapshot();
  const byId = new Map(demo.courses.map((c) => [c.teachingClassId, c]));

  it('exports valid 5-line NDJSON matching WakeUp 6.x schema with XJTU winter and summer bell tables', () => {
    const os = byId.get('202520262COMP301201')!;
    const db = byId.get('202520262COMP303501')!;

    const winterOut = exportToWakeUpSchedule('主选方案 A', [os, db], '2026-3-2', 'winter');
    const lines = winterOut.split('\n');
    expect(lines).toHaveLength(5);

    const timeTable = JSON.parse(lines[0]);
    const timeDetails = JSON.parse(lines[1]);
    const table = JSON.parse(lines[2]);
    const courseBases = JSON.parse(lines[3]);
    const courseDetails = JSON.parse(lines[4]);

    expect(timeTable).toMatchObject({
      id: 1,
      name: '西交冬春作息',
      courseLen: 50,
      sameLen: true,
      sameBreakLen: false,
      theBreakLen: 10,
    });

    expect(timeDetails).toHaveLength(30);
    expect(timeDetails[0]).toEqual({
      node: 1,
      startTime: XJTU_BELL_SCHEDULE.winter[0].start,
      endTime: XJTU_BELL_SCHEDULE.winter[0].end,
      timeTable: 1,
    });
    expect(timeDetails[4]).toEqual({
      node: 5,
      startTime: '14:00',
      endTime: '14:50',
      timeTable: 1,
    });
    expect(timeDetails[29]).toEqual({
      node: 30,
      startTime: '00:00',
      endTime: '00:00',
      timeTable: 1,
    });

    expect(table).toMatchObject({
      id: 1,
      tableName: '主选方案 A',
      startDate: '2026-03-02',
      maxWeek: 20,
      nodes: 11,
      timeTable: 1,
      type: 0,
      showTime: true,
      sundayFirst: false,
      courseTextColor: -1,
      textColor: -16777216,
      strokeColor: -2130706433,
      widgetCourseTextColor: -1,
      widgetTextColor: -16777216,
      widgetStrokeColor: -2130706433,
    });

    expect(courseBases).toHaveLength(2);
    expect(courseBases[0]).toMatchObject({
      id: 1,
      courseName: os.courseName,
      credit: os.credit,
      tableId: 1,
    });
    expect(courseBases[0].color).toMatch(/^#ff[0-9a-f]{6}$/);

    const baseIds = new Set(courseBases.map((c: { id: number }) => c.id));
    expect(courseDetails.length).toBeGreaterThanOrEqual(2);
    for (const detail of courseDetails) {
      expect(baseIds.has(detail.id)).toBe(true);
      expect(detail.tableId).toBe(1);
      expect(detail.ownTime).toBe(false);
      expect(detail.startTime).toBe('');
      expect(detail.endTime).toBe('');
      expect(detail.level).toBe(0);
      expect(detail.step).toBeGreaterThanOrEqual(1);
    }

    // 验证夏秋作息表下午第 5 节为 14:30
    const summerOut = exportToWakeUpSchedule('夏秋方案', [db], '2026-08-31', 'summer');
    const summerLines = summerOut.split('\n');
    expect(JSON.parse(summerLines[0]).name).toBe('西交夏秋作息');
    expect(JSON.parse(summerLines[1])[4]).toMatchObject({
      node: 5,
      startTime: '14:30',
      endTime: '15:20',
    });
  });

  it('handles multi-segment weeks, weekend auto-display, unscheduled courses, duplicate campus prefixes, and newline sanitization', () => {
    const base = byId.get('202520262COMP301201')!;
    const mixedCourse: CourseClass = {
      ...base,
      teachingClassId: 'MIXED-01',
      courseName: '工程实践\r\n专题',
      teacherName: '张老师\n李老师',
      campusName: '兴庆校区',
      sessions: [
        {
          dayOfWeek: 6,
          startPeriod: 3,
          endPeriod: 5,
          weeks: [1, 2, 3, 4, 6, 8, 10, 22],
          weekText: '1-4,6-10(双),22周',
          location: '兴庆校区 工程坊A201',
        },
      ],
    };
    const unscheduledPractice: CourseClass = {
      ...base,
      teachingClassId: 'PRAC-01',
      courseName: '认识实习',
      sessions: [],
      isPracticeCourse: true,
    };

    const output = exportToWakeUpSchedule(
      '方案\r\n含换行',
      [mixedCourse, unscheduledPractice],
      '2026-02-31',
      'winter',
      { showWeekend: false },
    );

    const lines = output.split('\n');
    expect(lines).toHaveLength(5);

    const table = JSON.parse(lines[2]);
    const bases = JSON.parse(lines[3]);
    const details = JSON.parse(lines[4]);

    // 非法日期回退到默认开学周一；周六有课自动开启 showSat；周次到 22 自动扩展 maxWeek
    expect(table.startDate).toBe('2026-03-02');
    expect(table.tableName).toBe('方案 含换行');
    expect(table.showSat).toBe(true);
    expect(table.showSun).toBe(false);
    expect(table.maxWeek).toBe(22);

    // 未排节次的实践课不会产生孤立 CourseBaseBean
    expect(bases).toHaveLength(1);
    expect(bases[0].courseName).toBe('工程实践 专题');

    // [1,2,3,4, 6,8,10, 22] 拆分为 3 条 CourseDetailBean 并共享同一 id
    expect(details).toHaveLength(3);
    expect(details.map((d: { id: number }) => d.id)).toEqual([1, 1, 1]);
    expect(details[0]).toMatchObject({
      day: 6,
      startNode: 3,
      step: 3,
      startWeek: 1,
      endWeek: 4,
      type: 0,
      room: '兴庆校区 工程坊A201', // 不重复拼接兴庆校区
      teacher: '张老师 李老师',
    });
    expect(details[1]).toMatchObject({ startWeek: 6, endWeek: 10, type: 2 });
    expect(details[2]).toMatchObject({ startWeek: 22, endWeek: 22, type: 0 });
  });
});

describe('WakeUp official 7-column CSV exporter', () => {
  const demo = createDemoSnapshot();
  const base = demo.courses[0];

  it('exports UTF-8 BOM CSV strictly matching WakeUp template header, non-empty fallbacks, and week syntax', () => {
    const courses: CourseClass[] = [
      {
        ...base,
        teachingClassId: 'CSV-1',
        courseName: '=高等数学,A类"强基"',
        teacherName: '张三, 李四',
        campusName: '兴庆校区',
        sessions: [
          {
            dayOfWeek: 1,
            startPeriod: 1,
            endPeriod: 2,
            weeks: [1, 2, 3, 4, 5, 7, 9, 11],
            weekText: '1-5,7-11(单)',
            location: '中2-1200,东侧',
          },
        ],
      },
      {
        ...base,
        teachingClassId: 'CSV-2',
        courseName: '安全教育',
        teacherName: '',
        campusName: '',
        sessions: [
          {
            dayOfWeek: 5,
            startPeriod: 9,
            endPeriod: 9,
            weeks: [3],
            weekText: '第3周',
            location: '',
          },
        ],
      },
      {
        ...base,
        teachingClassId: 'CSV-UNSCHED',
        courseName: '生产实习',
        sessions: [],
      },
    ];

    const csv = exportToWakeUpCSV(courses);
    expect(csv.startsWith('\uFEFF')).toBe(true);

    const rawLines = csv.slice(1).split('\r\n');
    expect(rawLines).toHaveLength(3);
    expect(rawLines[0]).toBe('课程名称,星期,开始节数,结束节数,老师,地点,周数');

    const row1 = rawLines[1].split(',');
    expect(row1).toEqual([
      '高等数学，A类”强基”',
      '1',
      '1',
      '2',
      '张三、李四',
      '兴庆校区 中2-1200，东侧',
      '1-5、7-11单',
    ]);

    const row2 = rawLines[2].split(',');
    expect(row2).toEqual(['安全教育', '5', '9', '9', '无', '无', '3']);
  });
});
