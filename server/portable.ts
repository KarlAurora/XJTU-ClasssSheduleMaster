import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SERVER_PORT,
  MAX_PORTABLE_CLI_PORT,
  MAX_SAFE_PORT,
  MIN_SAFE_PORT,
} from '../shared/constants.js';
import { createApp } from './index.js';
import {
  checkAndPreparePortableUpdate,
  cleanupStaleUpdateDirs,
  ENV_NO_AUTO_UPDATE,
  ENV_PORTABLE_LAUNCHER,
  ENV_SKIP_AUTO_UPDATE,
  spawnDetachedApplyAndRelaunch,
  UPDATE_RESTART_EXIT_CODE,
} from './portableUpdater.js';
import { parseSafePort, sanitizeErrorMessage } from './security.js';

declare const __APP_VERSION__: string | undefined;
declare const __PORTABLE_BUNDLE__: boolean | undefined;

const APP_VERSION =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '1.1.1';
const LOOPBACK_HOST = '127.0.0.1';
const HEALTH_CHECK_TIMEOUT_MS = 1500;
const HEALTH_CHECK_MAX_BYTES = 4096;
const PORT_SCAN_MAX_OFFSET = 30;
const BROWSER_LAUNCH_WAIT_MS = 1200;
const FORCE_SHUTDOWN_TIMEOUT_MS = 2000;

interface PortableCliOptions {
  port: number;
  noBrowser: boolean;
  noUpdate: boolean;
  help: boolean;
}

function parseCliPortValue(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error(
      `参数 --port 需要一个 ${MIN_SAFE_PORT}-${MAX_PORTABLE_CLI_PORT} 之间的整数端口号。`,
    );
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_SAFE_PORT || parsed > MAX_PORTABLE_CLI_PORT) {
    throw new Error(`参数 --port 必须为 ${MIN_SAFE_PORT}-${MAX_PORTABLE_CLI_PORT} 之间的整数。`);
  }
  return parsed;
}

/**
 * 解析便携版命令行启动参数（--port/-p、--no-browser、--no-update、--help）。
 */
export function parsePortableArgs(
  argv: readonly string[],
  envPort: string | undefined = process.env.PORT,
): PortableCliOptions {
  let port = parseSafePort(envPort, DEFAULT_SERVER_PORT);
  let noBrowser = false;
  let noUpdate = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-browser' || arg === '-NoBrowser') {
      noBrowser = true;
    } else if (arg === '--no-update' || arg === '-NoUpdate') {
      noUpdate = true;
    } else if (arg === '--help' || arg === '-h' || arg === '/?') {
      help = true;
    } else if (arg === '--port' || arg === '-p' || arg === '-Port') {
      port = parseCliPortValue(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = parseCliPortValue(arg.slice('--port='.length));
    }
  }

  return { port, noBrowser, noUpdate, help };
}

function resolveAppDir(): string {
  if (typeof __dirname === 'string' && __dirname) {
    return __dirname;
  }
  try {
    const metaUrl = import.meta.url;
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return path.dirname(fileURLToPath(metaUrl));
    }
  } catch {
    // 便携版单文件 CJS 运行时无 import.meta.url
  }
  return process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : process.cwd();
}

function resolvePortableDistDir(appDir: string): string {
  const candidates = [
    process.env.XJTU_DIST_DIR ? path.resolve(process.env.XJTU_DIST_DIR) : '',
    path.join(appDir, 'dist'),
    path.resolve(appDir, '../../dist'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return path.join(appDir, 'dist');
}

function checkPlannerHealth(port: number, timeoutMs = HEALTH_CHECK_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: LOOPBACK_HOST, port, path: '/api/health', method: 'GET', timeout: timeoutMs },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(false);
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < HEALTH_CHECK_MAX_BYTES) body += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body) as { ok?: unknown; mode?: unknown };
            resolve(parsed.ok === true && parsed.mode === 'read-only-planner');
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, LOOPBACK_HOST);
  });
}

async function findFreePort(startPort: number, maxOffset = PORT_SCAN_MAX_OFFSET): Promise<number> {
  const maxPort = Math.min(MAX_SAFE_PORT, startPort + maxOffset);
  for (let port = startPort; port <= maxPort; port++) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(
    `端口 ${startPort}-${maxPort} 均已被占用，请通过 --port 参数指定其他空闲端口。`,
  );
}

function openBrowser(url: string): void {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) return;
  try {
    const child =
      process.platform === 'win32'
        ? spawn('cmd.exe', ['/d', '/c', 'start', '', url], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {
            detached: true,
            stdio: 'ignore',
          });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // 非致命异常：终端已打印可手动复制的本地网址
  }
}

function printBanner(): void {
  console.log('');
  console.log('======================================================');
  console.log(`   仙交排课大师 · XJTU-ClasssSheduleMaster v${APP_VERSION}`);
  console.log('   免环境一键便携版 (无需安装 Node.js / pnpm)');
  console.log('======================================================');
  console.log('');
}

