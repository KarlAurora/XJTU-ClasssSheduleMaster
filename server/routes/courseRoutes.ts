import type { Express, Response } from 'express';
import {
  DAYS_PER_WEEK,
  PERIODS_PER_DAY,
  VALID_XKFW_POOLS,
} from '../../shared/constants.js';
import type { CoursePoolType, SchoolCourseSearchParams } from '../../shared/types.js';
import { asBoundedInt } from '../../shared/valueParsers.js';
import type { XjtuCasSession } from '../auth/casClient.js';
import type { JwxtSchoolCourseClient } from '../course/jwxtClient.js';
import { executeUnifiedCatalogSync } from '../course/unifiedSyncService.js';
import type { XkfwReadOnlyClient } from '../course/xkfwClient.js';
import { OperationInProgressError } from '../http/singleflight.js';
import { createRateLimiter, sanitizeErrorMessage } from '../security.js';
import { parseBoundedRequestString } from './authRoutes.js';

const RATE_LIMIT_WINDOW_MS = 60_000;
const AUTH_SSO_RATE_LIMIT_MAX = 12;
const SEARCH_RATE_LIMIT_MAX = 45;
const SYNC_RATE_LIMIT_MAX = 4;
const QUERY_RATE_LIMIT_MAX = 60;

const MAX_CAMPUSES_PARAM = 10;
const MAX_DEPARTMENTS_PARAM = 50;
const MAX_SEARCH_PAGE = 200;
const MAX_SEARCH_PAGE_SIZE = 100;
const DEFAULT_SEARCH_PAGE_SIZE = 30;

function respondWithSafeError(res: Response, err: unknown, fallbackMessage: string): void {
  const status = err instanceof OperationInProgressError ? 429 : 500;
  res.status(status).json({ error: sanitizeErrorMessage(err, fallbackMessage) });
}

