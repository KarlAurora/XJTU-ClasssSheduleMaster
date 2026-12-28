import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  classifyCourseNature,
  extractPeTier,
  extractSportNameFromText,
  formatPeGroupName,
  isPhysicalEducationCourse,
  resolveCourseNature,
  stripSportSuffix,
} from '../shared/courseClassification';
import { computeCreditSummary } from '../shared/conflictEngine';
import {
  exportToICS,
  sanitizeFilename,
  sanitizeSnapshotForSharing,
  validateCatalogSnapshot,
} from '../shared/exporters';
import { parseTeachingPlaceString } from '../shared/scheduleParser';
import { createDemoSnapshot } from '../shared/demoData';
import { deriveTrainingPlanFromCatalog } from '../shared/programPlan';
import { inferTermCodeFromBatch } from '../shared/termCode';
import {
  createDefaultWorkspace,
  hasIndexedDbCatalogHint,
  sanitizeWorkspaceData,
  saveWorkspaceSplit,
  type WorkspaceSaveRefs,
} from '../src/lib/storage';
import { encryptCasPassword } from '../server/auth/crypto';
import { normalizeXkfwRecords } from '../server/course/xkfwNormalizer';
import { JwxtSchoolCourseClient } from '../server/course/jwxtClient';
import {
  buildJwxtQuerySetting,
  mapCampusToJwxtCode,
  normalizeJwxtSchoolCourseRows,
} from '../server/course/jwxtNormalizer';
import { mergeXkfwAndJwxtCourses } from '../server/course/catalogMerger';
import { XjtuCasSession } from '../server/auth/casClient';
import { CookieJar } from '../server/http/cookieJar';
import {
  assertSafeXjtuUrl,
  isAllowedLocalHost,
  isAllowedLocalOrigin,
  isSafeCookieDomain,
  parseSafePort,
  sanitizeErrorMessage,
} from '../server/security';
import { createApp } from '../server/index';

describe('Course nature classification (专业必修/选修 & 通识核心/选修)', () => {
  it('distinguishes 专业必修 vs 专业选修 even when generic pool typeName is present', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    const raw = [
      {
        courseNumber: 'COMP3012',
        courseName: '操作系统原理',
        credit: 3.5,
        typeName: '方案内课程', // 泛化池名不应掩盖真实的 courseNatureName
        courseNatureName: '专业必修',
        tcList: [
          {
            teachingClassID: 'TC-REQ-1',
            teacherName: '张老师',
            campus: '1',
            teachingPlace: '1-16周 星期一 3-4节 中2-1200',
          },
        ],
      },
      {
        courseNumber: 'COMP4102',
        courseName: '编译原理',
        credit: 3,
        typeName: '方案内课程',
        courseNatureName: '专业方向选修',
        tcList: [
          {
            teachingClassID: 'TC-ELEC-1',
            teacherName: '吴老师',
            campus: '1',
            teachingPlace: '1-16周 星期二 3-4节 西一-302',
          },
        ],
      },
      {
        courseNumber: 'COMP4199',
        courseName: '前沿研讨',
        credit: 2,
        typeName: 'TJKC',
        sfxx: '1', // 布尔/标记字段：是否选修=1 -> 专业选修
        tcList: [
          {
            teachingClassID: 'TC-ELEC-2',
            teacherName: '李老师',
            campus: '1',
            teachingPlace: '1-16周 星期五 3-4节 中2-1204',
          },
        ],
      },
    ];

    const list = normalizeXkfwRecords(raw, 'FANKC', campusMap, '1');
    expect(list[0].courseNature).toBe('major_required');
    expect(list[1].courseNature).toBe('major_elective');
    expect(list[2].courseNature).toBe('major_elective');
  });

  it('distinguishes 通识核心 (07) vs 通识选修 (06/08) via codes, names, and dictionary maps', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    const dictMaps = new Map([
      [
        'XGXKLB',
        new Map([
          ['07', '基础通识类核心课'],
          ['06', '基础通识类选修课'],
          ['08', '钱学森学院特色课'],
        ]),
      ],
    ]);

    const raw = [
      {
        teachingClassID: 'GE-CORE-1',
        courseNumber: 'CORE1015',
        courseName: '音乐鉴赏',
        teacherName: '韩老师',
        credit: 2,
        campus: '1',
        xgxklb: '07',
        teachingTimeList: [{ weekName: '1-16周', dayOfWeek: '3', beginSection: '9', endSection: '10', teachingPlace: '宪梓堂' }],
      },
      {
        teachingClassID: 'GE-ELEC-1',
        courseNumber: 'GENL2088',
        courseName: '长安历史文化',
        teacherName: '秦老师',
        credit: 2,
        campus: '1',
        xgxklb: '06',
        teachingTimeList: [{ weekName: '1-16周', dayOfWeek: '1', beginSection: '9', endSection: '10', teachingPlace: '主楼A-103' }],
      },
      {
        teachingClassID: 'GE-UNKNOWN-1',
        courseNumber: 'XXXX1001',
        courseName: '未标注类别的通识课',
        teacherName: '王老师',
        credit: 2,
        campus: '1',
        courseTypeName: '基础通识',
        teachingTimeList: [{ weekName: '1-16周', dayOfWeek: '5', beginSection: '9', endSection: '10', teachingPlace: '教二-100' }],
      },
    ];

    const list = normalizeXkfwRecords(raw, 'XGXK', campusMap, '1', dictMaps);
    expect(list[0].courseNature).toBe('general_core');
    expect(list[1].courseNature).toBe('general_elective');
    expect(list[2].courseNature).toBe('unknown');

    // 手动覆盖优先级高于自动识别
    expect(resolveCourseNature(list[2], { [list[2].courseKey]: 'general_core' })).toBe(
      'general_core',
    );
  });

  it('computes granular byNature credit summary accurately', () => {
    const demo = createDemoSnapshot();
    const byId = new Map(demo.courses.map((c) => [c.teachingClassId, c]));
    const summary = computeCreditSummary([
      byId.get('202520262COMP301201')!, // 专业必修 3.5
      byId.get('202520262COMP410201')!, // 专业选修 3.0
      byId.get('202520262CORE101501')!, // 通识核心 2.0
      byId.get('202520262GENL208801')!, // 通识选修 2.0
      byId.get('202520262PHYS320801')!, // 跨专业选修 2.0
      byId.get('202520262PE100401')!,   // 公共/体育必修 1.0
    ]);
    expect(summary.byNature.major_required).toBe(3.5);
    expect(summary.byNature.major_elective).toBe(3);
    expect(summary.byNature.general_core).toBe(2);
    expect(summary.byNature.general_elective).toBe(2);
    expect(summary.byNature.cross_elective).toBe(2);
    expect(summary.byNature.public_required).toBe(1);
    expect(summary.total).toBe(13.5);
  });

  it('keeps unknown honest when TJKC has no nature clue', () => {
    const res = classifyCourseNature({
      classType: 'TJKC',
      courseTypeName: '主修推荐',
      courseNumber: 'COMP9999',
    });
    expect(res.nature).toBe('unknown');
  });

  it('classifies PE courses accurately without mislabeling them as major_elective or cross_elective', () => {
    // 1) 大学体育I-IV 即便系统标注「体育选修/体育限选」，仍应为公共体育必修 (public_required)，绝非专业选修
    const reqPe = classifyCourseNature({
      classType: 'TYKC',
      courseNumber: 'PHED1004',
      courseName: '大学体育IV-羽毛球',
      courseNatureName: '体育限选',
      departmentName: '体育学院',
      sportName: '羽毛球',
    });
    expect(reqPe.nature).toBe('public_required');

    // 2) 高年级体育俱乐部/体育拓展显式标注选修时归为 general_elective（而非 major_elective）
    const elecPe = classifyCourseNature({
      classType: 'TYKC',
      courseNumber: 'PHED2018',
      courseName: '体育俱乐部-网球',
      courseNatureName: '体育选修',
      departmentName: '体育学院',
      sportName: '网球',
    });
    expect(elecPe.nature).toBe('general_elective');

    // 3) 体育学院开设的校公选通识课（带 XGXKLBDM 06/07）应保留在 XGXK，不误判为 TYKC
    expect(
      isPhysicalEducationCourse({
        courseNumber: 'GENL3020',
        courseName: '奥林匹克运动与文化',
        departmentName: '体育学院',
        publicCourseTypeCode: '06',
        publicCourseTypeName: '基础通识类选修课',
        isPublicElective: true,
      }),
    ).toBe(false);

    // 4) 非体育院系含「体育」字样的专业课（如经金学院体育经济学）不误判为 TYKC
    expect(
      isPhysicalEducationCourse({
        courseNumber: 'ECON2201',
        courseName: '体育经济学',
        departmentName: '经济与金融学院',
      }),
    ).toBe(false);

    // 5) 西交标准 体育-1 ~ 体育-4（PHED109050 ~ PHED109350）不截断序号、正确提取专项并按 体育1~体育4 归组
    expect(stripSportSuffix('体育-1')).toBe('体育-1');
    expect(stripSportSuffix('体育-4-羽毛球', '羽毛球')).toBe('体育-4');
    expect(stripSportSuffix('体育-4-羽毛球')).toBe('体育-4');
    expect(extractSportNameFromText('体育-1')).toBe('');
    expect(extractSportNameFromText('体育-4-羽毛球')).toBe('羽毛球');
    expect(extractSportNameFromText('体育-1(篮球)')).toBe('篮球');
    expect(extractPeTier('PHED109050', '体育-1')).toBe(1);
    expect(extractPeTier('PHED109150', '体育-2')).toBe(2);
    expect(extractPeTier('PHED109250', '体育-3')).toBe(3);
    expect(extractPeTier('PHED109350', '体育-4')).toBe(4);
    expect(extractPeTier('PHED900150', '长跑')).toBeNull();
    expect(formatPeGroupName('PHED109050', '体育-1-篮球', '篮球')).toBe('体育1');
    expect(formatPeGroupName('PHED109350', '体育-4-羽毛球', '羽毛球')).toBe('体育4');
    expect(formatPeGroupName('PHED900150', '长跑')).toBe('长跑');
  });
});

