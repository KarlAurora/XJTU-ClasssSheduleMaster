import { afterEach, describe, expect, it, vi } from 'vitest';
import { XjtuCasSession } from '../server/auth/casClient';
import { JwxtSchoolCourseClient } from '../server/course/jwxtClient';
import { XkfwReadOnlyClient } from '../server/course/xkfwClient';
import type { CourseClass } from '../shared/types';
import { createDemoSnapshot } from '../shared/demoData';
import { exportToCourseGeniusConfig } from '../shared/exporters';
import { extractBatchTermCodes, inferTermCodeFromBatch } from '../shared/termCode';
import {
  applyCatalogSync,
  createDefaultWorkspace,
  flushHotUserToLocalStorage,
  loadWorkspaceAsync,
  sanitizeWorkspaceData,
  saveWorkspaceAsync,
  type WorkspaceSaveRefs,
} from '../src/lib/storage';

afterEach(() => vi.unstubAllGlobals());

function fakeResp(url: string, body: string, status = 200) {
  return {
    status,
    finalUrl: url,
    redirectChain: [],
    headers: new Headers(),
    bodyBuffer: Buffer.from(body),
    bodyText: body,
  };
}

describe('Issue #20 secondary compatibility & hardening checks', () => {
  it('parses spring/autumn/summer-session semester names in extractBatchTermCodes', () => {
    expect(extractBatchTermCodes('2025-2026学年春季学期第一轮选课', 'uuid-abc')).toEqual([
      '2025-2026-2',
    ]);
    expect(extractBatchTermCodes('2026-2027学年秋季学期预选', '')).toEqual(['2026-2027-1']);
    expect(extractBatchTermCodes('2025-2026学年夏季小学期选课', '')).toEqual(['2025-2026-3']);
    expect(
      inferTermCodeFromBatch(
        '2026-2027学年秋季学期第一轮',
        '32char-uuid',
        [
          { code: '2025-2026-2', name: '2025-2026-2' },
          { code: '2026-2027-1', name: '2026-2027-1' },
        ],
        '2025-2026-2',
      ),
    ).toBe('2026-2027-1');
  });

  it('prevents account switch via captcha retry when account changes and resets jwxt cache by epoch', async () => {
    const cas = new XjtuCasSession();
    const jwxt = new JwxtSchoolCourseClient(cas);
    try {
      cas.token = 'old-tok';
      cas.studentCode = 'student-a';
      (cas as any).account = 'student-a';
      (cas as any).captchaCASURL = 'https://login.xjtu.edu.cn/cas/login';
      (cas as any).captchaExecution = 'e1s1';
      (jwxt as any).kcbcxInitialized = true;
      (jwxt as any).cachedCurrentTerm = '2025-2026-1';

      let initRequests = 0;
      cas.http.request = async (url) => {
        if (url.includes('index.do') && url.includes('kcbcx')) {
          initRequests++;
          return fakeResp(url, '<html>kcbcx</html>');
        }
        if (url.includes('currentUser.do')) {
          return fakeResp(url, JSON.stringify({ code: 0, datas: { userId: 'student-b' } }));
        }
        if (url.includes('dqxnxq.do')) {
          return fakeResp(url, JSON.stringify({ datas: { dqxnxq: { rows: [{ DM: '2025-2026-2' }] } } }));
        }
        if (url.includes('xnxqcx.do')) {
          return fakeResp(url, JSON.stringify({ datas: { xnxqcx: { rows: [{ DM: '2025-2026-2', MC: '2025-2026-2' }] } } }));
        }
        if (url.includes('44e02e19')) {
          return fakeResp(url, JSON.stringify({ datas: { code: { rows: [{ id: '01', name: '计算机学院' }] } } }));
        }
        return fakeResp(url, 'ok');
      };

      const startEpoch = cas.currentEpoch;
      const loginRes = await cas.login('student-b', 'pwd', '1234', 'jwxt');
      expect(cas.currentEpoch).toBeGreaterThan(startEpoch);
      expect(loginRes).toMatchObject({ success: true, studentCode: 'student-b' });

      const meta = await jwxt.getMetadata();
      expect(initRequests).toBe(1);
      expect(meta.currentTerm).toBe('2025-2026-2');
    } finally {
      cas.logout();
    }
  });

  it('retries a single transient JWXT page failure once before aborting fetchCatalogCourses', async () => {
    const cas = new XjtuCasSession();
    cas.ensureJwxtSso = async () => ({ ready: true, needsSafetyVerify: false });
    const jwxt = new JwxtSchoolCourseClient(cas);
    let page2Attempts = 0;

    cas.http.request = async (url, opts) => {
      if (url.includes('kcbcx') && url.includes('index.do')) {
        return fakeResp(url, 'ok');
      }
      if (url.includes('qxfbkccx.do')) {
        const page = opts?.form?.pageNumber;
        if (page === '1') {
          const rows = Array.from({ length: 100 }, (_, i) => ({
            JXBID: `P1-${i}`,
            KCH: `C${i}`,
            KCM: `课程${i}`,
            XXXQDM: '1',
            YPSJDD: '1-16周 星期一 1-2节 中2-1200',
            SFXGXK: '0',
          }));
          return fakeResp(url, JSON.stringify({ datas: { qxfbkccx: { totalSize: 101, rows } } }));
        }
        if (page === '2') {
          page2Attempts++;
          if (page2Attempts === 1) throw new Error('transient timeout');
          return fakeResp(
            url,
            JSON.stringify({
              datas: {
                qxfbkccx: {
                  totalSize: 101,
                  rows: [
                    {
                      JXBID: 'P2-1',
                      KCH: 'C100',
                      KCM: '课程100',
                      XXXQDM: '1',
                      YPSJDD: '1-16周 星期二 1-2节 中2-1200',
                      SFXGXK: '0',
                    },
                  ],
                },
              },
            }),
          );
        }
      }
      throw new Error(`unexpected ${url}`);
    };

    try {
      const list = await jwxt.fetchCatalogCourses({ termCode: '2025-2026-2', campusCodes: ['1'] });
      expect(page2Attempts).toBe(2);
      expect(list).toHaveLength(101);
    } finally {
      cas.logout();
    }
  });

  it('keeps syncCatalog querySelected + pool queries parallel and formats human-readable pool warnings', async () => {
    const cas = new XjtuCasSession();
    cas.token = 'tok';
    cas.studentCode = 'stu1';
    cas.campus = '1';
    cas.batchCode = '20252026201';
    cas.isSessionAlive = async () => true;
    const client = new XkfwReadOnlyClient(cas);

    let selectedResolved = false;
    let poolStartedWhileSelectedPending = false;
    client.querySelected = async () => {
      await new Promise((r) => setTimeout(r, 20));
      selectedResolved = true;
      return [];
    };
    client.queryPool = async (pool) => {
      if (!selectedResolved) poolStartedWhileSelectedPending = true;
      if (pool === 'FAWKC') throw new Error('pool failed');
      return [createDemoSnapshot().courses[0]];
    };

    const warnings: string[] = [];
    try {
      await client.syncCatalog(['1'], ['TJKC', 'FAWKC'], warnings);
      expect(poolStartedWhileSelectedPending).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('跨专业跨选');
      expect(warnings[0]).toContain('FAWKC');
    } finally {
      cas.logout();
    }
  });

  it('merges trainingPlan when upgrading from JWXT-only to xkfw and cleans re-synced retained cross courses', () => {
    const demo = createDemoSnapshot();
    const jwxtOnlySnap = {
      ...demo,
      source: 'xkfw' as const,
      batchCode: 'JWXT-2025-2026-2',
      batchName: '2025-2026学年第二学期（教务全校课表）',
      termLabel: '2025-2026学年第二学期（教务全校课表）',
      courses: demo.courses
        .filter((c) => c.classType === 'FAWKC')
        .map((c) => ({ ...c, dataSource: 'jwxt' as const })),
      selectedIds: [],
    };
    const ws = createDefaultWorkspace(jwxtOnlySnap);
    expect(ws.trainingPlan).toHaveLength(0);

    // 稍后同学期开放选课系统并同步 TJKC/TYKC：应保留方案且补全培养计划
    const xkfwSnap = {
      ...demo,
      source: 'xkfw' as const,
      batchCode: '20252026201',
      batchName: '2025-2026学年第二学期第一轮',
      termLabel: '2025-2026学年第二学期第一轮',
      studentCode: '2233710001',
    };
    const upgraded = applyCatalogSync(ws, xkfwSnap);
    expect(upgraded.trainingPlan.length).toBeGreaterThan(0);

    // 部分同步遗漏某已选课 -> 暂存 crossSelectCourses；下次全量同步恢复 -> 应从 crossSelectCourses 清理重复项
    const keptId = upgraded.plans[0].selections[0].teachingClassId;
    const partial = applyCatalogSync(upgraded, {
      ...xkfwSnap,
      courses: xkfwSnap.courses.filter((c) => c.teachingClassId !== keptId),
    });
    expect(partial.crossSelectCourses.some((c) => c.teachingClassId === keptId)).toBe(true);
    const fullAgain = applyCatalogSync(partial, xkfwSnap);
    expect(fullAgain.crossSelectCourses.some((c) => c.teachingClassId === keptId)).toBe(false);
  });

  it('bounds and deduplicates crossSelectCourses in sanitizeWorkspaceData while keeping >5000 courses', () => {
    const ws = createDefaultWorkspace();
    const base = ws.catalog.courses[0];
    ws.crossSelectCourses = [
      ...Array.from({ length: 6000 }, (_, i) => ({ ...base, teachingClassId: `C-${i}` })),
      { ...base, teachingClassId: 'C-0' }, // duplicate
    ];
    const clean = sanitizeWorkspaceData(ws);
    expect(clean.crossSelectCourses).toHaveLength(6000);
  });

  it('recovers incremental crossSelectCourses on pagehide even when main catalog exceeds localStorage threshold', async () => {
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
              const request = { result: structuredClone(records.get(key)), onsuccess: () => {} };
              queueMicrotask(() => request.onsuccess());
              return request;
            },
            put: (value: unknown, key: string) => {
              records.set(key, structuredClone(value));
            },
          }),
        };
        setTimeout(() => tx.oncomplete(), 0);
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

    const initial = createDefaultWorkspace();
    const seed = initial.catalog.courses[0];
    // 构造 >1500 门课的大目录（仅存于 IndexedDB）
    initial.catalog = {
      ...initial.catalog,
      courses: Array.from({ length: 1600 }, (_, i) => ({
        ...seed,
        teachingClassId: `BIG-${i}`,
      })),
    };
    const refs: WorkspaceSaveRefs = {};
    expect((await saveWorkspaceAsync(initial, refs)).ok).toBe(true);

    // 大目录不变，仅新增 1 门跨选课并排入方案，250ms 内触发 pagehide
    const newCross = { ...seed, teachingClassId: 'CROSS-NEW-1' };
    const edited = {
      ...initial,
      crossSelectCourses: [newCross],
      plans: initial.plans.map((p, idx) =>
        idx === 0
          ? { ...p, selections: [...p.selections, { teachingClassId: newCross.teachingClassId }] }
          : p,
      ),
    };
    flushHotUserToLocalStorage(edited, refs);

    const recovered = await loadWorkspaceAsync();
    expect(recovered.catalog.courses).toHaveLength(1600);
    expect(recovered.crossSelectCourses.map((c) => c.teachingClassId)).toEqual(['CROSS-NEW-1']);
    expect(recovered.plans[0].selections.some((s) => s.teachingClassId === 'CROSS-NEW-1')).toBe(
      true,
    );
  });

  it('combines #15 and #16 export guards: skips unverified IDs while blocking retained preselected conflicts', () => {
    const courses = createDemoSnapshot().courses;
    const pre = { ...courses[0], teachingClassId: 'REAL-PRE-1', dataSource: 'xkfw' as const, isPreselected: true };
    const conflictReal = {
      ...courses[0],
      teachingClassId: 'REAL-NEW-2',
      courseKey: 'OTHER::NO',
      dataSource: 'xkfw' as const,
      isPreselected: false,
    };
    const synthetic = {
      ...courses[0],
      teachingClassId: 'JWXT-2025-2026-2-C1-01',
      courseKey: 'SYN::NO',
      dataSource: 'jwxt' as const,
    };
    const map = new Map<string, CourseClass>([
      [pre.teachingClassId, pre],
      [conflictReal.teachingClassId, conflictReal],
      [synthetic.teachingClassId, synthetic],
    ]);

    // 合成编号不触发退课且被跳过
    expect(
      exportToCourseGeniusConfig(
        [{ teachingClassId: pre.teachingClassId }, { teachingClassId: synthetic.teachingClassId }],
        map,
        [pre],
      ),
    ).toEqual({ course: [], delcourses: [] });

    // 真实冲突教学班试图退选仍保留在方案中的 pre -> 抛错阻断
    expect(() =>
      exportToCourseGeniusConfig(
        [
          { teachingClassId: pre.teachingClassId, locked: true },
          { teachingClassId: conflictReal.teachingClassId, volunteerRank: '1' },
        ],
        map,
        [pre],
      ),
    ).toThrow(/保留/);
  });
});