function parseBoundedStringArray(
  raw: unknown,
  maxItemLen: number,
  maxItems: number,
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .map((item) => parseBoundedRequestString(item, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

/**
 * 注册选课系统 (xkfw) 与教务全校课表/个人培养方案 (jwxt) 只读业务路由。
 */
export function registerCourseRoutes(
  app: Express,
  casSession: XjtuCasSession,
  xkfwClient: XkfwReadOnlyClient,
  jwxtClient: JwxtSchoolCourseClient,
): void {
  const ssoRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: AUTH_SSO_RATE_LIMIT_MAX,
    message: '教务单点登录请求过于频繁，请 1 分钟后再试',
  });
  const searchRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: SEARCH_RATE_LIMIT_MAX,
    message: '全校开课检索过于频繁，请稍后再试',
  });
  const syncRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: SYNC_RATE_LIMIT_MAX,
    message: '全量同步课程目录过于频繁，请 1 分钟后再试',
  });
  const queryRateLimiter = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: QUERY_RATE_LIMIT_MAX,
    message: '课程查询请求过于频繁，请稍后再试',
  });

  app.get('/api/xkfw/batches', queryRateLimiter, async (_req, res) => {
    try {
      const batches = await xkfwClient.getBatches();
      res.json({ batches });
    } catch (err) {
      respondWithSafeError(res, err, '获取选课轮次失败');
    }
  });

  app.post('/api/xkfw/batches/enter', queryRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const batchCode = parseBoundedRequestString(body.batchCode, 64);
    if (!batchCode) {
      res.status(400).json({ error: 'batchCode 不能为空' });
      return;
    }
    try {
      const result = await xkfwClient.enterRound(batchCode);
      res.json({ success: true, ...result });
    } catch (err) {
      respondWithSafeError(res, err, '进入选课轮次失败');
    }
  });

  app.post('/api/xkfw/sync', syncRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const campuses = parseBoundedStringArray(body.campuses, 16, MAX_CAMPUSES_PARAM);
    const pools = Array.isArray(body.pools)
      ? body.pools
          .map(
            (pool) =>
              parseBoundedRequestString(pool, 16).toUpperCase() as Exclude<CoursePoolType, 'MANUAL'>,
          )
          .filter((pool) => VALID_XKFW_POOLS.has(pool))
      : undefined;

    if (Array.isArray(body.pools) && (!pools || pools.length === 0)) {
      res.status(400).json({ error: '至少需要选择一个合法的选课分类' });
      return;
    }

    try {
      const result = await executeUnifiedCatalogSync(casSession, xkfwClient, jwxtClient, {
        campuses,
        pools,
        shouldIncludeJwxt: body.includeJwxt !== false,
        requestedTermCode: parseBoundedRequestString(body.jwxtTermCode, 32),
        jwxtDepartments: parseBoundedStringArray(body.jwxtDepartments, 32, MAX_DEPARTMENTS_PARAM),
      });
      res.json(result);
    } catch (err) {
      respondWithSafeError(res, err, '同步课程池失败');
    }
  });

  app.get('/api/xkfw/capacity/:teachingClassId', queryRateLimiter, async (req, res) => {
    const teachingClassId = parseBoundedRequestString(req.params.teachingClassId, 80);
    if (!teachingClassId || !/^[A-Za-z0-9_.-]+$/.test(teachingClassId)) {
      res.status(400).json({ error: '教学班编号格式不合法' });
      return;
    }
    try {
      const result = await xkfwClient.checkCapacity(teachingClassId);
      res.json(result);
    } catch (err) {
      respondWithSafeError(res, err, '刷新教学班容量失败');
    }
  });

  app.post('/api/jwxt/sso', ssoRateLimiter, async (_req, res) => {
    try {
      const sso = await casSession.ensureJwxtSso();
      res.json({
        ready: sso.ready,
        needsSafetyVerify: sso.needsSafetyVerify,
        studentCode: casSession.studentCode,
      });
    } catch {
      res.json({ ready: false, needsSafetyVerify: false, studentCode: casSession.studentCode });
    }
  });

  app.post('/api/jwxt/sync', syncRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const snapshot = await jwxtClient.syncStandaloneCatalog({
        termCode: parseBoundedRequestString(body.termCode, 32),
        campusCodes: parseBoundedStringArray(body.campuses, 16, MAX_CAMPUSES_PARAM),
        departmentCodes: parseBoundedStringArray(body.departments, 32, MAX_DEPARTMENTS_PARAM),
      });
      res.json({ snapshot });
    } catch (err) {
      respondWithSafeError(res, err, '同步教务全校课表失败');
    }
  });

  app.get('/api/jwxt/meta', queryRateLimiter, async (_req, res) => {
    try {
      const meta = await jwxtClient.getMetadata();
      res.json(meta);
    } catch (err) {
      respondWithSafeError(res, err, '获取全校课表元数据失败');
    }
  });

  app.get('/api/jwxt/training-plan', queryRateLimiter, async (req, res) => {
    const planCode =
      typeof req.query.planCode === 'string'
        ? parseBoundedRequestString(req.query.planCode, 80)
        : '';
    const forceRefresh = req.query.refresh === '1';
    try {
      const result = await jwxtClient.fetchTrainingPlan({
        studentProfile: xkfwClient.getStudentProfile(),
        planCode: planCode || undefined,
        forceRefresh,
      });
      res.json(result);
    } catch (err) {
      respondWithSafeError(res, err, '读取个人培养方案失败');
    }
  });

  app.post('/api/jwxt/courses/search', searchRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const termCode = parseBoundedRequestString(body.termCode, 32);
    if (!termCode || !/^[0-9A-Za-z-]+$/.test(termCode)) {
      res.status(400).json({ error: '请选择有效的学年学期代码' });
      return;
    }

    const params: SchoolCourseSearchParams = {
      termCode,
      courseName: parseBoundedRequestString(body.courseName, 80) || undefined,
      courseCode: parseBoundedRequestString(body.courseCode, 40) || undefined,
      teacher: parseBoundedRequestString(body.teacher, 40) || undefined,
      departmentCode: parseBoundedRequestString(body.departmentCode, 32) || undefined,
      className: parseBoundedRequestString(body.className, 64) || undefined,
      campusCode: parseBoundedRequestString(body.campusCode, 16) || undefined,
      isPublicElective: typeof body.isPublicElective === 'boolean' ? body.isPublicElective : null,
      electiveCategoryCode: parseBoundedRequestString(body.electiveCategoryCode, 16) || undefined,
      weekday: asBoundedInt(body.weekday, 1, DAYS_PER_WEEK),
      startSection: asBoundedInt(body.startSection, 1, PERIODS_PER_DAY),
      endSection: asBoundedInt(body.endSection, 1, PERIODS_PER_DAY),
      page: asBoundedInt(body.page, 1, MAX_SEARCH_PAGE) ?? 1,
      pageSize: asBoundedInt(body.pageSize, 1, MAX_SEARCH_PAGE_SIZE) ?? DEFAULT_SEARCH_PAGE_SIZE,
    };

    try {
      const result = await jwxtClient.searchCourses(params);
      res.json(result);
    } catch (err) {
      respondWithSafeError(res, err, '全校开课查询失败');
    }
  });
}
