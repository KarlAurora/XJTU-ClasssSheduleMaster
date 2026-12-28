#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const TARGETS = {
  'win-x64': {
    platform: 'win32',
    arch: 'x64',
    nodeDistSuffix: 'win-x64',
    nodeDistExt: 'zip',
    nodeRelInsideDist: 'node.exe',
    runtimeRelDest: 'app/runtime/node.exe',
    archiveExt: 'zip',
    isWindows: true,
    isMac: false,
  },
  'mac-arm64': {
    platform: 'darwin',
    arch: 'arm64',
    nodeDistSuffix: 'darwin-arm64',
    nodeDistExt: 'tar.gz',
    nodeRelInsideDist: 'bin/node',
    runtimeRelDest: 'app/runtime/bin/node',
    archiveExt: 'tar.gz',
    isWindows: false,
    isMac: true,
  },
  'mac-x64': {
    platform: 'darwin',
    arch: 'x64',
    nodeDistSuffix: 'darwin-x64',
    nodeDistExt: 'tar.gz',
    nodeRelInsideDist: 'bin/node',
    runtimeRelDest: 'app/runtime/bin/node',
    archiveExt: 'tar.gz',
    isWindows: false,
    isMac: true,
  },
  'linux-x64': {
    platform: 'linux',
    arch: 'x64',
    nodeDistSuffix: 'linux-x64',
    nodeDistExt: 'tar.gz',
    nodeRelInsideDist: 'bin/node',
    runtimeRelDest: 'app/runtime/bin/node',
    archiveExt: 'tar.gz',
    isWindows: false,
    isMac: false,
  },
};

function detectHostTarget() {
  for (const [name, spec] of Object.entries(TARGETS)) {
    if (spec.platform === process.platform && spec.arch === process.arch) {
      return name;
    }
  }
  return 'win-x64';
}

const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function assertSemver(label, value) {
  if (!SEMVER_REGEX.test(value)) {
    throw new Error(`Invalid ${label} "${value}": expected SemVer like 24.12.0`);
  }
}

function parseArgs(argv) {
  const opts = {
    targets: [],
    nodeVersion: process.version.replace(/^v/, ''),
    nodeVersionExplicit: false,
    nodeBin: '',
    outDir: path.join(PROJECT_ROOT, 'release'),
    skipWebBuild: false,
    keepStage: false,
    versionTag: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target' && argv[i + 1]) {
      opts.targets.push(argv[++i]);
    } else if (arg === '--all') {
      opts.targets.push(...Object.keys(TARGETS));
    } else if (arg === '--node-version' && argv[i + 1]) {
      opts.nodeVersion = argv[++i].replace(/^v/, '');
      opts.nodeVersionExplicit = true;
    } else if (arg === '--node-bin' && argv[i + 1]) {
      opts.nodeBin = path.resolve(argv[++i]);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--version' && argv[i + 1]) {
      opts.versionTag = argv[++i].replace(/^v/, '');
    } else if (arg === '--skip-web-build') {
      opts.skipWebBuild = true;
    } else if (arg === '--keep-stage') {
      opts.keepStage = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/build-portable.mjs [options]');
      console.log('  --target <win-x64|mac-arm64|mac-x64|linux-x64>  Target platform (repeatable)');
      console.log('  --all                                           Build all targets');
      console.log('  --node-version <24.12.0>                        Node.js version to embed');
      console.log('  --node-bin <path>                               Use local node binary');
      console.log('  --out-dir <dir>                                 Output directory (default: release)');
      console.log('  --version <1.0.0>                               Override package version');
      console.log('  --skip-web-build                                Reuse existing dist/');
      console.log('  --keep-stage                                    Keep unpacked staging folder');
      process.exit(0);
    }
  }

  if (opts.targets.length === 0) {
    opts.targets.push(detectHostTarget());
  }
  opts.targets = [...new Set(opts.targets)];

  for (const t of opts.targets) {
    if (!TARGETS[t]) {
      throw new Error(`Unsupported target "${t}". Valid targets: ${Object.keys(TARGETS).join(', ')}`);
    }
  }
  assertSemver('--node-version', opts.nodeVersion);
  if (opts.versionTag) {
    assertSemver('--version', opts.versionTag);
  }
  return opts;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

function formatSizeMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function runCommand(cmd, args, cwd = PROJECT_ROOT) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: false,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

async function downloadFile(url, destPath, timeoutMs = 120_000) {
  const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} while downloading ${url}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
}

