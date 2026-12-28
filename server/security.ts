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
 * MFA attest 认证服务严格主机白名单：禁止远端响应将 attestServerUrl 指向选课/教务业务主机（避免附带选课 Token）。
 */
const ALLOWED_ATTEST_HOSTS = new Set<string>([
  'login.xjtu.edu.cn',
  'attest.xjtu.edu.cn',
]);

/**
 * CAS 根认证票据 Cookie 名称：仅允许 login.xjtu.edu.cn 以 host-only 方式写入，
 * 阻止其他 *.xjtu.edu.cn 子域通过 Domain=.xjtu.edu.cn 实施 Cookie Tossing 覆盖。
 */
const RESTRICTED_CAS_COOKIES = new Set<string>([
  'castgc',
  'tgc',
  'casprivacy',
  'mod_auth_cas',
]);

/**
 * 纵深防御只读黑名单（作用于深度解码并剥离 Servlet 矩阵参数后的规范路径）：
 * 永久禁止任何选课/退课/评教/保存/删除类写入端点。
 */
const FORBIDDEN_WRITE_PATTERNS: RegExp[] = [
  /\/elective\/volunteer\.do(?:$|\?)/i,
  /\/elective\/deleteVolunteer\.do(?:$|\?)/i,
  /\/elective\/saveVolunteer/i,
  /\/elective\/batchVolunteer/i,
  /\/deleteVolunteer\.do(?:$|\?)/i,
  /\/dropCourse/i,
  /\/selectCourse/i,
  /\/addXsPgysjg\.do(?:$|\?)/i,
];

/**
 * 选课系统 (xkfw.xjtu.edu.cn) 显式只读路径白名单（按 HTTP 方法区分）
 */
const ALLOWED_XKFW_GET_PATHS: RegExp[] = [
  /^\/$/,
  /^\/xsxkapp$/i,
  /^\/xsxkapp\/(?:login|caslogin|sso|auth|oauth|callback)(?:\/.*)?$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/(?:\*default|default)\/(?:index\.do|index\.html|grablessons\.do)$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/index\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/publicinfo\/dictionary\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/student\/register\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/student\/[A-Za-z0-9_-]+\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/elective\/courseResult\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/elective\/teachingclass\/capacity\.do$/i,
];

const ALLOWED_XKFW_POST_PATHS: RegExp[] = [
  /^\/xsxkapp\/sys\/xsxkapp\/student\/xkxf\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/elective\/recommendedCourse\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/elective\/programCourse\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/elective\/publicCourse\.do$/i,
  /^\/xsxkapp\/sys\/xsxkapp\/elective\/sportCourse\.do$/i,
];

/**
 * 本科教务系统 (jwxt.xjtu.edu.cn) 显式只读路径白名单（按 HTTP 方法区分）
 */
const ALLOWED_JWXT_GET_PATHS: RegExp[] = [
  /^\/$/,
  /^\/jwapp$/i,
  /^\/jwapp\/(?:login|cas|sso|oauth|callback)(?:[/.].*)?$/i,
  /^\/jwapp\/sys\/(?:emaphome|funauthapp)(?:\/.*)?$/i,
  /^\/jwapp\/sys\/homeapp\/(?:index\.do|home\/index\.html|api\/home\/currentUser\.do)$/i,
  /^\/jwapp\/sys\/(?:kcbcx|xsfacx|qxfacx|wdkb)\/(?:\*default\/)?index\.do$/i,
];

const ALLOWED_JWXT_POST_PATHS: RegExp[] = [
  /^\/jwapp\/sys\/homeapp\/api\/home\/changeAppRole\.do$/i,
  /^\/jwapp\/sys\/jwpubapp\/pub\/setJwCommonAppRole\.do$/i,
  /^\/jwapp\/sys\/kcbcx\/modules\/bjkcb\/dqxnxq\.do$/i,
  /^\/jwapp\/sys\/kcbcx\/modules\/bjkcb\/xnxqcx\.do$/i,
  /^\/jwapp\/code\/44e02e19-e31b-4916-91b2-0a04380cbd3a\.do$/i,
  /^\/jwapp\/sys\/kcbcx\/modules\/qxkcb\/qxfbkccx\.do$/i,
  /^\/jwapp\/sys\/xsfacx\/modules\/pyfacxepg\/grpyfacx\.do$/i,
  /^\/jwapp\/sys\/qxfacx\/modules\/pyfacxepg\/qxpyfacxzl\.do$/i,
  /^\/jwapp\/sys\/jwpubapp\/modules\/pyfa\/kzcx\.do$/i,
  /^\/jwapp\/sys\/jwpubapp\/modules\/pyfa\/kzkccx\.do$/i,
  /^\/jwapp\/sys\/jwpubapp\/modules\/pyfa\/kzkccxnddz\.do$/i,
  /^\/jwapp\/sys\/wdkb\/modules\/xskcb\/xswpkc\.do$/i,
];

export function isAllowedXjtuHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return ALLOWED_XJTU_HOSTS.has(lower);
}

export function isAllowedAttestHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return ALLOWED_ATTEST_HOSTS.has(lower);
}

export function isRestrictedCasCookieName(name: string): boolean {
  return RESTRICTED_CAS_COOKIES.has(name.trim().toLowerCase());
}

