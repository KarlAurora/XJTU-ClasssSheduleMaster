import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CookieJar } from '../server/http/cookieJar';
import { encryptCasPassword, getDeviceFingerprint } from '../server/auth/crypto';
import {
  codeIsOK,
  extractAccountChoices,
  extractAlertMessage,
  extractEmployeeNoFromChain,
  extractExecution,
  isSafetyVerifyPage,
} from '../server/auth/casClient';
import {
  normalizeSelectedRecords,
  normalizeXkfwRecords,
} from '../server/course/xkfwClient';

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

    expect(codeIsOK(0)).toBe(true);
    expect(codeIsOK('1')).toBe(true);
    expect(codeIsOK('302')).toBe(false);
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
});
