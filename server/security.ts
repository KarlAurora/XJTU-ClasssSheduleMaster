import type { NextFunction, Request, Response } from 'express';

/**
 * 严格出站主机白名单：仅允许访问西安交通大学官方认证与教务选课 HTTPS 域名，
 * 防止任意 *.xjtu.edu.cn 非教务子域（如镜像站、实验主机）被滥用或触发大文件流。
 */
const ALLOWED_XJTU_HOSTS = new Set<string>([
  'login.xjtu.edu.cn',
  'org.xjtu.edu.cn',
  'cas.xjtu.edu.cn',
  'auth.xjtu.edu.cn',
  'attest.xjtu.edu.cn',
  'ids.xjtu.edu.cn',
  'xkfw.xjtu.edu.cn',
  'jwxt.xjtu.edu.cn',
  'ehall.xjtu.edu.cn',
]);

const ALLOWED_XJTU_COOKIE_SUFFIX = '.xjtu.edu.cn';

/**
 * 纵深防御只读黑名单：结构上永久禁止任何选课/退课/评教写入类端点，
 * 即使未来误加调用也会在最底层 HTTP 层被直接拦截。
 */
const FORBIDDEN_WRITE_PATTERNS: RegExp[] = [
  /\/elective\/volunteer\.do(?:$|\?)/i,
  /\/elective\/deleteVolunteer\.do(?:$|\?)/i,
  /\/elective\/saveVolunteer/i,
  /\/deleteVolunteer\.do(?:$|\?)/i,
  /\/dropCourse/i,
  /\/selectCourse/i,
  /\/addXsPgysjg\.do(?:$|\?)/i,
];

export function isAllowedXjtuHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return ALLOWED_XJTU_HOSTS.has(lower);
}

function isXjtuDomainOrSubdomain(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'xjtu.edu.cn' || lower.endsWith(ALLOWED_XJTU_COOKIE_SUFFIX);
}

/**
 * 校验出站请求 URL：
 * 1) 强制 HTTPS（防止明文降级泄漏凭据/Cookie/Token）
 * 2) 严格限制域名在西交官方认证/教务选课主机白名单内（防止 SSRF 与恶意重定向）
 * 3) 拒绝一切已知选课/退课写入接口（纵深防御严格只读）
 */
export function assertSafeXjtuUrl(url: URL, method = 'GET'): void {
  if (url.protocol !== 'https:') {
    throw new Error(`安全拦截：禁止访问非 HTTPS 协议地址 (${url.protocol})`);
  }
  if (!isAllowedXjtuHost(url.hostname)) {
    throw new Error(`安全拦截：禁止向非西交官方域（仅限认证与教务选课主机）发起请求 (${url.hostname})`);
  }
  const pathAndQuery = `${url.pathname}${url.search}`;
  for (const re of FORBIDDEN_WRITE_PATTERNS) {
    if (re.test(pathAndQuery)) {
      throw new Error(`安全拦截：严格只读模式禁止调用写入接口 (${method} ${url.pathname})`);
    }
  }
}

/**
 * 防止上游通过 Set-Cookie 设置过宽的公共后缀域（如 Domain=.edu.cn 或 .cn）导致 Cookie 泄漏
 */
export function isSafeCookieDomain(requestHost: string, cookieDomain: string): boolean {
  const reqLower = requestHost.toLowerCase();
  const domLower = cookieDomain.replace(/^\./, '').toLowerCase();
  if (!domLower || domLower.includes('..') || !domLower.includes('.')) return false;
  if (reqLower !== domLower && !reqLower.endsWith(`.${domLower}`)) return false;
  // 若目标本身在 xjtu.edu.cn 域内，则 Cookie Domain 不得比 xjtu.edu.cn 更宽
  if (isXjtuDomainOrSubdomain(reqLower) && !isXjtuDomainOrSubdomain(domLower)) {
    return false;
  }
  return true;
}

export function hasControlChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