/**
 * 模拟 Java Servlet / Tomcat / Spring 容器的路径规范化：
 * 1) 多轮百分号解码（阻断 %76olunteer.do 与双重编码绕过）
 * 2) 拒绝控制字符与反斜杠
 * 3) 按段剥离 Servlet 矩阵参数（如 ;jsessionid=...）、折叠重复斜杠与 . / ..、移除非根尾部斜杠
 */
export function normalizeServletPath(rawPathname: string): string {
  let decoded = rawPathname || '/';
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      throw new Error('安全拦截：出站请求路径包含非法百分号编码');
    }
  }
  if (/[\x00-\x1F\x7F\\]/.test(decoded)) {
    throw new Error('安全拦截：出站请求路径包含非法控制字符或反斜杠');
  }

  const segments: string[] = [];
  for (const rawSeg of decoded.split('/')) {
    const cleanSeg = rawSeg.split(';')[0].trim();
    if (!cleanSeg || cleanSeg === '.') continue;
    if (cleanSeg === '..') {
      segments.pop();
      continue;
    }
    segments.push(cleanSeg);
  }
  return `/${segments.join('/')}`;
}

function isAllowedHostEndpoint(hostname: string, normalizedPath: string, method: string): boolean {
  const isReadMethod = method === 'GET' || method === 'HEAD';
  if (hostname === 'xkfw.xjtu.edu.cn') {
    const rules = isReadMethod ? ALLOWED_XKFW_GET_PATHS : ALLOWED_XKFW_POST_PATHS;
    return rules.some((re) => re.test(normalizedPath));
  }
  if (hostname === 'jwxt.xjtu.edu.cn') {
    const rules = isReadMethod ? ALLOWED_JWXT_GET_PATHS : ALLOWED_JWXT_POST_PATHS;
    return rules.some((re) => re.test(normalizedPath));
  }
  return true;
}

function isXjtuDomainOrSubdomain(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'xjtu.edu.cn' || lower.endsWith(ALLOWED_XJTU_COOKIE_SUFFIX);
}

/**
 * 校验出站请求 URL：
 * 1) 强制 HTTPS 且禁止 URL 内嵌明文凭据，仅允许 GET/POST/HEAD 方法
 * 2) 严格限制域名在西交官方认证/教务选课主机白名单内（防止 SSRF 与恶意重定向）
 * 3) 对路径做 Java Servlet 规范化（防百分号编码、矩阵参数 ;jsessionid、双斜杠与尾部斜杠绕过）
 * 4) 拒绝一切已知选课/退课写入接口，并对 xkfw / jwxt 启用显式只读路径白名单访问控制
 */
export function assertSafeXjtuUrl(url: URL, method = 'GET'): void {
  const upperMethod = method.trim().toUpperCase();
  if (upperMethod !== 'GET' && upperMethod !== 'POST' && upperMethod !== 'HEAD') {
    throw new Error(`安全拦截：严格只读模式禁止使用 HTTP 方法 (${upperMethod})`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`安全拦截：禁止访问非 HTTPS 协议地址 (${url.protocol})`);
  }
  if (url.username || url.password) {
    throw new Error('安全拦截：禁止在出站 URL 中内嵌凭据信息');
  }
  const hostname = url.hostname.trim().toLowerCase();
  if (!isAllowedXjtuHost(hostname)) {
    throw new Error(`安全拦截：禁止向非西交官方域（仅限认证与教务选课主机）发起请求 (${url.hostname})`);
  }

  const normalizedPath = normalizeServletPath(url.pathname);
  const pathAndQuery = `${normalizedPath}${url.search}`;
  for (const re of FORBIDDEN_WRITE_PATTERNS) {
    if (re.test(pathAndQuery)) {
      throw new Error(`安全拦截：严格只读模式禁止调用写入接口 (${upperMethod} ${normalizedPath})`);
    }
  }

  if (!isAllowedHostEndpoint(hostname, normalizedPath, upperMethod)) {
    throw new Error(
      `安全拦截：严格只读白名单拒绝访问未授权端点 (${upperMethod} ${hostname}${normalizedPath})`,
    );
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
  return /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\r\n]/.test(value);
}

export function hasCookieControlChars(value: string): boolean {
  return /[\x00-\x1F\x7F]/.test(value);
}

const SENSITIVE_KV_REGEX =
  /(["']?\b(?:token|cookie|set-cookie|password|passwd|authorization|ticket|castgc|tgc|jsessionid|gid|secstate|mfastate|employeeno)\b["']?)\s*(?:[:=]|%3[dD])\s*(?:"[^"]*"|'[^']*'|[^\s,;&"'}\]]+)/gi;
const CAS_TICKET_TOKEN_REGEX = /\b(?:ST|TGT)-[A-Za-z0-9._-]{6,}/g;

/**
 * 清理返回给前端的异常消息，避免透出 Cookie、Token、JSON 凭据、URL 编码 CAS ticket、学号参数或整页上游 HTML
 */
export function sanitizeErrorMessage(err: unknown, fallback = '请求处理失败'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  if (/<(!doctype|html|head|body|script)\b/i.test(raw)) {
    return fallback;
  }
  const cleaned = raw
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(SENSITIVE_KV_REGEX, '$1=[REDACTED]')
    .replace(CAS_TICKET_TOKEN_REGEX, '[REDACTED_TICKET]')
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
