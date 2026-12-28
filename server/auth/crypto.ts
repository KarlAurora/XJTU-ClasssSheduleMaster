import crypto from 'node:crypto';
import os from 'node:os';

const FINGERPRINT_HEX_LENGTH = 32;
const MIN_RSA_MODULUS_BITS = 1024;
const PKCS1_PADDING_OVERHEAD_BYTES = 11;
const PEM_WRAP_LINE_LENGTH = 64;
const FALLBACK_MAC_ADDRESS = '00:00:00:00:00:00';

let cachedVisitorId: string | null = null;

function getFirstMac(): string {
  const interfaces = os.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const item of list) {
      if (!item.internal && item.mac && item.mac !== FALLBACK_MAC_ADDRESS) {
        return item.mac;
      }
    }
  }
  return FALLBACK_MAC_ADDRESS;
}

function normalizePem(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('BEGIN PUBLIC KEY') || trimmed.includes('BEGIN RSA PUBLIC KEY')) {
    return trimmed;
  }
  const clean = trimmed.replace(/\s+/g, '');
  const wrapped = clean.match(new RegExp(`.{1,${PEM_WRAP_LINE_LENGTH}}`, 'g'))?.join('\n') ?? clean;
  return `-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`;
}

/**
 * 生成与 XJTU CAS 客户端一致的 32 位十六进制设备指纹：
 * SHA-256(hostname, mac, numCPU, platform) 截断前 32 位。
 */
export function getDeviceFingerprint(): string {
  if (cachedVisitorId) return cachedVisitorId;

  const info: Record<string, string> = {
    hostname: os.hostname() || 'unknown',
    mac: getFirstMac(),
    numCPU: String(os.cpus()?.length || 1),
    platform: `${process.platform}/${process.arch}`,
  };

  const payload = Object.keys(info)
    .sort()
    .map((key) => `${key}:${info[key]}`)
    .join('|');
  cachedVisitorId = crypto
    .createHash('sha256')
    .update(payload)
    .digest('hex')
    .slice(0, FINGERPRINT_HEX_LENGTH);
  return cachedVisitorId;
}

/**
 * 使用 CAS 下发的 PEM RSA 公钥按 PKCS1_v1_5 加密密码并添加 "__RSA__" 前缀。
 * 前置校验公钥算法类型、模长下限及明文字节上限，避免异常输入暴露 OpenSSL 底层错误。
 */
export function encryptCasPassword(pemPublicKey: string, plaintext: string): string {
  const normalizedPem = normalizePem(pemPublicKey);
  let keyObj: crypto.KeyObject;
  try {
    keyObj = crypto.createPublicKey(normalizedPem);
  } catch {
    throw new Error('CAS 公钥格式无效，无法完成密码加密');
  }

  if (keyObj.type !== 'public' || keyObj.asymmetricKeyType !== 'rsa') {
    throw new Error('CAS 公钥算法类型无效（非 RSA 公钥）');
  }

  const modulusLength = keyObj.asymmetricKeyDetails?.modulusLength ?? 0;
  if (modulusLength < MIN_RSA_MODULUS_BITS) {
    throw new Error('CAS RSA 公钥强度不足，已拒绝加密');
  }

  const plainBuf = Buffer.from(plaintext, 'utf8');
  const maxPlainBytes = Math.floor(modulusLength / 8) - PKCS1_PADDING_OVERHEAD_BYTES;
  if (plainBuf.byteLength > maxPlainBytes) {
    throw new Error('密码长度超出 CAS RSA 公钥单块加密上限');
  }

  const encrypted = crypto.publicEncrypt(
    {
      key: keyObj,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    },
    plainBuf,
  );
  return `__RSA__${encrypted.toString('base64')}`;
}
