import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePortableArgs } from '../server/portable.js';
import {
  assertAllowedUpdateUrl,
  checkAndPreparePortableUpdate,
  cleanupStaleUpdateDirs,
  compareSemver,
  isNewerVersion,
  parseGitHubAssetDigest,
  parseSemver,
  parseSha256SumsText,
  resolvePortableTarget,
  selectReleaseUpdatePlan,
  validateArchiveEntryPaths,
} from '../server/portableUpdater.js';

function createTempPortableRoot(prefix = 'xjtu-updater-test-'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(root, 'app', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(root, 'app', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'server.cjs'), '// v1.0.3', 'utf8');
  fs.writeFileSync(path.join(root, 'app', 'dist', 'index.html'), '<h1>v1.0.3</h1>', 'utf8');
  fs.writeFileSync(path.join(root, 'app', 'runtime', 'node.exe'), 'old-runtime', 'utf8');
  fs.writeFileSync(path.join(root, '使用说明.txt'), 'old guide', 'utf8');
  fs.writeFileSync(path.join(root, 'user-backup.json'), '{"keep":true}', 'utf8');
  return root;
}

describe('portableUpdater utilities', () => {
  it('parses and compares SemVer versions accurately', () => {
    expect(parseSemver('v1.1.0')).toEqual({ major: 1, minor: 1, patch: 0, prerelease: [] });
    expect(parseSemver('invalid')).toBeNull();

    expect(compareSemver('1.1.0', '1.0.3')).toBe(1);
    expect(compareSemver('v1.0.3', '1.1.0')).toBe(-1);
    expect(compareSemver('v1.1.0', '1.1.0')).toBe(0);
    expect(compareSemver('1.1.0', '1.1.0-beta.1')).toBe(1);
    expect(compareSemver('1.1.0-beta.2', '1.1.0-beta.10')).toBe(-1);

    expect(isNewerVersion('v1.1.0', '1.0.3')).toBe(true);
    expect(isNewerVersion('v1.0.3', '1.1.0')).toBe(false);
    expect(isNewerVersion('v1.1.0', '1.1.0')).toBe(false);
  });

  it('resolves supported portable targets and rejects unsupported ones', () => {
    expect(resolvePortableTarget('win32', 'x64')?.target).toBe('win-x64');
    expect(resolvePortableTarget('darwin', 'arm64')?.target).toBe('mac-arm64');
    expect(resolvePortableTarget('darwin', 'x64')?.target).toBe('mac-x64');
    expect(resolvePortableTarget('linux', 'x64')?.target).toBe('linux-x64');
    expect(resolvePortableTarget('linux', 'arm64')).toBeNull();
  });

  it('enforces strict HTTPS GitHub host allowlist for update URLs', () => {
    expect(
      assertAllowedUpdateUrl(
        'https://api.github.com/repos/KarlAurora/XJTU-ClasssSheduleMaster/releases/latest',
      ).hostname,
    ).toBe('api.github.com');
    expect(
      assertAllowedUpdateUrl(
        'https://release-assets.githubusercontent.com/github-production-release-asset/123',
      ).hostname,
    ).toBe('release-assets.githubusercontent.com');

    expect(() => assertAllowedUpdateUrl('http://github.com/a/b')).toThrow();
    expect(() => assertAllowedUpdateUrl('https://evil.example.com/release.zip')).toThrow();
    expect(() => assertAllowedUpdateUrl('https://user:pass@github.com/a/b')).toThrow();
    expect(() => assertAllowedUpdateUrl('https://github.com:8443/a/b')).toThrow();
  });

  it('parses SHA256SUMS.txt and GitHub asset digest values', () => {
    const hash = 'a'.repeat(64);
    const map = parseSha256SumsText(
      `${hash}  XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip\n${'b'.repeat(64)} *foo.tar.gz\n`,
    );
    expect(map.get('XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip')).toBe(hash);
    expect(map.get('foo.tar.gz')).toBe('b'.repeat(64));

    expect(parseGitHubAssetDigest(`sha256:${hash.toUpperCase()}`)).toBe(hash);
    expect(parseGitHubAssetDigest('md5:1234')).toBeNull();
  });

  it('validates archive entry paths against traversal and absolute paths', () => {
    expect(() =>
      validateArchiveEntryPaths([
        'XJTU-ClasssSheduleMaster-v1.1.0-win-x64/app/server.cjs',
        'XJTU-ClasssSheduleMaster-v1.1.0-win-x64/使用说明.txt',
      ]),
    ).not.toThrow();
    expect(() => validateArchiveEntryPaths(['../evil.txt'])).toThrow();
    expect(() => validateArchiveEntryPaths(['foo/../../evil.txt'])).toThrow();
    expect(() => validateArchiveEntryPaths(['/etc/passwd'])).toThrow();
    expect(() => validateArchiveEntryPaths(['C:\\Windows\\evil.dll'])).toThrow();
  });

  it('parses --no-update flag in portable CLI options', () => {
    expect(parsePortableArgs(['--port', '19000', '--no-browser', '--no-update'])).toEqual({
      port: 19000,
      noBrowser: true,
      noUpdate: true,
      help: false,
    });
  });

  it('selects matching release update plan only for newer stable releases', () => {
    const spec = resolvePortableTarget('win32', 'x64')!;
    const validRelease = {
      tag_name: 'v1.1.0',
      draft: false,
      prerelease: false,
      assets: [
        {
          name: 'XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip',
          browser_download_url:
            'https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/download/v1.1.0/XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip',
          digest: `sha256:${'1'.repeat(64)}`,
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url:
            'https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/download/v1.1.0/SHA256SUMS.txt',
        },
      ],
    };

    const plan = selectReleaseUpdatePlan(validRelease, '1.0.3', spec);
    expect(plan?.version).toBe('1.1.0');
    expect(plan?.assetDigest).toBe('1'.repeat(64));

    expect(selectReleaseUpdatePlan(validRelease, '1.1.0', spec)).toBeNull();
    expect(selectReleaseUpdatePlan({ ...validRelease, prerelease: true }, '1.0.3', spec)).toBeNull();
    expect(selectReleaseUpdatePlan({ ...validRelease, draft: true }, '1.0.3', spec)).toBeNull();
  });
});

