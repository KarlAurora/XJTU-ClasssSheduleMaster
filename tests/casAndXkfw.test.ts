import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CookieJar, HttpSessionClient } from '../server/http/cookieJar';
import { encryptCasPassword, getDeviceFingerprint } from '../server/auth/crypto';
import {
  extractAccountChoices,
  extractAlertMessage,
  extractEmployeeNoFromChain,
  extractExecution,
  isSafetyVerifyPage,
  isSuccessCode,
  XjtuCasSession,
} from '../server/auth/casClient';
import { XkfwReadOnlyClient } from '../server/course/xkfwClient';
import {
  extractXkfwPagePayload,
  normalizeSelectedRecords,
  normalizeXkfwRecords,
} from '../server/course/xkfwNormalizer';

describe('CookieJar', () => {
  it('scopes cookies across subdomains, respects paths, and handles deletion', () => {
    const jar = new CookieJar();
    const casUrl = new URL('https://login.xjtu.edu.cn/cas/login');
    const xkfwUrl = new URL('https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/student/register.do');

    jar.setFromHeader('SESSION=cas-abc; Path=/cas; HttpOnly', casUrl);
    jar.setFromHeader('ROOT=shared; Domain=.xjtu.edu.cn; Path=/', casUrl);
    jar.setFromHeader('JSESSIONID=xk-123; Path=/xsxkapp', xkfwUrl);

    expect(jar.getCookieHeader(casUrl)).toContain('SESSION=cas-abc');
    expect(jar.getCookieHeader(casUrl)).toContain('ROOT=shared');
    expect(jar.getCookieHeader(casUrl)).not.toContain('JSESSIONID=xk-123');

    expect(jar.getCookieHeader(xkfwUrl)).toContain('JSESSIONID=xk-123');
    expect(jar.getCookieHeader(xkfwUrl)).toContain('ROOT=shared');
    expect(jar.getCookieHeader(xkfwUrl)).not.toContain('SESSION=cas-abc');

    // Max-Age=0 deletes cookie
    jar.setFromHeader('JSESSIONID=expired; Path=/xsxkapp; Max-Age=0', xkfwUrl);
    expect(jar.getCookieHeader(xkfwUrl)).not.toContain('JSESSIONID=');
  });

  it('honors Max-Age over Expires in either order and ignores invalid Max-Age', () => {
    const jar = new CookieJar();
    const url = new URL('https://login.xjtu.edu.cn/cas/login');
    const past = 'Thu, 01 Jan 1970 00:00:00 GMT';
    const future = 'Fri, 01 Jan 2099 00:00:00 GMT';
    for (const attributes of [
      `Expires=${past}; Max-Age=60`,
      `Max-Age=60; Expires=${past}`,
    ]) {
      jar.setFromHeader(`SESSION=valid; ${attributes}`, url);
      expect(jar.getCookieHeader(url)).toContain('SESSION=valid');
    }
    for (const attributes of [
      `Expires=${future}; Max-Age=0`,
      `Max-Age=0; Expires=${future}`,
    ]) {
      jar.setFromHeader('SESSION=valid', url);
      jar.setFromHeader(`SESSION=old; ${attributes}`, url);
      expect(jar.getCookieHeader(url)).not.toContain('SESSION=');
    }
    jar.setFromHeader(`SESSION=valid; Max-Age=0oops; Expires=${future}`, url);
    expect(jar.getCookieHeader(url)).toContain('SESSION=valid');
  });

  it('enforces timeout and abortAll during stalled response body streaming and strips headers across cross-origin redirects', async () => {
    const origFetch = globalThis.fetch;
    try {
      // 1) 响应头 200 返回后流式传输无限挂起，必须在 timeoutMs 内中止而非永久卡死
      globalThis.fetch = (async () => {
        const stalledStream = new ReadableStream<Uint8Array>({
          start() {
            // never enqueues or closes
          },
        });
        return new Response(stalledStream, { status: 200 });
      }) as typeof fetch;

      const client = new HttpSessionClient();
      const t0 = performance.now();
      await expect(
        client.request('https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do', {
          timeoutMs: 80,
          totalTimeoutMs: 200,
        }),
      ).rejects.toThrow();
      expect(performance.now() - t0).toBeLessThan(800);

      // 2) 跨 Origin 重定向时自动剥离 Referer / X-Requested-With / Token
      const capturedHeaders: Array<Record<string, string>> = [];
      let callCount = 0;
      globalThis.fetch = (async (_input, init) => {
        callCount++;
        capturedHeaders.push({ ...((init?.headers as Record<string, string>) ?? {}) });
        if (callCount === 1) {
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://login.xjtu.edu.cn/cas/login' },
          });
        }
        return new Response('<html>ok</html>', { status: 200 });
      }) as typeof fetch;

      client.setDefaultHeader('Token', 'secret-xkfw-token');
      await client.request('https://jwxt.xjtu.edu.cn/jwapp/sys/kcbcx/*default/index.do', {
        headers: {
          Referer: 'https://jwxt.xjtu.edu.cn/jwapp/sys/kcbcx/index.do',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      expect(capturedHeaders).toHaveLength(2);
      expect(capturedHeaders[1]['Referer']).toBeUndefined();
      expect(capturedHeaders[1]['X-Requested-With']).toBeUndefined();
      expect(capturedHeaders[1]['Token']).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('CAS crypto & fingerprint', () => {
  it('encrypts password with RSA PKCS1_v1_5 and __RSA__ prefix', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const enc = encryptCasPassword(publicKey, 'MySecret!2026');
    expect(enc.startsWith('__RSA__')).toBe(true);

    const ct = Buffer.from(enc.slice('__RSA__'.length), 'base64');
    const decrypted = crypto.privateDecrypt(
      { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
      ct,
    );
    expect(decrypted.toString('utf8')).toBe('MySecret!2026');
  });

  it('generates stable 32-char lowercase hex device fingerprint', () => {
    const fp1 = getDeviceFingerprint();
    const fp2 = getDeviceFingerprint();
    expect(fp1).toBe(fp2);
    expect(fp1).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('CAS HTML parsers', () => {
  it('extracts execution, alerts, safety verify, account choices, and employeeNo', () => {
    const loginHtml = `
      <form id="fm1">
        <input type="hidden" name="execution" value="e1s1_token_xyz" />
        <el-alert title="用户名或密码错误" type="error"></el-alert>
      </form>
    `;
    expect(extractExecution(loginHtml)).toBe('e1s1_token_xyz');
    expect(extractAlertMessage(loginHtml)).toBe('用户名或密码错误');

    const secHtml = `
      <form>
        <input name="secState" value="sec_998" />
        <input name="execution" value="e2s1" />
        <input name="_eventId" value="submit" />
        <div>选择安全认证 Safety Verify</div>
      </form>
    `;
    expect(isSafetyVerifyPage(secHtml)).toBe(true);

    const choiceHtml = `
      <div class="account-wrap"><div class="name">本科生账号</div><el-radio label="u_2233"></el-radio></div>
      <div class="account-wrap"><div class="name">研究生账号</div><el-radio label="g_3124"></el-radio></div>
    `;
    expect(extractAccountChoices(choiceHtml)).toEqual([
      { name: '本科生账号', label: 'u_2233' },
      { name: '研究生账号', label: 'g_3124' },
    ]);

    expect(
      extractEmployeeNoFromChain([
        'https://xkfw.xjtu.edu.cn',
        'https://xkfw.xjtu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?employeeNo=2233710045&ticket=ST-1',
      ]),
    ).toBe('2233710045');

    expect(isSuccessCode(0)).toBe(true);
    expect(isSuccessCode('1')).toBe(true);
    expect(isSuccessCode('302')).toBe(false);
  });
});

describe('xkfw response normalizers', () => {
  const campusMap = new Map([
    ['1', '兴庆校区'],
    ['3', '创新港校区'],
  ]);

  it('normalizes programCourse / recommendedCourse nested tcList including TYKC sportName', () => {
    const raw = [
      {
        courseNumber: 'PE1004',
        courseName: '大学体育IV',
        credit: '1',
        typeName: '公共体育',
        tcList: [
          {
            teachingClassID: '202520262PE100401',
            teacherName: '高鹏飞',
            sportName: '羽毛球',
            campus: '1',
            teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
            classCapacity: '36',
            numberOfSelected: '30',
          },
        ],
      },
    ];

    const list = normalizeXkfwRecords(raw, 'TYKC', campusMap, '1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      teachingClassId: '202520262PE100401',
      courseName: '大学体育IV-羽毛球',
      credit: 1,
      campusName: '兴庆校区',
      capacity: 36,
      selectedCount: 30,
    });
    expect(list[0].sessions).toHaveLength(1);
    expect(list[0].sessions[0].dayOfWeek).toBe(2);
    expect(list[0].sessions[0].startPeriod).toBe(7);
  });

  it('normalizes publicCourse (XGXK) structured teachingTimeList', () => {
    const raw = [
      {
        teachingClassID: '202520262CORE101501',
        courseNumber: 'CORE1015',
        courseName: '音乐鉴赏',
        teacherName: '韩雪梅',
        credit: 2,
        campus: '1',
        publicCourseTypeName: '通识核心课',
        teachingTimeList: [
          {
            weekName: '1-16周',
            dayOfWeek: '3',
            beginSection: '9',
            endSection: '10',
            teachingPlace: '宪梓堂',
          },
        ],
      },
    ];

    const list = normalizeXkfwRecords(raw, 'XGXK', campusMap, '1');
    expect(list).toHaveLength(1);
    expect(list[0].courseTypeName).toBe('通识核心课');
    expect(list[0].sessions[0]).toMatchObject({
      dayOfWeek: 3,
      startPeriod: 9,
      endPeriod: 10,
      location: '宪梓堂',
    });
  });

  it('normalizes courseResult (selected courses)', () => {
    const list = normalizeSelectedRecords(
      [
        {
          teachingClassID: '202520262EELC32270402',
          courseName: '模拟电子技术基础',
          teacherName: '王振兴',
          teachingPlace: '1-16周 星期一 1-2节 东1东-312',
          campus: '1',
          campusName: '兴庆校区',
          credit: '3',
        },
      ],
      campusMap,
    );
    expect(list).toHaveLength(1);
    expect(list[0].isPreselected).toBe(true);
    expect(list[0].credit).toBe(3);
    expect(list[0].sessions[0].location).toBe('东1东-312');
  });

  it('handles TYKC flat records (empty tcList), parent sportName, and auto-promotes PE courses from TJKC/courseResult', () => {
    const flatRaw = [
      {
        teachingClassID: '202520262PHED100401',
        courseNumber: 'PHED1004',
        courseName: '大学体育IV',
        sportName: '网球',
        credit: '1',
        teacherName: '程老师',
        campus: '1',
        tcList: [], // 空 tcList 不应吞掉扁平教学班记录
        teachingTimeList: [
          { weekName: '1-16周', dayOfWeek: '5', beginSection: '7', endSection: '8', teachingPlace: '兴庆室外网球场' },
        ],
      },
      {
        courseNumber: 'PHED1004',
        courseName: '大学体育IV',
        sportName: '乒乓球', // sportName 位于父节点时也应正确继承
        credit: '1',
        tcList: [
          {
            teachingClassID: '202520262PHED100402',
            teacherName: '赵老师',
            campus: '1',
            teachingPlace: '1-16周 星期四 3-4节 文体中心乒乓球馆',
          },
        ],
      },
    ];

    const tyList = normalizeXkfwRecords(flatRaw, 'TYKC', campusMap, '1');
    expect(tyList).toHaveLength(2);
    expect(tyList[0]).toMatchObject({
      teachingClassId: '202520262PHED100401',
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '网球',
      courseName: '大学体育IV-网球',
      courseNature: 'public_required',
    });
    expect(tyList[1]).toMatchObject({
      teachingClassId: '202520262PHED100402',
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '乒乓球',
      courseName: '大学体育IV-乒乓球',
    });

    // 混在 TJKC 或 courseResult（缺少 teachingClassType）中的体育课应自动归入 TYKC 并统一 courseKey
    const peInTjkc = normalizeXkfwRecords(
      [
        {
          courseNumber: 'PHED1004',
          courseName: '大学体育IV(游泳)',
          departmentName: '体育中心',
          credit: '1',
          tcList: [
            {
              teachingClassID: '202520262PHED100403',
              teacherName: '宋老师',
              campus: '1',
              teachingPlace: '1-16周 星期三 1-2节 兴庆游泳馆',
            },
          ],
        },
      ],
      'TJKC',
      campusMap,
      '1',
    );
    expect(peInTjkc[0]).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '游泳',
      courseNature: 'public_required',
    });

    const selectedPe = normalizeSelectedRecords(
      [
        {
          teachingClassID: '202520262PHED100401',
          courseNumber: 'PHED1004',
          courseName: '大学体育IV',
          tyxmmc: '羽毛球',
          departmentName: '体育学院',
          teacherName: '高老师',
          teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
          campus: '1',
          credit: '1',
        },
      ],
      campusMap,
    );
    expect(selectedPe[0]).toMatchObject({
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '羽毛球',
      courseName: '大学体育IV-羽毛球',
      courseNature: 'public_required',
      isPreselected: true,
    });

    // 嵌套 data.dataList 与 data.totalCount 提取
    const extracted = extractXkfwPagePayload({
      code: '1',
      data: { totalCount: '35', dataList: [{ teachingClassID: 'X1' }] },
    });
    expect(extracted.totalCount).toBe(35);
    expect(extracted.rawList).toHaveLength(1);
  });

  it('falls back across TYKC endpoints and adapts when upstream clamps pageSize below 50', async () => {
    const cas = new XjtuCasSession();
    cas.token = 'tok-pe-test';
    cas.studentCode = '2233710001';
    cas.batchCode = '20252026201';
    cas.campus = '1';
    cas.isSessionAlive = async () => true;

    const hitUrls: string[] = [];
    cas.http.request = async (url, opts) => {
      hitUrls.push(url);
      const qsRaw = opts?.form?.querySetting || '{}';
      const qs = JSON.parse(qsRaw) as { pageNumber?: string; data?: { teachingClassType?: string } };
      const page = Number(qs.pageNumber ?? 0);

      // 模拟 programCourse.do 对 TYKC 返回空列表，而 publicCourse.do 返回每页仅 2 条（服务端限制 pageSize）共 5 条体育班
      if (url.includes('programCourse.do')) {
        const body = JSON.stringify({ code: '1', totalCount: 0, dataList: [] });
        return {
          status: 200,
          finalUrl: url,
          redirectChain: [],
          headers: new Headers(),
          bodyBuffer: Buffer.from(body),
          bodyText: body,
        };
      }

      if (url.includes('publicCourse.do')) {
        const allItems = [
          { teachingClassID: 'PE-1', courseNumber: 'PHED1004', courseName: '大学体育IV', sportName: '羽毛球', teacherName: '师1', campus: '1', teachingPlace: '1-16周 星期一 1-2节 体育馆' },
          { teachingClassID: 'PE-2', courseNumber: 'PHED1004', courseName: '大学体育IV', sportName: '游泳', teacherName: '师2', campus: '1', teachingPlace: '1-16周 星期一 3-4节 游泳馆' },
          { teachingClassID: 'PE-3', courseNumber: 'PHED1004', courseName: '大学体育IV', sportName: '网球', teacherName: '师3', campus: '1', teachingPlace: '1-16周 星期二 1-2节 网球场' },
          { teachingClassID: 'PE-4', courseNumber: 'PHED1004', courseName: '大学体育IV', sportName: '篮球', teacherName: '师4', campus: '1', teachingPlace: '1-16周 星期三 5-6节 篮球场' },
          { teachingClassID: 'PE-5', courseNumber: 'PHED1004', courseName: '大学体育IV', sportName: '太极拳', teacherName: '师5', campus: '1', teachingPlace: '1-16周 星期四 7-8节 东南田径场' },
        ];
        const slice = allItems.slice(page * 2, page * 2 + 2);
        const body = JSON.stringify({ code: '1', totalCount: allItems.length, dataList: slice });
        return {
          status: 200,
          finalUrl: url,
          redirectChain: [],
          headers: new Headers(),
          bodyBuffer: Buffer.from(body),
          bodyText: body,
        };
      }

      const empty = JSON.stringify({ code: '1', totalCount: 0, dataList: [] });
      return {
        status: 200,
        finalUrl: url,
        redirectChain: [],
        headers: new Headers(),
        bodyBuffer: Buffer.from(empty),
        bodyText: empty,
      };
    };

    const client = new XkfwReadOnlyClient(cas);
    const list = await client.queryPool('TYKC', '1', true);
    expect(list).toHaveLength(5);
    expect(list.map((c) => c.sportName)).toEqual(['羽毛球', '游泳', '网球', '篮球', '太极拳']);
    expect(list.every((c) => c.classType === 'TYKC' && c.courseKey === 'PHED1004::TYKC')).toBe(true);
    expect(hitUrls.some((u) => u.includes('programCourse.do'))).toBe(true);
    expect(hitUrls.some((u) => u.includes('publicCourse.do'))).toBe(true);
  });

  it('preserves TYKC classification and sportName when syncCatalog sees the same PE class in TJKC and TYKC', async () => {
    const cas = new XjtuCasSession();
    cas.token = 'tok-sync-pe';
    cas.studentCode = '2233710001';
    cas.batchCode = '20252026201';
    cas.campus = '1';
    cas.isSessionAlive = async () => true;

    cas.http.request = async (url, opts) => {
      if (url.includes('courseResult.do')) {
        const body = JSON.stringify({ dataList: [] });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      const qs = JSON.parse(opts?.form?.querySetting || '{}') as { data?: { teachingClassType?: string } };
      const t = qs.data?.teachingClassType;
      if (t === 'TJKC') {
        const body = JSON.stringify({
          totalCount: 1,
          dataList: [
            {
              courseNumber: 'PHED1004',
              courseName: '大学体育IV',
              credit: '1',
              tcList: [
                {
                  teachingClassID: '202520262PHED100401',
                  teacherName: '高鹏飞',
                  campus: '1',
                  teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
                },
              ],
            },
          ],
        });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      if (t === 'TYKC') {
        const body = JSON.stringify({
          totalCount: 1,
          dataList: [
            {
              courseNumber: 'PHED1004',
              courseName: '大学体育IV',
              credit: '1',
              departmentName: '体育学院',
              tcList: [
                {
                  teachingClassID: '202520262PHED100401',
                  teacherName: '高鹏飞',
                  sportName: '羽毛球',
                  campus: '1',
                  teachingPlace: '1-16周 星期二 7-8节 兴庆体育馆',
                },
              ],
            },
          ],
        });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      const empty = JSON.stringify({ totalCount: 0, dataList: [] });
      return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(empty), bodyText: empty };
    };

    const client = new XkfwReadOnlyClient(cas);
    const snap = await client.syncCatalog(['1'], ['TJKC', 'TYKC']);
    expect(snap.courses).toHaveLength(1);
    expect(snap.courses[0]).toMatchObject({
      teachingClassId: '202520262PHED100401',
      classType: 'TYKC',
      courseKey: 'PHED1004::TYKC',
      sportName: '羽毛球',
      courseName: '大学体育IV-羽毛球',
      courseNature: 'public_required',
    });
  });

  it('discards non-PE courses when TYKC fallback endpoints ignore teachingClassType and return general/major courses', async () => {
    const cas = new XjtuCasSession();
    cas.token = 'tok-pe-strict';
    cas.studentCode = '2233710001';
    cas.batchCode = '20252026201';
    cas.campus = '1';
    cas.isSessionAlive = async () => true;

    cas.http.request = async (url) => {
      if (url.includes('programCourse.do')) {
        const body = JSON.stringify({ code: '1', totalCount: 0, dataList: [] });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      if (url.includes('publicCourse.do')) {
        // 模拟某批次 publicCourse.do 忽略 teachingClassType=TYKC 返回普通通识课与主修课
        const body = JSON.stringify({
          code: '1',
          totalCount: 2,
          dataList: [
            { teachingClassID: 'NOT-PE-1', courseNumber: 'GENL2088', courseName: '长安历史文化', teacherName: '秦师', campus: '1', teachingPlace: '1-16周 星期一 9-10节 主楼A-103' },
            { teachingClassID: 'NOT-PE-2', courseNumber: 'COMP3012', courseName: '操作系统原理', teacherName: '张师', campus: '1', teachingPlace: '1-16周 星期二 3-4节 中2-1200' },
          ],
        });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      const empty = JSON.stringify({ code: '1', totalCount: 0, dataList: [] });
      return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(empty), bodyText: empty };
    };

    const client = new XkfwReadOnlyClient(cas);
    const list = await client.queryPool('TYKC', '1', true);
    expect(list).toHaveLength(0);
  });

  it('coalesces concurrent reloginIfNeeded calls via singleflight and rejects attestServerUrl with query/hash', async () => {
    const cas = new XjtuCasSession();
    cas.token = 'expired-tok';
    cas.studentCode = '2233710001';

    let registerHits = 0;
    let aliveAfterReg = false;
    cas.http.request = async (url) => {
      if (url.includes('register.do')) {
        registerHits++;
        await new Promise((r) => setTimeout(r, 30));
        aliveAfterReg = true;
        const body = JSON.stringify({ code: '1', data: { token: `fresh-tok-${registerHits}`, number: '2233710001' } });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      if (url.includes('dictionary.do')) {
        const body = aliveAfterReg
          ? JSON.stringify({ data: { dictionaryList: { XQ: [{ code: '1', name: '兴庆校区' }] } } })
          : JSON.stringify({ data: {} });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      if (url.includes('/cas/mfa/initByType/')) {
        const body = JSON.stringify({
          code: 0,
          data: {
            gid: 'gid-1',
            attestServerUrl: 'https://attest.xjtu.edu.cn/attest?injected=1',
            securePhone: '138****0000',
          },
        });
        return { status: 200, finalUrl: url, redirectChain: [], headers: new Headers(), bodyBuffer: Buffer.from(body), bodyText: body };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const results = await Promise.all([
      cas.reloginIfNeeded(),
      cas.reloginIfNeeded(),
      cas.reloginIfNeeded(),
      cas.reloginIfNeeded(),
    ]);
    expect(results).toEqual([true, true, true, true]);
    // 4 路并发续期只触发 1 次 register.do，彻底杜绝并发互顶 Token
    expect(registerHits).toBe(1);
    expect(cas.token).toBe('fresh-tok-1');

    // attestServerUrl 含查询参数时应被安全拦截
    (cas as unknown as { pendingMFAState: string }).pendingMFAState = 'state-abc';
    await expect(cas.initMFA('securephone')).rejects.toThrow(/非法查询或片段参数/);
  });
});