describe('JWXT full-school cross-selection parser & normalizer', () => {
  it('parses diverse jwxt YPSJDD time/location string formats', () => {
    // 1) 地点前置 + 无显式周次
    const s1 = parseTeachingPlaceString('兴庆校区 中2楼1200 周三 3-4节');
    expect(s1).toHaveLength(1);
    expect(s1[0]).toMatchObject({
      dayOfWeek: 3,
      startPeriod: 3,
      endPeriod: 4,
      location: '兴庆校区 中2楼1200',
    });

    // 2) 地点前置 + 带周次
    const s2 = parseTeachingPlaceString('兴庆校区 主楼A101 1-16周 周一 1-2节');
    expect(s2).toHaveLength(1);
    expect(s2[0]).toMatchObject({
      dayOfWeek: 1,
      startPeriod: 1,
      endPeriod: 2,
      weekText: '1-16周',
      location: '兴庆校区 主楼A101',
    });

    // 3) 第3节-第4节 + 括号教室 + 多段逗号分隔
    const s3 = parseTeachingPlaceString(
      '1-15周(单) 星期三 第3节-第4节 兴庆校区 主楼B-103,第1-16周 星期五 5-6节(中2-1200)',
    );
    expect(s3).toHaveLength(2);
    expect(s3[0]).toMatchObject({
      dayOfWeek: 3,
      startPeriod: 3,
      endPeriod: 4,
      weekText: '1-15周(单)',
      location: '兴庆校区 主楼B-103',
    });
    expect(s3[1]).toMatchObject({
      dayOfWeek: 5,
      startPeriod: 5,
      endPeriod: 6,
      weekText: '1-16周',
      location: '中2-1200',
    });
  });

  it('normalizes jwxt qxfbkccx rows into cross-select and general core/elective CourseClass', () => {
    const rows = [
      {
        JXBID: '202520262MATH310801',
        KCH: 'MATH3108',
        KCM: '随机过程',
        KXH: '01',
        SKJS: '唐老师',
        KKDWDM_DISPLAY: '数学与统计学院',
        XF: '3',
        XS: '48',
        XXXQDM: '1',
        XXXQDM_DISPLAY: '兴庆校区',
        KRL: '90',
        XKZRS: '60',
        SKBJ: '数学2301-2302',
        YPSJDD: '1-16周 星期一 1-2节 兴庆校区 中2-3204',
        SFXGXK: '0',
        XNXQDM: '2025-2026-2',
      },
      {
        JXBID: '202520262CORE108801',
        KCH: 'CORE1088',
        KCM: '中国古代建筑',
        KXH: '01',
        SKJS: '冯老师',
        KKDWDM_DISPLAY: '人居学院',
        XF: '2',
        XXXQDM: '1',
        XXXQDM_DISPLAY: '兴庆校区',
        YPSJDD: '兴庆校区 教二-100 周四 7-8节',
        SFXGXK: '1',
        XGXKLBDM: '07',
        XGXKLBDM_DISPLAY: '基础通识类核心课',
        XNXQDM: '2025-2026-2',
      },
      {
        JXBID: '202520262GENL211001',
        KCH: 'GENL2110',
        KCM: '心理学与压力管理',
        KXH: '01',
        SKJS: '苏老师',
        KKDWDM_DISPLAY: '人文学院',
        XF: '2',
        XXXQDM: '2',
        XXXQDM_DISPLAY: '雁塔校区',
        YPSJDD: '1-16周 星期五 5-6节 财经主楼-201',
        SFXGXK: '1',
        XGXKLBDM: '06',
        XGXKLBDM_DISPLAY: '基础通识类选修课',
        XNXQDM: '2025-2026-2',
      },
    ];

    const normalized = normalizeJwxtSchoolCourseRows(rows, '2025-2026-2');
    expect(normalized).toHaveLength(3);
    expect(normalized[0]).toMatchObject({
      teachingClassId: '202520262MATH310801',
      classType: 'FAWKC',
      courseNature: 'cross_elective',
      dataSource: 'jwxt',
      classGroup: '数学2301-2302',
    });
    expect(normalized[1]).toMatchObject({
      classType: 'XGXK',
      courseNature: 'general_core',
      dataSource: 'jwxt',
    });
    expect(normalized[2]).toMatchObject({
      classType: 'XGXK',
      courseNature: 'general_elective',
      dataSource: 'jwxt',
    });

    const qs = buildJwxtQuerySetting({
      termCode: '2025-2026-2',
      courseName: '随机过程',
      isPublicElective: false,
    });
    expect(qs).toContain('"name":"KCM"');
    expect(qs).toContain('"name":"SFXGXK"');
    expect(qs).toContain('"name":"XNXQDM"');
    expect(qs).not.toContain('"name":"SKJS"');
  });

  it('merges xkfw and jwxt into one unified catalog, enriching通识核心/选修 and adding missing cross-select courses', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    // xkfw 里的一门通识课未返回核心/选修细分
    const xkfwCourses = normalizeXkfwRecords(
      [
        {
          teachingClassID: '202520262CORE108801',
          courseNumber: 'CORE1088',
          courseName: '中国古代建筑',
          teacherName: '冯老师',
          credit: 2,
          campus: '1',
          courseTypeName: '基础通识',
          teachingTimeList: [
            { weekName: '1-16周', dayOfWeek: '4', beginSection: '7', endSection: '8', teachingPlace: '教二-100' },
          ],
        },
      ],
      'XGXK',
      campusMap,
      '1',
    );
    // 故意把 xkfw 的 courseNature 设为 unknown（模拟上游课程号无 CORE 前缀且无细分字段场景）
    xkfwCourses[0].courseNature = 'unknown';
    xkfwCourses[0].courseNatureSource = 'inferred';

    const jwxtCourses = normalizeJwxtSchoolCourseRows(
      [
        {
          JXBID: '202520262CORE108801',
          KCH: 'CORE1088',
          KCM: '中国古代建筑',
          KXH: '01',
          SKJS: '冯老师',
          KKDWDM_DISPLAY: '人居学院',
          XF: '2',
          XXXQDM: '1',
          XXXQDM_DISPLAY: '兴庆校区',
          SKBJ: '校公选班',
          YPSJDD: '1-16周 星期四 7-8节 教二-100',
          SFXGXK: '1',
          XGXKLBDM: '07',
          XGXKLBDM_DISPLAY: '基础通识类核心课',
          XNXQDM: '2025-2026-2',
        },
        {
          JXBID: '202520262MATH310801',
          KCH: 'MATH3108',
          KCM: '随机过程',
          KXH: '01',
          SKJS: '唐老师',
          KKDWDM_DISPLAY: '数学与统计学院',
          XF: '3',
          XXXQDM: '1',
          XXXQDM_DISPLAY: '兴庆校区',
          SKBJ: '数学2301',
          YPSJDD: '1-16周 星期一 1-2节 中2-3204',
          SFXGXK: '0',
          XNXQDM: '2025-2026-2',
        },
      ],
      '2025-2026-2',
    );

    const { courses, stats } = mergeXkfwAndJwxtCourses(xkfwCourses, jwxtCourses);
    expect(courses).toHaveLength(2);
    expect(stats.enrichedCount).toBe(1);
    expect(stats.jwxtAddedCrossCount).toBe(1);
    expect(courses[0].courseNature).toBe('general_core');
    expect(courses[0].courseNatureSource).toBe('jwxt');
    expect(courses[0].classGroup).toBe('校公选班');
    expect(courses[1].classType).toBe('FAWKC');
    expect(courses[1].courseNature).toBe('cross_elective');

    expect(mapCampusToJwxtCode('3', '创新港校区')).toBe('5');
    expect(mapCampusToJwxtCode('1', '兴庆校区')).toBe('1');
    expect(
      inferTermCodeFromBatch('2025-2026学年第二学期 第一轮预选', '20252026201', [
        { code: '2025-2026-2', name: '2025-2026学年 第二学期' },
        { code: '2025-2026-1', name: '2025-2026学年 第一学期' },
      ]),
    ).toBe('2025-2026-2');
  });

  it('distinguishes 方案内跨选 (FANKC) from 跨专业跨选 (FAWKC) and backfills missing rooms during xkfw+jwxt merge', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    // 选课系统第一轮仅给出 TJKC 本班推荐班（且其中一门缺教室）和 TYKC 体育班，FANKC/FAWKC 暂未开放
    const xkfwTjkc = normalizeXkfwRecords(
      [
        {
          courseNumber: 'COMP3012',
          courseName: '操作系统原理',
          credit: 3.5,
          courseNatureName: '专业必修',
          tcList: [
            {
              teachingClassID: '202520262COMP301201',
              teacherName: '张老师',
              campus: '1',
              teachingTimeList: [
                { weekName: '1-16周', dayOfWeek: '1', beginSection: '3', endSection: '4', teachingPlace: '' },
              ],
            },
          ],
        },
        {
          courseNumber: 'COMP3021',
          courseName: '计算机网络',
          credit: 3,
          courseNatureName: '专业必修',
          tcList: [
            {
              teachingClassID: '202520262COMP302101',
              teacherName: '王老师',
              campus: '1',
              teachingPlace: '1-16周 星期一 5-6节 中3-1300',
            },
          ],
        },
      ],
      'TJKC',
      campusMap,
      '1',
    );
    const xkfwPe = normalizeXkfwRecords(
      [
        {
          courseNumber: 'PE1004',
          courseName: '大学体育IV',
          credit: 1,
          tcList: [
            {
              teachingClassID: '202520262PE100401',
              teacherName: '高老师',
              sportName: '羽毛球',
              campus: '1',
              teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
            },
          ],
        },
      ],
      'TYKC',
      campusMap,
      '1',
    );

    const jwxtCourses = normalizeJwxtSchoolCourseRows(
      [
        // 1) 与 TJKC 同班：补全缺失教室 + 提供 SKBJ 行政班线索 "计试2301"
        {
          JXBID: '202520262COMP301201',
          KCH: 'COMP3012',
          KCM: '操作系统原理',
          KXH: '01',
          SKJS: '张老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3.5',
          XXXQDM: '1',
          SKBJ: '计试2301,计试2302',
          YPSJDD: '1-16周 星期一 3-4节 中2-1200',
          SFXGXK: '0',
        },
        {
          JXBID: '202520262COMP302101',
          KCH: 'COMP3021',
          KCM: '计算机网络',
          KXH: '01',
          SKJS: '王老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3',
          XXXQDM: '1',
          SKBJ: '计试2301',
          YPSJDD: '1-16周 星期一 5-6节 中3-1300',
          SFXGXK: '0',
        },
        // 2) TJKC 同课程号的其他平行教学班 -> 应自动归为 方案内跨选 (FANKC) 并继承专业必修性质！
        {
          JXBID: '202520262COMP301202',
          KCH: 'COMP3012',
          KCM: '操作系统原理',
          KXH: '02',
          SKJS: '刘老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3.5',
          XXXQDM: '1',
          SKBJ: '计算机2303',
          YPSJDD: '1-16周 星期二 1-2节 主楼B-103',
          SFXGXK: '0',
        },
        // 3) 面向学生本人行政班 (计试2301) 的方案内其他课程 -> 应自动归为 方案内跨选 (FANKC)！
        {
          JXBID: '202520262COMP410201',
          KCH: 'COMP4102',
          KCM: '编译原理',
          KXH: '01',
          SKJS: '吴老师',
          KKDWDM_DISPLAY: '计算机学院',
          XF: '3',
          XXXQDM: '1',
          SKBJ: '计试2301',
          YPSJDD: '1-16周 星期四 3-4节 西一-302',
          SFXGXK: '0',
        },
        // 4) 体育课平行班 -> 应归回 TYKC，而非污染跨专业跨选池！
        {
          JXBID: '202520262PE100402',
          KCH: 'PE1004',
          KCM: '大学体育IV',
          KXH: '02',
          SKJS: '宋老师',
          KKDWDM_DISPLAY: '体育中心',
          XF: '1',
          XXXQDM: '1',
          SKBJ: '全校体育班',
          YPSJDD: '1-16周 星期三 1-2节 兴庆游泳馆',
          SFXGXK: '0',
        },
        // 5) 外院外专业课程 -> 保持 跨专业跨选 (FAWKC) + cross_elective！
        {
          JXBID: '202520262ECON210401',
          KCH: 'ECON2104',
          KCM: '量化金融导论',
          KXH: '01',
          SKJS: '沈老师',
          KKDWDM_DISPLAY: '经金学院',
          XF: '2',
          XXXQDM: '1',
          SKBJ: '金融2301',
          YPSJDD: '1-16周 星期五 9-10节 主楼A-204',
          SFXGXK: '0',
        },
      ],
      '2025-2026-2',
    );

    const { courses, stats } = mergeXkfwAndJwxtCourses([...xkfwTjkc, ...xkfwPe], jwxtCourses);
    const byId = new Map(courses.map((c) => [c.teachingClassId, c]));

    // 1) 原 TJKC 缺失教室被教务课表自动回填
    expect(byId.get('202520262COMP301201')!.sessions[0].location).toBe('中2-1200');
    expect(byId.get('202520262COMP301201')!.teachingPlace).toBe('中2-1200');

    // 2) 同课程号平行班归入 FANKC（方案内跨选）且继承 major_required
    expect(byId.get('202520262COMP301202')).toMatchObject({
      classType: 'FANKC',
      courseNature: 'major_required',
      dataSource: 'jwxt',
    });

    // 3) 面向本行政班 (计试2301) 的课程归入 FANKC（方案内跨选）
    expect(byId.get('202520262COMP410201')).toMatchObject({
      classType: 'FANKC',
      courseNature: 'major_elective',
      dataSource: 'jwxt',
    });

    // 4) 体育平行班归回 TYKC，并与 xkfw 体育课共享完全一致的 courseKey (::TYKC)
    expect(byId.get('202520262PE100402')).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PE1004::TYKC',
      courseNature: 'public_required',
    });

    // 5) 真正的外专业课程保留在 FAWKC（跨专业跨选）
    expect(byId.get('202520262ECON210401')).toMatchObject({
      classType: 'FAWKC',
      courseNature: 'cross_elective',
    });

    expect(stats.jwxtAddedInPlanCount).toBe(3);
    expect(stats.jwxtAddedPeCount).toBe(1);
    expect(stats.jwxtAddedCrossCount).toBe(1);
  });

  it('classifies jwxt PE rows into TYKC with sportName, aligns courseKey on merge, and isolates other-grade PE from required plan', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    // 选课系统只返回本年级大学体育IV且缺失 sportName
    const xkfwPe = normalizeXkfwRecords(
      [
        {
          courseNumber: 'PHED1004',
          courseName: '大学体育IV',
          credit: 1,
          tcList: [
            {
              teachingClassID: '202520262PHED100401',
              teacherName: '高老师',
              campus: '1',
              teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
            },
          ],
        },
      ],
      'TYKC',
      campusMap,
      '1',
    );

    const jwxtRows = normalizeJwxtSchoolCourseRows(
      [
        // 1) 与 xkfw 同班：提供 TYXMDM_DISPLAY 补全 sportName
        {
          JXBID: '202520262PHED100401',
          KCH: 'PHED1004',
          KCM: '大学体育IV',
          KXH: '01',
          SKJS: '高老师',
          KKDWDM_DISPLAY: '体育学院',
          TYXMDM_DISPLAY: '羽毛球',
          XF: '1',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期二 7-8节 兴庆体育馆',
          SFXGXK: '0',
        },
        // 2) 同门大学体育IV另一班，通过 JXBMC 提取专项名
        {
          JXBID: '202520262PHED100402',
          KCH: 'PHED1004',
          KCM: '大学体育IV',
          JXBMC: '大学体育IV-网球02',
          KXH: '02',
          SKJS: '程老师',
          KKDWDM_DISPLAY: '体育中心',
          XF: '1',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期五 7-8节 兴庆网球场',
          SFXGXK: '0',
        },
        // 3) 大一体育II（未出现在本学生 xkfw 池中）也应归入 TYKC 而非 FAWKC，且不应被自动塞入必排计划
        {
          JXBID: '202520262PHED100201',
          KCH: 'PHED1002',
          KCM: '大学体育II(游泳)',
          KXH: '01',
          SKJS: '宋老师',
          KKDWDM_DISPLAY: '体育学院',
          XF: '1',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期三 1-2节 兴庆游泳馆',
          SFXGXK: '0',
        },
        // 4) 体育学院开设的基础通识选修理论课应保留在 XGXK
        {
          JXBID: '202520262GENL302001',
          KCH: 'GENL3020',
          KCM: '奥林匹克运动与文化',
          KXH: '01',
          SKJS: '刘老师',
          KKDWDM_DISPLAY: '体育学院',
          XF: '2',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期四 9-10节 中2-1200',
          SFXGXK: '1',
          XGXKLBDM: '06',
          XGXKLBDM_DISPLAY: '基础通识类选修课',
        },
      ],
      '2025-2026-2',
    );

    expect(jwxtRows[0]).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '羽毛球',
      courseName: '大学体育IV-羽毛球',
      courseNature: 'public_required',
    });
    expect(jwxtRows[1]).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '网球',
      courseName: '大学体育IV-网球',
    });
    expect(jwxtRows[2]).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1002::TYKC',
      sportName: '游泳',
      courseName: '大学体育II(游泳)',
    });
    expect(jwxtRows[3]).toMatchObject({
      classType: 'XGXK',
      courseNature: 'general_elective',
    });

    const { courses, stats } = mergeXkfwAndJwxtCourses(xkfwPe, jwxtRows);
    const byId = new Map(courses.map((c) => [c.teachingClassId, c]));
    // xkfw 原班被教务补全了 sportName
    expect(byId.get('202520262PHED100401')).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '羽毛球',
      courseName: '大学体育IV-羽毛球',
    });
    // 跨年级体育II 归入 TYKC（不污染 FAWKC）
    expect(byId.get('202520262PHED100201')?.classType).toBe('TYKC');
    expect(stats.jwxtAddedPeCount).toBe(2);
    expect(stats.jwxtAddedCrossCount).toBe(0);

    // 默认培养计划只自动包含学生本人选课池的 PHED1004，不塞入跨年级 jwxt-only 的 PHED1002
    const plan = deriveTrainingPlanFromCatalog(courses);
    expect(plan.map((p) => p.courseKey)).toEqual(['PHED1004::TYKC']);
    expect(plan[0].courseName).toBe('体育4');
    expect(plan[0].required).toBe(true);
  });

  it('unifies xkfw and jwxt PE courses by PHED109xxx/体育1-4 without splitting or duplicating same class across different IDs', () => {
    const campusMap = new Map([['1', '兴庆校区']]);
    // 选课系统返回 体育-4（假设 courseCode 缺失或采用不同 teachingClassID）
    const xkfwPe = normalizeXkfwRecords(
      [
        {
          courseName: '体育-4',
          credit: 0.5,
          tcList: [
            {
              teachingClassID: 'XKFW-PE4-01',
              teacherName: '高鹏飞',
              campus: '1',
              teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
              classCapacity: '36',
              numberOfSelected: '30',
            },
          ],
        },
      ],
      'TYKC',
      campusMap,
      '1',
    );

    const jwxtRows = normalizeJwxtSchoolCourseRows(
      [
        // 教务返回同一个班但 JXBID 不同，且带有 PHED109350 与 TYXMDM_DISPLAY
        {
          JXBID: 'JWXT-PE4-01',
          KCH: 'PHED109350',
          KCM: '体育-4',
          KXH: '01',
          SKJS: '高鹏飞',
          KKDWDM_DISPLAY: '体育学院',
          TYXMDM_DISPLAY: '羽毛球',
          XF: '0.5',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期二 7-8节 兴庆体育馆',
          SFXGXK: '0',
        },
        // 体育-4 的另一位老师平行班
        {
          JXBID: 'JWXT-PE4-02',
          KCH: 'PHED109350',
          KCM: '体育-4',
          KXH: '02',
          SKJS: '程凯',
          KKDWDM_DISPLAY: '体育学院',
          TYXMDM_DISPLAY: '网球',
          XF: '0.5',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期五 7-8节 兴庆室外网球场',
          SFXGXK: '0',
        },
        // 体育-1 课程（按课程编号与体育1独立归组）
        {
          JXBID: 'JWXT-PE1-01',
          KCH: 'PHED109050',
          KCM: '体育-1',
          KXH: '01',
          SKJS: '宋老师',
          KKDWDM_DISPLAY: '体育学院',
          TYXMDM_DISPLAY: '游泳',
          XF: '0.5',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期三 1-2节 兴庆游泳馆',
          SFXGXK: '0',
        },
      ],
      '2025-2026-2',
    );

    const { courses } = mergeXkfwAndJwxtCourses(xkfwPe, jwxtRows);
    // 同班（XKFW-PE4-01 与 JWXT-PE4-01）去重合并，总共应只有 3 条而非 4 条
    expect(courses).toHaveLength(3);

    const pe4Classes = courses.filter((c) => c.courseKey === 'PHED109350::TYKC');
    expect(pe4Classes).toHaveLength(2);
    expect(pe4Classes[0]).toMatchObject({
      teachingClassId: 'XKFW-PE4-01',
      courseNumber: 'PHED109350',
      courseKey: 'PHED109350::TYKC',
      sportName: '羽毛球',
      capacity: 36,
    });
    expect(pe4Classes[1]).toMatchObject({
      teachingClassId: 'JWXT-PE4-02',
      courseNumber: 'PHED109350',
      courseKey: 'PHED109350::TYKC',
      sportName: '网球',
      courseTypeName: '公共体育必修',
    });

    const pe1Classes = courses.filter((c) => c.courseKey === 'PHED109050::TYKC');
    expect(pe1Classes).toHaveLength(1);
    expect(formatPeGroupName(pe1Classes[0].courseNumber, pe1Classes[0].courseName, pe1Classes[0].sportName)).toBe('体育1');
  });

  it('supplementally fetches PE departments when jwxt full-school fetch hits maxCourses truncation', async () => {
    const cas = new XjtuCasSession();
    cas.ensureJwxtSso = async () => ({ ready: true, needsSafetyVerify: false });

    const queriedDeptCodes: string[] = [];
    cas.http.request = async (url, opts) => {
      if (url.includes('index.do')) {
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from('ok'), bodyText: 'ok' };
      }
      if (url.includes('dqxnxq.do')) {
        const b = JSON.stringify({ datas: { dqxnxq: { rows: [{ DM: '2025-2026-2' }] } } });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(b), bodyText: b };
      }
      if (url.includes('xnxqcx.do')) {
        const b = JSON.stringify({ datas: { xnxqcx: { rows: [{ DM: '2025-2026-2', MC: '2025-2026-2' }] } } });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(b), bodyText: b };
      }
      if (url.includes('44e02e19-e31b-4916-91b2-0a04380cbd3a.do')) {
        const b = JSON.stringify({
          datas: {
            code: {
              rows: [
                { id: '010', name: '数学与统计学院' },
                { id: '990', name: '体育学院' },
              ],
            },
          },
        });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(b), bodyText: b };
      }
      if (url.includes('qxfbkccx.do')) {
        const qs = JSON.parse(opts?.form?.querySetting || '[]') as Array<{ name?: string; value?: string }>;
        const deptCond = qs.find((x) => x && !Array.isArray(x) && x.name === 'KKDWDM');
        const deptCode = deptCond?.value || '';
        queriedDeptCodes.push(deptCode);

        if (deptCode === '990') {
          const b = JSON.stringify({
            datas: {
              qxfbkccx: {
                totalSize: 1,
                rows: [
                  {
                    JXBID: 'PE-SUPP-1',
                    KCH: 'PHED1004',
                    KCM: '大学体育IV',
                    KKDWDM_DISPLAY: '体育学院',
                    TYXMDM_DISPLAY: '羽毛球',
                    XF: '1',
                    XXXQDM: '1',
                    YPSJDD: '1-16周 星期二 7-8节 兴庆体育馆',
                    SFXGXK: '0',
                  },
                ],
              },
            },
          });
          return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(b), bodyText: b };
        }

        // 模拟全校课表总计 300 条，触发 maxCourses=100 截断（首页全是数学课，体育课排在后面未出现在首页）
        const mathRows = Array.from({ length: 100 }, (_, i) => ({
          JXBID: `MATH-${i + 1}`,
          KCH: `MATH${1000 + i}`,
          KCM: `高等数学${i + 1}`,
          KKDWDM_DISPLAY: '数学与统计学院',
          XF: '3',
          XXXQDM: '1',
          YPSJDD: '1-16周 星期一 1-2节 中2-1200',
          SFXGXK: '0',
        }));
        const b = JSON.stringify({ datas: { qxfbkccx: { totalSize: 300, rows: mathRows } } });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(b), bodyText: b };
      }
      throw new Error(`Unexpected url: ${url}`);
    };

    const jwxt = new JwxtSchoolCourseClient(cas);
    await jwxt.getMetadata();
    const fetched = await jwxt.fetchCatalogCourses({
      termCode: '2025-2026-2',
      campusCodes: ['1'],
      maxCourses: 100,
    });

    expect(queriedDeptCodes).toContain('990');
    const pe = fetched.find((c) => c.teachingClassId === 'PE-SUPP-1');
    expect(pe).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '羽毛球',
      courseName: '大学体育IV-羽毛球',
    });
  });

  it('recognizes CAS Safety Verify page (with fm1 + execution + secState) instead of misclassifying as captcha', async () => {
    const cas = new XjtuCasSession();
    const safetyHtml = `
      <html><head><title>Safety Verify</title></head><body>
      <form id="fm1" method="post">
        <input type="hidden" name="secState" value="sec_jwxt_1675" />
        <input type="hidden" name="execution" value="e1s2_exec" />
        <input type="hidden" name="_eventId" value="submit" />
        <input type="hidden" name="submit" value="Login1" />
        <div>选择安全认证</div>
      </form></body></html>
    `;
    // 模拟已有 CAS cookie 后访问 jwxt 撞上 Safety Verify
    cas.http.jar.setFromHeader('TGC=fake-tgc; Path=/cas', new URL('https://login.xjtu.edu.cn/cas/login'));
    cas.http.request = async () => ({
      status: 200,
      finalUrl: 'https://login.xjtu.edu.cn/cas/login?service=https%3A%2F%2Flogin.xjtu.edu.cn%2Fcas%2Foauth2.0%2FcallbackAuthorize',
      redirectChain: ['https://jwxt.xjtu.edu.cn/jwapp/sys/homeapp/index.do'],
      headers: new Headers(),
      bodyBuffer: Buffer.from(safetyHtml, 'utf8'),
      bodyText: safetyHtml,
    });

    const sso = await cas.ensureJwxtSso();
    expect(sso.ready).toBe(false);
    expect(sso.needsSafetyVerify).toBe(true);
    expect(cas.getStatus().jwxtNeedsSafetyVerify).toBe(true);
  });
});