describe('checkAndPreparePortableUpdate end-to-end flow', () => {
  const silentLogger = { log: () => undefined, warn: () => undefined };

  it('returns up-to-date when latest release is not newer', async () => {
    const root = createTempPortableRoot();
    try {
      const mockFetch = (async () =>
        new Response(JSON.stringify({ tag_name: 'v1.1.0', draft: false, prerelease: false, assets: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as unknown as typeof fetch;

      const res = await checkAndPreparePortableUpdate({
        currentVersion: '1.1.0',
        portableRoot: root,
        platform: 'win32',
        arch: 'x64',
        fetchImpl: mockFetch,
        logger: silentLogger,
      });
      expect(res.status).toBe('up-to-date');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('aborts safely and cleans up staging when SHA-256 verification fails', async () => {
    const root = createTempPortableRoot();
    try {
      const fakeArchiveBytes = Buffer.from('corrupted-archive-bytes');
      const wrongHash = 'f'.repeat(64);
      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v1.2.0',
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: 'XJTU-ClasssSheduleMaster-v1.2.0-win-x64.zip',
                  browser_download_url:
                    'https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/download/v1.2.0/XJTU-ClasssSheduleMaster-v1.2.0-win-x64.zip',
                  digest: `sha256:${wrongHash}`,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(fakeArchiveBytes, {
          status: 200,
          headers: { 'content-length': String(fakeArchiveBytes.length) },
        });
      }) as unknown as typeof fetch;

      const res = await checkAndPreparePortableUpdate({
        currentVersion: '1.1.0',
        portableRoot: root,
        platform: 'win32',
        arch: 'x64',
        fetchImpl: mockFetch,
        logger: silentLogger,
      });

      expect(res.status).toBe('skipped');
      expect(fs.existsSync(path.join(root, '.update-staging'))).toBe(false);
      expect(fs.existsSync(path.join(root, '.update-pending'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects redirects to non-GitHub hosts', async () => {
    const root = createTempPortableRoot();
    try {
      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v1.2.0',
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: 'XJTU-ClasssSheduleMaster-v1.2.0-win-x64.zip',
                  browser_download_url:
                    'https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/download/v1.2.0/XJTU-ClasssSheduleMaster-v1.2.0-win-x64.zip',
                  digest: `sha256:${'a'.repeat(64)}`,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://attacker.example/malware.zip' },
        });
      }) as unknown as typeof fetch;

      const res = await checkAndPreparePortableUpdate({
        currentVersion: '1.1.0',
        portableRoot: root,
        platform: 'win32',
        arch: 'x64',
        fetchImpl: mockFetch,
        logger: silentLogger,
      });

      expect(res.status).toBe('skipped');
      if (res.status === 'skipped') {
        expect(res.reason).toContain('非官方 GitHub');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('downloads via verified redirect, checks SHA-256, stages payload, and applies cleanly on Windows', async () => {
    const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xjtu-upd-'));
    const root = path.join(baseTmp, '排课大师测试 (1)');
    fs.mkdirSync(path.join(root, 'app', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(root, 'app', 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', 'server.cjs'), '// v1.0.3', 'utf8');
    fs.writeFileSync(path.join(root, 'app', 'dist', 'index.html'), '<h1>v1.0.3</h1>', 'utf8');
    fs.writeFileSync(path.join(root, 'app', 'runtime', 'node.exe'), 'old-runtime', 'utf8');
    fs.writeFileSync(path.join(root, '使用说明.txt'), 'old guide', 'utf8');
    fs.writeFileSync(path.join(root, 'my-plan-backup.json'), '{"user":true}', 'utf8');

    try {
      const archiveContent = Buffer.from('mock-portable-zip-payload-v1.1.0');
      const archiveHash = crypto.createHash('sha256').update(archiveContent).digest('hex');

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v1.1.0',
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: 'XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip',
                  browser_download_url:
                    'https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/download/v1.1.0/XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip',
                  digest: `sha256:${archiveHash}`,
                },
                {
                  name: 'SHA256SUMS.txt',
                  browser_download_url:
                    'https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/download/v1.1.0/SHA256SUMS.txt',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('SHA256SUMS.txt')) {
          return new Response(
            `${archiveHash}  XJTU-ClasssSheduleMaster-v1.1.0-win-x64.zip\n`,
            { status: 200 },
          );
        }
        if (url.startsWith('https://github.com/')) {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://release-assets.githubusercontent.com/assets/v1.1.0.zip',
            },
          });
        }
        return new Response(archiveContent, {
          status: 200,
          headers: { 'content-length': String(archiveContent.length) },
        });
      }) as unknown as typeof fetch;

      const res = await checkAndPreparePortableUpdate({
        currentVersion: '1.0.3',
        portableRoot: root,
        platform: 'win32',
        arch: 'x64',
        fetchImpl: mockFetch,
        extractArchiveImpl: (_archivePath, extractDir) => {
          const inner = path.join(extractDir, 'XJTU-ClasssSheduleMaster-v1.1.0-win-x64');
          fs.mkdirSync(path.join(inner, 'app', 'dist'), { recursive: true });
          fs.mkdirSync(path.join(inner, 'app', 'runtime'), { recursive: true });
          fs.writeFileSync(path.join(inner, 'app', 'server.cjs'), '// v1.1.0', 'utf8');
          fs.writeFileSync(path.join(inner, 'app', 'dist', 'index.html'), '<h1>v1.1.0</h1>', 'utf8');
          fs.writeFileSync(path.join(inner, 'app', 'runtime', 'node.exe'), 'new-runtime', 'utf8');
          fs.writeFileSync(path.join(inner, '使用说明.txt'), 'new guide v1.1.0', 'utf8');
        },
        logger: silentLogger,
      });

      expect(res.status).toBe('ready-to-restart');
      if (res.status !== 'ready-to-restart') return;
      expect(res.targetVersion).toBe('1.1.0');
      expect(fs.existsSync(res.applyScriptPath)).toBe(true);
      expect(fs.existsSync(path.join(root, '.update-staging'))).toBe(false);

      if (process.platform === 'win32') {
        const psBin = path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        );
        execFileSync(
          psBin,
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            res.applyScriptPath,
            '-TargetDir',
            root,
            '-PayloadDir',
            res.payloadDir,
          ],
          { stdio: 'pipe' },
        );

        expect(fs.readFileSync(path.join(root, 'app', 'server.cjs'), 'utf8')).toBe('// v1.1.0');
        expect(fs.readFileSync(path.join(root, 'app', 'dist', 'index.html'), 'utf8')).toBe(
          '<h1>v1.1.0</h1>',
        );
        expect(fs.readFileSync(path.join(root, 'app', 'runtime', 'node.exe'), 'utf8')).toBe(
          'new-runtime',
        );
        expect(fs.readFileSync(path.join(root, '使用说明.txt'), 'utf8')).toBe('new guide v1.1.0');
        // 保留用户在根目录中自行存放的备份文件
        expect(fs.readFileSync(path.join(root, 'my-plan-backup.json'), 'utf8')).toBe(
          '{"user":true}',
        );
        expect(fs.existsSync(path.join(root, '.update-pending'))).toBe(false);
        expect(fs.existsSync(path.join(root, 'app.bak'))).toBe(false);
      } else {
        cleanupStaleUpdateDirs(root);
        expect(fs.existsSync(path.join(root, '.update-pending'))).toBe(false);
      }
    } finally {
      fs.rmSync(baseTmp, { recursive: true, force: true });
    }
  });
});
