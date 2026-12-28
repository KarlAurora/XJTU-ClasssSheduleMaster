import type { Express } from 'express';
import type { LoginTarget, XjtuCasSession } from '../auth/casClient.js';
import type { JwxtSchoolCourseClient } from '../course/jwxtClient.js';
import type { XkfwReadOnlyClient } from '../course/xkfwClient.js';
import { createRateLimiter, hasControlChars, sanitizeErrorMessage } from '../security.js';

const RATE_LIMIT_WINDOW_MS = 60_000;
const AUTH_RATE_LIMIT_MAX = 12;
const MFA_SEND_RATE_LIMIT_MAX = 3;
const CAPTCHA_RATE_LIMIT_MAX = 30;
const SESSION_RATE_LIMIT_MAX = 30;

const MAX_ACCOUNT_LEN = 64;
const MAX_PASSWORD_LEN = 256;
const MAX_CODE_LEN = 32;
const MAX_CHOICE_LABEL_LEN = 80;

export function parseBoundedRequestString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return hasControlChars(trimmed) ? '' : trimmed.slice(0, maxLen);
}

/**
 * 注册健康检查与 CAS 统一身份认证（登录、验证码、MFA、多学籍选择、会话探活与登出）路由。
 */
export function registerAuthRoutes(
  app: Express,
  casSession: XjtuCasSession,
  xkfwClient: XkfwReadOnlyClient,
  jwxtClient: JwxtSchoolCourseClient,
): void {
  const authRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: AUTH_RATE_LIMIT_MAX,
    message: '登录或验证请求过于频繁，请 1 分钟后再试',
  });
  const mfaSendRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: MFA_SEND_RATE_LIMIT_MAX,
    message: '动态验证码发送过于频繁，请稍后再试',
  });
  const captchaRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: CAPTCHA_RATE_LIMIT_MAX,
    message: '刷新验证码过于频繁，请稍后再试',
  });
  const sessionRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: SESSION_RATE_LIMIT_MAX,
    message: '会话状态探测过于频繁，请稍后再试',
  });

  app.get('/api/health', (_req, res) => {
    const status = casSession.getStatus();
    res.json({
      ok: true,
      mode: 'read-only-planner',
      session: {
        loggedIn: status.loggedIn,
        jwxtLoggedIn: status.jwxtLoggedIn,
        hasToken: status.hasToken,
      },
    });
  });

  app.post('/api/auth/login', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const account = parseBoundedRequestString(body.account, MAX_ACCOUNT_LEN);
    const password = typeof body.password === 'string' ? body.password.slice(0, MAX_PASSWORD_LEN) : '';
    const captcha = parseBoundedRequestString(body.captcha, MAX_CODE_LEN);
    const target: LoginTarget = body.target === 'jwxt' ? 'jwxt' : 'xkfw';

    if (!account || !password) {
      res.status(400).json({ error: 'NetID / 学号与密码不能为空' });
      return;
    }
    const result = await casSession.login(account, password, captcha, target);
    if ('error' in result && result.error) {
      res.json({ ...result, error: sanitizeErrorMessage(result.error, '登录失败，请重试') });
      return;
    }
    res.json(result);
  });

  app.get('/api/auth/captcha', captchaRateLimiter, async (_req, res) => {
    try {
      const buffer = await casSession.getCaptchaImage();
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '获取验证码失败') });
    }
  });

  app.post('/api/auth/mfa/init', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const method = body.method === 'secureemail' ? 'secureemail' : 'securephone';
    try {
      const result = await casSession.initMFA(method);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'MFA 初始化失败') });
    }
  });

  app.post('/api/auth/mfa/send', mfaSendRateLimiter, async (_req, res) => {
    try {
      await casSession.sendMFACode();
      res.json({ status: 'ok' });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '发送验证码失败') });
    }
  });

  app.post('/api/auth/mfa/verify', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const code = parseBoundedRequestString(body.code, MAX_CODE_LEN);
    if (!code) {
      res.status(400).json({ error: '请输入验证码' });
      return;
    }
    const result = await casSession.verifyMFACode(code);
    if ('error' in result && result.error) {
      res.status(400).json({
        ...result,
        error: sanitizeErrorMessage(result.error, '验证码校验失败'),
      });
      return;
    }
    res.json(result);
  });

  app.post('/api/auth/account/choose', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const accountType = body.accountType === 'postgraduate' ? 'postgraduate' : 'undergraduate';
    const choiceLabel = parseBoundedRequestString(body.choiceLabel, MAX_CHOICE_LABEL_LEN) || undefined;
    const result = await casSession.chooseAccount(accountType, choiceLabel);
    if ('error' in result && result.error) {
      res.status(400).json({
        ...result,
        error: sanitizeErrorMessage(result.error, '账户身份选择失败'),
      });
      return;
    }
    res.json(result);
  });

  app.get('/api/auth/session', sessionRateLimiter, async (req, res) => {
    const forceCheck = req.query.force === '1';
    const [alive, jwxtAlive] = await Promise.all([
      casSession.isSessionAlive(forceCheck),
      casSession.jwxtLoggedIn ? casSession.isJwxtAlive(forceCheck) : Promise.resolve(false),
    ]);
    res.json({ alive, jwxtAlive, ...casSession.getStatus() });
  });

  app.post('/api/auth/logout', (_req, res) => {
    casSession.logout();
    xkfwClient.clearCache();
    jwxtClient.clearCache();
    res.json({ ok: true });
  });
}
