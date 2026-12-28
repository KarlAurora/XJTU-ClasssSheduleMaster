import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
  isPracticeOrInternshipCourse,
  isUnscheduledCourse,
} from '../shared/courseClassification.js';
import {
  applyProgramPlanToCourses,
  classifyPlanScope,
  deriveTrainingPlanFromCatalog,
  inferTargetTermCodeFromTjkc,
  resolveSelectionTermCode,
} from '../shared/programPlan.js';
import {
  sanitizeCourseClass,
  sanitizeSnapshotForSharing,
  validateCatalogSnapshot,
} from '../shared/exporters.js';
import {
  extractBatchTermCodes,
  extractTermCodeFromCourses,
  inferTermCodeFromBatch,
} from '../shared/termCode.js';
import type { CourseClass, MajorProgramPlan } from '../shared/types.js';
import { XjtuCasSession } from '../server/auth/casClient.js';
import { JwxtSchoolCourseClient } from '../server/course/jwxtClient.js';
import {
  normalizeJwxtSchoolCourseRows,
  normalizeJwxtTrainingPlan,
  normalizeJwxtUnscheduledRows,
} from '../server/course/jwxtNormalizer.js';
import { mergeXkfwAndJwxtCourses } from '../server/course/catalogMerger.js';
import {
  normalizeSelectedRecords,
  normalizeXkfwRecords,
} from '../server/course/xkfwNormalizer.js';
import { createApp } from '../server/index.js';
import {
  applyCatalogSync,
  createDefaultWorkspace,
  sanitizeScheduleOverrides,
  sanitizeWorkspaceData,
} from '../src/lib/storage.js';

