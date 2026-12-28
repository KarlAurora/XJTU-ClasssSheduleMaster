import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
  isPracticeOrInternshipCourse,
  isUnscheduledCourse,
} from '../shared/courseClassification.js';
import { deriveTrainingPlanFromCatalog } from '../shared/demoData.js';
import {
  sanitizeSnapshotForSharing,
  validateCatalogSnapshot,
} from '../shared/exporters.js';
import {
  applyProgramPlanToCourses,
  classifyPlanScope,
} from '../shared/programPlan.js';
import type { CourseClass, MajorProgramPlan } from '../shared/types.js';
import { XjtuCasSession } from '../server/auth/casClient.js';
import {
  JwxtSchoolCourseClient,
  mergeXkfwAndJwxtCourses,
  normalizeJwxtSchoolCourseRows,
  normalizeJwxtTrainingPlan,
  normalizeJwxtUnscheduledRows,
} from '../server/course/jwxtClient.js';
import {
  normalizeSelectedRecords,
  normalizeXkfwRecords,
} from '../server/course/xkfwClient.js';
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
});

// 保留类型导出验证
export type _PlanCheck = MajorProgramPlan;
