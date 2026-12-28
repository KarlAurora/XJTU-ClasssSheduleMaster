import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeErrorMessage } from './security.js';

const GITHUB_REPO_OWNER = 'KarlAurora';
const GITHUB_REPO_NAME = 'XJTU-ClasssSheduleMaster';
const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;

/** 约定退出码：通知便携版启动脚本执行待应用的更新并自动重启 */
export const UPDATE_RESTART_EXIT_CODE = 75;
export const ENV_PORTABLE_LAUNCHER = 'XJTU_PORTABLE_LAUNCHER';
export const ENV_SKIP_AUTO_UPDATE = 'XJTU_SKIP_AUTO_UPDATE';
export const ENV_NO_AUTO_UPDATE = 'XJTU_NO_AUTO_UPDATE';

const UPDATE_CHECK_TIMEOUT_MS = 4_000;
const UPDATE_DOWNLOAD_TIMEOUT_MS = 120_000;
const SHASUMS_DOWNLOAD_TIMEOUT_MS = 10_000;
const MAX_UPDATE_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_SHASUMS_BYTES = 64 * 1024;
const MAX_REDIRECTS = 5;
const PROGRESS_LOG_STEP_PERCENT = 20;

const UPDATE_STAGING_DIRNAME = '.update-staging';
const UPDATE_PENDING_DIRNAME = '.update-pending';
const APP_BACKUP_DIRNAME = 'app.bak';
const UPDATE_PAYLOAD_DIRNAME = 'payload';
const SHA256SUMS_FILENAME = 'SHA256SUMS.txt';

const ALLOWED_UPDATE_HOSTS = new Set<string>([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);

const SEMVER_REGEX = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const GITHUB_DIGEST_REGEX = /^sha256:([0-9a-f]{64})$/i;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface PortableTargetSpec {
  target: 'win-x64' | 'mac-arm64' | 'mac-x64' | 'linux-x64';
  archiveExt: 'zip' | 'tar.gz';
  runtimeRelPath: string;
  isWindows: boolean;
}

export interface GitHubReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
  size?: unknown;
}

export interface GitHubReleasePayload {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

export interface ReleaseUpdatePlan {
  version: string;
  tagName: string;
  assetName: string;
  assetUrl: string;
  assetDigest: string | null;
  shaSumsUrl: string | null;
}

export type PortableUpdateResult =
  | { status: 'up-to-date'; currentVersion: string; latestVersion?: string }
  | {
      status: 'ready-to-restart';
      currentVersion: string;
      targetVersion: string;
      applyScriptPath: string;
      payloadDir: string;
    }
  | { status: 'skipped'; reason: string };

export interface CheckAndPrepareUpdateOptions {
  currentVersion: string;
  portableRoot: string;
  platform?: NodeJS.Platform;
  arch?: string;
  releaseApiUrl?: string;
  checkTimeoutMs?: number;
  downloadTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  extractArchiveImpl?: (
    archivePath: string,
    extractDir: string,
    spec: PortableTargetSpec,
  ) => Promise<void> | void;
  logger?: Pick<Console, 'log' | 'warn'>;
}

/**
 * 解析严格 SemVer 版本号（兼容可选前导 `v` 与预发布标签）。
 */
export function parseSemver(raw: string): ParsedSemver | null {
  const match = raw.trim().match(SEMVER_REGEX);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * 按 SemVer 2.0.0 规则比较两个版本，返回 1 (a > b)、-1 (a < b) 或 0 (相等)。
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const isNumA = /^\d+$/.test(idA);
    const isNumB = /^\d+$/.test(idB);
    if (isNumA && isNumB) {
      const diff = Number(idA) - Number(idB);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (isNumA !== isNumB) {
      return isNumA ? -1 : 1;
    } else {
      return idA > idB ? 1 : -1;
    }
  }
  return 0;
}

/**
 * 判断候选版本是否严格高于当前版本。
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  return parseSemver(candidate) !== null && parseSemver(current) !== null
    ? compareSemver(candidate, current) > 0
    : false;
}

/**
 * 根据操作系统与 CPU 架构映射对应的便携包目标规格。
 */
export function resolvePortableTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): PortableTargetSpec | null {
  if (platform === 'win32' && arch === 'x64') {
    return {
      target: 'win-x64',
      archiveExt: 'zip',
      runtimeRelPath: path.join('app', 'runtime', 'node.exe'),
      isWindows: true,
    };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      target: 'mac-arm64',
      archiveExt: 'tar.gz',
      runtimeRelPath: path.join('app', 'runtime', 'bin', 'node'),
      isWindows: false,
    };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return {
      target: 'mac-x64',
      archiveExt: 'tar.gz',
      runtimeRelPath: path.join('app', 'runtime', 'bin', 'node'),
      isWindows: false,
    };
  }
  if (platform === 'linux' && arch === 'x64') {
    return {
      target: 'linux-x64',
      archiveExt: 'tar.gz',
      runtimeRelPath: path.join('app', 'runtime', 'bin', 'node'),
      isWindows: false,
    };
  }
  return null;
}