describe('Issue 1: practice/internship and unscheduled preselected courses', () => {
  it('detects practice/internship courses and unscheduled sessions accurately', () => {
    expect(isPracticeOrInternshipCourse({ courseName: '专业实习' })).toBe(true);
    expect(isPracticeOrInternshipCourse({ courseName: '生产实习' })).toBe(true);
    expect(isPracticeOrInternshipCourse({ courseName: '电工电子实习' })).toBe(true);
    expect(isPracticeOrInternshipCourse({ courseName: '毕业设计(论文)' })).toBe(true);
    expect(isPracticeOrInternshipCourse({ courseName: '软件工程课程设计' })).toBe(true);
    expect(isPracticeOrInternshipCourse({ courseName: '操作系统原理' })).toBe(false);

    expect(isUnscheduledCourse({ sessions: [] })).toBe(true);
    expect(
      isUnscheduledCourse({
        sessions: [
          {
            dayOfWeek: 1,
            startPeriod: 1,
            endPeriod: 2,
            weeks: [1, 2],
            weekText: '1-2周',
            location: '中2-1200',
          },
        ],
      }),
    ).toBe(false);
  });

  it('normalizes preselected practice courses from courseResult.do and enriches from jwxt xswpkc.do', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    const selected = normalizeSelectedRecords(
      [
        {
          teachingClassID: '202520262PRAC300101',
          courseNumber: 'PRAC3001',
          courseName: '专业实习',
          credit: 2,
          campus: '1',
          teachingPlace: '',
          teachingTimeList: [],
        },
        {
          JXBID: '202520262PRAC300201',
          KCH: 'PRAC3002',
          KCM: '生产实习',
          SKJS: '李指导',
          XF: '1.5',
          SKZC: '17-18周',
        },
      ],
      campusMap,
    );

    expect(selected).toHaveLength(2);
    expect(selected[0]).toMatchObject({
      teachingClassId: '202520262PRAC300101',
      courseName: '专业实习',
      isPreselected: true,
      isPracticeCourse: true,
      sessions: [],
      classTime: '时间待定',
    });
    expect(selected[1]).toMatchObject({
      teachingClassId: '202520262PRAC300201',
      courseName: '生产实习',
      teacherName: '李指导',
      credit: 1.5,
      isPreselected: true,
      isPracticeCourse: true,
      sessions: [],
      classTime: '17-18周',
    });

    const unscheduledHints = normalizeJwxtUnscheduledRows([
      {
        JXBID: '202520262PRAC300101',
        KCH: 'PRAC3001',
        KCM: '专业实习',
        SKJS: '王教授',
        SKZC: '19-20周',
        XF: '2.0',
      },
    ]);

    const { courses, stats } = mergeXkfwAndJwxtCourses(selected, [], { unscheduledHints });
    expect(stats.enrichedCount).toBe(1);
    expect(courses[0]).toMatchObject({
      teacherName: '王教授',
      classTime: '19-20周',
      sessions: [],
      isPreselected: true,
      isPracticeCourse: true,
    });
  });

  it('sanitizes scheduleOverrides safely and preserves them across syncs and serialization', () => {
    const dirty = JSON.parse(
      '{"__proto__":{"sessions":[{"dayOfWeek":1,"startPeriod":1,"endPeriod":2,"weeks":[1]}]},"202520262PRAC300101":{"sessions":[{"dayOfWeek":5,"startPeriod":5,"endPeriod":8,"weeks":[17,18],"location":"学院实践基地"}],"teachingPlace":"学院实践基地"},"bad":{"sessions":[]}}',
    );
    const cleaned = sanitizeScheduleOverrides(dirty);
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
    expect(cleaned.bad).toBeUndefined();
    expect(cleaned['202520262PRAC300101']).toMatchObject({
      teachingPlace: '学院实践基地',
      sessions: [
        {
          dayOfWeek: 5,
          startPeriod: 5,
          endPeriod: 8,
          weeks: [17, 18],
          weekText: '17-18周',
          location: '学院实践基地',
        },
      ],
    });

    const ws = createDefaultWorkspace();
    ws.scheduleOverrides = cleaned;
    const restored = sanitizeWorkspaceData(ws);
    expect(restored.scheduleOverrides).toEqual(cleaned);

    const nextSnap = {
      ...ws.catalog,
      source: 'xkfw' as const,
      batchCode: '20262027101',
      termLabel: '2026-2027学年第一学期',
    };
    const synced = applyCatalogSync(ws, nextSnap);
    expect(synced.scheduleOverrides).toEqual(cleaned);
  });

  it('parses slash-delimited practice course schedules directly into timetable sessions and auto-repairs cached records', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    const selected = normalizeSelectedRecords(
      [
        {
          teachingClassID: '202520262ENGI200201',
          courseNumber: 'ENGI2002',
          courseName: '综合工程训练2',
          teacherName: '许鹏国,崔琦',
          credit: 1,
          campus: '1',
          teachingPlace: '1-4周/星期三/第5节-第8节/许鹏国,崔琦/测量室',
          teachingTimeList: [],
        },
      ],
      campusMap,
    );

    expect(selected).toHaveLength(1);
    expect(isUnscheduledCourse(selected[0])).toBe(false);
    expect(selected[0].sessions).toHaveLength(1);
    expect(selected[0].sessions[0]).toMatchObject({
      dayOfWeek: 3,
      startPeriod: 5,
      endPeriod: 8,
      weeks: [1, 2, 3, 4],
      weekText: '1-4周',
      location: '测量室',
    });
    expect(selected[0].classTime).toBe('1-4周 周三 5-8节');
    expect(selected[0].teachingPlace).toBe('测量室');

    // 旧缓存里 sessions 为空、classTime 保存了原始斜杠排课串时，加载时自动重解析修复上课表
    const repaired = sanitizeCourseClass({
      ...selected[0],
      sessions: [],
      classTime: '1-4周/星期三/第5节-第8节/许鹏国,崔琦/测量室',
      teachingPlace: '',
    });
    expect(repaired).not.toBeNull();
    expect(repaired!.sessions).toHaveLength(1);
    expect(repaired!.sessions[0]).toMatchObject({
      dayOfWeek: 3,
      startPeriod: 5,
      endPeriod: 8,
      weeks: [1, 2, 3, 4],
      location: '测量室',
    });
    expect(repaired!.classTime).toBe('1-4周 周三 5-8节');
    expect(repaired!.teachingPlace).toBe('测量室');
  });
});

