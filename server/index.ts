import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CoursePoolType } from '../shared/types.js';
import { XjtuCasSession } from './auth/casClient.js';
import { XkfwReadOnlyClient } from './course/xkfwClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();
  const cas = new XjtuCasSession();
  const xkfw = new XkfwReadOnlyClient(cas);

  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '10mb' }));

  // 健康检查
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'read-only-planner',
      session: cas.getStatus(),
    });
  });

  // ── 认证 API（严格对标 XJTU-Course-Genius CAS 流程） ──

  app.post('/api/auth/login', async (req, res) => {
    const { account, password, captcha } = (req.body ?? {}) as {
      account?: string;
      password?: string;
      captcha?: string;
    };
    if (!account || !password) {
      res.status(400).json({ error: 'NetID / 学号与密码不能为空' });
      return;
    }
    const result = await cas.login(account, password, captcha || '');
    res.json(result);
  });

  app.get('/api/auth/captcha', async (_req, res) => {
    try {
      const buf = await cas.getCaptchaImage();
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/auth/mfa/init', async (req, res) => {
    const { method } = (req.body ?? {}) as { method?: 'securephone' | 'secureemail' };
    try {
      const result = await cas.initMFA(method === 'secureemail' ? 'secureemail' : 'securephone');
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/auth/mfa/send', async (_req, res) => {
    try {
      await cas.sendMFACode();
      res.json({ status: 'ok' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/auth/mfa/verify', async (req, res) => {
    const { code } = (req.body ?? {}) as { code?: string };
    if (!code) {
      res.status(400).json({ error: '请输入验证码' });
      return;
    }
    const result = await cas.verifyMFACode(code);
    if ('error' in result) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/auth/account/choose', async (req, res) => {
    const { accountType } = (req.body ?? {}) as {
      accountType?: 'undergraduate' | 'postgraduate';
    };
    const result = await cas.chooseAccount(
      accountType === 'postgraduate' ? 'postgraduate' : 'undergraduate',
    );
    if ('error' in result) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.get('/api/auth/session', async (_req, res) => {
    const alive = await cas.isSessionAlive();
    res.json({ alive, ...cas.getStatus() });
  });

  app.post('/api/auth/logout', (_req, res) => {
    cas.logout();
    xkfw.clearCache();
    res.json({ ok: true });
  });

  // ── 选课轮次与只读课程拉取 API ──

  app.get('/api/xkfw/batches', async (_req, res) => {
    try {
      const batches = await xkfw.getBatches();
      res.json({ batches });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/xkfw/batches/enter', async (req, res) => {
    const { batchCode } = (req.body ?? {}) as { batchCode?: string };
    if (!batchCode) {
      res.status(400).json({ error: 'batchCode 不能为空' });
      return;
    }
    try {
      const result = await xkfw.enterRound(batchCode);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/xkfw/campuses', (_req, res) => {
    res.json({ campuses: xkfw.getCampuses(), currentCampus: cas.campus });
  });

  app.get('/api/xkfw/courses/selected', async (_req, res) => {
    try {
      const courses = await xkfw.querySelected();
      res.json({ courses });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/xkfw/courses/pool/:type', async (req, res) => {
    const type = String(req.params.type || '').toUpperCase() as Exclude<CoursePoolType, 'MANUAL'>;
    if (!['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC'].includes(type)) {
      res.status(400).json({ error: `不支持的课程池类型：${type}` });
      return;
    }
    const campus = typeof req.query.campus === 'string' ? req.query.campus : undefined;
    const keyword = typeof req.query.keyword === 'string' ? req.query.keyword : '';
    const refresh = req.query.refresh === '1';

    try {
      const courses = await xkfw.queryPool(type, campus, keyword, refresh);
      res.json({ total: courses.length, courses });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/xkfw/sync', async (req, res) => {
    const { campuses, pools } = (req.body ?? {}) as {
      campuses?: string[];
      pools?: Array<Exclude<CoursePoolType, 'MANUAL'>>;
    };
    try {
      const snapshot = await xkfw.syncCatalog(campuses, pools);
      res.json({ snapshot });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/xkfw/capacity/:teachingClassId', async (req, res) => {
    try {
      const result = await xkfw.checkCapacity(req.params.teachingClassId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 生产构建模式下直接托管前端 dist/ 静态资源
  const distDir = path.resolve(__dirname, '../../dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

// 仅当直接运行本入口文件时启动监听
const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  const port = Number(process.env.PORT || 18721);
  const app = createApp();
  app.listen(port, '127.0.0.1', () => {
    console.log(`[XJTU-Schedule-Master] Read-only proxy listening on http://127.0.0.1:${port}`);
  });
}