/**
 * 校验更新请求目标 URL 仅指向官方 GitHub Release HTTPS 域名，防止 SSRF 或跳转劫持。
 */
export function assertAllowedUpdateUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的更新地址');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    throw new Error(`不允许的更新 URL 协议或认证信息：${parsed.protocol}`);
  }
  if (!ALLOWED_UPDATE_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`拒绝访问非官方 GitHub 更新域名：${parsed.hostname}`);
  }
  return parsed;
}

/**
 * 解析标准 `SHA256SUMS.txt` 文件内容，返回 `文件名 -> 小写64位SHA-256` 映射。
 */
export function parseSha256SumsText(content: string): Map<string, string> {
  const checksums = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (!match) continue;
    checksums.set(path.basename(match[2].trim()), match[1].toLowerCase());
  }
  return checksums;
}

/**
 * 解析 GitHub Release Asset 自带的 `digest` 字段（形如 `sha256:<64hex>`）。
 */
export function parseGitHubAssetDigest(digest: unknown): string | null {
  if (typeof digest !== 'string') return null;
  const match = digest.trim().match(GITHUB_DIGEST_REGEX);
  return match ? match[1].toLowerCase() : null;
}

/**
 * 从 GitHub Latest Release 元数据中筛选适合当前平台的更新计划；无需更新或缺少资产时返回 null。
 */
export function selectReleaseUpdatePlan(
  release: GitHubReleasePayload,
  currentVersion: string,
  targetSpec: PortableTargetSpec,
): ReleaseUpdatePlan | null {
  if (release.draft === true || release.prerelease === true) return null;
  if (typeof release.tag_name !== 'string') return null;

  const tagName = release.tag_name.trim();
  const version = tagName.replace(/^v/i, '');
  if (!isNewerVersion(version, currentVersion)) return null;

  const assets = Array.isArray(release.assets) ? (release.assets as GitHubReleaseAsset[]) : [];
  const expectedAssetName = `${GITHUB_REPO_NAME}-v${version}-${targetSpec.target}.${targetSpec.archiveExt}`;

  const matchedAsset = assets.find(
    (asset) => typeof asset.name === 'string' && asset.name === expectedAssetName,
  );
  if (!matchedAsset || typeof matchedAsset.browser_download_url !== 'string') {
    return null;
  }

  assertAllowedUpdateUrl(matchedAsset.browser_download_url);

  const shaSumsAsset = assets.find(
    (asset) => typeof asset.name === 'string' && asset.name === SHA256SUMS_FILENAME,
  );
  let shaSumsUrl: string | null = null;
  if (shaSumsAsset && typeof shaSumsAsset.browser_download_url === 'string') {
    assertAllowedUpdateUrl(shaSumsAsset.browser_download_url);
    shaSumsUrl = shaSumsAsset.browser_download_url;
  }

  return {
    version,
    tagName,
    assetName: expectedAssetName,
    assetUrl: matchedAsset.browser_download_url,
    assetDigest: parseGitHubAssetDigest(matchedAsset.digest),
    shaSumsUrl,
  };
}

