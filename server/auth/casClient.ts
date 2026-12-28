import { HttpSessionClient } from '../http/cookieJar.js';
import { EpochSingleflight } from '../http/singleflight.js';
import { assertSafeXjtuUrl, isAllowedAttestHost } from '../security.js';
import { encryptCasPassword, getDeviceFingerprint } from './crypto.js';

export const XKFW_BASE_URL = 'https://xkfw.xjtu.edu.cn';
export const JWXT_BASE_URL = 'https://jwxt.xjtu.edu.cn';
const JWXT_HOME_URL = `${JWXT_BASE_URL}/jwapp/sys/homeapp/index.do`;
const CAS_BASE_URL = 'https://login.xjtu.edu.cn';

const PENDING_CREDENTIAL_TTL_MS = 5 * 60 * 1000;
const ALIVE_CACHE_TTL_MS = 25 * 1000;
const MFA_SEND_COOLDOWN_MS = 55 * 1000;
const MAX_MFA_VERIFY_FAILURES = 5;
const PUBKEY_TTL_MS = 30 * 60 * 1000;
const CAPTCHA_TRIGGER_FAIL_THRESHOLD = 3;
const CAPTCHA_MAX_BYTES = 512 * 1024;
const ALERT_SLICE_LENGTH = 800;
const ACCOUNT_CHOICE_MIN_REMAINING_LEN = 40;
const MFA_EXPIRED_RETRY_DELAY_MS = 500;
const JWXT_ALIVE_TIMEOUT_MS = 10_000;
const JWXT_SSO_TIMEOUT_MS = 15_000;

export type LoginTarget = 'xkfw' | 'jwxt';
type MfaFlow = 'mfa' | 'sec';

interface MfaInfo {
  type: 'securephone' | 'secureemail';
  state: string;
  gid: string;
  attestServerUrl: string;
  securePhone?: string;
  secureEmail?: string;
  flow: MfaFlow;
  trustAgent: string;
  verifyFailCount?: number;
}

interface AccountChoice {
  name: string;
  label: string;
}

export type LoginOutcome =
  | {
      success: true;
      studentCode: string;
      campus: string;
      target?: LoginTarget;
      jwxtLoggedIn?: boolean;
      jwxtNeedsSafetyVerify?: boolean;
    }
  | { captcha_required: true; error?: string }
  | { mfa_required: true; state: string; isSafetyVerify: boolean; target?: LoginTarget }
  | { account_choice_required: true; choices: AccountChoice[] }
  | { error: string };

interface SessionSnapshot {
  loggedIn: boolean;
  jwxtLoggedIn: boolean;
  jwxtNeedsSafetyVerify: boolean;
  studentCode: string;
  campus: string;
  batchCode: string;
  batchType: string;
  hasToken: boolean;
}

function extractInputValue(html: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameFirst = html.match(new RegExp(`name=["']${escaped}["'][^>]*?value=["']([^"']*)["']`, 'i'));
  if (nameFirst) return nameFirst[1];
  const valueFirst = html.match(new RegExp(`value=["']([^"']*)["'][^>]*?name=["']${escaped}["']`, 'i'));
  return valueFirst ? valueFirst[1] : '';
}

/**
 * 从 CAS 登录或二次认证页面 HTML 中提取隐藏表单字段 `execution`。
 */
export function extractExecution(html: string): string {
  return extractInputValue(html, 'execution');
}

/**
 * 从 CAS 错误响应页面 HTML 中提取 `el-alert` 组件的提示标题。
 */
export function extractAlertMessage(html: string): string {
  const idx = html.indexOf('el-alert');
  if (idx < 0) return '';
  const match = html.slice(idx, idx + ALERT_SLICE_LENGTH).match(/title=["']([^"']+)["']/i);
  return match ? match[1].trim() : '';
}

/**
 * 判断响应 HTML 是否为西交 CAS 高敏感应用的 Safety Verify 二次安全认证页。
 */
export function isSafetyVerifyPage(html: string): boolean {
  return (
    html.includes('secState') &&
    html.includes('execution') &&
    html.includes('_eventId') &&
    (html.includes('Safety Verify') ||
      html.includes('/cas/sec/initByType') ||
      html.includes('选择安全认证') ||
      html.includes('二次认证'))
  );
}

/**
 * 从多学籍身份选择页面 HTML 提取可选的本科/研究生身份列表。
 */