async function ensureOfficialNodeBinary(targetName, spec, nodeVersion, explicitNodeBin, nodeVersionExplicit) {
  if (explicitNodeBin) {
    if (!fs.existsSync(explicitNodeBin)) {
      throw new Error(`--node-bin not found: ${explicitNodeBin}`);
    }
    return explicitNodeBin;
  }

  const hostMatches = spec.platform === process.platform && spec.arch === process.arch;
  const hostVersion = process.version.replace(/^v/, '');
  if (hostMatches && (!nodeVersionExplicit || nodeVersion === hostVersion)) {
    console.log(`[portable] Using local official Node.js binary: ${process.execPath} (v${hostVersion})`);
    return process.execPath;
  }

  const cacheDir = path.join(PROJECT_ROOT, '.cache', 'node-runtime', `v${nodeVersion}`);
  const extractedBin = path.join(
    cacheDir,
    targetName,
    spec.isWindows ? 'node.exe' : 'node',
  );
  if (fs.existsSync(extractedBin)) {
    console.log(`[portable] Using cached Node.js v${nodeVersion} for ${targetName}`);
    return extractedBin;
  }

  const baseName = `node-v${nodeVersion}-${spec.nodeDistSuffix}`;
  const archiveName = `${baseName}.${spec.nodeDistExt}`;
  const archivePath = path.join(cacheDir, archiveName);
  const shasumsPath = path.join(cacheDir, 'SHASUMS256.txt');

  if (!fs.existsSync(shasumsPath)) {
    const shasumsUrl = `https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`;
    console.log(`[portable] Fetching ${shasumsUrl} ...`);
    await downloadFile(shasumsUrl, shasumsPath);
  }

  const shasumsText = fs.readFileSync(shasumsPath, 'utf8');
  const expectedLine = shasumsText
    .split(/\r?\n/)
    .find((line) => line.trim().endsWith(` ${archiveName}`));
  if (!expectedLine) {
    throw new Error(`Could not find SHA-256 entry for ${archiveName} in SHASUMS256.txt`);
  }
  const expectedHash = expectedLine.trim().split(/\s+/)[0].toLowerCase();

  if (!fs.existsSync(archivePath) || sha256File(archivePath) !== expectedHash) {
    const archiveUrl = `https://nodejs.org/dist/v${nodeVersion}/${archiveName}`;
    console.log(`[portable] Downloading ${archiveUrl} ...`);
    await downloadFile(archiveUrl, archivePath);
    const actualHash = sha256File(archivePath);
    if (actualHash !== expectedHash) {
      fs.rmSync(archivePath, { force: true });
      throw new Error(
        `SHA-256 mismatch for ${archiveName}: expected ${expectedHash}, got ${actualHash}`,
      );
    }
    console.log(`[portable] SHA-256 verified for ${archiveName}`);
  }

  const unpackDir = path.join(cacheDir, `unpack-${targetName}`);
  fs.rmSync(unpackDir, { recursive: true, force: true });
  fs.mkdirSync(unpackDir, { recursive: true });

  const memberPath = `${baseName}/${spec.nodeRelInsideDist}`;
  if (spec.nodeDistExt === 'tar.gz') {
    runCommand('tar', ['-xzf', archivePath, '-C', unpackDir, memberPath], cacheDir);
  } else if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${unpackDir.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    runCommand('unzip', ['-o', archivePath, memberPath, '-d', unpackDir], cacheDir);
  }

  const unpackedBin = path.join(unpackDir, memberPath);
  if (!fs.existsSync(unpackedBin)) {
    throw new Error(`Expected extracted Node binary not found at ${unpackedBin}`);
  }

  fs.mkdirSync(path.dirname(extractedBin), { recursive: true });
  fs.copyFileSync(unpackedBin, extractedBin);
  if (!spec.isWindows) {
    fs.chmodSync(extractedBin, 0o755);
  }
  fs.rmSync(unpackDir, { recursive: true, force: true });
  return extractedBin;
}