/**
 * 校验压缩包内路径列表，拦截绝对路径、盘符、NUL 字节与 `..` 目录穿越（Zip Slip）。
 */
export function validateArchiveEntryPaths(entries: readonly string[]): void {
  for (const rawEntry of entries) {
    const normalized = rawEntry.replace(/\\/g, '/');
    if (
      normalized.includes('\0') ||
      normalized.startsWith('/') ||
      /^[A-Za-z]:/.test(normalized)
    ) {
      throw new Error(`压缩包包含非法绝对路径条目：${rawEntry}`);
    }
    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '..')) {
      throw new Error(`压缩包包含目录穿越条目：${rawEntry}`);
    }
  }
}

async function fetchWithSafeRedirects(
  rawUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<Response> {
  let currentUrl = assertAllowedUpdateUrl(rawUrl).toString();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const resp = await fetchImpl(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) {
        throw new Error(`更新请求重定向缺少 Location 头 (HTTP ${resp.status})`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertAllowedUpdateUrl(nextUrl).toString();
      continue;
    }

    if (!resp.ok) {
      throw new Error(`更新服务器返回 HTTP ${resp.status}`);
    }
    return resp;
  }

  throw new Error('更新下载重定向次数超出安全限制');
}

/**
 * 递归删除文件或目录（不依赖 Node 24 Windows 下对中文路径存在缺陷的 fs.rmSync）。
 */
function removePathRecursiveSync(targetPath: string, shouldIgnoreErrors = true): void {
  try {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(targetPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw err;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(targetPath)) {
        removePathRecursiveSync(path.join(targetPath, entry), shouldIgnoreErrors);
      }
      fs.rmdirSync(targetPath);
    } else {
      fs.unlinkSync(targetPath);
    }
  } catch (err) {
    if (!shouldIgnoreErrors) throw err;
  }
}

