import crypto from 'node:crypto';
import os from 'node:os';

let cachedVisitorId: string | null = null;

/**
 * 与 XJTU-Course-Genius/backend/internal/auth/fingerprint.go 保持一致的设备指纹算法：
 * SHA-256(hostname, mac, numCPU, platform) 取前 32 位十六进制字符。
 */
export function getDeviceFingerprint(): string {
  if (cachedVisitorId) return cachedVisitorId;

  const info: Record<string, string> = {
    hostname: os.hostname() || 'unknown',
    mac: getFirstMac(),
    numCPU: String(os.cpus()?.length || 1),
    platform: `${process.platform}/${process.arch}`,
  };

  const keys = Object.keys(info).sort();
  const payload = keys.map((k) => `${k}:${info[k]}`).join('|');
  cachedVisitorId = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 32);
  return cachedVisitorId;
}

function getFirstMac(): string {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const item of list) {
      if (!item.internal && item.mac && item.mac !== '00:00:00:00:00:00') {
        return item.mac;
      }
    }
  }
  return '00:00:00:00:00:00';
}

/**
 * 使用 CAS 下发的 PEM RSA 公钥按 PKCS1_v1_5 加密密码并添加 "__RSA__" 前缀。
 */
export function encryptCasPassword(pemPublicKey: string, plaintext: string): string {
  const normalizedPem = normalizePem(pemPublicKey);
  const encrypted = crypto.publicEncrypt(
    {
      key: normalizedPem,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    },
    Buffer.from(plaintext, 'utf8'),
  );
  return `__RSA__${encrypted.toString('base64')}`;
}

function normalizePem(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('BEGIN PUBLIC KEY') || trimmed.includes('BEGIN RSA PUBLIC KEY')) {
    return trimmed;
  }
  // 兼容纯 base64 公钥文本
  const clean = trimmed.replace(/\s+/g, '');
  const wrapped = clean.match(/.{1,64}/g)?.join('\n') ?? clean;
  return `-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`;
}