function buildWindowsBat() {
  // UTF-8 without BOM + CRLF line endings + goto labels (safe for Chinese/spaces/parentheses in paths)
  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'title 仙交排课大师 · XJTU-ClasssSheduleMaster',
    'cd /d "%~dp0"',
    '',
    'if not exist "%~dp0app\\runtime\\node.exe" goto :missing_runtime',
    'if not exist "%~dp0app\\server.cjs" goto :missing_app',
    'if not exist "%~dp0app\\dist\\index.html" goto :missing_app',
    '',
    'set "XJTU_PORTABLE_LAUNCHER=1"',
    '"%~dp0app\\runtime\\node.exe" "%~dp0app\\server.cjs" %*',
    'set "EXIT_CODE=%ERRORLEVEL%"',
    'if "%EXIT_CODE%"=="75" goto :apply_update',
    'if not "%EXIT_CODE%"=="0" goto :failed',
    'endlocal & exit /b 0',
    '',
    ':apply_update',
    '(',
    '  echo.',
    '  echo [INFO] 正在替换程序文件并重启到最新版本...',
    '  "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0.update-pending\\apply-update.ps1" -TargetDir "%~dp0." -PayloadDir "%~dp0.update-pending\\payload"',
    '  set "XJTU_SKIP_AUTO_UPDATE=1"',
    '  "%~dp0app\\runtime\\node.exe" "%~dp0app\\server.cjs" %*',
    '  exit /b',
    ')',
    '',
    ':missing_runtime',
    'echo.',
    'echo ================================================================',
    'echo   [提示] 检测到运行环境文件缺失，你可能尚未解压压缩包！',
    'echo ================================================================',
    'echo.',
    'echo   请不要直接在压缩包预览窗口中双击运行：',
    'echo     1. 右键下载的 .zip 压缩包 -^> 选择「全部解压缩」到桌面或任意文件夹',
    'echo     2. 打开解压后的文件夹，再次双击「双击启动-仙交排课大师.bat」',
    'echo.',
    'pause',
    'endlocal & exit /b 1',
    '',
    ':missing_app',
    'echo.',
    'echo [错误] 程序文件不完整，请重新完整解压压缩包后再试。',
    'echo.',
    'pause',
    'endlocal & exit /b 1',
    '',
    ':failed',
    'echo.',
    'echo [错误] 程序异常退出（错误码 %EXIT_CODE%），请查看上方提示信息。',
    'pause',
    'endlocal & exit /b %EXIT_CODE%',
    '',
  ];
  return lines.join('\r\n');
}