function printHelp(): void {
  printBanner();
  console.log('用法：');
  console.log('  双击启动-仙交排课大师.bat [--port <端口>] [--no-browser] [--no-update]');
  console.log('');
  console.log('可选参数：');
  console.log(
    `  --port, -p <N>   指定本地监听端口（默认 ${DEFAULT_SERVER_PORT}，被占用时自动顺延）`,
  );
  console.log('  --no-browser     仅启动本地服务，不自动打开浏览器');
  console.log('  --no-update      跳过启动时的 GitHub Release 自动检查更新');
  console.log('  --help, -h       显示此帮助信息');
}

const isBundledPortable =
  typeof __PORTABLE_BUNDLE__ !== 'undefined' && __PORTABLE_BUNDLE__ === true;

async function runPortableServer(): Promise<void> {
  const opts = parsePortableArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  printBanner();
  console.log(`[INFO] 内置运行时：Node.js ${process.version} (${process.platform}/${process.arch})`);

  if (await checkPlannerHealth(opts.port)) {
    const existingUrl = `http://${LOOPBACK_HOST}:${opts.port}`;
    console.log(`[ OK ] 检测到仙交排课大师已在运行：${existingUrl}`);
    if (!opts.noBrowser) {
      console.log('[INFO] 正在为你打开浏览器...');
      openBrowser(existingUrl);
      await new Promise((resolve) => setTimeout(resolve, BROWSER_LAUNCH_WAIT_MS));
    }
    return;
  }

  const appDir = resolveAppDir();
  const portableRoot = path.resolve(appDir, '..');

  if (isBundledPortable) {
    const shouldSkipUpdate =
      opts.noUpdate ||
      process.env[ENV_NO_AUTO_UPDATE] === '1' ||
      process.env[ENV_SKIP_AUTO_UPDATE] === '1';

    if (!shouldSkipUpdate) {
      const updateResult = await checkAndPreparePortableUpdate({
        currentVersion: APP_VERSION,
        portableRoot,
      });
      if (updateResult.status === 'ready-to-restart') {
        if (process.env[ENV_PORTABLE_LAUNCHER] === '1') {
          process.exit(UPDATE_RESTART_EXIT_CODE);
        }
        spawnDetachedApplyAndRelaunch(
          updateResult.applyScriptPath,
          portableRoot,
          updateResult.payloadDir,
          { port: opts.port, noBrowser: opts.noBrowser },
        );
        process.exit(0);
      }
    }

    cleanupStaleUpdateDirs(portableRoot);
  }

  const distDir = resolvePortableDistDir(appDir);
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(
      `未找到前端界面文件（${path.join(distDir, 'index.html')}）。请确认已完整解压整个压缩包后再运行。`,
    );
  }

  const targetPort = await findFreePort(opts.port);
  if (targetPort !== opts.port) {
    console.log(
      `[WARN] 默认端口 ${opts.port} 已被其他程序占用，已自动切换至空闲端口 ${targetPort}。`,
    );
  }

  const app = createApp({ distDir, allowDevOrigin: false });
  const url = `http://${LOOPBACK_HOST}:${targetPort}`;
  console.log(`[INFO] 正在启动本地只读服务：${url} ...`);

  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err) => reject(err));
    server.listen(targetPort, LOOPBACK_HOST, () => resolve());
  });

  console.log('');
  console.log(`[ OK ] WebUI 已就绪：${url}`);
  console.log(`  - 严格只读模式：仅监听本机 ${LOOPBACK_HOST}，绝不提交选课或退课操作`);
  console.log('  - 如浏览器未自动弹出，请手动复制上方网址到 Chrome / Edge 浏览器访问');
  console.log('  - 使用期间请保持本窗口开启；关闭本窗口或按 Ctrl+C 即可安全退出');
  console.log('');

  if (!opts.noBrowser) {
    openBrowser(url);
  }

  let isShuttingDown = false;
  const shutdown = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log('');
    console.log('[INFO] 正在停止本地服务...');
    const forceTimer = setTimeout(() => process.exit(0), FORCE_SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isDirectEsmEntry = (() => {
  if (isBundledPortable) return true;
  try {
    const metaUrl = import.meta.url;
    return Boolean(
      typeof metaUrl === 'string' &&
        metaUrl.startsWith('file:') &&
        process.argv[1] &&
        path.resolve(process.argv[1]) === path.resolve(fileURLToPath(metaUrl)),
    );
  } catch {
    return false;
  }
})();

if (isDirectEsmEntry) {
  process.on('uncaughtException', (err) => {
    console.error(`[ERR ] 程序遇到未预期异常：${sanitizeErrorMessage(err)}`);
    process.exit(1);
  });
  process.on('unhandledRejection', (err) => {
    console.error(`[ERR ] 程序遇到未处理异步异常：${sanitizeErrorMessage(err)}`);
    process.exit(1);
  });

  runPortableServer().catch((err) => {
    console.error(`[ERR ] 启动失败：${sanitizeErrorMessage(err)}`);
    process.exit(1);
  });
}