describe('Security hardening checks', () => {
  it('enforces HTTPS-only, *.xjtu.edu.cn allowlist, and read-only write-endpoint deny-list', () => {
    expect(() =>
      assertSafeXjtuUrl(new URL('https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/programCourse.do'), 'POST'),
    ).not.toThrow();
    expect(() =>
      assertSafeXjtuUrl(new URL('https://jwxt.xjtu.edu.cn/jwapp/sys/kcbcx/modules/qxkcb/qxfbkccx.do'), 'POST'),
    ).not.toThrow();

    // 阻止 HTTP 明文降级
    expect(() =>
      assertSafeXjtuUrl(new URL('http://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/student/register.do')),
    ).toThrow(/非 HTTPS/);

    // 阻止 SSRF / 域名后缀欺骗 / 非教务官方子域（如镜像站、论坛等任意 *.xjtu.edu.cn）
    expect(() => assertSafeXjtuUrl(new URL('https://evil.com/steal'))).toThrow(/非西交官方域/);
    expect(() => assertSafeXjtuUrl(new URL('https://169.254.169.254/latest/meta-data/'))).toThrow(
      /非西交官方域/,
    );
    expect(() => assertSafeXjtuUrl(new URL('https://xkfw.xjtu.edu.cn.evil.com/'))).toThrow(
      /非西交官方域/,
    );
    expect(() => assertSafeXjtuUrl(new URL('https://mirrors.xjtu.edu.cn/ubuntu.iso'))).toThrow(
      /非西交官方域/,
    );

    // 纵深防御：永久禁止任何选课/退课写入接口
    expect(() =>
      assertSafeXjtuUrl(
        new URL('https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/volunteer.do'),
        'POST',
      ),
    ).toThrow(/严格只读模式/);
    expect(() =>
      assertSafeXjtuUrl(
        new URL('https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/deleteVolunteer.do'),
        'GET',
      ),
    ).toThrow(/严格只读模式/);
  });

  it('hardens CookieJar against supercookie scope, CRLF header injection, oversized headers, and count flooding', () => {
    expect(isSafeCookieDomain('login.xjtu.edu.cn', 'xjtu.edu.cn')).toBe(true);
    expect(isSafeCookieDomain('login.xjtu.edu.cn', 'edu.cn')).toBe(false);
    expect(isSafeCookieDomain('login.xjtu.edu.cn', 'cn')).toBe(false);
    expect(isSafeCookieDomain('login.xjtu.edu.cn', 'evil.com')).toBe(false);

    const jar = new CookieJar();
    const casUrl = new URL('https://login.xjtu.edu.cn/cas/login');
    jar.setFromHeader('BAD=1; Domain=.edu.cn; Path=/', casUrl);
    jar.setFromHeader('INJECT=a\r\nX-Evil: 1; Path=/', casUrl);
    jar.setFromHeader(`HUGE=${'a'.repeat(5000)}; Path=/`, casUrl);
    expect(jar.size()).toBe(0);

    // 超过 128 条上限时自动淘汰，防止内存膨胀
    for (let i = 0; i < 160; i++) {
      jar.setFromHeader(`K${i}=v${i}; Path=/`, casUrl);
    }
    expect(jar.size()).toBeLessThanOrEqual(128);
  });

  it('validates RSA public key type/strength & plaintext length in encryptCasPassword', () => {
    expect(() => encryptCasPassword('not-a-valid-pem', 'secret')).toThrow(/公钥格式无效/);

    // 非 RSA 公钥 (EC) 应被拒绝
    const { publicKey: ecPub } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    expect(() => encryptCasPassword(ecPub, 'secret')).toThrow(/非 RSA/);

    // 超出 RSA 单块加密上限的明文应被拦截
    const { publicKey: rsaPub } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 1024,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    expect(() => encryptCasPassword(rsaPub, 'x'.repeat(200))).toThrow(/超出.*上限/);
  });

  it('prevents post-logout session resurrection via epoch cancellation', async () => {
    const cas = new XjtuCasSession();
    cas.token = 'old-tok';
    cas.studentCode = '2233710000';
    cas.http.jar.setFromHeader('TGC=abc; Path=/cas', new URL('https://login.xjtu.edu.cn/cas/login'));

    let resolveReq!: (v: Awaited<ReturnType<typeof cas.http.request>>) => void;
    cas.http.request = () =>
      new Promise((resolve) => {
        resolveReq = resolve;
      });

    const pendingAlive = cas.isJwxtAlive(true);
    // 在请求飞行期间立即退出登录
    cas.logout();
    // 上游响应姗姗来迟
    resolveReq({
      status: 200,
      finalUrl: 'https://jwxt.xjtu.edu.cn/jwapp/sys/homeapp/api/home/currentUser.do',
      redirectChain: [],
      headers: new Headers(),
      bodyBuffer: Buffer.from(JSON.stringify({ code: '0', datas: { userId: '2233710000' } })),
      bodyText: JSON.stringify({ code: '0', datas: { userId: '2233710000' } }),
    });

    expect(await pendingAlive).toBe(false);
    expect(cas.jwxtLoggedIn).toBe(false);
    expect(cas.studentCode).toBe('');
  });

  it('validates local Host/Origin with port scoping and redacts sensitive tokens/HTML in errors', () => {
    expect(isAllowedLocalHost('127.0.0.1:18721', 18721)).toBe(true);
    expect(isAllowedLocalHost('localhost:18720', 18720)).toBe(true);
    expect(isAllowedLocalHost('127.0.0.1:9999', 18721)).toBe(false);
    expect(isAllowedLocalHost('localhost', 18721)).toBe(false);
    expect(isAllowedLocalHost('localhost', 80)).toBe(true);
    expect(isAllowedLocalHost(undefined, 18721)).toBe(false);
    expect(isAllowedLocalHost('evil.com:18721')).toBe(false);

    const allowedPorts = new Set([18721, 18720]);
    expect(isAllowedLocalOrigin('http://127.0.0.1:18721', allowedPorts)).toBe(true);
    expect(isAllowedLocalOrigin('http://localhost:18720', allowedPorts)).toBe(true);
    expect(isAllowedLocalOrigin('http://localhost:3000', allowedPorts)).toBe(false);
    expect(isAllowedLocalOrigin('https://evil.com', allowedPorts)).toBe(false);
    expect(isAllowedLocalOrigin('http://127.0.0.1.evil.com', allowedPorts)).toBe(false);

    expect(parseSafePort('18721')).toBe(18721);
    expect(parseSafePort('80')).toBe(18721);
    expect(parseSafePort('abc')).toBe(18721);

    const sanitized = sanitizeErrorMessage(
      'upstream failed token=secret123456 cookie=TGC-abc ticket=ST-999888 gid=g123 employeeNo=223371',
    );
    expect(sanitized).not.toContain('secret123456');
    expect(sanitized).not.toContain('TGC-abc');
    expect(sanitized).not.toContain('ST-999888');
    expect(sanitized).not.toContain('g123');
    expect(sanitized).not.toContain('223371');

    expect(sanitizeErrorMessage('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', '请求失败')).toBe(
      '请求失败',
    );
  });

  it('sanitizes workspace backups preserving trainingPlan courseNature & deduplicating plan IDs', () => {
    const demo = createDemoSnapshot();
    const cleaned = sanitizeWorkspaceData({
      version: 2,
      catalog: { ...demo, source: 'xkfw' },
      plans: [
        { id: 'dup', name: '方案1', selections: [{ teachingClassId: 'T1' }, { teachingClassId: 'T1' }] },
        { id: 'dup', name: '方案2', selections: [] },
      ],
      activePlanId: 'dup',
      trainingPlan: [
        {
          courseKey: 'COMP3012::NO',
          courseNumber: 'COMP3012',
          courseName: '操作系统原理',
          credit: 3.5,
          category: 'TJKC',
          courseNature: 'major_required',
          required: true,
        },
      ],
      natureOverrides: { __proto__: 'major_required', 'COMP3012::NO': 'major_elective' },
      poolOverrides: { __proto__: 'FANKC', '202520262MATH310801': 'FANKC', 'BAD-ID': 'HACKED' },
    });

    expect(cleaned.catalog.source).toBe('xkfw');
    expect(cleaned.plans).toHaveLength(2);
    expect(cleaned.plans[0].id).not.toBe(cleaned.plans[1].id);
    expect(cleaned.plans[0].selections).toHaveLength(1);
    expect(cleaned.trainingPlan[0].courseNature).toBe('major_required');
    expect(cleaned.natureOverrides['COMP3012::NO']).toBe('major_elective');
    expect(Object.prototype.hasOwnProperty.call(cleaned.natureOverrides, '__proto__')).toBe(false);
    expect(cleaned.poolOverrides['202520262MATH310801']).toBe('FANKC');
    expect(cleaned.poolOverrides['BAD-ID']).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(cleaned.poolOverrides, '__proto__')).toBe(false);
  });

  it('sanitizes untrusted JSON snapshots, ICS CRLF injection, filenames, and privacy exports', () => {
    const malicious = JSON.parse(
      JSON.stringify({
        version: 1,
        termLabel: '恶意快照',
        studentCode: '2233710001',
        selectedIds: ['ID-1'],
        courses: [
          {
            teachingClassId: 'ID-1\r\nBEGIN:VALARM\r\nACTION:DISPLAY',
            courseName: '测试课',
            classType: '__proto__',
            credit: Number.POSITIVE_INFINITY,
            sessions: [
              { dayOfWeek: 1, startPeriod: 1, endPeriod: 2, weeks: [1, 2, 999, -1] },
              { dayOfWeek: 9, startPeriod: 1, endPeriod: 2, weeks: [1] }, // 非法星期应丢弃
            ],
          },
          { bad: true }, // 缺少必要字段应丢弃
        ],
      }),
    );

    const snap = validateCatalogSnapshot(malicious);
    expect(snap.courses).toHaveLength(1);
    // 非法 classType 回退为安全枚举，而非 __proto__
    expect(snap.courses[0].classType).toBe('FAWKC');
    expect(snap.courses[0].sessions).toHaveLength(1);
    expect(snap.courses[0].sessions[0].weeks).toEqual([1, 2]);

    // ICS 导出不得包含未转义 CRLF 注入行
    const ics = exportToICS('方案\r\nINJECTED', snap.courses, '2026-03-02', 'winter');
    expect(ics).not.toContain('\r\nBEGIN:VALARM');
    expect(ics).not.toContain('\r\nINJECTED');

    // 文件名清理
    expect(sanitizeFilename('../evil/../../a:b*c?.ics')).not.toContain('/');
    expect(sanitizeFilename('../evil/../../a:b*c?.ics')).not.toContain('..');

    // 脱敏导出隐藏学号、个人已选及因本人行政班自动推导产生的指纹文案
    const demoWithPersonalTag = createDemoSnapshot();
    demoWithPersonalTag.courses[0] = {
      ...demoWithPersonalTag.courses[0],
      courseTypeName: '方案内跨选（面向本班）',
      remark: '面向班级：计试2301 · 来源：教务全校课表（面向本行政班，已自动归入方案内跨选，可在课程详情调整）',
    };
    const shared = sanitizeSnapshotForSharing(demoWithPersonalTag);
    expect(shared.studentCode).toBeUndefined();
    expect(shared.selectedIds).toEqual([]);
    expect(shared.courses.every((c) => !c.isPreselected)).toBe(true);
    expect(shared.courses[0].courseTypeName).toBe('方案内跨选');
    expect(shared.courses[0].remark || '').not.toContain('面向本行政班');
  });

  it('prevents repeated catalog re-serialization on localStorage quota overflow and detects IndexedDB catalog hint', () => {
    const store = new Map<string, string>();
    let catalogWriteAttempts = 0;
    const origLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (k === 'xjtu_schedule_master_catalog_v2') {
          catalogWriteAttempts++;
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: () => null,
      get length() {
        return store.size;
      },
    } as Storage;

    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeStorage,
      configurable: true,
      writable: true,
    });

    try {
      const ws = createDefaultWorkspace();
      const refs: WorkspaceSaveRefs = {};

      // 首次写入：catalog 抛配额异常，但 user_v2 与 cross_v2 仍应独立写入成功
      const r1 = saveWorkspaceSplit(ws, refs);
      expect(r1.quotaExceeded).toBe(true);
      expect(catalogWriteAttempts).toBe(1);
      expect(store.has('xjtu_schedule_master_user_v2')).toBe(true);
      expect(store.has('xjtu_schedule_master_cross_v2')).toBe(true);

      // 第二次仅热数据变更：不得对未变化的 failedCatalog 重复触发 JSON.stringify 与写入
      const r2 = saveWorkspaceSplit({ ...ws, activePlanId: ws.plans[1].id }, refs);
      expect(r2.ok).toBe(true);
      expect(catalogWriteAttempts).toBe(1);

      // 当 user_v2 存在但 catalog_v2 仅存于 IndexedDB 时，hasIndexedDbCatalogHint 应返回 true
      expect(hasIndexedDbCatalogHint()).toBe(true);
    } finally {
      if (origLocalStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          value: origLocalStorage,
          configurable: true,
          writable: true,
        });
      }
    }
  });

  describe('Express server security middleware integration', () => {
    let server: http.Server;
    let port: number;

    beforeAll(async () => {
      const app = createApp({ allowDevOrigin: true, devPort: 18720 });
      server = http.createServer(app);
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      port = (server.address() as AddressInfo).port;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    function rawRequest(
      method: string,
      reqPath: string,
      headers: Record<string, string> = {},
      body?: string,
    ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: reqPath,
            method,
            headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });
    }

    it('blocks external Origin CORS, DNS rebinding Host, cross-site Sec-Fetch-Site, and missing CSRF header', async () => {
      // 1) 外部 Origin 及本机未授权其他端口（如 localhost:3000 + same-site）均被拒绝
      const badOrigin = await rawRequest('GET', '/api/health', {
        Origin: 'https://evil.example',
      });
      expect(badOrigin.status).toBe(403);
      expect(badOrigin.headers['access-control-allow-origin']).toBeUndefined();

      const otherLocalPort = await rawRequest('GET', '/api/auth/session', {
        Origin: 'http://localhost:3000',
        'Sec-Fetch-Site': 'same-site',
        'X-XJTU-Planner': '1',
      });
      expect(otherLocalPort.status).toBe(403);
      expect(otherLocalPort.headers['access-control-allow-origin']).toBeUndefined();

      // 专属开发端口 18720 在开启 allowDevOrigin 时放行
      const devOrigin = await rawRequest('GET', '/api/health', {
        Origin: 'http://127.0.0.1:18720',
      });
      expect(devOrigin.status).toBe(200);
      expect(devOrigin.headers['access-control-allow-origin']).toBe('http://127.0.0.1:18720');

      // 2) DNS Rebinding 非法 Host 被拒绝
      const badHost = await rawRequest('GET', '/api/health', {
        Host: 'attacker.example:18721',
      });
      expect(badHost.status).toBe(403);

      // 3) cross-site API 请求被拒绝
      const crossSite = await rawRequest('GET', '/api/auth/session', {
        'Sec-Fetch-Site': 'cross-site',
        'X-XJTU-Planner': '1',
      });
      expect(crossSite.status).toBe(403);

      // 4) 非 /api/health 的 GET 与 POST 缺少自定义客户端头均被拒绝
      const getNoHeader = await rawRequest('GET', '/api/xkfw/batches');
      expect(getNoHeader.status).toBe(403);

      const noCsrf = await rawRequest(
        'POST',
        '/api/auth/logout',
        { 'Content-Type': 'application/json' },
        '{}',
      );
      expect(noCsrf.status).toBe(403);

      // 5) 携带合法本地 Origin 与安全响应头（含 API CSP）、不暴露 studentCode
      const okHealth = await rawRequest('GET', '/api/health', {
        Origin: `http://127.0.0.1:${port}`,
      });
      expect(okHealth.status).toBe(200);
      expect(okHealth.headers['x-content-type-options']).toBe('nosniff');
      expect(okHealth.headers['x-frame-options']).toBe('DENY');
      expect(okHealth.headers['cache-control']).toContain('no-store');
      expect(okHealth.headers['content-security-policy']).toContain("default-src 'none'");
      expect(okHealth.headers['x-powered-by']).toBeUndefined();
      expect(okHealth.body).not.toContain('studentCode');

      // 6) 非法参数返回 400；畸形 JSON 返回干净 400 JSON 且不泄漏堆栈/磁盘路径；未知 API 返回 404 JSON
      const badCap = await rawRequest('GET', '/api/xkfw/capacity/bad$id%20inject', {
        'X-XJTU-Planner': '1',
      });
      expect(badCap.status).toBe(400);

      const badTerm = await rawRequest(
        'POST',
        '/api/jwxt/courses/search',
        { 'Content-Type': 'application/json', 'X-XJTU-Planner': '1' },
        JSON.stringify({ termCode: '../bad term!' }),
      );
      expect(badTerm.status).toBe(400);

      const badJson = await rawRequest(
        'POST',
        '/api/auth/login',
        { 'Content-Type': 'application/json', 'X-XJTU-Planner': '1' },
        '{invalid-json',
      );
      expect(badJson.status).toBe(400);
      expect(badJson.headers['content-type']).toContain('application/json');
      expect(badJson.body).not.toContain('node_modules');
      expect(badJson.body).not.toContain('<!DOCTYPE');

      const notFoundApi = await rawRequest('GET', '/api/does-not-exist', {
        'X-XJTU-Planner': '1',
      });
      expect(notFoundApi.status).toBe(404);
      expect(notFoundApi.headers['content-type']).toContain('application/json');
      expect(notFoundApi.headers['content-security-policy']).toContain("default-src 'none'");

      // 7) 同步接口具备服务端滑动窗口限流（防止连续全量抓取触发学校 WAF）
      let hit429 = false;
      for (let i = 0; i < 6; i++) {
        const resp = await rawRequest(
          'POST',
          '/api/xkfw/sync',
          { 'Content-Type': 'application/json', 'X-XJTU-Planner': '1' },
          JSON.stringify({ pools: [] }),
        );
        if (resp.status === 429) {
          hit429 = true;
          expect(resp.headers['retry-after']).toBeDefined();
          break;
        }
      }
      expect(hit429).toBe(true);

      // 8) 生产/便携模式（allowDevOrigin=false）下拦截本机其他端口的 same-site 探测
      const prodApp = createApp({ allowDevOrigin: false });
      const prodSrv = await new Promise<http.Server>((resolve) => {
        const s = prodApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      const prodPort = (prodSrv.address() as AddressInfo).port;
      try {
        const sendProd = (headers: Record<string, string>) =>
          new Promise<number>((resolve, reject) => {
            const r = http.request(
              { hostname: '127.0.0.1', port: prodPort, path: '/api/health', method: 'GET', headers },
              (res) => {
                res.resume();
                res.on('end', () => resolve(res.statusCode ?? 0));
              },
            );
            r.on('error', reject);
            r.end();
          });

        expect(await sendProd({ 'Sec-Fetch-Site': 'same-site' })).toBe(403);
        expect(await sendProd({ 'Sec-Fetch-Site': 'same-origin' })).toBe(200);
      } finally {
        await new Promise<void>((resolve) => prodSrv.close(() => resolve()));
      }
    });
  });

  describe('portable launcher CLI & custom distDir hosting', () => {
    it('parses portable CLI flags and rejects invalid ports', async () => {
      const { parsePortableArgs } = await import('../server/portable.js');

      expect(parsePortableArgs([], undefined)).toEqual({
        port: 18721,
        noBrowser: false,
        noUpdate: false,
        help: false,
      });
      expect(parsePortableArgs(['--port', '19000', '--no-browser'], undefined)).toEqual({
        port: 19000,
        noBrowser: true,
        noUpdate: false,
        help: false,
      });
      expect(parsePortableArgs(['--port=19001', '-NoBrowser'], undefined)).toEqual({
        port: 19001,
        noBrowser: true,
        noUpdate: false,
        help: false,
      });
      expect(parsePortableArgs(['-Port', '19002'], undefined).port).toBe(19002);
      expect(parsePortableArgs([], '19003').port).toBe(19003);
      expect(parsePortableArgs(['--help'], undefined).help).toBe(true);
      expect(() => parsePortableArgs(['--port', '80'], undefined)).toThrow();
      expect(() => parsePortableArgs(['--port', 'abc'], undefined)).toThrow();
    });

    it('serves static index.html from an explicit distDir option', async () => {
      const fs = await import('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'xjtu-portable-dist-'));
      fs.writeFileSync(
        path.join(tmpDist, 'index.html'),
        '<!doctype html><html><title>仙交排课大师便携测试</title></html>',
        'utf8',
      );

      const portableApp = createApp({ distDir: tmpDist, allowDevOrigin: false });
      const srv = await new Promise<http.Server>((resolve) => {
        const s = portableApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      const addr = srv.address() as AddressInfo;

      try {
        const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = http.request(
            { host: '127.0.0.1', port: addr.port, path: '/', method: 'GET' },
            (r) => {
              let body = '';
              r.setEncoding('utf8');
              r.on('data', (c) => (body += c));
              r.on('end', () => resolve({ status: r.statusCode ?? 0, body }));
            },
          );
          req.on('error', reject);
          req.end();
        });
        expect(res.status).toBe(200);
        expect(res.body).toContain('仙交排课大师便携测试');
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
        fs.rmSync(tmpDist, { recursive: true, force: true });
      }
    });
  });
});