async function downloadAndHashFile(
  url: string,
  destPath: string,
  userAgent: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  logger: Pick<Console, 'log' | 'warn'>,
): Promise<string> {
  const resp = await fetchWithSafeRedirects(
    url,
    { 'User-Agent': userAgent, Accept: 'application/octet-stream' },
    timeoutMs,
    fetchImpl,
  );

  const declaredLength = Number(resp.headers.get('content-length') || 0);
  if (declaredLength > MAX_UPDATE_ARCHIVE_BYTES) {
    throw new Error('更新包体积超出安全上限');
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const hash = crypto.createHash('sha256');
  const writeStream = fs.createWriteStream(destPath);
  let downloadedBytes = 0;
  let lastLoggedBucket = 0;

  try {
    if (resp.body) {
      const reader = resp.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          const buf = Buffer.from(value);
          downloadedBytes += buf.length;
          if (downloadedBytes > MAX_UPDATE_ARCHIVE_BYTES) {
            throw new Error('更新包实际下载大小超出安全上限');
          }
          hash.update(buf);
          if (!writeStream.write(buf)) {
            await new Promise<void>((resolve, reject) => {
              writeStream.once('drain', resolve);
              writeStream.once('error', reject);
            });
          }
          if (declaredLength > 0) {
            const percent = Math.floor((downloadedBytes / declaredLength) * 100);
            const bucket = Math.floor(percent / PROGRESS_LOG_STEP_PERCENT);
            if (bucket > lastLoggedBucket && percent < 100) {
              lastLoggedBucket = bucket;
              const curMB = (downloadedBytes / (1024 * 1024)).toFixed(1);
              const totalMB = (declaredLength / (1024 * 1024)).toFixed(1);
              logger.log(`[INFO] 更新包下载进度：${percent}% (${curMB} / ${totalMB} MB)`);
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > MAX_UPDATE_ARCHIVE_BYTES) {
        throw new Error('更新包实际下载大小超出安全上限');
      }
      hash.update(buf);
      writeStream.write(buf);
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.once('close', resolve);
      writeStream.once('error', reject);
      writeStream.end();
    });
  } catch (err) {
    await new Promise<void>((resolve) => {
      writeStream.once('close', resolve);
      writeStream.destroy();
    });
    removePathRecursiveSync(destPath);
    throw err;
  }

  return hash.digest('hex');
}

async function resolveExpectedSha256(
  plan: ReleaseUpdatePlan,
  userAgent: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  let shaFromFile: string | null = null;
  if (plan.shaSumsUrl) {
    const resp = await fetchWithSafeRedirects(
      plan.shaSumsUrl,
      { 'User-Agent': userAgent, Accept: 'text/plain' },
      SHASUMS_DOWNLOAD_TIMEOUT_MS,
      fetchImpl,
    );
    const text = await resp.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_SHASUMS_BYTES) {
      throw new Error('SHA256SUMS.txt 体积异常');
    }
    shaFromFile = parseSha256SumsText(text).get(plan.assetName) ?? null;
  }

  if (plan.assetDigest && shaFromFile && plan.assetDigest !== shaFromFile) {
    throw new Error('GitHub 资产摘要与 SHA256SUMS.txt 不一致，已中止更新');
  }

  const expected = shaFromFile ?? plan.assetDigest;
  if (!expected || !SHA256_HEX_REGEX.test(expected)) {
    throw new Error(`未找到 ${plan.assetName} 的有效 SHA-256 校验值，已拒绝不安全更新`);
  }
  return expected.toLowerCase();
}

function resolveWindowsPowerShellBin(): string {
  const candidate = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

function extractArchiveSafely(
  archivePath: string,
  extractDir: string,
  spec: PortableTargetSpec,
): void {
  removePathRecursiveSync(extractDir);
  fs.mkdirSync(extractDir, { recursive: true });

  if (spec.archiveExt === 'zip') {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '$zipPath = $env:XJTU_UPDATE_ZIP',
      '$destRoot = [System.IO.Path]::GetFullPath($env:XJTU_UPDATE_EXTRACT)',
      '$sep = [System.IO.Path]::DirectorySeparatorChar',
      '$destPrefix = if ($destRoot.EndsWith($sep)) { $destRoot } else { $destRoot + $sep }',
      '$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Read, [System.Text.Encoding]::UTF8)',
      'try {',
      '  foreach ($entry in $zip.Entries) {',
      '    $rawName = $entry.FullName',
      '    if ([string]::IsNullOrEmpty($rawName)) { continue }',
      '    $normalized = $rawName.Replace("\\", "/")',
      '    if ($normalized.StartsWith("/") -or $normalized -match "^[A-Za-z]:" -or ($normalized.Split("/") -contains "..")) {',
      '      throw "Unsafe zip entry path: $rawName"',
      '    }',
      '    $targetPath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($destRoot, $rawName))',
      '    if (-not $targetPath.StartsWith($destPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {',
      '      throw "Zip entry escapes destination: $rawName"',
      '    }',
      '    if ($normalized.EndsWith("/")) {',
      '      [System.IO.Directory]::CreateDirectory($targetPath) | Out-Null',
      '      continue',
      '    }',
      '    $parent = [System.IO.Path]::GetDirectoryName($targetPath)',
      '    if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }',
      '    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $targetPath, $true)',
      '  }',
      '} finally {',
      '  $zip.Dispose()',
      '}',
    ].join('\n');

    execFileSync(resolveWindowsPowerShellBin(), ['-NoProfile', '-Command', psScript], {
      env: {
        ...process.env,
        XJTU_UPDATE_ZIP: archivePath,
        XJTU_UPDATE_EXTRACT: extractDir,
      },
      stdio: 'pipe',
    });
    return;
  }

  // Unix .tar.gz：先静态扫描清单，拒绝符号链接/硬链接与目录穿越后再解压
  const listing = execFileSync('tar', ['-tvzf', archivePath], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  for (const line of listing.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const typeChar = trimmed[0];
    if (typeChar === 'l' || typeChar === 'h') {
      throw new Error('压缩包包含不允许的链接条目，已中止更新');
    }
  }
  const names = execFileSync('tar', ['-tzf', archivePath], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  validateArchiveEntryPaths(names);

  execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'pipe' });
}

