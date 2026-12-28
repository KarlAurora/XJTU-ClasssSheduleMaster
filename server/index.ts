import express, { type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DEV_FRONTEND_PORT,
  DEFAULT_SERVER_PORT,
} from '../shared/constants.js';
import { XjtuCasSession } from './auth/casClient.js';
import { JwxtSchoolCourseClient } from './course/jwxtClient.js';
import { XkfwReadOnlyClient } from './course/xkfwClient.js';
import { registerAuthRoutes } from './routes/authRoutes.js';
import { registerCourseRoutes } from './routes/courseRoutes.js';
import {
  createLocalSecurityMiddleware,
  parseSafePort,
  sanitizeErrorMessage,
  type LocalSecurityOptions,
} from './security.js';

const JSON_BODY_LIMIT = '512kb';
const STATIC_ASSET_MAX_AGE = '365d';
const LOOPBACK_HOST = '127.0.0.1';
const STATIC_FILE_EXT_REGEX = /\.(?:js|mjs|cjs|css|map|png|jpg|jpeg|svg|ico|webp|woff2?|ttf|json)$/i;

function getModuleFilename(): string {
  try {
    const metaUrl = import.meta.url;
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return fileURLToPath(metaUrl);
    }
  } catch {
    // 便携版单文件 CJS 运行时无 import.meta.url
  }
  return '';
}

const MODULE_FILENAME = getModuleFilename();
const MODULE_DIRNAME = MODULE_FILENAME ? path.dirname(MODULE_FILENAME) : process.cwd();

interface CreateAppOptions extends LocalSecurityOptions {
  /** 显式指定前端静态资源 dist 目录（用于便携版单文件打包运行时） */
  distDir?: string;
}

function mountStaticFrontend(app: Express, distDir: string): void {
  if (!fs.existsSync(distDir)) return;

  const assetsDir = path.join(distDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    app.use('/assets', express.static(assetsDir, { maxAge: STATIC_ASSET_MAX_AGE, immutable: true }));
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
    if (STATIC_FILE_EXT_REGEX.test(req.path)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

function registerGlobalErrorHandler(app: Express): void {
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const errorObj = err as { status?: number; statusCode?: number; type?: string };
      if (
        errorObj?.type === 'entity.too.large' ||
        errorObj?.status === 413 ||
        errorObj?.statusCode === 413
      ) {
        res.status(413).json({ error: `请求体过大（上限 ${JSON_BODY_LIMIT.toUpperCase()}）` });
        return;
      }
      if (
        errorObj?.type === 'entity.parse.failed' ||
        (err instanceof SyntaxError && (errorObj?.status === 400 || errorObj?.statusCode === 400))
      ) {
        res.status(400).json({ error: '请求体 JSON 格式无效' });
        return;
      }
      res.status(500).json({ error: sanitizeErrorMessage(err, '服务器内部错误') });
    },
  );
}

/**
 * 装配本地严格只读代理 Express 应用：挂载安全中间件、认证/课程路由、静态前端与全局错误处理。
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const casSession = new XjtuCasSession();
  const xkfwClient = new XkfwReadOnlyClient(casSession);
  const jwxtClient = new JwxtSchoolCourseClient(casSession);

  const defaultAllowDevOrigin =
    process.env.XJTU_ALLOW_DEV_ORIGIN === '1' ||
    (process.env.NODE_ENV !== 'production' && MODULE_FILENAME.endsWith('.ts'));

  app.disable('x-powered-by');
  app.use(
    createLocalSecurityMiddleware({
      allowDevOrigin: options.allowDevOrigin ?? defaultAllowDevOrigin,
      devPort: options.devPort ?? DEFAULT_DEV_FRONTEND_PORT,
      extraAllowedPorts: options.extraAllowedPorts,
    }),
  );
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  registerAuthRoutes(app, casSession, xkfwClient, jwxtClient);
  registerCourseRoutes(app, casSession, xkfwClient, jwxtClient);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API 端点不存在' });
  });

  const distDir = options.distDir
    ? path.resolve(options.distDir)
    : process.env.XJTU_DIST_DIR
      ? path.resolve(process.env.XJTU_DIST_DIR)
      : path.resolve(MODULE_DIRNAME, '../../dist');
  mountStaticFrontend(app, distDir);
  registerGlobalErrorHandler(app);

  return app;
}

const isDirectEntry = Boolean(
  MODULE_FILENAME &&
    process.argv[1] &&
    path.resolve(process.argv[1]) === path.resolve(MODULE_FILENAME),
);

if (isDirectEntry) {
  const port = parseSafePort(process.env.PORT, DEFAULT_SERVER_PORT);
  const app = createApp();
  const server = app.listen(port, LOOPBACK_HOST, () => {
    console.log(
      `[XJTU-Schedule-Master] Read-only proxy listening on http://${LOOPBACK_HOST}:${port}`,
    );
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[XJTU-Schedule-Master] 端口 ${LOOPBACK_HOST}:${port} 已被占用，请更换 PORT 环境变量后重试。`,
      );
    } else {
      console.error(`[XJTU-Schedule-Master] 启动监听失败：${sanitizeErrorMessage(err)}`);
    }
    process.exit(1);
  });
}
