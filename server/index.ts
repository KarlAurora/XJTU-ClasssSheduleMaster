import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CoursePoolType, SchoolCourseSearchParams } from '../shared/types.js';
import {
  inferTargetTermCodeFromTjkc,
  resolveSelectionTermCode,
} from '../shared/programPlan.js';
import {
  extractBatchTermCodes,
  extractTermCodeFromCourses,
} from '../shared/termCode.js';
import { XjtuCasSession, type LoginTarget } from './auth/casClient.js';
import {
  inferTermCodeFromBatch,
  JwxtSchoolCourseClient,
  mapCampusToJwxtCode,
  mergeXkfwAndJwxtCourses,
} from './course/jwxtClient.js';
import { XkfwReadOnlyClient } from './course/xkfwClient.js';
import {
  createLocalSecurityMiddleware,
  createRateLimiter,
  DEFAULT_DEV_FRONTEND_PORT,
  hasControlChars,
  parseSafePort,
  sanitizeErrorMessage,
  type LocalSecurityOptions,
} from './security.js';

function getModuleFilename(): string {
  try {
    const metaUrl = import.meta.url;
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return fileURLToPath(metaUrl);
    }
  } catch {
    // Bundled CJS portable runtime does not expose import.meta.url
  }
  return '';
}

const __filename = getModuleFilename();
const __dirname = __filename ? path.dirname(__filename) : process.cwd();

const VALID_XKFW_POOLS = new Set<Exclude<CoursePoolType, 'MANUAL'>>([
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
]);

function asBoundedString(v: unknown, maxLen: number): string {
  if (typeof v !== 'string') return '';
  const trimmed = v.trim();
  if (hasControlChars(trimmed)) return '';
  return trimmed.slice(0, maxLen);
}

export interface CreateAppOptions extends LocalSecurityOptions {
  /** 显式指定前端静态资源 dist 目录（用于便携版单文件打包运行时） */
  distDir?: string;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const cas = new XjtuCasSession();
  const xkfw = new XkfwReadOnlyClient(cas);
  const jwxt = new JwxtSchoolCourseClient(cas);

  const defaultAllowDevOrigin =
    process.env.XJTU_ALLOW_DEV_ORIGIN === '1' ||
    (process.env.NODE_ENV !== 'production' && __filename.endsWith('.ts'));

  app.disable('x-powered-by');
  app.use(
    createLocalSecurityMiddleware({
      allowDevOrigin: options.allowDevOrigin ?? defaultAllowDevOrigin,
      devPort: options.devPort ?? DEFAULT_DEV_FRONTEND_PORT,
      extraAllowedPorts: options.extraAllowedPorts,
    }),
  );
  app.use(express.json({ limit: '512kb' }));