describe('Issue 2: full major training plan and cross-year FANKC matching', () => {
  const samplePlan = normalizeJwxtTrainingPlan(
    {
      PYFADM: '2024-CS-01',
      PYFAMC: '2024级计算机科学与技术专业培养方案',
      XDLXDM: '01',
      XDLXDM_DISPLAY: '主修',
      ZYDM_DISPLAY: '计算机科学与技术',
      YXDM_DISPLAY: '计算机科学与技术学院',
      XZNJ: '2024',
      ZSYQXF: '160',
    },
    [
      { KZH: 'ROOT_PROF', FKZH: '-1', KZM: '专业教育', KCLBDM_DISPLAY: '专业课程' },
      {
        KZH: 'GRP_CORE',
        FKZH: 'ROOT_PROF',
        KZM: '专业核心课',
        KCXZDM_DISPLAY: '必修',
      },
      {
        KZH: 'GRP_ELEC',
        FKZH: 'ROOT_PROF',
        KZM: '专业方向选修',
        KCXZDM_DISPLAY: '选修',
      },
    ],
    [
      // 本学期（2024级在 2025-2026-2 为大二下 / 第4学期）
      {
        KCH: 'COMP2010',
        KCM: '数据结构与算法',
        XF: '3.5',
        KZH: 'GRP_CORE',
        JHXNDM: '2025-2026',
        JHXQDM: '2',
        XDXNXQ: '4',
        KCXZDM_DISPLAY: '专业必修',
      },
      // 跨学年提前修（计划大三下 2026-2027-2）
      {
        KCH: 'COMP3012',
        KCM: '操作系统原理',
        XF: '3.5',
        KZH: 'GRP_CORE',
        JHXNDM: '2026-2027',
        JHXQDM: '2',
        XDXNXQ: '6',
        KCXZDM_DISPLAY: '专业必修',
      },
      // 跨学年提前修（用相对学年“第4学年 第二学期”表达）
      {
        KCH: 'COMP4102',
        KCM: '编译原理',
        XF: '3.0',
        KZH: 'GRP_ELEC',
        JHXNDM_DISPLAY: '第4学年',
        JHXQDM_DISPLAY: '第二学期',
      },
      // 跨学年补修（计划大一下 第2学期）
      {
        KCH: 'COMP1002',
        KCM: '离散数学基础',
        XF: '3.0',
        KZH: 'GRP_CORE',
        XDXNXQ: '2',
        KCXZDM_DISPLAY: '必修',
      },
      // 同校学年跨学期（计划大二上 2025-2026-1）
      {
        KCH: 'COMP2001',
        KCM: '计算机组成原理',
        XF: '3.0',
        KZH: 'GRP_CORE',
        JHXNDM: '2025-2026',
        JHXQDM: '1',
      },
      // 弹性模块选修（未指定固定学期）
      {
        KCH: 'COMP4188',
        KCM: '可信人工智能前沿',
        XF: '2.0',
        KZH: 'GRP_ELEC',
      },
    ],
  );

  it('normalizes XJTU training plan groups, hierarchy paths, and multi-format planned terms', () => {
    expect(samplePlan.planCode).toBe('2024-CS-01');
    expect(samplePlan.grade).toBe('2024');
    expect(samplePlan.courses).toHaveLength(6);

    const byCode = new Map(samplePlan.courses.map((c) => [c.courseNumber, c]));
    expect(byCode.get('COMP3012')).toMatchObject({
      groupPath: '专业教育 / 专业核心课',
      plannedTermCode: '2026-2027-2',
      plannedSemester: 6,
      courseNature: 'major_required',
      required: true,
    });
    expect(byCode.get('COMP4102')).toMatchObject({
      groupPath: '专业教育 / 专业方向选修',
      plannedTermCode: '2027-2028-2',
      plannedSemester: 8,
      courseNature: 'major_elective',
      required: false,
    });
    expect(byCode.get('COMP1002')).toMatchObject({
      plannedTermCode: '2024-2025-2',
      plannedSemester: 2,
    });

    expect(classifyPlanScope(byCode.get('COMP2010')!, '2025-2026-2', '2024').planScope).toBe(
      'current_term',
    );
    expect(classifyPlanScope(byCode.get('COMP3012')!, '2025-2026-2', '2024').planScope).toBe(
      'advance',
    );
    expect(classifyPlanScope(byCode.get('COMP4102')!, '2025-2026-2', '2024').planScope).toBe(
      'advance',
    );
    expect(classifyPlanScope(byCode.get('COMP1002')!, '2025-2026-2', '2024').planScope).toBe(
      'retake',
    );
    expect(classifyPlanScope(byCode.get('COMP2001')!, '2025-2026-2', '2024').planScope).toBe(
      'cross_term',
    );
    expect(classifyPlanScope(byCode.get('COMP4188')!, '2025-2026-2', '2024').planScope).toBe(
      'in_plan',
    );
  });

  it('promotes cross-year major training-plan courses from jwxt into FANKC without polluting required checklist', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    // 选课系统本学期只返回大二下主修推荐 COMP2010
    const xkfwTjkc = normalizeXkfwRecords(
      [
        {
          courseNumber: 'COMP2010',
          courseName: '数据结构与算法',
          credit: 3.5,
          courseNatureName: '专业必修',
          tcList: [
            {
              teachingClassID: '202520262COMP201001',
              teacherName: '张老师',
              campus: '1',
              teachingPlace: '1-16周 星期一 3-4节 中2-1200',
            },
          ],
        },
      ],
      'TJKC',
      campusMap,
      '1',
    );

    // 教务全校课表包含高年级/低年级本专业方案课（SKBJ 是其他年级班级，不命中计算机2401）以及真正外专业课
    const jwxtRows = normalizeJwxtSchoolCourseRows(
      [
        {
          JXBID: '202520262COMP301201',
          KCH: 'COMP3012',
          KCM: '操作系统原理',
          KXH: '01',
          SKJS: '王老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3.5',
          XXXQDM: '1',
          SKBJ: '计算机2301-2303',
          YPSJDD: '1-16周 星期二 3-4节 主楼B-103',
          SFXGXK: '0',
        },
        {
          JXBID: '202520262COMP410201',
          KCH: 'COMP4102',
          KCM: '编译原理',
          KXH: '01',
          SKJS: '吴老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3.0',
          XXXQDM: '1',
          SKBJ: '计算机2201-2202',
          YPSJDD: '1-16周 星期三 5-6节 西一-302',
          SFXGXK: '0',
        },
        {
          JXBID: '202520262COMP100201',
          KCH: 'COMP1002',
          KCM: '离散数学基础',
          KXH: '01',
          SKJS: '陈老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3.0',
          XXXQDM: '1',
          SKBJ: '计算机2501-2502',
          YPSJDD: '1-16周 星期四 1-2节 中2-2204',
          SFXGXK: '0',
        },
        {
          JXBID: '202520262COMP418801',
          KCH: 'COMP4188',
          KCM: '可信人工智能前沿',
          KXH: '01',
          SKJS: '赵老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '2.0',
          XXXQDM: '1',
          SKBJ: '计算机拔尖2301',
          YPSJDD: '1-16周 星期五 3-4节 中2-3201',
          SFXGXK: '0',
        },
        {
          JXBID: '202520262ECON210401',
          KCH: 'ECON2104',
          KCM: '量化金融导论',
          KXH: '01',
          SKJS: '沈老师',
          KKDWDM_DISPLAY: '经金学院',
          XF: '2.0',
          XXXQDM: '1',
          SKBJ: '金融2301',
          YPSJDD: '1-16周 星期五 9-10节 主楼A-204',
          SFXGXK: '0',
        },
      ],
      '2025-2026-2',
    );

    const { courses, stats } = mergeXkfwAndJwxtCourses(xkfwTjkc, jwxtRows, {
      studentProfile: { className: '计算机2401', grade: '2024', majorName: '计算机科学与技术' },
      programPlan: samplePlan,
      currentTermCode: '2025-2026-2',
    });

    const byId = new Map(courses.map((c) => [c.teachingClassId, c]));

    expect(byId.get('202520262COMP201001')).toMatchObject({
      classType: 'TJKC',
      planScope: 'current_term',
      planGroupName: '专业核心课',
    });
    expect(byId.get('202520262COMP301201')).toMatchObject({
      classType: 'FANKC',
      courseNature: 'major_required',
      planScope: 'advance',
      planGroupName: '专业核心课',
      plannedSemester: 6,
    });
    expect(byId.get('202520262COMP410201')).toMatchObject({
      classType: 'FANKC',
      courseNature: 'major_elective',
      planScope: 'advance',
      planGroupName: '专业方向选修',
      plannedSemester: 8,
    });
    expect(byId.get('202520262COMP100201')).toMatchObject({
      classType: 'FANKC',
      courseNature: 'major_required',
      planScope: 'retake',
      plannedSemester: 2,
    });
    expect(byId.get('202520262COMP418801')).toMatchObject({
      classType: 'FANKC',
      courseNature: 'major_elective',
      planScope: 'in_plan',
    });
    // 外专业课程仍留在 FAWKC
    expect(byId.get('202520262ECON210401')).toMatchObject({
      classType: 'FAWKC',
      courseNature: 'cross_elective',
    });

    expect(stats.jwxtAddedInPlanCount).toBe(4);
    expect(stats.jwxtAddedCrossYearInPlanCount).toBe(3);
    expect(stats.jwxtAddedCrossCount).toBe(1);

    // 默认培养计划必排清单只含本学期主修 COMP2010，不被跨学年 jwxt 方案课污染
    const defaultChecklist = deriveTrainingPlanFromCatalog(courses);
    expect(defaultChecklist.map((e) => e.courseNumber)).toEqual(['COMP2010']);

    // 脱敏分享快照时必须移除个人 programPlan 与“命中培养方案”指纹
    const snap = validateCatalogSnapshot({
      version: 1,
      exportedAt: new Date().toISOString(),
      source: 'xkfw',
      termLabel: '2025-2026-2',
      studentCode: '2243710001',
      campuses: [{ code: '1', name: '兴庆校区' }],
      courses,
      selectedIds: ['202520262COMP201001'],
      programPlan: samplePlan,
    });
    expect(snap.programPlan?.planCode).toBe('2024-CS-01');
    const shared = sanitizeSnapshotForSharing(snap);
    expect(shared.programPlan).toBeUndefined();
    expect(shared.courses.every((c) => !(c.remark || '').includes('命中培养方案'))).toBe(true);
  });

  it('retroactively applies programPlan to existing FAWKC catalog courses via applyProgramPlanToCourses', () => {
    const rawCourses: CourseClass[] = normalizeJwxtSchoolCourseRows(
      [
        {
          JXBID: 'J1',
          KCH: 'COMP3012',
          KCM: '操作系统原理',
          XF: '3.5',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期二 3-4节 主楼B-103',
          SFXGXK: '0',
        },
        {
          JXBID: 'J2',
          KCH: 'ECON2104',
          KCM: '量化金融',
          XF: '2',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期五 9-10节 主楼A-204',
          SFXGXK: '0',
        },
      ],
      '2025-2026-2',
    );
    const res = applyProgramPlanToCourses(rawCourses, samplePlan, '2025-2026-2');
    expect(res.promotedCount).toBe(1);
    expect(res.crossYearCount).toBe(1);
    expect(res.courses[0]).toMatchObject({
      classType: 'FANKC',
      planScope: 'advance',
      courseNature: 'major_required',
    });
    expect(res.courses[1].classType).toBe('FAWKC');
  });

  it('switches mobile role back to student and loads training plan via xsfacx with qxfacx fallback', async () => {
    const cas = new XjtuCasSession();
    cas.jwxtLoggedIn = true;
    vi.spyOn(cas, 'ensureJwxtSso').mockResolvedValue({ ready: true, needsSafetyVerify: false });

    const mkResp = (url: string, bodyObj: unknown) => ({
      status: 200,
      finalUrl: url,
      redirectChain: [url],
      headers: new Headers(),
      bodyBuffer: Buffer.from(''),
      bodyText: JSON.stringify(bodyObj),
    });

    const seenUrls: string[] = [];
    vi.spyOn(cas.http, 'request').mockImplementation(async (url) => {
      seenUrls.push(url);
      if (url.includes('currentUser.do')) {
        return mkResp(url, {
          code: '0',
          datas: {
            userGroups: [
              { roleId: 'mobile-stu', roleName: '移动应用学生', currentRole: true },
              { roleId: 'web-stu', roleName: '学生', currentRole: false },
            ],
          },
        });
      }
      if (url.includes('grpyfacx.do')) {
        return mkResp(url, {
          code: '0',
          datas: {
            grpyfacx: {
              rows: [
                {
                  PYFADM: 'PLAN-MINOR',
                  PYFAMC: '辅修培养方案',
                  XDLXDM: '02',
                  XDLXDM_DISPLAY: '辅修',
                },
                {
                  PYFADM: 'PLAN-MAJOR',
                  PYFAMC: '2024级计算机主修方案',
                  XDLXDM: '01',
                  XDLXDM_DISPLAY: '主修',
                  XZNJ: '2024',
                },
              ],
            },
          },
        });
      }
      if (url.includes('kzcx.do')) {
        return mkResp(url, {
          code: '0',
          datas: {
            kzcx: {
              totalSize: 1,
              rows: [{ KZH: 'G1', FKZH: '-1', KZM: '专业核心课', KCXZDM_DISPLAY: '必修' }],
            },
          },
        });
      }
      if (url.includes('kzkccx.do')) {
        // 模拟部分版本 kzkccx.do 返回空，验证自动回退 kzkccxnddz.do
        return mkResp(url, { code: '0', datas: { kzkccx: { totalSize: 0, rows: [] } } });
      }
      if (url.includes('kzkccxnddz.do')) {
        return mkResp(url, {
          code: '0',
          datas: {
            kzkccxnddz: {
              totalSize: 1,
              rows: [
                {
                  KCH: 'COMP3012',
                  KCM: '操作系统原理',
                  KZH: 'G1',
                  XF: '3.5',
                  JHXNDM: '2026-2027',
                  JHXQDM: '2',
                },
              ],
            },
          },
        });
      }
      return mkResp(url, {});
    });

    const client = new JwxtSchoolCourseClient(cas);
    const result = await client.fetchTrainingPlan();

    expect(seenUrls.some((u) => u.includes('changeAppRole.do'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('setJwCommonAppRole.do'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('kzkccxnddz.do'))).toBe(true);
    expect(result.availablePlans).toHaveLength(2);
    expect(result.plan).toMatchObject({
      planCode: 'PLAN-MAJOR',
      planName: '2024级计算机主修方案',
      grade: '2024',
    });
    expect(result.plan?.courses).toHaveLength(1);
    expect(result.plan?.courses[0].courseNumber).toBe('COMP3012');
  });

  it('falls back to qxfacx public plan catalog when grpyfacx.do returns empty', async () => {
    const cas = new XjtuCasSession();
    cas.jwxtLoggedIn = true;
    vi.spyOn(cas, 'ensureJwxtSso').mockResolvedValue({ ready: true, needsSafetyVerify: false });

    const mkResp = (url: string, bodyObj: unknown) => ({
      status: 200,
      finalUrl: url,
      redirectChain: [url],
      headers: new Headers(),
      bodyBuffer: Buffer.from(''),
      bodyText: JSON.stringify(bodyObj),
    });

    vi.spyOn(cas.http, 'request').mockImplementation(async (url) => {
      if (url.includes('grpyfacx.do')) {
        return mkResp(url, { code: '0', datas: { grpyfacx: { rows: [] } } });
      }
      if (url.includes('qxpyfacxzl.do')) {
        return mkResp(url, {
          code: '0',
          datas: {
            qxpyfacxzl: {
              rows: [
                {
                  PYFADM: 'PUB-2024-CS',
                  PYFAMC: '2024级计算机科学与技术主修方案',
                  ZYDM_DISPLAY: '计算机科学与技术',
                  NJDM: '2024',
                },
              ],
            },
          },
        });
      }
      if (url.includes('kzcx.do')) {
        return mkResp(url, {
          code: '0',
          datas: { kzcx: { totalSize: 1, rows: [{ KZH: 'G1', FKZH: '-1', KZM: '专业必修课' }] } },
        });
      }
      if (url.includes('kzkccx.do')) {
        return mkResp(url, {
          code: '0',
          datas: {
            kzkccx: {
              totalSize: 1,
              rows: [{ KCH: 'COMP4102', KCM: '编译原理', KZH: 'G1', XF: '3', XDXNXQ: '6' }],
            },
          },
        });
      }
      return mkResp(url, {});
    });

    const client = new JwxtSchoolCourseClient(cas);
    const result = await client.fetchTrainingPlan({
      studentProfile: { majorName: '计算机科学与技术', grade: '2024' },
    });
    expect(result.plan?.planCode).toBe('PUB-2024-CS');
    expect(result.plan?.courses[0]).toMatchObject({
      courseNumber: 'COMP4102',
      plannedSemester: 6,
      plannedTermCode: '2026-2027-2',
    });
  });

  it('protects GET /api/jwxt/training-plan behind CSRF header middleware', async () => {
    const app = createApp();
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const noHeaderResp = await fetch(`http://127.0.0.1:${port}/api/jwxt/training-plan`);
      expect(noHeaderResp.status).toBe(403);

      const withHeaderResp = await fetch(`http://127.0.0.1:${port}/api/jwxt/training-plan`, {
        headers: { 'X-XJTU-Planner': '1' },
      });
      // 未登录时返回 500 业务提示，而非 404
      expect(withHeaderResp.status).toBe(500);
      const body = (await withHeaderResp.json()) as { error?: string };
      expect(body.error).toContain('尚未登录');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('classifies planScope against the target selection semester (never currentTerm) and heals stale caches', () => {
    // 1) 兼容更多西交选课批次命名格式
    expect(extractBatchTermCodes('2025-2026春季本科生选课', '')).toEqual(['2025-2026-2']);
    expect(extractBatchTermCodes('2025-2026(2)预选', '')).toEqual(['2025-2026-2']);
    expect(extractBatchTermCodes('2025-2026下学期选课', '')).toEqual(['2025-2026-2']);
    expect(extractBatchTermCodes('2026春本科生正选', '')).toEqual(['2025-2026-2']);
    expect(extractBatchTermCodes('2026秋本科生选课', '')).toEqual(['2026-2027-1']);

    // 2) 当批次名无年份、批次号为 UUID、教务当前学期仍是上学期 2025-2026-1（大二上）时，
    //    应从 xkfw 教学班号（202520262...）识别出选课目标学期 2025-2026-2（大二下），绝不误落回大二上
    const terms = [
      { code: '2025-2026-2', name: '2025-2026学年 第二学期' },
      { code: '2025-2026-1', name: '2025-2026学年 第一学期' },
    ];
    const xkfwSpringCourses: CourseClass[] = [
      {
        teachingClassId: '202520262ENGI200201',
        courseNumber: 'ENGI2002',
        courseKey: 'ENGI2002',
        courseName: '综合工程训练2',
        teacherName: '许鹏国,崔琦',
        credit: 1,
        classType: 'TJKC',
        courseTypeName: '专业必修',
        dataSource: 'xkfw',
        campus: '1',
        campusName: '兴庆校区',
        teachingPlace: '测量室',
        classTime: '1-4周 周三 5-8节',
        sessions: [
          {
            dayOfWeek: 3,
            startPeriod: 5,
            endPeriod: 8,
            weeks: [1, 2, 3, 4],
            weekText: '1-4周',
            location: '测量室',
          },
        ],
        isPreselected: true,
      },
      {
        teachingClassId: '202520262COMP201001',
        courseNumber: 'COMP2010',
        courseKey: 'COMP2010',
        courseName: '数据结构与算法',
        teacherName: '张老师',
        credit: 3.5,
        classType: 'TJKC',
        courseTypeName: '专业必修',
        dataSource: 'xkfw',
        campus: '1',
        campusName: '兴庆校区',
        teachingPlace: '中2-1200',
        classTime: '1-16周 周一 3-4节',
        sessions: [
          {
            dayOfWeek: 1,
            startPeriod: 3,
            endPeriod: 4,
            weeks: [1, 2, 3, 4],
            weekText: '1-4周',
            location: '中2-1200',
          },
        ],
      },
    ];

    expect(extractTermCodeFromCourses(xkfwSpringCourses)).toBe('2025-2026-2');
    expect(
      inferTermCodeFromBatch('本科生第一轮选课', 'a9f82c1d-uuid', terms, '2025-2026-1', xkfwSpringCourses),
    ).toBe('2025-2026-2');

    const planWithEngi: MajorProgramPlan = {
      ...samplePlan,
      courses: [
        ...samplePlan.courses,
        {
          courseNumber: 'ENGI2002',
          courseName: '综合工程训练2',
          credit: 1,
          groupName: '实践环节',
          plannedTermCode: '2025-2026-2',
          plannedSemester: 4,
          plannedTermLabel: '大二下 · 2025-2026学年第二学期',
          courseNature: 'major_required',
          required: true,
        },
      ],
    };

    // 3) 即使教学班号也不带年份，也应根据本轮 TJKC 众数反推出选课目标学期 2025-2026-2
    const opaqueTjkc = xkfwSpringCourses.map((c, idx) => ({
      ...c,
      teachingClassId: `OPAQUE-${idx + 1}`,
    }));
    expect(inferTargetTermCodeFromTjkc(opaqueTjkc, planWithEngi)).toBe('2025-2026-2');
    expect(
      resolveSelectionTermCode({
        batchName: '本科生选课',
        batchCode: 'uuid-only',
        courses: opaqueTjkc,
        programPlan: planWithEngi,
      }),
    ).toBe('2025-2026-2');

    // 4) mergeXkfwAndJwxtCourses 中 TJKC 及其 FANKC 平行班永远是 current_term（绝不误标跨学期）
    const jwxtParallelAndCross = normalizeJwxtSchoolCourseRows(
      [
        {
          JXBID: '202520262ENGI200202',
          KCH: 'ENGI2002',
          KCM: '综合工程训练2',
          KXH: '02',
          SKJS: '李指导',
          XF: '1',
          XXXQDM: '1',
          YPSJDD: '5-8周/星期三/第5节-第8节/李指导/测量室',
          SFXGXK: '0',
        },
        {
          JXBID: '202520262COMP200101',
          KCH: 'COMP2001',
          KCM: '计算机组成原理',
          KXH: '01',
          SKJS: '周老师',
          XF: '3',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期二 1-2节 中2-1200',
          SFXGXK: '0',
        },
      ],
      '2025-2026-2',
    );
    const merged = mergeXkfwAndJwxtCourses(xkfwSpringCourses, jwxtParallelAndCross, {
      programPlan: planWithEngi,
      currentTermCode: '2025-2026-2',
    });
    const mergedById = new Map(merged.courses.map((c) => [c.teachingClassId, c]));
    expect(mergedById.get('202520262ENGI200201')?.planScope).toBe('current_term');
    expect(mergedById.get('202520262ENGI200202')).toMatchObject({
      classType: 'FANKC',
      planScope: 'current_term',
      teachingPlace: '测量室',
    });
    // 真正的大二上课程 COMP2001 在大二下选课中才是 cross_term
    expect(mergedById.get('202520262COMP200101')).toMatchObject({
      classType: 'FANKC',
      planScope: 'cross_term',
    });
    expect(merged.stats.jwxtAddedCrossYearInPlanCount).toBe(1);

    // 5) sanitizeWorkspaceData 自动修复旧缓存里被误标为「跨学期 · 大二下」的本轮 TJKC 课程与未解析斜杠排课串
    const staleWorkspace = createDefaultWorkspace({
      version: 1,
      exportedAt: new Date().toISOString(),
      source: 'xkfw',
      termLabel: '本科生预选',
      batchCode: 'uuid-batch',
      batchName: '本科生预选',
      campuses: [{ code: '1', name: '兴庆校区' }],
      courses: [
        {
          ...xkfwSpringCourses[0],
          sessions: [],
          classTime: '1-4周/星期三/第5节-第8节/许鹏国,崔琦/测量室',
          teachingPlace: '',
          planScope: 'cross_term',
          planTermLabel: '大二下 · 2025-2026学年第二学期',
        },
        {
          ...xkfwSpringCourses[1],
          planScope: 'cross_term',
        },
        {
          ...mergedById.get('202520262COMP200101')!,
          planScope: 'current_term', // 旧缓存误以大二上为当前学期导致大二上被标成 current_term
        },
      ],
      selectedIds: ['202520262ENGI200201'],
      programPlan: planWithEngi,
    });

    const healed = sanitizeWorkspaceData(staleWorkspace);
    expect(healed.catalog.termCode).toBe('2025-2026-2');
    const healedById = new Map(healed.catalog.courses.map((c) => [c.teachingClassId, c]));
    expect(healedById.get('202520262ENGI200201')).toMatchObject({
      planScope: 'current_term',
      classTime: '1-4周 周三 5-8节',
      teachingPlace: '测量室',
    });
    expect(healedById.get('202520262ENGI200201')?.sessions).toHaveLength(1);
    expect(healedById.get('202520262COMP201001')?.planScope).toBe('current_term');
    expect(healedById.get('202520262COMP200101')?.planScope).toBe('cross_term');
  });
});

// 保留类型导出验证
export type _PlanCheck = MajorProgramPlan;