const SENSITIVE_KV_REGEX =
  /(token|cookie|password|passwd|authorization|ticket|castgc|tgc|jsessionid|gid|secstate|mfastate|employeeno)\s*[:=]\s*[^\s,;&"']+/gi;

/**
 * 清理返回给前端的异常消息，避免透出 Cookie、Token、CAS ticket、学号参数或整页上游 HTML
 */
export function sanitizeErrorMessage(err: unknown, fallback = '请求处理失败'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  if (/<(!doctype|html|head|body|script)\b/i.test(raw)) {
    return fallback;
  }
  const cleaned = raw
    .replace(/[\r\n\0]+/g, ' ')
    .replace(SENSITIVE_KV_REGEX, '$1=[REDACTED]')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 220 ? `${cleaned.slice(0, 220)}…` : cleaned;
}

const LOCAL_HOST_PATTERN = /^(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i;
const LOCAL_ORIGIN_PATTERN = /^http:\/\/(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i;

export const DEFAULT_DEV_FRONTEND_PORT = 18720;

export function isAllowedLocalHost(
  hostHeader: string | undefined,
  expectedPort?: number,
): boolean {
  if (!hostHeader) return false;
  const match = hostHeader.trim().match(LOCAL_HOST_PATTERN);
  if (!match) return false;
  const port = match[2] ? Number(match[2]) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (expectedPort !== undefined && port !== expectedPort) return false;
  return true;
}

export function isAllowedLocalOrigin(
  originHeader: string | undefined,
  allowedPorts?: ReadonlySet<number>,
): boolean {
  if (!originHeader) return true;
  const match = originHeader.trim().match(LOCAL_ORIGIN_PATTERN);
  if (!match) return false;
  if (match[2]) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    if (allowedPorts && allowedPorts.size > 0) {
      return allowedPorts.has(port);
    }
    return true;
  }
  if (allowedPorts && allowedPorts.size > 0) {
    return allowedPorts.has(80);
  }
  return true;
}

export interface LocalSecurityOptions {
  allowDevOrigin?: boolean;
  devPort?: number;
  extraAllowedPorts?: number[];
}

/**
 * 本地代理服务综合安全中间件：
 * 1) Host 头精确本地端口白名单校验（防御 DNS Rebinding 攻击）
 * 2) 严格精确端口 Origin 白名单 + CORS（阻止外部站点及本机其他任意端口服务跨域读写会话）
 * 3) Sec-Fetch-Site 与全量 API（除无敏 GET /api/health）强制 X-XJTU-Planner: 1 校验
 * 4) 全面浏览器安全响应头（静态页严格 CSP + API 响应 default-src 'none' CSP + no-store）
 */
export function createLocalSecurityMiddleware(options: LocalSecurityOptions = {}) {
  const allowDevOrigin = options.allowDevOrigin ?? false;
  const devPort = options.devPort ?? DEFAULT_DEV_FRONTEND_PORT;
  const extraPorts = options.extraAllowedPorts ?? [];

  return (req: Request, res: Response, next: NextFunction): void => {
    // 1. 基础安全响应头
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const apiPath = req.path.toLowerCase();
    const isApi = apiPath === '/api' || apiPath.startsWith('/api/');
    if (isApi) {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    } else {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self'",
          "worker-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          "connect-src 'self'",
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join('; '),
      );
    }

    // 2. Host 校验（防 DNS Rebinding）
    const localPort =
      typeof req.socket?.localPort === 'number' && req.socket.localPort > 0
        ? req.socket.localPort
        : undefined;
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (!isAllowedLocalHost(hostHeader, localPort)) {
      res.status(403).json({ error: '禁止非法 Host 访问本地服务' });
      return;
    }

    // 3. 精确端口级 Origin 白名单与 CORS 回显（仅允许当前服务端口及显式开启的专属开发端口）
    const allowedPorts = new Set<number>(extraPorts);
    if (localPort !== undefined) allowedPorts.add(localPort);
    if (allowDevOrigin) allowedPorts.add(devPort);

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (originHeader) {
      if (!isAllowedLocalOrigin(originHeader, allowedPorts)) {
        res.status(403).json({ error: '已拒绝来自外部站点或非授权本地端口的跨域访问' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-XJTU-Planner');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    // 4. API 跨站与跨端口防护（Sec-Fetch-Site + 全量 API 自定义请求头校验，仅放行无敏只读 /api/health）
    if (isApi) {
      const fetchSite =
        typeof req.headers['sec-fetch-site'] === 'string'
          ? req.headers['sec-fetch-site'].toLowerCase()
          : '';
      if (fetchSite === 'cross-site') {
        res.status(403).json({ error: '已拦截跨站 API 请求' });
        return;
      }
      const allowsCrossLocalPort = allowDevOrigin || extraPorts.length > 0;
      if (fetchSite === 'same-site' && (!allowsCrossLocalPort || !originHeader)) {
        res.status(403).json({ error: '已拦截来自本机其他端口的跨源 API 请求' });
        return;
      }

      const method = req.method.toUpperCase();
      const isPublicHealthCheck =
        (method === 'GET' || method === 'HEAD') && apiPath === '/api/health';

      if (!isPublicHealthCheck) {
        const customHeader = req.headers['x-xjtu-planner'];
        if (customHeader !== '1') {
          res.status(403).json({ error: '缺少合法客户端请求头（CSRF / 跨端口防护）' });
          return;
        }
      }
    }

    next();
  };
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
}

/**
 * 轻量级内存滑动窗口限流中间件，防止高频重试认证/发短信/全量抓取触发学校风控
 */
export function createRateLimiter(options: RateLimitOptions) {
  let hits: number[] = [];
  let head = 0;
  const { windowMs, max, message = '请求过于频繁，请稍后再试' } = options;

  return (_req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const cutoff = now - windowMs;
    while (head < hits.length && hits[head] <= cutoff) {
      head++;
    }
    if (head > 64 && head * 2 >= hits.length) {
      hits = hits.slice(head);
      head = 0;
    }
    const activeCount = hits.length - head;
    if (activeCount >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((hits[head] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: message });
      return;
    }
    hits.push(now);
    next();
  };
}

/**
 * 解析并校验监听端口
 */
export function parseSafePort(raw: string | undefined, fallback = 18721): number {
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw.trim())) return fallback;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1024 || n > 65535) return fallback;
  return n;
}
