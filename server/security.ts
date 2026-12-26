import type { NextFunction, Request, Response } from 'express';

/**
 * 严格出站主机白名单：仅允许访问西安交通大学官方 HTTPS 域 (*.xjtu.edu.cn)
 */
const ALLOWED_XJTU_HOST_SUFFIX = '.xjtu.edu.cn';

/**
 * 纵深防御只读黑名单：结构上永久禁止任何选课/退课/评教写入类端点，
 * 即使未来误加调用也会在最底层 HTTP 层被直接拦截。
 */
const FORBIDDEN_WRITE_PATTERNS: RegExp[] = [
  /\/elective\/volunteer\.do(?:$|\?)/i,
  /\/elective\/deleteVolunteer\.do(?:$|\?)/i,
  /\/deleteVolunteer\.do(?:$|\?)/i,
  /\/dropCourse/i,
  /\/addXsPgysjg\.do(?:$|\?)/i,
];

export function isAllowedXjtuHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'xjtu.edu.cn' || lower.endsWith(ALLOWED_XJTU_HOST_SUFFIX);
}

/**
 * 校验出站请求 URL：
 * 1) 强制 HTTPS（防止明文降级泄漏凭据/Cookie/Token）
 * 2) 严格限制域名为 xjtu.edu.cn 或 *.xjtu.edu.cn（防止 SSRF 与恶意重定向）
 * 3) 拒绝一切已知选课/退课写入接口（纵深防御严格只读）
 */
export function assertSafeXjtuUrl(url: URL, method = 'GET'): void {
  if (url.protocol !== 'https:') {
    throw new Error(`安全拦截：禁止访问非 HTTPS 协议地址 (${url.protocol})`);
  }
  if (!isAllowedXjtuHost(url.hostname)) {
    throw new Error(`安全拦截：禁止向非西交官方域发起请求 (${url.hostname})`);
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
  if (isAllowedXjtuHost(reqLower) && !isAllowedXjtuHost(domLower)) {
    return false;
  }
  return true;
}

export function hasControlChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

/**
 * 清理返回给前端的异常消息，避免透出 Cookie、Token 或整页上游 HTML
 */
export function sanitizeErrorMessage(err: unknown, fallback = '请求处理失败'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const cleaned = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/(token|cookie|password|passwd|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 220 ? `${cleaned.slice(0, 220)}…` : cleaned;
}

const LOCAL_HOST_PATTERN = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;
const LOCAL_ORIGIN_PATTERN = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;

export function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return LOCAL_HOST_PATTERN.test(hostHeader.trim());
}

export function isAllowedLocalOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  return LOCAL_ORIGIN_PATTERN.test(originHeader.trim());
}

/**
 * 本地代理服务综合安全中间件：
 * 1) Host 头白名单校验（防御 DNS Rebinding 攻击）
 * 2) 严格本地 Origin 白名单 + CORS（禁止任意公网网页跨域读取本地选课会话与课表）
 * 3) Sec-Fetch-Site 与自定义头 CSRF 防护（禁止外部网页跨站触发登录/同步/发短信）
 * 4) 标准浏览器安全响应头（CSP / X-Frame-Options / nosniff / Referrer-Policy / no-store）
 */
export function createLocalSecurityMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    // 1. 基础安全响应头
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const isApi = req.path.startsWith('/api/');
    if (isApi) {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
    } else {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self'",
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
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (!isAllowedLocalHost(hostHeader)) {
      res.status(403).json({ error: '禁止非法 Host 访问本地服务' });
      return;
    }

    // 3. Origin 校验与精确 CORS 回显（仅允许 localhost / 127.0.0.1）
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (originHeader) {
      if (!isAllowedLocalOrigin(originHeader)) {
        res.status(403).json({ error: '已拒绝来自外部站点的跨域访问' });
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

    // 4. API 跨站防护（Sec-Fetch-Site + 写接口自定义请求头校验）
    if (isApi) {
      const fetchSite =
        typeof req.headers['sec-fetch-site'] === 'string'
          ? req.headers['sec-fetch-site'].toLowerCase()
          : '';
      if (fetchSite === 'cross-site') {
        res.status(403).json({ error: '已拦截跨站 API 请求' });
        return;
      }

      const isStateChanging = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
      if (isStateChanging) {
        const customHeader = req.headers['x-xjtu-planner'];
        if (customHeader !== '1') {
          res.status(403).json({ error: '缺少合法客户端请求头（CSRF 防护）' });
          return;
        }
      }
    }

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