function locateExtractedPayloadRoot(extractDir: string, spec: PortableTargetSpec): string {
  const hasRequiredFiles = (dir: string): boolean =>
    fs.existsSync(path.join(dir, 'app', 'server.cjs')) &&
    fs.existsSync(path.join(dir, 'app', 'dist', 'index.html')) &&
    fs.existsSync(path.join(dir, spec.runtimeRelPath));

  if (hasRequiredFiles(extractDir)) return extractDir;

  const subDirs = fs
    .readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(extractDir, entry.name));

  for (const dir of subDirs) {
    if (hasRequiredFiles(dir)) return dir;
  }

  throw new Error('更新包内容不完整，缺少核心运行文件');
}

/**
 * 生成 Windows 端原子替换（带失败回滚）更新应用脚本。
 */
function buildWindowsApplyUpdateScript(): string {
  const lines = [
    'param(',
    '  [Parameter(Mandatory = $true)][string]$TargetDir,',
    '  [Parameter(Mandatory = $true)][string]$PayloadDir,',
    '  [int]$WaitPid = 0,',
    '  [switch]$Relaunch,',
    '  [int]$RelaunchPort = 18721,',
    '  [switch]$NoBrowser',
    ')',
    '',
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '',
    '$target = [System.IO.Path]::GetFullPath($TargetDir)',
    '$payload = [System.IO.Path]::GetFullPath($PayloadDir)',
    '$appDir = Join-Path $target "app"',
    '$backupDir = Join-Path $target "app.bak"',
    '$payloadApp = Join-Path $payload "app"',
    '',
    'if ($WaitPid -gt 0) {',
    '  for ($w = 0; $w -lt 50; $w++) {',
    '    if (-not (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 150',
    '  }',
    '}',
    '',
    'if (-not (Test-Path (Join-Path $payloadApp "server.cjs"))) {',
    '  Write-Host "[WARN] 更新包缺失核心文件，取消替换。"',
    '  exit 1',
    '}',
    '',
    'if (Test-Path $backupDir) {',
    '  Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue',
    '}',
    '',
    '$backedUp = $false',
    'if (Test-Path $appDir) {',
    '  for ($i = 0; $i -lt 30; $i++) {',
    '    try {',
    '      Move-Item -LiteralPath $appDir -Destination $backupDir -Force',
    '      $backedUp = $true',
    '      break',
    '    } catch {',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if (-not $backedUp) {',
    '    Write-Host "[WARN] 原程序目录被占用，暂时无法自动替换。"',
    '    exit 1',
    '  }',
    '}',
    '',
    'try {',
    '  Move-Item -LiteralPath $payloadApp -Destination $appDir -Force',
    '  Get-ChildItem -LiteralPath $payload -File | ForEach-Object {',
    '    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $target $_.Name) -Force',
    '  }',
    '} catch {',
    '  Write-Host ("[WARN] 替换更新文件失败：" + $_.Exception.Message)',
    '  if ($backedUp -and (Test-Path $backupDir)) {',
    '    Remove-Item -LiteralPath $appDir -Recurse -Force -ErrorAction SilentlyContinue',
    '    Move-Item -LiteralPath $backupDir -Destination $appDir -Force -ErrorAction SilentlyContinue',
    '  }',
    '  exit 1',
    '}',
    '',
    'if ($backedUp) {',
    '  Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue',
    '}',
    'Remove-Item -LiteralPath (Join-Path $target ".update-staging") -Recurse -Force -ErrorAction SilentlyContinue',
    'Remove-Item -LiteralPath (Join-Path $target ".update-pending") -Recurse -Force -ErrorAction SilentlyContinue',
    'Write-Host "[ OK ] 更新文件替换完成，正在重启到新版本..."',
    '',
    'if ($Relaunch) {',
    '  $env:XJTU_SKIP_AUTO_UPDATE = "1"',
    '  $nodeExe = Join-Path $appDir "runtime\\node.exe"',
    '  $serverCjs = Join-Path $appDir "server.cjs"',
    '  $args = @($serverCjs, "--port", "$RelaunchPort")',
    '  if ($NoBrowser) { $args += "--no-browser" }',
    '  Start-Process -FilePath $nodeExe -ArgumentList $args -WorkingDirectory $target',
    '}',
    'exit 0',
    '',
  ];
  // Windows PowerShell 5.1 需要 UTF-8 BOM 才能在中文 GBK 区域设置下正确解析中文字符串
  return `\uFEFF${lines.join('\r\n')}`;
}

/**
 * 生成 macOS / Linux 端原子替换（带失败回滚）更新应用脚本。
 */
function buildUnixApplyUpdateScript(): string {
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'TARGET_DIR="$1"',
    'PAYLOAD_DIR="$2"',
    'WAIT_PID="${3:-0}"',
    'RELAUNCH="${4:-0}"',
    'RELAUNCH_PORT="${5:-18721}"',
    'NO_BROWSER="${6:-0}"',
    '',
    'if [[ "$WAIT_PID" -gt 0 ]]; then',
    '  for _ in $(seq 1 50); do',
    '    if ! kill -0 "$WAIT_PID" 2>/dev/null; then break; fi',
    '    sleep 0.15',
    '  done',
    'fi',
    '',
    'if [[ ! -f "$PAYLOAD_DIR/app/server.cjs" ]]; then',
    '  echo "[WARN] 更新包缺失核心文件，取消替换。"',
    '  exit 1',
    'fi',
    '',
    'rm -rf "$TARGET_DIR/app.bak"',
    'BACKED_UP=0',
    'if [[ -d "$TARGET_DIR/app" ]]; then',
    '  mv "$TARGET_DIR/app" "$TARGET_DIR/app.bak"',
    '  BACKED_UP=1',
    'fi',
    '',
    'restore_backup() {',
    '  if [[ "$BACKED_UP" -eq 1 ]] && [[ -d "$TARGET_DIR/app.bak" ]]; then',
    '    rm -rf "$TARGET_DIR/app"',
    '    mv "$TARGET_DIR/app.bak" "$TARGET_DIR/app" || true',
    '  fi',
    '}',
    '',
    'if ! mv "$PAYLOAD_DIR/app" "$TARGET_DIR/app"; then',
    '  restore_backup',
    '  echo "[WARN] 替换 app 目录失败，已回滚原版本。"',
    '  exit 1',
    'fi',
    '',
    'for item in "$PAYLOAD_DIR"/*; do',
    '  [[ -f "$item" ]] || continue',
    '  base="$(basename "$item")"',
    '  tmp="$TARGET_DIR/.${base}.update-tmp"',
    '  cp -f "$item" "$tmp"',
    '  mv -f "$tmp" "$TARGET_DIR/$base"',
    'done',
    '',
    'chmod +x "$TARGET_DIR/app/runtime/bin/node" 2>/dev/null || true',
    'chmod +x "$TARGET_DIR/start.sh" 2>/dev/null || true',
    'chmod +x "$TARGET_DIR/双击启动-仙交排课大师.command" 2>/dev/null || true',
    'if command -v xattr >/dev/null 2>&1; then',
    '  xattr -dr com.apple.quarantine "$TARGET_DIR/app" 2>/dev/null || true',
    'fi',
    '',
    'rm -rf "$TARGET_DIR/app.bak" "$TARGET_DIR/.update-staging" "$TARGET_DIR/.update-pending"',
    'echo "[ OK ] 更新文件替换完成，正在重启到新版本..."',
    '',
    'if [[ "$RELAUNCH" == "1" ]]; then',
    '  export XJTU_SKIP_AUTO_UPDATE=1',
    '  EXTRA_ARGS=(--port "$RELAUNCH_PORT")',
    '  if [[ "$NO_BROWSER" == "1" ]]; then EXTRA_ARGS+=(--no-browser); fi',
    '  nohup "$TARGET_DIR/app/runtime/bin/node" "$TARGET_DIR/app/server.cjs" "${EXTRA_ARGS[@]}" >/dev/null 2>&1 &',
    'fi',
    'exit 0',
    '',
  ];
  return lines.join('\n');
}