export function extractAccountChoices(html: string): AccountChoice[] | null {
  if (!html.includes('account-wrap')) return null;
  const choices: AccountChoice[] = [];
  let cursor = html;

  while (true) {
    const wrapIdx = cursor.indexOf('account-wrap');
    if (wrapIdx < 0) break;
    cursor = cursor.slice(wrapIdx);

    const nameMatch = cursor.match(/class=["']name["'][^>]*>([^<]+)</i);
    const labelMatch = cursor.match(/label=["']([^"']+)["']/i);
    if (!nameMatch || !labelMatch) break;

    choices.push({ name: nameMatch[1].trim(), label: labelMatch[1].trim() });
    const advance = Math.max(
      (nameMatch.index ?? 0) + nameMatch[0].length,
      (labelMatch.index ?? 0) + labelMatch[0].length,
    );
    cursor = cursor.slice(advance);
    if (cursor.length < ACCOUNT_CHOICE_MIN_REMAINING_LEN) break;
  }

  return choices.length > 0 ? choices : null;
}

/**
 * 判断选课系统接口返回的业务状态码是否表示成功（兼容 0/1 与字符串 '0'/'1'）。
 */
export function isSuccessCode(code: unknown): boolean {
  return code === 0 || code === 1 || code === '0' || code === '1';
}

/**
 * 从重定向链 URL 查询参数中提取学号/工号 `employeeNo`。
 */
export function extractEmployeeNoFromChain(redirectChain: string[]): string {
  for (const url of redirectChain) {
    const match = url.match(/[?&]employeeNo=([^&#]+)/);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return '';
}

function getErrorDetail(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 西安交通大学 CAS + xkfw.xjtu.edu.cn + jwxt.xjtu.edu.cn 统一会话管理器。
 * 明文密码仅在未完成的 MFA 流程中短暂驻留内存（最长 5 分钟并由定时器清零），登录完成或失败后立即清零；
 * 通过会话代际号 (epoch) 与在飞请求中断杜绝登出后竞态回写。
 */
export class XjtuCasSession {
  public readonly http = new HttpSessionClient();

  private epoch = 0;
  private account = '';
  private pendingPassword = '';
  private pendingPasswordExpiresAt = 0;
  private pendingPasswordTimer: NodeJS.Timeout | null = null;
  private loginTarget: LoginTarget = 'xkfw';
  private lastXkfwAliveAt = 0;
  private lastJwxtAliveAt = 0;
  private mfaLastSentAt = 0;

  public studentCode = '';
  public token = '';
  public jwxtLoggedIn = false;
  public campus = '';
  public batchCode = '';
  public batchType = '';
  public fpVisitorId = getDeviceFingerprint();

  private pubKeyPem = '';
  private pubKeyFetchedAt = 0;
  private failCount = 0;
  private authQueue: Promise<unknown> = Promise.resolve();

  private captchaCASURL = '';
  private captchaExecution = '';
  private captchaFpID = '';

  private currentMFA: MfaInfo | null = null;
  private pendingMFAState = '';
  private safetyVerifyURL = '';
  private safetyVerifyExecution = '';
  private safetyVerifySecState = '';
  private safetyVerifyEventId = 'submit';
  private safetyVerifySubmit = 'Login1';
  private safetyVerifyTarget: LoginTarget = 'xkfw';
  private jwxtNeedsSafetyVerify = false;

  private accountChoiceExecution = '';
  private accountChoices: AccountChoice[] = [];

  private readonly xkfwAliveFlight = new EpochSingleflight<boolean>();
  private readonly jwxtAliveFlight = new EpochSingleflight<boolean>();
  private readonly jwxtSsoFlight = new EpochSingleflight<{
    ready: boolean;
    needsSafetyVerify: boolean;
  }>();
  private readonly reloginFlight = new EpochSingleflight<boolean>();

  private clearInFlightLocks(): void {
    this.xkfwAliveFlight.clear();
    this.jwxtAliveFlight.clear();
    this.jwxtSsoFlight.clear();
    this.reloginFlight.clear();
  }

  private runExclusiveAuthOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.authQueue.then(fn, fn);
    this.authQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  public get currentEpoch(): number {
    return this.epoch;
  }

  public invalidateAliveCache(): void {
    this.lastXkfwAliveAt = 0;
    this.lastJwxtAliveAt = 0;
  }

  private assertEpoch(expectedEpoch: number): void {
    if (this.epoch !== expectedEpoch) {
      throw new Error('会话已被重置，当前操作已取消');
    }
  }

  public getStatus(): SessionSnapshot {
    return {
      loggedIn: Boolean((this.token && this.studentCode) || this.jwxtLoggedIn),
      jwxtLoggedIn: this.jwxtLoggedIn,
      jwxtNeedsSafetyVerify: this.jwxtNeedsSafetyVerify,
      studentCode: this.studentCode,
      campus: this.campus,
      batchCode: this.batchCode,
      batchType: this.batchType,
      hasToken: Boolean(this.token),
    };
  }

  public logout(): void {
    this.epoch++;
    this.clearInFlightLocks();
    this.http.reset();
    this.account = '';
    this.clearPendingPassword();
    this.studentCode = '';
    this.token = '';
    this.jwxtLoggedIn = false;
    this.jwxtNeedsSafetyVerify = false;
    this.campus = '';
    this.batchCode = '';
    this.batchType = '';
    this.failCount = 0;
    this.loginTarget = 'xkfw';
    this.lastXkfwAliveAt = 0;
    this.lastJwxtAliveAt = 0;
    this.mfaLastSentAt = 0;
    this.pubKeyPem = '';
    this.pubKeyFetchedAt = 0;
    this.clearTransientFlows();
  }

  private setPendingPassword(pwd: string): void {
    this.clearPendingPassword();
    this.pendingPassword = pwd;
    this.pendingPasswordExpiresAt = Date.now() + PENDING_CREDENTIAL_TTL_MS;
    this.pendingPasswordTimer = setTimeout(() => {
      this.clearPendingPassword();
    }, PENDING_CREDENTIAL_TTL_MS);
    this.pendingPasswordTimer.unref?.();
  }

  private getPendingPassword(): string {
    if (!this.pendingPassword) return '';
    if (Date.now() > this.pendingPasswordExpiresAt) {
      this.clearPendingPassword();
      return '';
    }
    return this.pendingPassword;
  }

  private clearPendingPassword(): void {
    if (this.pendingPasswordTimer) {
      clearTimeout(this.pendingPasswordTimer);
      this.pendingPasswordTimer = null;
    }
    this.pendingPassword = '';
    this.pendingPasswordExpiresAt = 0;
  }

  private clearTransientFlows(): void {
    this.captchaCASURL = '';
    this.captchaExecution = '';
    this.captchaFpID = '';
    this.currentMFA = null;
    this.pendingMFAState = '';
    this.clearSafetyVerify();
    this.accountChoiceExecution = '';
    this.accountChoices = [];
  }

  private clearSafetyVerify(): void {
    this.safetyVerifyURL = '';
    this.safetyVerifyExecution = '';
    this.safetyVerifySecState = '';
    this.safetyVerifyEventId = 'submit';
    this.safetyVerifySubmit = 'Login1';
  }

  private captureSafetyVerify(
    finalUrl: string,
    html: string,
    target: LoginTarget,
  ): { mfa_required: true; state: string; isSafetyVerify: true; target: LoginTarget } | null {
    if (!isSafetyVerifyPage(html)) return null;
    const secState = extractInputValue(html, 'secState');
    const secExec = extractExecution(html);
    if (!secState || !secExec) return null;

    this.safetyVerifyURL = finalUrl;
    this.safetyVerifyExecution = secExec;
    this.safetyVerifySecState = secState;
    this.safetyVerifyEventId = extractInputValue(html, '_eventId') || 'submit';
    this.safetyVerifySubmit = extractInputValue(html, 'submit') || 'Login1';
    this.safetyVerifyTarget = target;
    this.pendingMFAState = secState;
    this.currentMFA = {
      type: 'securephone',
      state: secState,
      gid: '',
      attestServerUrl: '',
      flow: 'sec',
      trustAgent: 'true',
    };
    if (target === 'jwxt') {
      this.jwxtNeedsSafetyVerify = true;
    }
    return { mfa_required: true, state: secState, isSafetyVerify: true, target };
  }

  private resetFailCount(): void {
    this.failCount = 0;
    this.captchaCASURL = '';
    this.captchaExecution = '';
    this.captchaFpID = '';
  }

  /**
   * 探测选课系统会话是否仍有效（默认复用 25s 存活缓存）。
   */
  public async isSessionAlive(forceCheck = false): Promise<boolean> {
    if (!this.token) return false;
    if (!forceCheck && Date.now() - this.lastXkfwAliveAt < ALIVE_CACHE_TTL_MS) {
      return true;
    }
    const opEpoch = this.epoch;
    return this.xkfwAliveFlight.run(opEpoch, async () => {
      try {
        const url = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/publicinfo/dictionary.do?timestamp=${Date.now()}`;
        const resp = await this.http.request(url, { headers: { Token: this.token } });
        if (this.epoch !== opEpoch) return false;

        const isRedirectedToCas =
          resp.finalUrl.includes('login.xjtu.edu.cn') || resp.finalUrl.includes('/cas/');
        if (isRedirectedToCas || resp.status !== 200) {
          this.lastXkfwAliveAt = 0;
          return false;
        }
        const dictionaryPayload = JSON.parse(resp.bodyText) as {
          data?: { dictionaryList?: { XQ?: Array<{ code: string }> } };
        };
        const isAlive = Boolean(dictionaryPayload?.data?.dictionaryList?.XQ?.length);
        this.lastXkfwAliveAt = isAlive ? Date.now() : 0;
        return isAlive;
      } catch {
        if (this.epoch === opEpoch) this.lastXkfwAliveAt = 0;
        return false;
      }
    });
  }

  private hasAnyAuthState(): boolean {
    return Boolean(
      this.jwxtLoggedIn ||
        this.token ||
        this.studentCode ||
        this.account ||
        this.http.jar.size() > 0,
    );
  }

  /**
   * 探测本科教务系统会话是否仍有效（默认复用 25s 存活缓存）。
   */
  public async isJwxtAlive(forceCheck = false): Promise<boolean> {
    if (!this.hasAnyAuthState()) {
      this.jwxtLoggedIn = false;
      this.lastJwxtAliveAt = 0;
      return false;
    }
    if (!forceCheck && this.jwxtLoggedIn && Date.now() - this.lastJwxtAliveAt < ALIVE_CACHE_TTL_MS) {
      return true;
    }
    const opEpoch = this.epoch;
    return this.jwxtAliveFlight.run(opEpoch, async () => {
      try {
        const resp = await this.http.request(
          `${JWXT_BASE_URL}/jwapp/sys/homeapp/api/home/currentUser.do`,
          {
            method: 'GET',
            headers: {
              Referer: `${JWXT_BASE_URL}/jwapp/sys/homeapp/home/index.html?av=&contextPath=/jwapp`,
            },
            timeoutMs: JWXT_ALIVE_TIMEOUT_MS,
          },
        );
        if (this.epoch !== opEpoch) return false;
        if (resp.status !== 200 || resp.finalUrl.includes('login.xjtu.edu.cn')) {
          this.jwxtLoggedIn = false;
          this.lastJwxtAliveAt = 0;
          return false;
        }
        const currentUserPayload = JSON.parse(resp.bodyText) as {
          code?: string | number;
          datas?: { userId?: string; userName?: string };
        };
        const isAlive =
          (currentUserPayload.code === '0' || currentUserPayload.code === 0) &&
          Boolean(currentUserPayload.datas && typeof currentUserPayload.datas === 'object');
        this.jwxtLoggedIn = isAlive;
        this.lastJwxtAliveAt = isAlive ? Date.now() : 0;
        if (isAlive && !this.studentCode && currentUserPayload.datas?.userId) {
          this.studentCode = String(currentUserPayload.datas.userId).trim();
        }
        return isAlive;
      } catch {
        if (this.epoch === opEpoch) {
          this.jwxtLoggedIn = false;
          this.lastJwxtAliveAt = 0;
        }
        return false;
      }
    });
  }

  /**
   * 复用已有 CAS TGC Cookie 单点登录本科教务系统 (jwxt.xjtu.edu.cn)；
   * 若触发 Safety Verify 二次安全验证，则捕获上下文供免密短信/邮箱二验。
   */
  public async ensureJwxtSso(forceCheck = false): Promise<{
    ready: boolean;
    needsSafetyVerify: boolean;
  }> {
    if (!this.hasAnyAuthState()) {
      return { ready: false, needsSafetyVerify: false };
    }
    if (await this.isJwxtAlive(forceCheck)) {
      this.jwxtNeedsSafetyVerify = false;
      return { ready: true, needsSafetyVerify: false };
    }
    if (this.http.jar.size() === 0) {
      return { ready: false, needsSafetyVerify: false };
    }

    const opEpoch = this.epoch;
    return this.jwxtSsoFlight.run(opEpoch, async () => {
      try {
        const resp = await this.http.request(JWXT_HOME_URL, {
          method: 'GET',
          timeoutMs: JWXT_SSO_TIMEOUT_MS,
        });
        if (this.epoch !== opEpoch) return { ready: false, needsSafetyVerify: false };

        const safetyVerify = this.captureSafetyVerify(resp.finalUrl, resp.bodyText, 'jwxt');
        if (safetyVerify) {
          this.jwxtLoggedIn = false;
          this.lastJwxtAliveAt = 0;
          return { ready: false, needsSafetyVerify: true };
        }

        if (resp.finalUrl.includes('login.xjtu.edu.cn') || resp.finalUrl.includes('/cas/')) {
          this.jwxtLoggedIn = false;
          this.lastJwxtAliveAt = 0;
          return { ready: false, needsSafetyVerify: false };
        }

        const isAlive = await this.isJwxtAlive(true);
        if (this.epoch !== opEpoch) return { ready: false, needsSafetyVerify: false };
        if (isAlive) {
          this.jwxtNeedsSafetyVerify = false;
          return { ready: true, needsSafetyVerify: false };
        }

        // 部分时段 currentUser.do 字段变更但已落地 jwxt 首页，按最终 URL 认定就绪
        if (resp.status === 200 && resp.finalUrl.startsWith(JWXT_BASE_URL)) {
          this.jwxtLoggedIn = true;
          this.jwxtNeedsSafetyVerify = false;
          this.lastJwxtAliveAt = Date.now();
          return { ready: true, needsSafetyVerify: false };
        }
        return { ready: false, needsSafetyVerify: false };
      } catch {
        if (this.epoch === opEpoch) {
          this.jwxtLoggedIn = false;
          this.lastJwxtAliveAt = 0;
        }
        return { ready: false, needsSafetyVerify: false };
      }
    });
  }

  /**
   * 选课会话失活时尝试免密续期（先尝试 register.do，再尝试 CAS TGC 静默 SSO）。
   */
  public async reloginIfNeeded(): Promise<boolean> {
    const opEpoch = this.epoch;
    return this.reloginFlight.run(opEpoch, async () => {
      if (await this.isSessionAlive(true)) return true;
      if (this.epoch !== opEpoch) return false;

      try {
        await this.doRegister(this.studentCode || 'null', opEpoch);
        if (this.epoch !== opEpoch) return false;
        if (await this.isSessionAlive(true)) return true;
      } catch {
        if (this.epoch !== opEpoch) return false;
      }

      try {
        const ssoResp = await this.http.request(XKFW_BASE_URL, { method: 'GET' });
        if (this.epoch !== opEpoch) return false;
        if (
          !ssoResp.finalUrl.includes('login.xjtu.edu.cn') &&
          ssoResp.finalUrl.includes('xkfw.xjtu.edu.cn')
        ) {
          const employeeNo = extractEmployeeNoFromChain(ssoResp.redirectChain);
          await this.doRegister(employeeNo, opEpoch);
          if (this.epoch !== opEpoch) return false;
          if (await this.isSessionAlive(true)) return true;
        }
      } catch {
        // 续期失败，交由调用方提示重新登录
      }
      return false;
    });
  }

  /**
   * 执行统一身份认证登录，支持图形验证码重试、MFA、Safety Verify 及多学籍选择流转。
   */
  public login(
    account: string,
    password: string,
    captcha = '',
    target: LoginTarget = 'xkfw',
  ): Promise<LoginOutcome> {
    return this.runExclusiveAuthOp(() => this.loginInternal(account, password, captcha, target));
  }

  private async loginInternal(
    account: string,
    password: string,
    captcha = '',
    target: LoginTarget = 'xkfw',
  ): Promise<LoginOutcome> {
    const trimmedAccount = account.trim();
    const isCaptchaRetry = Boolean(captcha && this.captchaCASURL && trimmedAccount === this.account);
    if (!isCaptchaRetry) {
      this.epoch++;
      this.clearInFlightLocks();
      this.http.reset();
      this.token = '';
      this.studentCode = '';
      this.campus = '';
      this.batchCode = '';
      this.batchType = '';
      this.jwxtLoggedIn = false;
      this.jwxtNeedsSafetyVerify = false;
      this.lastXkfwAliveAt = 0;
      this.lastJwxtAliveAt = 0;
      this.failCount = 0;
      this.clearTransientFlows();
    }
    const opEpoch = this.epoch;

    this.account = trimmedAccount;
    this.clearPendingPassword();
    this.loginTarget = target;

    const entryUrl = target === 'jwxt' ? JWXT_HOME_URL : XKFW_BASE_URL;
    let casURL = '';
    let execution = '';
    let mfaState = '';
    let fpID = '';
    let encryptedPassword = '';

    try {
      if (isCaptchaRetry) {
        casURL = this.captchaCASURL;
        execution = this.captchaExecution;
        fpID = this.captchaFpID || getDeviceFingerprint();
        if (!this.hasFreshPublicKey()) {
          await this.fetchPublicKey();
        }
        this.assertEpoch(opEpoch);
        encryptedPassword = encryptCasPassword(this.pubKeyPem, password);

        const mfaDetect = await this.detectMFA(this.account, encryptedPassword, fpID);
        this.assertEpoch(opEpoch);
        if (mfaDetect) {
          mfaState = mfaDetect.state;
          if (mfaDetect.need) {
            return this.beginStandardMfaFlow(password, mfaState);
          }
        }
      } else {
        fpID = getDeviceFingerprint();
        this.fpVisitorId = fpID;

        const initResp = await this.http.request(entryUrl, { method: 'GET' });
        this.assertEpoch(opEpoch);
        casURL = initResp.finalUrl;

        const initSafetyVerify = this.captureSafetyVerify(initResp.finalUrl, initResp.bodyText, target);
        if (initSafetyVerify) return initSafetyVerify;

        execution = extractExecution(initResp.bodyText);
        if (!casURL.includes('login.xjtu.edu.cn')) {
          return await this.finalizeLogin(initResp.redirectChain, target, opEpoch);
        }
        if (!execution) {
          this.clearPendingPassword();
          return { error: '未能从西交 CAS 登录页提取 execution 参数，请检查校园网连接' };
        }

        await this.fetchPublicKey();
        this.assertEpoch(opEpoch);
        encryptedPassword = encryptCasPassword(this.pubKeyPem, password);

        const mfaDetect = await this.detectMFA(this.account, encryptedPassword, fpID);
        this.assertEpoch(opEpoch);
        if (mfaDetect) {
          mfaState = mfaDetect.state;
          if (mfaDetect.need) {
            return this.beginStandardMfaFlow(password, mfaState);
          }
        }

        this.captchaCASURL = casURL;
        this.captchaExecution = execution;
        this.captchaFpID = fpID;
      }

      // 连续失败达阈值且未提供验证码时不提交 POST，避免触发 reCAPTCHA
      if (this.failCount >= CAPTCHA_TRIGGER_FAIL_THRESHOLD && !captcha) {
        return { captcha_required: true };
      }

      return await this.postCASForm(
        casURL,
        encryptedPassword,
        execution,
        mfaState,
        fpID,
        captcha,
        '',
        opEpoch,
      );
    } catch (err) {
      if (this.epoch === opEpoch) {
        this.clearPendingPassword();
      }
      return { error: `连接西交认证服务失败：${getErrorDetail(err)}` };
    }
  }

  private beginStandardMfaFlow(
    password: string,
    mfaState: string,
  ): { mfa_required: true; state: string; isSafetyVerify: false } {
    this.setPendingPassword(password);
    this.pendingMFAState = mfaState;
    this.currentMFA = {
      type: 'securephone',
      state: mfaState,
      gid: '',
      attestServerUrl: '',
      flow: 'mfa',
      trustAgent: 'true',
    };
    this.clearSafetyVerify();
    return { mfa_required: true, state: mfaState, isSafetyVerify: false };
  }

  /**
   * 拉取当前 CAS 会话对应的图形验证码图片二进制数据。
   */
  public async getCaptchaImage(): Promise<Buffer> {
    const resp = await this.http.request(`${CAS_BASE_URL}/cas/captcha.jpg`, {
      method: 'GET',
      followRedirects: true,
      maxBytes: CAPTCHA_MAX_BYTES,
    });
    if (resp.status !== 200) {
      throw new Error(`获取验证码图片失败 (HTTP ${resp.status})`);
    }
    return resp.bodyBuffer;
  }

  /**
   * 初始化手机短信或邮箱 MFA / Safety Verify 渠道并校验远端 attest 服务主机白名单。
   */
  public initMFA(
    method: 'securephone' | 'secureemail',
  ): Promise<{ target: string; type: string }> {
    return this.runExclusiveAuthOp(() => this.initMFAInternal(method));
  }

  private async initMFAInternal(
    method: 'securephone' | 'secureemail',
  ): Promise<{ target: string; type: string }> {
    const opEpoch = this.epoch;
    const mfaState = this.pendingMFAState || this.currentMFA?.state || '';
    if (!mfaState) {
      throw new Error('没有可用的 MFA 状态，请先提交账号密码登录');
    }
    const flow: MfaFlow = this.currentMFA?.flow === 'sec' ? 'sec' : 'mfa';
    const url = `${CAS_BASE_URL}/cas/${flow}/initByType/${method}?state=${encodeURIComponent(mfaState)}`;
    const resp = await this.http.request(url, { method: 'GET' });
    this.assertEpoch(opEpoch);

    const initPayload = JSON.parse(resp.bodyText) as {
      code: number;
      data?: {
        gid?: string;
        attestServerUrl?: string;
        securePhone?: string;
        secureEmail?: string;
      };
    };
    if (initPayload.code !== 0 || !initPayload.data?.gid) {
      throw new Error(`MFA 初始化失败 (code=${initPayload.code})`);
    }

    const rawAttest = (initPayload.data.attestServerUrl || `${CAS_BASE_URL}/attest`).replace(
      /\/+$/,
      '',
    );
    const parsedAttest = new URL(rawAttest);
    assertSafeXjtuUrl(parsedAttest, 'GET');
    if (!isAllowedAttestHost(parsedAttest.hostname)) {
      throw new Error(`安全拦截：MFA 认证服务地址主机不受信任 (${parsedAttest.hostname})`);
    }
    if (parsedAttest.search || parsedAttest.hash) {
      throw new Error('安全拦截：MFA 认证服务地址包含非法查询或片段参数');
    }
    const normalizedAttestBase = `${parsedAttest.origin}${parsedAttest.pathname.replace(/\/+$/, '')}`;

    this.currentMFA = {
      type: method,
      state: mfaState,
      gid: initPayload.data.gid,
      attestServerUrl: normalizedAttestBase,
      securePhone: initPayload.data.securePhone,
      secureEmail: initPayload.data.secureEmail,
      flow,
      trustAgent: 'true',
      verifyFailCount: 0,
    };

    return {
      type: method,
      target:
        method === 'securephone'
          ? initPayload.data.securePhone || ''
          : initPayload.data.secureEmail || '',
    };
  }

  /**
   * 触发发送手机或邮箱动态验证码（内置 55 秒冷却保护及 gid 过期自动重试）。
   */
  public sendMFACode(retriesLeft = 1, isInternalRetry = false): Promise<void> {
    return this.runExclusiveAuthOp(() => this.sendMFACodeInternal(retriesLeft, isInternalRetry));
  }

  private async sendMFACodeInternal(retriesLeft = 1, isInternalRetry = false): Promise<void> {
    if (!this.currentMFA?.gid) {
      throw new Error('MFA 尚未初始化');
    }
    if (!isInternalRetry && this.mfaLastSentAt > 0) {
      const elapsed = Date.now() - this.mfaLastSentAt;
      if (elapsed < MFA_SEND_COOLDOWN_MS) {
        const waitSec = Math.ceil((MFA_SEND_COOLDOWN_MS - elapsed) / 1000);
        throw new Error(`验证码发送过于频繁，请 ${waitSec} 秒后再试`);
      }
    }
    const opEpoch = this.epoch;
    const url = `${this.currentMFA.attestServerUrl}/api/guard/${this.currentMFA.type}/send`;
    const resp = await this.http.request(url, {
      method: 'POST',
      json: { gid: this.currentMFA.gid },
    });
    this.assertEpoch(opEpoch);

    const sendPayload = JSON.parse(resp.bodyText) as { code?: number; data?: { result?: string } };
    if (sendPayload.code !== 0) {
      if (sendPayload.data?.result === 'expired' && retriesLeft > 0) {
        await new Promise((resolve) => setTimeout(resolve, MFA_EXPIRED_RETRY_DELAY_MS));
        this.assertEpoch(opEpoch);
        await this.initMFAInternal(this.currentMFA.type);
        await this.sendMFACodeInternal(retriesLeft - 1, true);
        return;
      }
      throw new Error('发送验证码失败，请稍后重试');
    }
    this.mfaLastSentAt = Date.now();
  }

  /**
   * 校验用户提交的动态验证码并继续完成登录或 Safety Verify 流程。
   */
  public verifyMFACode(code: string): Promise<LoginOutcome> {
    return this.runExclusiveAuthOp(() => this.verifyMFACodeInternal(code));
  }

  private async verifyMFACodeInternal(code: string): Promise<LoginOutcome> {
    if (!this.currentMFA?.gid) {
      return { error: 'MFA 尚未初始化，请重新开始验证' };
    }
    const opEpoch = this.epoch;
    const url = `${this.currentMFA.attestServerUrl}/api/guard/${this.currentMFA.type}/valid`;
    let resp;
    try {
      resp = await this.http.request(url, {
        method: 'POST',
        json: { gid: this.currentMFA.gid, code: code.trim() },
      });
    } catch (err) {
      return { error: `校验动态验证码请求失败：${getErrorDetail(err)}` };
    }
    if (this.epoch !== opEpoch) {
      return { error: '会话已被重置，请重新登录' };
    }

    let verifyPayload: { code?: number; data?: { status?: number | string } };
    try {
      verifyPayload = JSON.parse(resp.bodyText) as {
        code?: number;
        data?: { status?: number | string };
      };
    } catch {
      return { error: '解析验证码校验响应失败' };
    }

    // 上游 attest 接口返回的 status 可能是数字 2 或字符串 "2"
    const isStatusValid = verifyPayload.data?.status === 2 || verifyPayload.data?.status === '2';
    if (verifyPayload.code !== 0 || !isStatusValid) {
      const nextFails = (this.currentMFA.verifyFailCount ?? 0) + 1;
      this.currentMFA.verifyFailCount = nextFails;
      if (nextFails >= MAX_MFA_VERIFY_FAILURES) {
        this.currentMFA = null;
        this.pendingMFAState = '';
        this.clearPendingPassword();
        return { error: '验证码连续错误次数过多，已清除本次验证状态，请重新登录验证' };
      }
      return { error: '验证码错误' };
    }

    const verifiedMFA = this.currentMFA;
    verifiedMFA.trustAgent = 'true';
    const clearCompletedMfa = () => {
      if (this.epoch === opEpoch && this.currentMFA === verifiedMFA) {
        this.currentMFA = null;
        if (this.pendingMFAState === verifiedMFA.state) {
          this.pendingMFAState = '';
        }
      }
    };

    try {
      const outcome =
        verifiedMFA.flow === 'sec'
          ? await this.finishSafetyVerifyLogin(opEpoch)
          : await this.completeMFALogin(opEpoch);
      clearCompletedMfa();
      return outcome;
    } catch (err) {
      clearCompletedMfa();
      return { error: `MFA 验证通过但完成登录失败：${getErrorDetail(err)}` };
    }
  }

  /**
   * 在多学籍身份选择页提交所选本科/研究生身份。
   */
  public chooseAccount(
    accountType: 'undergraduate' | 'postgraduate',
    choiceLabel?: string,
  ): Promise<LoginOutcome> {
    return this.runExclusiveAuthOp(() => this.chooseAccountInternal(accountType, choiceLabel));
  }

  private async chooseAccountInternal(
    accountType: 'undergraduate' | 'postgraduate',
    choiceLabel?: string,
  ): Promise<LoginOutcome> {
    if (this.accountChoices.length === 0 || !this.accountChoiceExecution) {
      return { error: '没有待处理的账户身份选择' };
    }
    const opEpoch = this.epoch;
    const trimmedLabel = (choiceLabel || '').trim();
    const keyword = accountType === 'undergraduate' ? '本科' : '研究';
    const picked =
      (trimmedLabel ? this.accountChoices.find((choice) => choice.label === trimmedLabel) : undefined) ??
      this.accountChoices.find((choice) => choice.name.includes(keyword)) ??
      this.accountChoices[0];

    let resp;
    try {
      resp = await this.http.request(`${CAS_BASE_URL}/cas/login`, {
        method: 'POST',
        form: {
          execution: this.accountChoiceExecution,
          _eventId: 'submit',
          geolocation: '',
          fpVisitorId: this.fpVisitorId,
          trustAgent: 'true',
          username: picked.label,
          useDefault: 'false',
        },
      });
    } catch (err) {
      if (this.epoch === opEpoch) {
        this.accountChoiceExecution = '';
        this.accountChoices = [];
        this.clearPendingPassword();
      }
      return { error: `账户身份选择请求失败：${getErrorDetail(err)}` };
    }
    if (this.epoch !== opEpoch) {
      return { error: '会话已被重置，请重新登录' };
    }

    this.accountChoiceExecution = '';
    this.accountChoices = [];

    const alertMsg = extractAlertMessage(resp.bodyText);
    if (alertMsg) {
      this.clearPendingPassword();
      return { error: `账户身份选择失败：${alertMsg}` };
    }

    const postSafetyVerify = this.captureSafetyVerify(resp.finalUrl, resp.bodyText, this.loginTarget);
    if (postSafetyVerify) return postSafetyVerify;

    return await this.finalizeLogin(resp.redirectChain, this.loginTarget, opEpoch);
  }

  private hasFreshPublicKey(): boolean {
    return Boolean(this.pubKeyPem && Date.now() - this.pubKeyFetchedAt < PUBKEY_TTL_MS);
  }

  private async fetchPublicKey(): Promise<void> {
    const resp = await this.http.request(`${CAS_BASE_URL}/cas/jwt/publicKey`, { method: 'GET' });
    if (resp.status !== 200 || !resp.bodyText.trim()) {
      throw new Error('获取 CAS RSA 公钥失败');
    }
    this.pubKeyPem = resp.bodyText.trim();
    this.pubKeyFetchedAt = Date.now();
  }

  private async detectMFA(
    account: string,
    encryptedPassword: string,
    fpID: string,
  ): Promise<{ need: boolean; state: string } | null> {
    try {
      const resp = await this.http.request(`${CAS_BASE_URL}/cas/mfa/detect`, {
        method: 'POST',
        form: {
          loginType: 'passwordLogin',
          username: account,
          password: encryptedPassword,
          fpVisitorId: fpID,
        },
      });
      const detectPayload = JSON.parse(resp.bodyText) as {
        code?: number;
        data?: { need?: boolean; state?: string };
      };
      return {
        need: Boolean(detectPayload.data?.need),
        state: detectPayload.data?.state || '',
      };
    } catch {
      return null;
    }
  }

  private async postCASForm(
    casURL: string,
    encryptedPassword: string,
    execution: string,
    mfaState: string,
    fpID: string,
    captcha: string,
    trustAgent: string,
    opEpoch: number,
  ): Promise<LoginOutcome> {
    const resp = await this.http.request(casURL, {
      method: 'POST',
      form: {
        username: this.account,
        password: encryptedPassword,
        captcha,
        currentMenu: '1',
        failN: String(this.failCount),
        mfaState,
        execution,
        _eventId: 'submit',
        geolocation: '',
        fpVisitorId: fpID,
        trustAgent,
        submit1: 'Login1',
      },
    });
    this.assertEpoch(opEpoch);

    if (resp.status === 401) {
      this.failCount++;
      this.clearPendingPassword();
      return { error: '登录失败：用户名或密码错误' };
    }

    const body = resp.bodyText;
    const alertMsg = extractAlertMessage(body);

    // Safety Verify 与多学籍选择页同含 fm1 + execution，需先于常规 CAS 验证码页判定
    const safetyVerify = this.captureSafetyVerify(resp.finalUrl, body, this.loginTarget);
    if (safetyVerify) return safetyVerify;

    const choices = extractAccountChoices(body);
    if (choices) {
      this.accountChoiceExecution = extractExecution(body);
      this.accountChoices = choices;
      return { account_choice_required: true, choices };
    }

    const isCasLoginPage =
      resp.finalUrl.includes('login.xjtu.edu.cn') &&
      body.includes('fm1') &&
      body.includes('execution');

    if (isCasLoginPage) {
      const nextExecution = extractExecution(body);
      if (nextExecution) {
        this.captchaExecution = nextExecution;
        this.captchaCASURL = resp.finalUrl;
      }
    }

    const isCaptchaLikely =
      this.failCount >= CAPTCHA_TRIGGER_FAIL_THRESHOLD || Boolean(captcha) || !alertMsg;
    if (isCasLoginPage && isCaptchaLikely) {
      this.failCount++;
      let reason = alertMsg;
      if (reason.includes('reCAPTCHA') || (!reason && captcha)) {
        reason = '验证码错误，请重试';
      }
      return { captcha_required: true, ...(reason ? { error: reason } : {}) };
    }

    if (alertMsg) {
      this.failCount++;
      this.clearPendingPassword();
      return { error: `登录失败：${alertMsg}` };
    }

    return await this.finalizeLogin(resp.redirectChain, this.loginTarget, opEpoch);
  }

  /**
   * MFA 校验通过后直接提交 CAS 登录表单，跳过 detectMFA 防止循环触发。
   */
  private async completeMFALogin(opEpoch: number): Promise<LoginOutcome> {
    const mfaState = this.currentMFA?.state || '';
    const trustAgent = this.currentMFA?.trustAgent || 'true';
    const pendingPwd = this.getPendingPassword();
    if (!pendingPwd) {
      return { error: '登录临时凭据已超时清除，请重新输入账号密码' };
    }

    const entryUrl = this.loginTarget === 'jwxt' ? JWXT_HOME_URL : XKFW_BASE_URL;
    const initResp = await this.http.request(entryUrl, { method: 'GET' });
    this.assertEpoch(opEpoch);
    const casURL = initResp.finalUrl;

    const initSafetyVerify = this.captureSafetyVerify(
      initResp.finalUrl,
      initResp.bodyText,
      this.loginTarget,
    );
    if (initSafetyVerify) return initSafetyVerify;

    const execution = extractExecution(initResp.bodyText);
    if (!casURL.includes('login.xjtu.edu.cn')) {
      return await this.finalizeLogin(initResp.redirectChain, this.loginTarget, opEpoch);
    }

    if (!this.hasFreshPublicKey()) {
      await this.fetchPublicKey();
    }
    this.assertEpoch(opEpoch);
    const encryptedPassword = encryptCasPassword(this.pubKeyPem, pendingPwd);
    this.clearPendingPassword();

    return this.postCASForm(
      casURL,
      encryptedPassword,
      execution,
      mfaState,
      this.fpVisitorId,
      '',
      trustAgent,
      opEpoch,
    );
  }

  private async finishSafetyVerifyLogin(opEpoch: number): Promise<LoginOutcome> {
    if (!this.safetyVerifyURL) {
      return { error: '没有待处理的 Safety Verify 二次认证' };
    }
    const target = this.safetyVerifyTarget;
    const resp = await this.http.request(this.safetyVerifyURL, {
      method: 'POST',
      form: {
        secState: this.safetyVerifySecState,
        execution: this.safetyVerifyExecution,
        _eventId: this.safetyVerifyEventId || 'submit',
        geolocation: '',
        fpVisitorId: this.fpVisitorId,
        submit: this.safetyVerifySubmit || 'Login1',
      },
    });
    this.assertEpoch(opEpoch);
    this.clearSafetyVerify();

    if (resp.status === 401 || isSafetyVerifyPage(resp.bodyText)) {
      this.clearPendingPassword();
      return { error: '二次安全认证未通过，请重试' };
    }
    const alertMsg = extractAlertMessage(resp.bodyText);
    if (alertMsg) {
      this.clearPendingPassword();
      return { error: `二次安全认证失败：${alertMsg}` };
    }

    const choices = extractAccountChoices(resp.bodyText);
    if (choices) {
      this.loginTarget = target;
      this.accountChoiceExecution = extractExecution(resp.bodyText);
      this.accountChoices = choices;
      return { account_choice_required: true, choices };
    }

    return await this.finalizeLogin(resp.redirectChain, target, opEpoch);
  }

  private async finalizeLogin(
    redirectChain: string[],
    target: LoginTarget = this.loginTarget,
    opEpoch = this.epoch,
  ): Promise<LoginOutcome> {
    this.assertEpoch(opEpoch);
    this.clearPendingPassword();

    if (target === 'jwxt') {
      let isAlive = await this.isJwxtAlive(true);
      this.assertEpoch(opEpoch);
      if (!isAlive) {
        const sso = await this.ensureJwxtSso(true);
        this.assertEpoch(opEpoch);
        if (sso.needsSafetyVerify && this.pendingMFAState) {
          return {
            mfa_required: true,
            state: this.pendingMFAState,
            isSafetyVerify: true,
            target: 'jwxt',
          };
        }
        isAlive = sso.ready;
      }
      if (!isAlive) {
        return { error: '已通过统一身份认证，但教务系统会话未能建立，请检查校园网后重试' };
      }
      if (!this.studentCode) {
        this.studentCode = this.account;
      }
      this.jwxtLoggedIn = true;
      this.jwxtNeedsSafetyVerify = false;
      this.lastJwxtAliveAt = Date.now();
      this.resetFailCount();
      return {
        success: true,
        studentCode: this.studentCode,
        campus: this.campus,
        target: 'jwxt',
        jwxtLoggedIn: true,
        jwxtNeedsSafetyVerify: false,
      };
    }

    const employeeNo = extractEmployeeNoFromChain(redirectChain);
    try {
      await this.doRegister(employeeNo, opEpoch);
    } catch (xkfwErr) {
      this.assertEpoch(opEpoch);
      // 选课系统休眠/未开放导致 register.do 失败时，回退尝试接通教务全校课表
      const sso = await this.ensureJwxtSso(true);
      this.assertEpoch(opEpoch);
      if (sso.ready) {
        if (!this.studentCode) this.studentCode = employeeNo || this.account;
        return {
          success: true,
          studentCode: this.studentCode,
          campus: this.campus,
          target: 'jwxt',
          jwxtLoggedIn: true,
          jwxtNeedsSafetyVerify: false,
        };
      }
      if (sso.needsSafetyVerify && this.pendingMFAState) {
        return {
          mfa_required: true,
          state: this.pendingMFAState,
          isSafetyVerify: true,
          target: 'jwxt',
        };
      }
      throw xkfwErr;
    }

    const jwxtSso = await this.ensureJwxtSso();
    this.assertEpoch(opEpoch);
    return {
      success: true,
      studentCode: this.studentCode,
      campus: this.campus,
      target: 'xkfw',
      jwxtLoggedIn: jwxtSso.ready,
      jwxtNeedsSafetyVerify: jwxtSso.needsSafetyVerify,
    };
  }

  private async doRegister(employeeNo = '', opEpoch = this.epoch): Promise<void> {
    const candidates = Array.from(new Set([employeeNo, 'null', this.account].filter(Boolean)));

    for (const numberParam of candidates) {
      this.assertEpoch(opEpoch);
      const regUrl = `${XKFW_BASE_URL}/xsxkapp/sys/xsxkapp/student/register.do?number=${encodeURIComponent(numberParam)}`;
      const resp = await this.http.request(regUrl, { method: 'GET' });
      this.assertEpoch(opEpoch);

      try {
        const registerPayload = JSON.parse(resp.bodyText) as {
          code?: number | string;
          data?: { token?: string; number?: string };
        };
        if (isSuccessCode(registerPayload.code) && registerPayload.data?.token) {
          this.token = registerPayload.data.token;
          this.http.setDefaultHeader('Token', this.token);
          this.lastXkfwAliveAt = Date.now();
          this.studentCode = registerPayload.data.number || employeeNo || this.account;
          this.resetFailCount();
          return;
        }
      } catch {
        // 当前候选编号未返回合法 JSON，尝试下一个候选
      }
    }

    throw new Error('注册选课会话失败（选课系统暂未返回有效会话令牌）');
  }
}