  // 敏感接口服务端限流
  const authRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 12,
    message: '登录或验证请求过于频繁，请 1 分钟后再试',
  });
  const mfaSendRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 3,
    message: '动态验证码发送过于频繁，请稍后再试',
  });
  const captchaRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    message: '刷新验证码过于频繁，请稍后再试',
  });
  const searchRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 45,
    message: '全校开课检索过于频繁，请稍后再试',
  });
  const syncRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 4,
    message: '全量同步课程目录过于频繁，请 1 分钟后再试',
  });
  const queryRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    message: '课程查询请求过于频繁，请稍后再试',
  });
  const sessionRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    message: '会话状态探测过于频繁，请稍后再试',
  });

  // 健康检查（不透出学号等个人敏感字段，仅返回只读模式与登录布尔态）
  app.get('/api/health', (_req, res) => {
    const st = cas.getStatus();
    res.json({
      ok: true,
      mode: 'read-only-planner',
      session: {
        loggedIn: st.loggedIn,
        jwxtLoggedIn: st.jwxtLoggedIn,
        hasToken: st.hasToken,
      },
    });
  });

  // ── 认证 API（支持 xkfw 选课系统与 jwxt 本科教务系统 CAS 统一认证） ──

  app.post('/api/auth/login', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const account = asBoundedString(body.account, 64);
    const password = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
    const captcha = asBoundedString(body.captcha, 32);
    const target: LoginTarget = body.target === 'jwxt' ? 'jwxt' : 'xkfw';

    if (!account || !password) {
      res.status(400).json({ error: 'NetID / 学号与密码不能为空' });
      return;
    }
    const result = await cas.login(account, password, captcha, target);
    if ('error' in result && result.error) {
      res.json({ ...result, error: sanitizeErrorMessage(result.error, '登录失败，请重试') });
      return;
    }
    res.json(result);
  });

  app.get('/api/auth/captcha', captchaRateLimiter, async (_req, res) => {
    try {
      const buf = await cas.getCaptchaImage();
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '获取验证码失败') });
    }
  });

  app.post('/api/auth/mfa/init', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const method = body.method === 'secureemail' ? 'secureemail' : 'securephone';
    try {
      const result = await cas.initMFA(method);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'MFA 初始化失败') });
    }
  });

  app.post('/api/auth/mfa/send', mfaSendRateLimiter, async (_req, res) => {
    try {
      await cas.sendMFACode();
      res.json({ status: 'ok' });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '发送验证码失败') });
    }
  });

  app.post('/api/auth/mfa/verify', authRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const code = asBoundedString(body.code, 32);
    if (!code) {
      res.status(400).json({ error: '请输入验证码' });
      return;
    }
    const result = await cas.verifyMFACode(code);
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
    const accountType =
      body.accountType === 'postgraduate' ? 'postgraduate' : 'undergraduate';
    const choiceLabel = asBoundedString(body.choiceLabel, 80) || undefined;
    const result = await cas.chooseAccount(accountType, choiceLabel);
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
      cas.isSessionAlive(forceCheck),
      cas.jwxtLoggedIn ? cas.isJwxtAlive(forceCheck) : Promise.resolve(false),
    ]);
    res.json({ alive, jwxtAlive, ...cas.getStatus() });
  });

  app.post('/api/auth/logout', (_req, res) => {
    cas.logout();
    xkfw.clearCache();
    jwxt.clearCache();
    res.json({ ok: true });
  });

  // ── 选课轮次与只读课程拉取 API (xkfw.xjtu.edu.cn) ──

  app.get('/api/xkfw/batches', queryRateLimiter, async (_req, res) => {
    try {
      const batches = await xkfw.getBatches();
      res.json({ batches });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '获取选课轮次失败') });
    }
  });

  app.post('/api/xkfw/batches/enter', queryRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const batchCode = asBoundedString(body.batchCode, 64);
    if (!batchCode) {
      res.status(400).json({ error: 'batchCode 不能为空' });
      return;
    }
    try {
      const result = await xkfw.enterRound(batchCode);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '进入选课轮次失败') });
    }
  });

  app.get('/api/xkfw/campuses', (_req, res) => {
    res.json({ campuses: xkfw.getCampuses(), currentCampus: cas.campus });
  });

  app.get('/api/xkfw/courses/selected', queryRateLimiter, async (_req, res) => {
    try {
      const courses = await xkfw.querySelected();
      res.json({ courses });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '查询已选课程失败') });
    }
  });

  app.get('/api/xkfw/courses/pool/:type', queryRateLimiter, async (req, res) => {
    const type = asBoundedString(req.params.type, 16).toUpperCase() as Exclude<
      CoursePoolType,
      'MANUAL'
    >;
    if (!VALID_XKFW_POOLS.has(type)) {
      res.status(400).json({ error: `不支持的课程池类型：${type}` });
      return;
    }
    const campus =
      typeof req.query.campus === 'string' ? asBoundedString(req.query.campus, 16) : undefined;
    const keyword =
      typeof req.query.keyword === 'string' ? asBoundedString(req.query.keyword, 80) : '';
    const refresh = req.query.refresh === '1';

    try {
      const courses = await xkfw.queryPool(type, campus || undefined, keyword, refresh);
      res.json({ total: courses.length, courses });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '查询课程池失败') });
    }
  });

  app.post('/api/xkfw/sync', syncRateLimiter, async (req, res) => {
    if (xkfw.isSyncInFlight()) {
      res.status(429).json({ error: '正在同步课程目录，请等待当前同步完成' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const campuses = Array.isArray(body.campuses)
      ? body.campuses
          .map((c) => asBoundedString(c, 16))
          .filter(Boolean)
          .slice(0, 10)
      : undefined;
    const pools = Array.isArray(body.pools)
      ? body.pools
          .map((p) => asBoundedString(p, 16).toUpperCase() as Exclude<CoursePoolType, 'MANUAL'>)
          .filter((p) => VALID_XKFW_POOLS.has(p))
      : undefined;
    const includeJwxt = body.includeJwxt !== false;
    const requestedTermCode = asBoundedString(body.jwxtTermCode, 32);
    const jwxtDepartments = Array.isArray(body.jwxtDepartments)
      ? body.jwxtDepartments
          .map((d) => asBoundedString(d, 32))
          .filter(Boolean)
          .slice(0, 50)
      : undefined;

    if (Array.isArray(body.pools) && (!pools || pools.length === 0)) {
      res.status(400).json({ error: '至少需要选择一个合法的选课分类' });
      return;
    }

    try {
      const syncWarnings: string[] = [];

      // 跨主机流水线并行：xkfw.xjtu.edu.cn 与 jwxt.xjtu.edu.cn 属于独立上游集群，
      // 在同步选课系统五大池的同时，并行执行教务 SSO、元数据、个人培养方案与（学期已明确时的）全校开课抓取。
      type JwxtPrewarmResult =
        | { status: 'not_ready'; needsSafetyVerify: boolean }
        | { status: 'error'; err: unknown }
        | {
            status: 'ready';
            meta: Awaited<ReturnType<typeof jwxt.getMetadata>>;
            planOutcome:
              | { ok: true; res: Awaited<ReturnType<typeof jwxt.fetchTrainingPlan>> }
              | { ok: false; err: unknown };
            earlyTermCode: string;
            earlyJwxtCampuses: string[];
            earlyJwxtCoursesPromise: Promise<
              Awaited<ReturnType<typeof jwxt.fetchCatalogCourses>>
            > | null;
          };

      const preKnownBatchCode = cas.batchCode || '';
      const preKnownBatchName = xkfw.getCurrentBatchName();
      const preKnownCampuses = xkfw.getCampuses();
      const preKnownStudentProfile = xkfw.getStudentProfile();
      const preKnownCampusMap = new Map(preKnownCampuses.map((c) => [c.code, c.name]));
      const preTargetCampusCodes =
        campuses && campuses.length > 0
          ? campuses
          : [cas.campus || preKnownCampuses[0]?.code || '1'];
      const preJwxtCampuses = preTargetCampusCodes
        .map((code) => mapCampusToJwxtCode(code, preKnownCampusMap.get(code) || ''))
        .filter(Boolean);

      const jwxtPrewarmPromise: Promise<JwxtPrewarmResult> | null = includeJwxt
        ? (async (): Promise<JwxtPrewarmResult> => {
            try {
              const sso = await cas.ensureJwxtSso();
              if (!sso.ready) {
                return { status: 'not_ready', needsSafetyVerify: sso.needsSafetyVerify };
              }
              const [meta, planOutcome] = await Promise.all([
                jwxt.getMetadata(),
                jwxt
                  .fetchTrainingPlan({ studentProfile: preKnownStudentProfile })
                  .then((res) => ({ ok: true as const, res }))
                  .catch((err) => ({ ok: false as const, err })),
              ]);

              let earlyTermCode = '';
              if (requestedTermCode) {
                earlyTermCode = requestedTermCode;
              } else {
                const earlyDirect = extractBatchTermCodes(preKnownBatchName, preKnownBatchCode);
                if (earlyDirect.length > 0) {
                  earlyTermCode = inferTermCodeFromBatch(
                    preKnownBatchName,
                    preKnownBatchCode,
                    meta.terms,
                    '',
                  );
                }
              }

              const earlyJwxtCoursesPromise = earlyTermCode
                ? jwxt.fetchCatalogCourses({
                    termCode: earlyTermCode,
                    campusCodes: preJwxtCampuses,
                    departmentCodes: jwxtDepartments,
                  })
                : null;
              // 防止并发分支早于主协程 await 时产生 unhandledRejection
              earlyJwxtCoursesPromise?.catch(() => undefined);

              return {
                status: 'ready',
                meta,
                planOutcome,
                earlyTermCode,
                earlyJwxtCampuses: preJwxtCampuses,
                earlyJwxtCoursesPromise,
              };
            } catch (err) {
              return { status: 'error', err };
            }
          })()
        : null;

      const snapshot = await xkfw.syncCatalog(campuses, pools, syncWarnings);
      let jwxtIncluded = false;
      let jwxtNeedsSafetyVerify = false;
      let jwxtTermCode = '';
      let jwxtWarning = '';
      let programPlanIncluded = false;
      let programPlanName = '';
      let programPlanWarning = '';
      let mergeStats = {
        xkfwCount: snapshot.courses.length,
        jwxtAddedCount: 0,
        jwxtAddedInPlanCount: 0,
        jwxtAddedCrossYearInPlanCount: 0,
        jwxtAddedPeCount: 0,
        jwxtAddedCrossCount: 0,
        jwxtAddedGeneralCount: 0,
        enrichedCount: 0,
      };

      if (jwxtPrewarmPromise) {
        const prewarm = await jwxtPrewarmPromise;
        if (prewarm.status === 'not_ready') {
          jwxtNeedsSafetyVerify = prewarm.needsSafetyVerify;
        } else if (prewarm.status === 'error') {
          jwxtWarning = sanitizeErrorMessage(
            prewarm.err,
            '合并教务全校课表失败，已保留选课系统数据',
          );
        } else {
          try {
            const { meta, planOutcome } = prewarm;
            const studentProfile = xkfw.getStudentProfile();
            const directTermCandidates = extractBatchTermCodes(
              snapshot.batchName || snapshot.termLabel,
              snapshot.batchCode || '',
            );
            const courseTermCandidate = extractTermCodeFromCourses(snapshot.courses);
            if (courseTermCandidate && !directTermCandidates.includes(courseTermCandidate)) {
              directTermCandidates.push(courseTermCandidate);
            }

            if (requestedTermCode) {
              jwxtTermCode = requestedTermCode;
            } else if (directTermCandidates.length > 0) {
              jwxtTermCode = inferTermCodeFromBatch(
                snapshot.batchName || snapshot.termLabel,
                snapshot.batchCode || '',
                meta.terms,
                '',
                snapshot.courses,
              );
            } else {
              // 轮次名、批次号与教学班号均不含学年学期时，用已并行预取的培养方案按本轮 TJKC 众数反推目标学期
              const prefetchedPlan = planOutcome.ok ? planOutcome.res.plan : null;
              const tjkcTerm = inferTargetTermCodeFromTjkc(snapshot.courses, prefetchedPlan);
              const termCodeSet = new Set(meta.terms.map((t) => t.code));
              if (tjkcTerm) {
                jwxtTermCode =
                  termCodeSet.size === 0 || termCodeSet.has(tjkcTerm) ? tjkcTerm : '';
              } else {
                jwxtTermCode = meta.currentTerm || meta.terms[0]?.code || '';
              }
            }

            if (!jwxtTermCode) {
              jwxtWarning = '选课轮次对应的教务学期尚不可用，已保留选课系统数据';
            } else {
              const campusNameByCode = new Map(snapshot.campuses.map((c) => [c.code, c.name]));
              const jwxtCampuses = (
                campuses && campuses.length > 0 ? campuses : [snapshot.defaultCampus || '1']
              )
                .map((code) => mapCampusToJwxtCode(code, campusNameByCode.get(code) || ''))
                .filter(Boolean);

              const canReuseEarlyCourses =
                Boolean(prewarm.earlyJwxtCoursesPromise) &&
                prewarm.earlyTermCode === jwxtTermCode &&
                prewarm.earlyJwxtCampuses.join(',') === jwxtCampuses.join(',');

              const hasUnscheduledPreselected = snapshot.courses.some(
                (c) => c.isPreselected && c.sessions.length === 0,
              );

              const [jwxtCourses, unscheduledHints] = await Promise.all([
                canReuseEarlyCourses
                  ? prewarm.earlyJwxtCoursesPromise!
                  : jwxt.fetchCatalogCourses({
                      termCode: jwxtTermCode,
                      campusCodes: jwxtCampuses,
                      departmentCodes: jwxtDepartments,
                    }),
                hasUnscheduledPreselected
                  ? jwxt.fetchUnscheduledSelectedCourses(jwxtTermCode)
                  : Promise.resolve([]),
              ]);

              let programPlan = undefined;
              if (planOutcome.ok && planOutcome.res.plan && planOutcome.res.plan.courses.length > 0) {
                programPlan = planOutcome.res.plan;
                programPlanIncluded = true;
                programPlanName = programPlan.planName;
              } else if (!planOutcome.ok) {
                programPlanWarning = sanitizeErrorMessage(
                  planOutcome.err,
                  '暂未能读取个人培养方案，已按当前学期规则匹配方案内跨选',
                );
              }

              const resolvedSelectionTerm =
                requestedTermCode ||
                resolveSelectionTermCode({
                  explicitTermCode: jwxtTermCode || snapshot.termCode,
                  batchName: snapshot.batchName || snapshot.termLabel,
                  batchCode: snapshot.batchCode,
                  courses: snapshot.courses,
                  programPlan,
                }) ||
                jwxtTermCode ||
                snapshot.termCode;

              const merged = mergeXkfwAndJwxtCourses(snapshot.courses, jwxtCourses, {
                studentProfile,
                programPlan,
                currentTermCode: resolvedSelectionTerm,
                unscheduledHints,
              });
              snapshot.courses = merged.courses;
              if (resolvedSelectionTerm) {
                snapshot.termCode = resolvedSelectionTerm;
              }
              if (programPlan) {
                snapshot.programPlan = programPlan;
              }
              mergeStats = merged.stats;
              jwxtIncluded = true;
            }
          } catch (jwxtErr) {
            jwxtWarning = sanitizeErrorMessage(jwxtErr, '合并教务全校课表失败，已保留选课系统数据');
          }
        }
      }

      res.json({
        snapshot,
        mergeStats,
        jwxtIncluded,
        jwxtNeedsSafetyVerify,
        jwxtTermCode,
        programPlanIncluded,
        ...(programPlanName ? { programPlanName } : {}),
        ...(programPlanWarning ? { programPlanWarning } : {}),
        ...(jwxtWarning ? { jwxtWarning } : {}),
        ...(syncWarnings.length ? { syncWarnings } : {}),
      });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '同步课程池失败') });
    }
  });

  app.get('/api/xkfw/capacity/:teachingClassId', queryRateLimiter, async (req, res) => {
    const teachingClassId = asBoundedString(req.params.teachingClassId, 80);
    if (!teachingClassId || !/^[A-Za-z0-9_.-]+$/.test(teachingClassId)) {
      res.status(400).json({ error: '教学班编号格式不合法' });
      return;
    }
    try {
      const result = await xkfw.checkCapacity(teachingClassId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '刷新教学班容量失败') });
    }
  });

  // ── 本科教务系统全校开课只读查询 API (jwxt.xjtu.edu.cn，用于合并全校开课与提前跨选) ──

  // 纯只读状态查询（不触发跨站 SSO 跳转副作用）
  app.get('/api/jwxt/status', sessionRateLimiter, async (_req, res) => {
    try {
      const st = cas.getStatus();
      const ready = st.jwxtLoggedIn ? await cas.isJwxtAlive() : false;
      res.json({
        ready,
        needsSafetyVerify: st.jwxtNeedsSafetyVerify,
        studentCode: cas.studentCode,
      });
    } catch {
      res.json({ ready: false, needsSafetyVerify: false, studentCode: cas.studentCode });
    }
  });

  // 显式 POST 触发复用 CAS Cookie 的教务 SSO 握手及 Safety Verify 探测
  app.post('/api/jwxt/sso', authRateLimiter, async (_req, res) => {
    try {
      const sso = await cas.ensureJwxtSso();
      res.json({
        ready: sso.ready,
        needsSafetyVerify: sso.needsSafetyVerify,
        studentCode: cas.studentCode,
      });
    } catch {
      res.json({ ready: false, needsSafetyVerify: false, studentCode: cas.studentCode });
    }
  });

  app.post('/api/jwxt/sync', syncRateLimiter, async (req, res) => {
    if (jwxt.isSyncInFlight()) {
      res.status(429).json({ error: '正在同步教务全校课表，请等待当前任务完成' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const termCode = asBoundedString(body.termCode, 32);
    const campuses = Array.isArray(body.campuses)
      ? body.campuses
          .map((c) => asBoundedString(c, 16))
          .filter(Boolean)
          .slice(0, 10)
      : undefined;
    const departments = Array.isArray(body.departments)
      ? body.departments
          .map((d) => asBoundedString(d, 32))
          .filter(Boolean)
          .slice(0, 50)
      : undefined;

    try {
      const snapshot = await jwxt.syncStandaloneCatalog({
        termCode,
        campusCodes: campuses,
        departmentCodes: departments,
      });
      res.json({ snapshot });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '同步教务全校课表失败') });
    }
  });

  app.get('/api/jwxt/meta', queryRateLimiter, async (_req, res) => {
    try {
      const meta = await jwxt.getMetadata();
      res.json(meta);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '获取全校课表元数据失败') });
    }
  });

  app.get('/api/jwxt/training-plan', queryRateLimiter, async (req, res) => {
    const planCode =
      typeof req.query.planCode === 'string' ? asBoundedString(req.query.planCode, 80) : '';
    const forceRefresh = req.query.refresh === '1';
    try {
      const result = await jwxt.fetchTrainingPlan({
        studentProfile: xkfw.getStudentProfile(),
        planCode: planCode || undefined,
        forceRefresh,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '读取个人培养方案失败') });
    }
  });

  app.post('/api/jwxt/courses/search', searchRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const termCode = asBoundedString(body.termCode, 32);
    if (!termCode || !/^[0-9A-Za-z-]+$/.test(termCode)) {
      res.status(400).json({ error: '请选择有效的学年学期代码' });
      return;
    }

    const toOptInt = (v: unknown, min: number, max: number): number | undefined => {
      if (v === undefined || v === null || v === '') return undefined;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) return undefined;
      return n;
    };

    const params: SchoolCourseSearchParams = {
      termCode,
      courseName: asBoundedString(body.courseName, 80) || undefined,
      courseCode: asBoundedString(body.courseCode, 40) || undefined,
      teacher: asBoundedString(body.teacher, 40) || undefined,
      departmentCode: asBoundedString(body.departmentCode, 32) || undefined,
      className: asBoundedString(body.className, 64) || undefined,
      campusCode: asBoundedString(body.campusCode, 16) || undefined,
      isPublicElective:
        typeof body.isPublicElective === 'boolean' ? body.isPublicElective : null,
      electiveCategoryCode: asBoundedString(body.electiveCategoryCode, 16) || undefined,
      weekday: toOptInt(body.weekday, 1, 7),
      startSection: toOptInt(body.startSection, 1, 11),
      endSection: toOptInt(body.endSection, 1, 11),
      page: toOptInt(body.page, 1, 200) ?? 1,
      pageSize: toOptInt(body.pageSize, 1, 100) ?? 30,
    };

    try {
      const result = await jwxt.searchCourses(params);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, '全校开课查询失败') });
    }
  });

  // 未匹配的 /api/* 路由统一返回干净 JSON 404，防止 Express 默认 HTML 404 泄漏信息
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API 端点不存在' });
  });

  // 生产构建模式下直接托管前端 dist/ 静态资源（带哈希 /assets 启用长效 immutable 缓存）
  const distDir = options.distDir
    ? path.resolve(options.distDir)
    : process.env.XJTU_DIST_DIR
      ? path.resolve(process.env.XJTU_DIST_DIR)
      : path.resolve(__dirname, '../../dist');
  if (fs.existsSync(distDir)) {
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use(
        '/assets',
        express.static(assetsDir, {
          maxAge: '365d',
          immutable: true,
        }),
      );
      // 缺失的构建分块严格返回 404，防止回退 200 text/html 导致懒加载弹窗报 MIME 错误崩溃
      app.use('/assets', (_req, res) => {
        res.status(404).type('text/plain').send('Asset not found');
      });
    }
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get(/^(?!\/api(?:\/|$)).*/i, (req, res) => {
      if (/\.(?:js|mjs|cjs|css|map|png|jpg|jpeg|svg|ico|webp|woff2?|ttf|json)$/i.test(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // 全局错误处理中间件：拦截畸形 JSON / 超大请求体等错误，禁止输出磁盘路径堆栈
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const e = err as { status?: number; statusCode?: number; type?: string };
      if (e?.type === 'entity.too.large' || e?.status === 413 || e?.statusCode === 413) {
        res.status(413).json({ error: '请求体过大（上限 512KB）' });
        return;
      }
      if (
        e?.type === 'entity.parse.failed' ||
        (err instanceof SyntaxError && (e?.status === 400 || e?.statusCode === 400))
      ) {
        res.status(400).json({ error: '请求体 JSON 格式无效' });
        return;
      }
      res.status(500).json({ error: sanitizeErrorMessage(err, '服务器内部错误') });
    },
  );

  return app;
}

// 仅当直接运行本入口文件时启动监听
const isDirectEntry = Boolean(
  __filename &&
    process.argv[1] &&
    path.resolve(process.argv[1]) === path.resolve(__filename),
);

if (isDirectEntry) {
  const port = parseSafePort(process.env.PORT, 18721);
  const app = createApp();
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`[XJTU-Schedule-Master] Read-only proxy listening on http://127.0.0.1:${port}`);
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[XJTU-Schedule-Master] 端口 127.0.0.1:${port} 已被占用，请更换 PORT 环境变量后重试。`,
      );
    } else {
      console.error(`[XJTU-Schedule-Master] 启动监听失败：${sanitizeErrorMessage(err)}`);
    }
    process.exit(1);
  });
}