/**
 * 清理历史更新遗留的临时目录（仅在确认当前 app/server.cjs 完好时清理 app.bak）。
 */
export function cleanupStaleUpdateDirs(portableRoot: string): void {
  const dirs = [
    path.join(portableRoot, UPDATE_STAGING_DIRNAME),
    path.join(portableRoot, UPDATE_PENDING_DIRNAME),
  ];
  if (fs.existsSync(path.join(portableRoot, 'app', 'server.cjs'))) {
    dirs.push(path.join(portableRoot, APP_BACKUP_DIRNAME));
  }
  for (const dir of dirs) {
    removePathRecursiveSync(dir);
  }
}

/**
 * 检查 GitHub 最新 Release；如存在更高版本则下载、校验 SHA-256、安全解压并生成替换脚本。
 * 任何网络或校验异常均安全降级并返回 skipped，绝不阻塞主程序启动。
 */
export async function checkAndPreparePortableUpdate(
  options: CheckAndPrepareUpdateOptions,
): Promise<PortableUpdateResult> {
  const logger = options.logger ?? console;
  const fetchImpl = options.fetchImpl ?? fetch;
  const spec = resolvePortableTarget(options.platform, options.arch);
  if (!spec) {
    return { status: 'skipped', reason: 'unsupported-platform' };
  }

  const portableRoot = path.resolve(options.portableRoot);
  if (!fs.existsSync(path.join(portableRoot, 'app', 'server.cjs'))) {
    return { status: 'skipped', reason: 'not-portable-layout' };
  }

  const stagingDir = path.join(portableRoot, UPDATE_STAGING_DIRNAME);
  const pendingDir = path.join(portableRoot, UPDATE_PENDING_DIRNAME);
  const userAgent = `${GITHUB_REPO_NAME}/${options.currentVersion}`;
  const releaseApiUrl = options.releaseApiUrl ?? GITHUB_LATEST_RELEASE_URL;

  try {
    logger.log(`[INFO] 正在检查 Release 更新（当前 v${options.currentVersion}）...`);
    const metaResp = await fetchWithSafeRedirects(
      releaseApiUrl,
      {
        'User-Agent': userAgent,
        Accept: 'application/vnd.github+json',
      },
      options.checkTimeoutMs ?? UPDATE_CHECK_TIMEOUT_MS,
      fetchImpl,
    );
    const release = (await metaResp.json()) as GitHubReleasePayload;
    const plan = selectReleaseUpdatePlan(release, options.currentVersion, spec);
    if (!plan) {
      const latestTag =
        typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/i, '') : undefined;
      logger.log(`[INFO] 当前已是最新版本 (v${options.currentVersion})。`);
      return {
        status: 'up-to-date',
        currentVersion: options.currentVersion,
        latestVersion: latestTag,
      };
    }

    logger.log(
      `[INFO] 发现新版本 v${plan.version}（当前 v${options.currentVersion}），正在自动拉取更新包 ${plan.assetName}...`,
    );
    const expectedSha256 = await resolveExpectedSha256(plan, userAgent, fetchImpl);

    removePathRecursiveSync(stagingDir);
    fs.mkdirSync(stagingDir, { recursive: true });
    const archivePath = path.join(stagingDir, plan.assetName);
    const actualSha256 = await downloadAndHashFile(
      plan.assetUrl,
      archivePath,
      userAgent,
      options.downloadTimeoutMs ?? UPDATE_DOWNLOAD_TIMEOUT_MS,
      fetchImpl,
      logger,
    );

    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `更新包 SHA-256 校验失败（期望 ${expectedSha256.slice(0, 12)}...，实际 ${actualSha256.slice(0, 12)}...）`,
      );
    }
    logger.log(`[ OK ] 更新包 SHA-256 完整性校验通过，正在解压准备替换...`);

    const extractDir = path.join(stagingDir, 'extracted');
    if (options.extractArchiveImpl) {
      await options.extractArchiveImpl(archivePath, extractDir, spec);
    } else {
      extractArchiveSafely(archivePath, extractDir, spec);
    }

    const extractedRoot = locateExtractedPayloadRoot(extractDir, spec);

    removePathRecursiveSync(pendingDir);
    fs.mkdirSync(pendingDir, { recursive: true });
    const payloadDir = path.join(pendingDir, UPDATE_PAYLOAD_DIRNAME);
    fs.renameSync(extractedRoot, payloadDir);

    const applyScriptPath = path.join(
      pendingDir,
      spec.isWindows ? 'apply-update.ps1' : 'apply-update.sh',
    );
    const scriptContent = spec.isWindows
      ? buildWindowsApplyUpdateScript()
      : buildUnixApplyUpdateScript();
    fs.writeFileSync(applyScriptPath, scriptContent, 'utf8');
    if (!spec.isWindows) {
      fs.chmodSync(applyScriptPath, 0o755);
    }

    removePathRecursiveSync(stagingDir);

    logger.log(`[ OK ] 新版本 v${plan.version} 已准备就绪，即将自动替换并重启！`);
    return {
      status: 'ready-to-restart',
      currentVersion: options.currentVersion,
      targetVersion: plan.version,
      applyScriptPath,
      payloadDir,
    };
  } catch (err) {
    removePathRecursiveSync(stagingDir);
    removePathRecursiveSync(pendingDir);
    logger.warn(`[WARN] 自动检查/更新已跳过，将继续启动当前版本：${sanitizeErrorMessage(err)}`);
    return { status: 'skipped', reason: sanitizeErrorMessage(err) };
  }
}

/**
 * 在直接运行 node（未通过 .bat / start.sh 包装）时，分离启动更新替换脚本并在当前进程退出后自动重启。
 */
export function spawnDetachedApplyAndRelaunch(
  applyScriptPath: string,
  portableRoot: string,
  payloadDir: string,
  relaunchOpts: { port: number; noBrowser: boolean },
): void {
  if (process.platform === 'win32') {
    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      applyScriptPath,
      '-TargetDir',
      portableRoot,
      '-PayloadDir',
      payloadDir,
      '-WaitPid',
      String(process.pid),
      '-Relaunch',
      '-RelaunchPort',
      String(relaunchOpts.port),
    ];
    if (relaunchOpts.noBrowser) args.push('-NoBrowser');
    const child = spawn(resolveWindowsPowerShellBin(), args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return;
  }

  const child = spawn(
    'bash',
    [
      applyScriptPath,
      portableRoot,
      payloadDir,
      String(process.pid),
      '1',
      String(relaunchOpts.port),
      relaunchOpts.noBrowser ? '1' : '0',
    ],
    {
      detached: true,
      stdio: 'ignore',
    },
  );
  child.unref();
}