function buildUnixLauncher(isMac) {
  const pauseLine = isMac ? '  read -r -p "按回车键退出..." _ || true' : '';
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"',
    'NODE_BIN="$SCRIPT_DIR/app/runtime/bin/node"',
    'SERVER_ENTRY="$SCRIPT_DIR/app/server.cjs"',
    '',
    'if [[ ! -x "$NODE_BIN" ]] || [[ ! -f "$SERVER_ENTRY" ]]; then',
    '  echo ""',
    '  echo "[错误] 程序文件不完整，请确认已完整解压整个压缩包后再运行。"',
    pauseLine,
    '  exit 1',
    'fi',
    '',
    'export XJTU_PORTABLE_LAUNCHER=1',
    'set +e',
    '"$NODE_BIN" "$SERVER_ENTRY" "$@"',
    'EXIT_CODE=$?',
    'set -e',
    '',
    'if [[ "$EXIT_CODE" -eq 75 ]] && [[ -f "$SCRIPT_DIR/.update-pending/apply-update.sh" ]]; then',
    '  echo ""',
    '  echo "[INFO] 正在替换程序文件并重启到最新版本..."',
    '  if ! bash "$SCRIPT_DIR/.update-pending/apply-update.sh" "$SCRIPT_DIR" "$SCRIPT_DIR/.update-pending/payload"; then',
    '    echo "[WARN] 自动替换更新文件失败，将继续启动当前版本..."',
    '  fi',
    '  export XJTU_SKIP_AUTO_UPDATE=1',
    '  exec "$NODE_BIN" "$SERVER_ENTRY" "$@"',
    'fi',
    '',
    'if [[ "$EXIT_CODE" -ne 0 ]]; then',
    '  echo ""',
    '  echo "[错误] 程序异常退出（错误码 $EXIT_CODE），请查看上方提示信息。"',
    pauseLine,
    'fi',
    'exit "$EXIT_CODE"',
    '',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

function buildUserGuide(version, spec) {
  const eol = spec.isWindows ? '\r\n' : '\n';
  const lines = [
    `仙交排课大师 · XJTU-ClasssSheduleMaster v${version}（免环境一键便携版）`,
    '====================================================================',
    '',
    '本压缩包已内置完整运行环境与全部依赖，无需安装 Node.js / pnpm / Python 等任何软件，解压即可直接使用！',
    '',
    '【三步快速开始】',
  ];

  if (spec.isWindows) {
    lines.push(
      '  1. 右键本压缩包 -> 选择「全部解压缩」到桌面或任意文件夹（切勿在压缩包预览窗口里直接双击）',
      '  2. 进入解压后的文件夹，双击运行「双击启动-仙交排课大师.bat」',
      '  3. 浏览器将自动打开 http://127.0.0.1:18721，开始模拟选课与排课',
    );
  } else if (spec.isMac) {
    lines.push(
      '  1. 双击本压缩包解压到任意文件夹（如桌面或「应用程序」旁的目录）',
      '  2. 双击文件夹内的「双击启动-仙交排课大师.command」（或在终端运行 ./start.sh）',
      '  3. 浏览器将自动打开 http://127.0.0.1:18721，开始模拟选课与排课',
      '',
      '【macOS 首次打开提示】',
      '  - 如果 macOS 提示“无法验证开发者”或权限拦截：',
      '    方法 A：右键「双击启动-仙交排课大师.command」-> 点「打开」-> 再次确认「打开」',
      '    方法 B：在终端进入解压后的目录执行：',
      '            xattr -dr com.apple.quarantine . && ./start.sh',
    );
  } else {
    lines.push(
      '  1. 解压压缩包：tar -xzf XJTU-ClasssSheduleMaster-*.tar.gz',
      '  2. 进入目录并运行：./start.sh',
      '  3. 浏览器将自动打开 http://127.0.0.1:18721，开始模拟选课与排课',
    );
  }

  lines.push(
    '',
    '【安全、隐私与自动更新说明】',
    '  - 严格只读：仅监听本机 127.0.0.1，底层硬拦截所有正式选课/退课接口，绝不提交选课操作',
    '  - 密码不落盘：仅在 CAS 统一认证瞬间经官方 RSA 公钥加密传输，认证结束后立即清零',
    '  - 启动自动更新：每次启动会自动检测 GitHub Release 最新版本；发现新版本时自动拉取官方压缩包、强制核验 SHA-256 完整性、替换更新并自动重启（离线或网络超时将自动跳过，不影响正常使用）',
    '  - 数据本地保存：排课方案存在浏览器本地存储（IndexedDB / localStorage）中，更新重启后方案完全保留；建议定期点击右上角「导入/导出」备份快照',
    '',
    '【常见问题】',
    '  Q1：使用过程中可以关掉黑色命令行窗口吗？',
    '  A1：使用期间请保持该窗口开启（可以最小化）；用完直接关闭窗口或按 Ctrl+C 即可退出。',
    '',
    '  Q2：浏览器没有自动弹出怎么办？',
    '  A2：请手动复制命令行窗口里显示的网址（通常是 http://127.0.0.1:18721）粘贴到 Chrome / Edge 打开。',
    '',
    '  Q3：如何指定端口、不自动打开浏览器或跳过启动自动更新？',
    spec.isWindows
      ? '  A3：在命令行执行：双击启动-仙交排课大师.bat --port 18888 --no-browser --no-update'
      : '  A3：在终端执行：./start.sh --port 18888 --no-browser --no-update',
    '',
    '项目主页：https://github.com/KarlAurora/XJTU-ClasssSheduleMaster',
    '',
  );

  const content = lines.join(eol);
  // Prepend UTF-8 BOM on Windows so Notepad displays Chinese cleanly on all Windows locales
  return spec.isWindows ? `\uFEFF${content}` : content;
}

function createArchive(stageDir, archivePath, archiveExt) {
  fs.rmSync(archivePath, { force: true });
  const parentDir = path.dirname(stageDir);
  const folderName = path.basename(stageDir);

  if (archiveExt === 'zip') {
    if (process.platform === 'win32') {
      const escapedSrc = stageDir.replace(/'/g, "''");
      const escapedDst = archivePath.replace(/'/g, "''");
      const escapedBase = folderName.replace(/'/g, "''");
      const psScript = [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.IO.Compression',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        `$src = '${escapedSrc}'`,
        `$dst = '${escapedDst}'`,
        `$base = '${escapedBase}'`,
        '$fs = [System.IO.File]::Open($dst, [System.IO.FileMode]::Create)',
        'try {',
        '  $zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create, $false, [System.Text.Encoding]::UTF8)',
        '  try {',
        '    Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object FullName | ForEach-Object {',
        '      $rel = $_.FullName.Substring($src.Length).TrimStart("\\", "/").Replace("\\", "/")',
        '      $entryName = "$base/$rel"',
        '      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
        '    }',
        '  } finally { $zip.Dispose() }',
        '} finally { $fs.Dispose() }',
      ].join('\n');
      execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
    } else {
      runCommand('zip', ['-r', '-9', '-q', archivePath, folderName], parentDir);
    }
    return;
  }

  runCommand('tar', ['-czf', archivePath, '-C', parentDir, folderName], parentDir);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const version = opts.versionTag || pkg.version || '1.0.0';
  assertSemver('package version', version);

  const distDir = path.join(PROJECT_ROOT, 'dist');
  if (!opts.skipWebBuild || !fs.existsSync(path.join(distDir, 'index.html'))) {
    console.log('[portable] Building frontend WebUI (vite build)...');
    const viteBin = path.join(
      PROJECT_ROOT,
      'node_modules',
      'vite',
      'bin',
      'vite.js',
    );
    runCommand(process.execPath, [viteBin, 'build'], PROJECT_ROOT);
  } else {
    console.log('[portable] Reusing existing dist/ frontend build');
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const sharedBundlePath = path.join(opts.outDir, '.server-portable.cjs');

  console.log('[portable] Bundling self-contained server runtime (esbuild)...');
  await esbuild.build({
    entryPoints: [path.join(PROJECT_ROOT, 'server', 'portable.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: sharedBundlePath,
    minify: false,
    sourcemap: false,
    define: {
      'import.meta.url': '""',
      __APP_VERSION__: JSON.stringify(version),
      __PORTABLE_BUNDLE__: 'true',
    },
    logLevel: 'info',
  });

  const bundleSize = fs.statSync(sharedBundlePath).size;
  console.log(`[portable] Bundled server.cjs: ${(bundleSize / 1024).toFixed(1)} KB`);

  const builtArtifacts = [];

  try {
    for (const targetName of opts.targets) {
      const spec = TARGETS[targetName];
      if (!spec.isWindows && process.platform === 'win32') {
        console.warn(
          `[portable] WARN: Packaging Unix target "${targetName}" on Windows may not preserve +x bits in tar; prefer Linux/macOS CI for Unix release artifacts.`,
        );
      }

      const nodeBinPath = await ensureOfficialNodeBinary(
        targetName,
        spec,
        opts.nodeVersion,
        opts.nodeBin,
        opts.nodeVersionExplicit,
      );

      const folderName = `XJTU-ClasssSheduleMaster-v${version}-${targetName}`;
      const stageDir = path.join(opts.outDir, folderName);
      fs.rmSync(stageDir, { recursive: true, force: true });

      const appDir = path.join(stageDir, 'app');
      const runtimeDest = path.join(stageDir, spec.runtimeRelDest);
      fs.mkdirSync(path.dirname(runtimeDest), { recursive: true });
      fs.copyFileSync(nodeBinPath, runtimeDest);
      if (!spec.isWindows) {
        fs.chmodSync(runtimeDest, 0o755);
      }

      fs.copyFileSync(sharedBundlePath, path.join(appDir, 'server.cjs'));
      fs.cpSync(distDir, path.join(appDir, 'dist'), { recursive: true });

      const licenseSrc = path.join(PROJECT_ROOT, 'LICENSE');
      if (fs.existsSync(licenseSrc)) {
        fs.copyFileSync(licenseSrc, path.join(stageDir, 'LICENSE'));
      }

      fs.writeFileSync(
        path.join(stageDir, '使用说明.txt'),
        buildUserGuide(version, spec),
        'utf8',
      );

      if (spec.isWindows) {
        fs.writeFileSync(
          path.join(stageDir, '双击启动-仙交排课大师.bat'),
          buildWindowsBat(),
          'utf8',
        );
      } else if (spec.isMac) {
        const macCmdPath = path.join(stageDir, '双击启动-仙交排课大师.command');
        const shPath = path.join(stageDir, 'start.sh');
        fs.writeFileSync(macCmdPath, buildUnixLauncher(true), 'utf8');
        fs.writeFileSync(shPath, buildUnixLauncher(false), 'utf8');
        fs.chmodSync(macCmdPath, 0o755);
        fs.chmodSync(shPath, 0o755);
      } else {
        const shPath = path.join(stageDir, 'start.sh');
        fs.writeFileSync(shPath, buildUnixLauncher(false), 'utf8');
        fs.chmodSync(shPath, 0o755);
      }

      const archiveName = `${folderName}.${spec.archiveExt}`;
      const archivePath = path.join(opts.outDir, archiveName);
      console.log(`[portable] Packing ${archiveName} ...`);
      createArchive(stageDir, archivePath, spec.archiveExt);

      const size = fs.statSync(archivePath).size;
      const hash = sha256File(archivePath);
      builtArtifacts.push({ targetName, archiveName, archivePath, size, hash });
      console.log(`[portable] Ready: ${archiveName} (${formatSizeMB(size)}) SHA256=${hash}`);

      if (!opts.keepStage) {
        fs.rmSync(stageDir, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(sharedBundlePath, { force: true });
  }

  console.log('\n[portable] Summary:');
  for (const item of builtArtifacts) {
    console.log(`  - ${item.archiveName}  ${formatSizeMB(item.size)}  ${item.hash}`);
  }
}

main().catch((err) => {
  console.error('[portable] Build failed:', err);
  process.exit(1);
});
