import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { XjtuCasSession } from '../server/auth/casClient';
import { CookieJar } from '../server/http/cookieJar';
import { createApp } from '../server/index';
import {
  assertSafeXjtuUrl,
  hasControlChars,
  hasCookieControlChars,
  normalizeServletPath,
  sanitizeErrorMessage,
} from '../server/security';
import { solveSchedules } from '../shared/autoScheduler';
import { analyzePlan } from '../shared/conflictEngine';
import {
  sanitizeSnapshotForSharing,
  validateCatalogSnapshot,
} from '../shared/exporters';
import type { CourseClass, CourseGroup } from '../shared/types';
import {
  createDefaultWorkspace,
  loadWorkspaceAsync,
  sanitizeWorkspaceForSharing,
  saveWorkspaceAsync,
  type WorkspaceSaveRefs,
} from '../src/lib/storage';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Security & Performance Audit Hardening (S-01 ~ S-06, P-01 ~ P-04)', () => {
  it('S-01: blocks Servlet path-normalization bypasses and enforces explicit read-only allowlist on xkfw & jwxt', () => {
    // 1) Java Servlet 路径规范化绕过向量必须全部拦截
    const bypassVectors: Array<[string, string]> = [
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/%76olunteer.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/%2576olunteer.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/volunteer.do;jsessionid=ABCD', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective//volunteer.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/deleteVolunteer.do;v=1', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/volunteer.do/', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/batchVolunteer.do', 'POST'],
      // 未列入白名单的任意未知写接口或非授权路径也应默认拒绝
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/unknownSubmit.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/kcbcx/modules/qxkcb/saveCourse.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/xspj/modules/submitEval.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/programCourse.do', 'GET'], // POST-only 接口拒绝 GET 误用
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/courseResult.do', 'DELETE'], // 禁止非 GET/POST/HEAD 方法
      ['https://user:pass@xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do', 'GET'], // 禁止 URL 内嵌凭据
    ];

    for (const [u, method] of bypassVectors) {
      expect(() => assertSafeXjtuUrl(new URL(u), method)).toThrow(/安全拦截/);
    }

    // 2) 全部真实只读端点与 CAS/OAuth2 GET 跳转均应正常放行
    const allowedUrls: Array<[string, string]> = [
      ['https://xkfw.xjtu.edu.cn/', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?employeeNo=2233710001', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do?timestamp=1', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/student/register.do?number=2233710001', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/student/2233710001.do?timestamp=1', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/student/xkxf.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/courseResult.do?studentCode=1', 'GET'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/recommendedCourse.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/programCourse.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/publicCourse.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/sportCourse.do', 'POST'],
      ['https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/elective/teachingclass/capacity.do?xh=1', 'GET'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/homeapp/index.do', 'GET'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/homeapp/api/home/currentUser.do', 'GET'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/homeapp/api/home/changeAppRole.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/jwpubapp/pub/setJwCommonAppRole.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/kcbcx/*default/index.do', 'GET'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/kcbcx/modules/qxkcb/qxfbkccx.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/code/44e02e19-e31b-4916-91b2-0a04380cbd3a.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/xsfacx/modules/pyfacxepg/grpyfacx.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/qxfacx/modules/pyfacxepg/qxpyfacxzl.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/jwpubapp/modules/pyfa/kzkccxnddz.do', 'POST'],
      ['https://jwxt.xjtu.edu.cn/jwapp/sys/wdkb/modules/xskcb/xswpkc.do', 'POST'],
    ];

    for (const [u, method] of allowedUrls) {
      expect(() => assertSafeXjtuUrl(new URL(u), method)).not.toThrow();
    }

    expect(normalizeServletPath('/xsxkapp//sys/xsxkapp/elective/%76olunteer.do;jsessionid=1/')).toBe(
      '/xsxkapp/sys/xsxkapp/elective/volunteer.do',
    );
  });

  it('S-02: redacts JSON-quoted secrets, URL-encoded credentials, and standalone CAS tickets', () => {
    const jsonLeak = sanitizeErrorMessage(
      new Error('Upstream error: {"token":"eyJhbGciOiJIUzI1NiJ9.SECRET","gid":"9f8e7d6c-secret"}'),
    );
    expect(jsonLeak).not.toContain('SECRET');
    expect(jsonLeak).not.toContain('9f8e7d6c-secret');

    const singleQuoted = sanitizeErrorMessage(
      new Error("Auth debug: {'password': 'MyRealPassword123!', 'secState': 'STATE_999'}"),
    );
    expect(singleQuoted).not.toContain('MyRealPassword123');
    expect(singleQuoted).not.toContain('STATE_999');

    const urlEncoded = sanitizeErrorMessage(
      new Error('Redirect failed: https://xkfw.xjtu.edu.cn/?ticket%3DST-987654-secret&employeeNo%3D2233719999'),
    );
    expect(urlEncoded).not.toContain('ST-987654-secret');
    expect(urlEncoded).not.toContain('2233719999');
  });

  it('S-03: strips programPlan grade/module fingerprints from shared snapshots and crossSelectCourses in shared workspaces', () => {
    const ws = createDefaultWorkspace();
    const base = ws.catalog.courses[0];
    const taggedCourse: CourseClass = {
      ...base,
      classType: 'FANKC',
      courseTypeName: '方案内跨选 · 跨学年提前修（计算机专业核心模块）',
      isPreselected: true,
      planScope: 'advance',
      planTermLabel: '大三下 · 2026-2027-2',
      planGroupName: '计算机2024级专业核心模块',
      plannedSemester: 6,
      remark:
        '面向班级：计科2401 · 命中培养方案「2024级计算机科学与技术」 · 计划修读：大三下 · 2026-2027-2 · 模块：计算机2024级专业核心模块',
    };
    ws.catalog.courses = [taggedCourse];
    ws.catalog.studentCode = '2233719999';
    ws.crossSelectCourses = [{ ...taggedCourse, teachingClassId: 'CROSS-PERSONAL-1' }];

    const sharedSnap = sanitizeSnapshotForSharing(ws.catalog);
    expect(sharedSnap.studentCode).toBeUndefined();
    expect(sharedSnap.courses[0].planScope).toBeUndefined();
    expect(sharedSnap.courses[0].planTermLabel).toBeUndefined();
    expect(sharedSnap.courses[0].planGroupName).toBeUndefined();
    expect(sharedSnap.courses[0].plannedSemester).toBeUndefined();
    expect(sharedSnap.courses[0].courseTypeName).toBe('方案内跨选');
    expect(sharedSnap.courses[0].remark || '').not.toContain('计划修读');
    expect(sharedSnap.courses[0].remark || '').not.toContain('2026-2027-2');
    expect(sharedSnap.courses[0].remark || '').not.toContain('模块：');
    expect(sharedSnap.courses[0].remark || '').not.toContain('命中培养方案');

    const sharedWs = sanitizeWorkspaceForSharing(ws);
    expect(sharedWs.catalog.studentCode).toBeUndefined();
    expect(sharedWs.crossSelectCourses[0].isPreselected).toBe(false);
    expect(sharedWs.crossSelectCourses[0].planScope).toBeUndefined();
    expect(sharedWs.crossSelectCourses[0].planTermLabel).toBeUndefined();
    expect(sharedWs.crossSelectCourses[0].planGroupName).toBeUndefined();
    expect(sharedWs.crossSelectCourses[0].remark || '').not.toContain('命中培养方案');
  });

  it('S-04: restricts attestServerUrl to login/attest hosts, wipes MFA state after 5 failed verifies, and honors exact choiceLabel', async () => {
    const cas = new XjtuCasSession();
    try {
      // 1) attestServerUrl 指向 xkfw.xjtu.edu.cn（非 login/attest）必须拒绝
      (cas as unknown as { pendingMFAState: string }).pendingMFAState = 'state-1';
      cas.http.request = async () => ({
        status: 200,
        finalUrl: 'https://login.xjtu.edu.cn/cas/mfa/initByType/securephone',
        redirectChain: [],
        headers: new Headers(),
        bodyBuffer: Buffer.from('{}'),
        bodyText: JSON.stringify({
          code: 0,
          data: {
            gid: 'gid-evil',
            attestServerUrl: 'https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do',
          },
        }),
      });
      await expect(cas.initMFA('securephone')).rejects.toThrow(/不受信任/);

      // 2) verifyMFACode 连续失败 5 次自动销毁 currentMFA 与 pendingPassword
      (cas as unknown as { setPendingPassword: (p: string) => void }).setPendingPassword('SecretPwd');
      (cas as unknown as { currentMFA: unknown }).currentMFA = {
        type: 'securephone',
        state: 'state-1',
        gid: 'gid-ok',
        attestServerUrl: 'https://attest.xjtu.edu.cn/attest',
        flow: 'mfa',
        trustAgent: 'true',
        verifyFailCount: 0,
      };
      cas.http.request = async () => ({
        status: 200,
        finalUrl: 'https://attest.xjtu.edu.cn/attest/api/guard/securephone/valid',
        redirectChain: [],
        headers: new Headers(),
        bodyBuffer: Buffer.from('{}'),
        bodyText: JSON.stringify({ code: 0, data: { status: 0 } }),
      });

      for (let i = 0; i < 4; i++) {
        const res = await cas.verifyMFACode('000000');
        expect(res).toEqual({ error: '验证码错误' });
      }
      const fifth = await cas.verifyMFACode('000000');
      expect('error' in fifth && fifth.error).toContain('连续错误次数过多');
      expect((cas as unknown as { currentMFA: unknown }).currentMFA).toBeNull();
      expect((cas as unknown as { getPendingPassword: () => string }).getPendingPassword()).toBe('');

      // 3) chooseAccount 优先精确匹配 choiceLabel（支持非“本科/研究”命名的双学籍）
      let submittedUsername = '';
      (cas as unknown as { accountChoiceExecution: string }).accountChoiceExecution = 'exec-1';
      (cas as unknown as { accountChoices: Array<{ name: string; label: string }> }).accountChoices = [
        { name: '工号A', label: 'label_first' },
        { name: '工号B', label: 'label_second' },
      ];
      cas.http.request = async (url, opts) => {
        if (url.includes('/cas/login')) {
          submittedUsername = opts?.form?.username ?? '';
          return {
            status: 200,
            finalUrl: 'https://xkfw.xjtu.edu.cn/',
            redirectChain: ['https://xkfw.xjtu.edu.cn/?employeeNo=2233710002'],
            headers: new Headers(),
            bodyBuffer: Buffer.from('ok'),
            bodyText: 'ok',
          };
        }
        if (url.includes('register.do')) {
          return {
            status: 200,
            finalUrl: url,
            redirectChain: [],
            headers: new Headers(),
            bodyBuffer: Buffer.from('{}'),
            bodyText: JSON.stringify({ code: 1, data: { token: 'tok-ok', number: '2233710002' } }),
          };
        }
        return {
          status: 200,
          finalUrl: url,
          redirectChain: [],
          headers: new Headers(),
          bodyBuffer: Buffer.from('{}'),
          bodyText: JSON.stringify({ code: '1' }),
        };
      };
      const chooseRes = await cas.chooseAccount('postgraduate', 'label_second');
      expect(submittedUsername).toBe('label_second');
      expect(chooseRes).toMatchObject({ success: true, studentCode: '2233710002' });
    } finally {
      cas.logout();
    }
  });

  it('S-05: blocks cross-subdomain CASTGC cookie tossing and rejects full ASCII control characters', () => {
    const jar = new CookieJar();
    jar.setFromHeader(
      'CASTGC=legit_tgc; Path=/; Secure; HttpOnly',
      new URL('https://login.xjtu.edu.cn/cas/login'),
    );
    // ehall 试图写入父域 .xjtu.edu.cn 的 CASTGC 覆盖 login.xjtu.edu.cn -> 必须丢弃
    jar.setFromHeader(
      'CASTGC=tossed_tgc; Domain=.xjtu.edu.cn; Path=/cas; Secure',
      new URL('https://ehall.xjtu.edu.cn/'),
    );
    // login.xjtu.edu.cn 自身尝试把 CASTGC 扩宽到 .xjtu.edu.cn -> 也必须丢弃
    jar.setFromHeader(
      'CASTGC=wide_tgc; Domain=.xjtu.edu.cn; Path=/cas; Secure',
      new URL('https://login.xjtu.edu.cn/cas/login'),
    );

    const cookieHdr = jar.getCookieHeader(new URL('https://login.xjtu.edu.cn/cas/login'));
    expect(cookieHdr).toBe('CASTGC=legit_tgc');

    // 同路径长度下 hostOnly 优先于泛域 Cookie
    jar.setFromHeader('PREF=domain_val; Domain=.xjtu.edu.cn; Path=/', new URL('https://xkfw.xjtu.edu.cn/'));
    jar.setFromHeader('PREF=host_val; Path=/', new URL('https://xkfw.xjtu.edu.cn/'));
    const xkHdr = jar.getCookieHeader(new URL('https://xkfw.xjtu.edu.cn/'));
    expect(xkHdr.indexOf('PREF=host_val')).toBeLessThan(xkHdr.indexOf('PREF=domain_val'));

    // 控制字符校验覆盖 \x0b, \x7f, \t
    expect(hasControlChars('abc\x7fdef')).toBe(true);
    expect(hasControlChars('abc\x0bdef')).toBe(true);
    expect(hasCookieControlChars('abc\tdef')).toBe(true);
  });

  it('S-06: bounds adversarial snapshot re-parsing time and returns 404 for missing static assets', async () => {
    // 1) 20,000 门带恶意长逗号数字串的未排课快照，不应阻塞主线程数秒
    const advCourses = Array.from({ length: 20000 }, (_, i) => ({
      teachingClassId: `ADV-${i}`,
      courseName: `课${i}`,
      rawSchedule: '星期一 1-2节 ' + '1,'.repeat(180) + 'X 星期二 3-4节',
      sessions: [],
    }));
    const t0 = performance.now();
    const snap = validateCatalogSnapshot({
      version: 1,
      termLabel: 'adv',
      courses: advCourses,
    });
    const elapsed = performance.now() - t0;
    expect(snap.courses).toHaveLength(20000);
    expect(elapsed).toBeLessThan(1500);

    // 2) 缺失的 /assets/*.js 静态分块返回 404，而非 200 text/html
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'xjtu-static-404-'));
    fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html>ok</html>', 'utf8');

    const app = createApp({ distDir: tmpDist, allowDevOrigin: false });
    const srv = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (srv.address() as AddressInfo).port;
    const getStatus = (reqPath: string) =>
      new Promise<{ status: number; contentType: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET' }, (res) => {
          res.resume();
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              contentType: String(res.headers['content-type'] ?? ''),
            }),
          );
        });
        req.on('error', reject);
        req.end();
      });

    try {
      const missingAsset = await getStatus('/assets/CourseDetailModal-OLDHASH.js');
      expect(missingAsset.status).toBe(404);
      expect(missingAsset.contentType).not.toContain('text/html');

      const missingRootJs = await getStatus('/nonexistent.js');
      expect(missingRootJs.status).toBe(404);

      const spaRoot = await getStatus('/');
      expect(spaRoot.status).toBe(200);
      expect(spaRoot.contentType).toContain('text/html');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('P-02: compresses slot-equivalent parallel classes to avoid false-unsolvable truncation and expands teacher variants', () => {
    const makeClass = (
      id: string,
      key: string,
      name: string,
      day: number,
      startP: number,
      teacher: string,
    ): CourseClass => ({
      teachingClassId: id,
      courseNumber: key,
      courseKey: `${key}::NO`,
      courseName: name,
      teacherName: teacher,
      credit: 2,
      classType: 'TJKC',
      courseTypeName: '专业必修',
      courseNature: 'major_required',
      campus: '1',
      campusName: '兴庆校区',
      teachingPlace: '中2-1200',
      classTime: '',
      sessions: [
        {
          dayOfWeek: day,
          startPeriod: startP,
          endPeriod: startP + 1,
          weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
          weekText: '1-16周',
          location: '中2-1200',
        },
      ],
    });

    const afternoonSlots: Array<[number, number]> = [
      [1, 3],
      [1, 5],
      [2, 3],
      [2, 5],
      [3, 3],
      [3, 5],
    ];

    // 7 门课竞争 6 个下午槽，仅第 0 门课额外有 1 个早八救星班（过去触发 25 万节点截断误报无解）
    const groups: CourseGroup[] = Array.from({ length: 7 }, (_, g) => {
      const classes: CourseClass[] = [];
      const count = g === 0 ? 23 : 24;
      for (let c = 0; c < count; c++) {
        const [d, p] = afternoonSlots[c % 6];
        classes.push(makeClass(`G${g}_A${c}`, `G${g}`, `必修课_${g}`, d, p, `教师_${c}`));
      }
      if (g === 0) {
        classes.push(makeClass('G0_EARLY', 'G0', '必修课_0', 1, 1, '早八救星老师'));
      }
      return {
        courseKey: `G${g}::NO`,
        courseNumber: `G${g}`,
        courseName: `必修课_${g}`,
        credit: 2,
        classType: 'TJKC',
        courseTypeName: '专业必修',
        courseNature: 'major_required',
        departmentName: '测试学院',
        classes,
      };
    });

    const t0 = performance.now();
    const res = solveSchedules([], groups, {
      avoidEarlyMorning: true,
      avoidEvening: false,
      minimizeCrossCampus: true,
      preferCompactDays: true,
      avoidFullClasses: false,
      maxResults: 6,
    });
    const elapsed = performance.now() - t0;

    expect(res.truncated).toBe(false);
    expect(res.solutions).toHaveLength(6);
    expect(elapsed).toBeLessThan(200);
    for (const sol of res.solutions) {
      expect(sol.classes).toHaveLength(7);
      expect(sol.classes.some((c) => c.teachingClassId === 'G0_EARLY')).toBe(true);
      expect(analyzePlan(sol.classes).conflicts).toHaveLength(0);
    }

    // 单门课所有 10 个平行班在同一时间槽（仅 1 个等效桶）时，仍应展开返回 maxResults=6 个不同教师选项
    const sameSlotGroup: CourseGroup = {
      courseKey: 'SAME::NO',
      courseNumber: 'SAME',
      courseName: '同槽多师课',
      credit: 2,
      classType: 'TJKC',
      courseTypeName: '专业必修',
      courseNature: 'major_required',
      departmentName: '测试学院',
      classes: Array.from({ length: 10 }, (_, i) =>
        makeClass(`SAME-${i}`, 'SAME', '同槽多师课', 2, 3, `师${i}`),
      ),
    };
    const expanded = solveSchedules([], [sameSlotGroup], {
      avoidEarlyMorning: true,
      avoidEvening: false,
      minimizeCrossCampus: false,
      preferCompactDays: false,
      avoidFullClasses: false,
      maxResults: 6,
    });
    expect(expanded.solutions).toHaveLength(6);
    expect(new Set(expanded.solutions.map((s) => s.classes[0].teachingClassId)).size).toBe(6);
  });

  it('P-04: fast-hydrates trusted 10,000-course IndexedDB snapshot without re-running full regex sanitization', async () => {
    const mirror = new Map<string, string>();
    const records = new Map<string, unknown>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => mirror.get(key) ?? null,
      setItem: (key: string, value: string) => mirror.set(key, value),
      removeItem: (key: string) => mirror.delete(key),
    });
    const db = {
      transaction: () => {
        const tx = {
          oncomplete: () => {},
          objectStore: () => ({
            get: (key: string) => {
              const request = { result: records.get(key), onsuccess: () => {} };
              queueMicrotask(() => request.onsuccess());
              return request;
            },
            put: (value: unknown, key: string) => {
              records.set(key, value);
            },
          }),
        };
        queueMicrotask(() => tx.oncomplete());
        return tx;
      },
    };
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req = { result: db, onsuccess: () => {} };
        queueMicrotask(() => req.onsuccess());
        return req;
      },
    });

    const ws = createDefaultWorkspace();
    const seed = ws.catalog.courses[0];
    ws.catalog = {
      ...ws.catalog,
      courses: Array.from({ length: 10000 }, (_, i) => ({
        ...seed,
        teachingClassId: `FAST-${i}`,
      })),
    };
    const refs: WorkspaceSaveRefs = {};
    expect((await saveWorkspaceAsync(ws, refs)).ok).toBe(true);

    const t0 = performance.now();
    const restored = await loadWorkspaceAsync();
    const elapsed = performance.now() - t0;

    expect(restored.catalog.courses).toHaveLength(10000);
    expect(elapsed).toBeLessThan(150);
  });
});
