import {
  assertSafeXjtuUrl,
  hasCookieControlChars,
  isRestrictedCasCookieName,
  isSafeCookieDomain,
} from '../security.js';

const MAX_COOKIES = 128;
const MAX_COOKIE_HEADER_BYTES = 4096;
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 15;
const DEFAULT_HOP_TIMEOUT_MS = 15_000;
const DEFAULT_MIN_TOTAL_TIMEOUT_MS = 30_000;
const LOGIN_HOST = 'login.xjtu.edu.cn';
const XKFW_HOST = 'xkfw.xjtu.edu.cn';

const UA_LIST = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
];

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  expiresAt?: number;
}

export interface HttpResponse {
  status: number;
  finalUrl: string;
  redirectChain: string[];
  headers: Headers;
  bodyBuffer: Buffer;
  bodyText: string;
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  form?: Record<string, string>;
  json?: unknown;
  followRedirects?: boolean;
  maxRedirects?: number;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

function resolveDefaultCookiePath(pathname: string): string {
  if (!pathname || !pathname.startsWith('/')) return '/';
  const lastSlash = pathname.lastIndexOf('/');
  return lastSlash <= 0 ? '/' : pathname.slice(0, lastSlash);
}

function matchesCookieDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function matchesCookiePath(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

function deleteHeaderCaseInsensitive(headers: Record<string, string>, name: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      delete headers[key];
    }
  }
}

/**
 * 内存级 RFC 6265 CookieJar，具备容量淘汰、公共后缀域防泄漏及防 CAS 根票据 Cookie Tossing 保护。
 */
export class CookieJar {
  private readonly cookies = new Map<string, StoredCookie>();

  private buildCookieKey(cookie: Pick<StoredCookie, 'domain' | 'path' | 'name'>): string {
    return `${cookie.domain}|${cookie.path}|${cookie.name}`;
  }

  private evictExpiredOrOldestCookie(now: number): void {
    for (const [key, existing] of this.cookies.entries()) {
      if (existing.expiresAt !== undefined && existing.expiresAt <= now) {
        this.cookies.delete(key);
      }
    }
    if (this.cookies.size >= MAX_COOKIES) {
      const oldestKey = this.cookies.keys().next().value;
      if (oldestKey !== undefined) {
        this.cookies.delete(oldestKey);
      }
    }
  }

  public clear(): void {
    this.cookies.clear();
  }

  public size(): number {
    return this.cookies.size;
  }

  /**
   * 解析并写入单条 Set-Cookie 响应头，自动校验域边界、Max-Age 优先级与 CAS 根票据归属。
   */
  public setFromHeader(setCookieHeader: string, requestUrl: URL): void {
    if (!setCookieHeader || setCookieHeader.length > MAX_COOKIE_HEADER_BYTES) return;
    const parts = setCookieHeader.split(';').map((part) => part.trim());
    const eqIdx = parts[0].indexOf('=');
    if (eqIdx <= 0) return;

    const name = parts[0].slice(0, eqIdx).trim();
    const value = parts[0].slice(eqIdx + 1).trim();
    const reqHost = requestUrl.hostname.toLowerCase();
    const isRestrictedCasCookie = isRestrictedCasCookieName(name);
    if (
      !name ||
      hasCookieControlChars(name) ||
      hasCookieControlChars(value) ||
      (isRestrictedCasCookie && reqHost !== LOGIN_HOST)
    ) {
      return;
    }

    let domain = reqHost;
    let isHostOnly = true;
    let path = resolveDefaultCookiePath(requestUrl.pathname);
    let isSecure = false;
    let expiresAt: number | undefined;
    let maxAge: number | undefined;

    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i];
      if (!attr) continue;
      const attrEq = attr.indexOf('=');
      const attrName = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
      const attrVal = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : '';

      if (attrName === 'domain' && attrVal) {
        const cleaned = attrVal.replace(/^\./, '').toLowerCase();
        if (
          (isRestrictedCasCookie && cleaned !== LOGIN_HOST) ||
          !isSafeCookieDomain(reqHost, cleaned)
        ) {
          return;
        }
        domain = cleaned;
        isHostOnly = isRestrictedCasCookie;
      } else if (attrName === 'path' && attrVal.startsWith('/') && !hasCookieControlChars(attrVal)) {
        path = attrVal;
      } else if (attrName === 'secure') {
        isSecure = true;
      } else if (attrName === 'max-age' && /^-?\d+$/.test(attrVal)) {
        maxAge = Number(attrVal);
      } else if (attrName === 'expires') {
        const parsed = Date.parse(attrVal);
        if (!Number.isNaN(parsed)) expiresAt = parsed;
      }
    }

    // RFC 6265: Max-Age 优先于 Expires，与属性出现顺序无关
    const now = Date.now();
    if (maxAge !== undefined) {
      expiresAt = maxAge <= 0 ? now : now + maxAge * 1000;
    }
    const isExpired = expiresAt !== undefined && expiresAt <= now;
    const key = this.buildCookieKey({ domain, path, name });
    if (isExpired || value === '') {
      this.cookies.delete(key);
      return;
    }

    if (!this.cookies.has(key) && this.cookies.size >= MAX_COOKIES) {
      this.evictExpiredOrOldestCookie(now);
    }

    this.cookies.set(key, {
      name,
      value,
      domain,
      hostOnly: isHostOnly,
      path,
      secure: isSecure,
      expiresAt,
    });
  }

  /**
   * 构造匹配目标 URL 协议、域与路径的 Cookie 请求头字符串，按长路径优先与 host-only 优先排序。
   */
  public getCookieHeader(targetUrl: URL): string {
    const now = Date.now();
    const host = targetUrl.hostname.toLowerCase();
    const requestPath = targetUrl.pathname || '/';
    const isHttps = targetUrl.protocol === 'https:';

    const matched: StoredCookie[] = [];
    for (const [key, cookie] of this.cookies.entries()) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (cookie.secure && !isHttps) continue;
      if (cookie.hostOnly ? host !== cookie.domain : !matchesCookieDomain(host, cookie.domain)) {
        continue;
      }
      if (!matchesCookiePath(requestPath, cookie.path)) continue;
      matched.push(cookie);
    }

    matched.sort(
      (a, b) =>
        b.path.length - a.path.length ||
        Number(b.hostOnly) - Number(a.hostOnly) ||
        b.domain.length - a.domain.length,
    );
    return matched.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  }
}

async function readBodyWithLimit(
  resp: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (signal?.aborted) {
    await resp.body?.cancel().catch(() => undefined);
    throw new Error('请求已超时或被取消');
  }

  const declaredLen = Number(resp.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await resp.body?.cancel().catch(() => undefined);
    throw new Error(`安全拦截：上游响应体积超过上限 (${Math.round(maxBytes / 1024)} KB)`);
  }

  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => undefined);
          throw new Error('请求已超时或被取消');
        }
        const { done, value } = await reader.read();
        if (signal?.aborted) {
          await reader.cancel().catch(() => undefined);
          throw new Error('请求已超时或被取消');
        }
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`安全拦截：上游响应体积超过上限 (${Math.round(maxBytes / 1024)} KB)`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      return Buffer.concat(chunks, totalBytes);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      reader.releaseLock();
    }
  }

  const arrayBuf = await resp.arrayBuffer();
  if (signal?.aborted) {
    throw new Error('请求已超时或被取消');
  }
  if (arrayBuf.byteLength > maxBytes) {
    throw new Error(`安全拦截：上游响应体积超过上限 (${Math.round(maxBytes / 1024)} KB)`);
  }
  return Buffer.from(arrayBuf);
}

/**
 * 持久化 CookieJar 的安全 HTTP 会话客户端。
 * 显式以 redirect: 'manual' 逐跳追踪跨域重定向，对每一跳执行 HTTPS 主机/只读白名单校验、
 * 响应体积限额控制与防跨站凭据/Token 泄漏剥离。
 */
export class HttpSessionClient {
  public readonly jar = new CookieJar();
  private readonly userAgent: string;
  private defaultHeaders: Record<string, string> = {};
  private readonly activeControllers = new Set<AbortController>();

  constructor() {
    this.userAgent = UA_LIST[Math.floor(Math.random() * UA_LIST.length)];
  }

  public setDefaultHeader(name: string, value: string): void {
    this.defaultHeaders[name] = value;
  }

  public abortAll(): void {
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
  }

  public reset(): void {
    this.abortAll();
    this.jar.clear();
    this.defaultHeaders = {};
  }

  /**
   * 发起受安全边界与总超时保护的 HTTP 请求。
   */
  public async request(urlStr: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    const shouldFollowRedirects = opts.followRedirects ?? true;
    const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_HOP_TIMEOUT_MS;
    const totalTimeoutMs =
      opts.totalTimeoutMs ?? Math.max(timeoutMs * 2, DEFAULT_MIN_TOTAL_TIMEOUT_MS);
    const overallDeadline = Date.now() + totalTimeoutMs;
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

    let currentUrl = new URL(urlStr);
    const initialOrigin = currentUrl.origin;
    let method: 'GET' | 'POST' | 'HEAD' = opts.method ?? 'GET';
    let body: string | undefined;
    const baseHeaders: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: 'application/json, text/plain, text/html, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      ...this.defaultHeaders,
      ...(opts.headers ?? {}),
    };

    if (opts.form) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(opts.form)) {
        params.append(key, value);
      }
      body = params.toString();
      if (!hasHeaderCaseInsensitive(baseHeaders, 'Content-Type')) {
        baseHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    } else if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      if (!hasHeaderCaseInsensitive(baseHeaders, 'Content-Type')) {
        baseHeaders['Content-Type'] = 'application/json';
      }
    }

    const redirectChain: string[] = [currentUrl.toString()];

    for (let hop = 0; hop <= maxRedirects; hop++) {
      assertSafeXjtuUrl(currentUrl, method);

      const remainingTotalMs = overallDeadline - Date.now();
      if (remainingTotalMs <= 0) {
        throw new Error('请求总耗时超时，请检查校园网连接状态');
      }
      const hopTimeoutMs = Math.min(timeoutMs, remainingTotalMs);

      const reqHeaders: Record<string, string> = { ...baseHeaders };
      const cookieHeader = this.jar.getCookieHeader(currentUrl);
      if (cookieHeader) {
        reqHeaders['Cookie'] = cookieHeader;
      }
      // 选课专用 Token 仅允许发往 xkfw.xjtu.edu.cn（HTTPS 协议已由 assertSafeXjtuUrl 强制保障）
      if (currentUrl.hostname.toLowerCase() !== XKFW_HOST) {
        deleteHeaderCaseInsensitive(reqHeaders, 'Token');
      }
      if (currentUrl.origin !== initialOrigin) {
        deleteHeaderCaseInsensitive(reqHeaders, 'Authorization');
        deleteHeaderCaseInsensitive(reqHeaders, 'Referer');
        deleteHeaderCaseInsensitive(reqHeaders, 'Origin');
        deleteHeaderCaseInsensitive(reqHeaders, 'X-Requested-With');
      }

      const controller = new AbortController();
      this.activeControllers.add(controller);
      const timer = setTimeout(() => controller.abort(), hopTimeoutMs);
      const signal = opts.signal
        ? AbortSignal.any([controller.signal, opts.signal])
        : controller.signal;

      try {
        const resp = await fetch(currentUrl.toString(), {
          method,
          headers: reqHeaders,
          body: method === 'POST' ? body : undefined,
          redirect: 'manual',
          signal,
        });

        const setCookies =
          typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
        for (const sc of setCookies) {
          this.jar.setFromHeader(sc, currentUrl);
        }

        if (shouldFollowRedirects && REDIRECT_STATUS_CODES.has(resp.status)) {
          const location = resp.headers.get('location');
          if (location) {
            await resp.body?.cancel().catch(() => undefined);
            const nextUrl = new URL(location, currentUrl);

            if (
              (resp.status === 307 || resp.status === 308) &&
              method === 'POST' &&
              nextUrl.origin !== currentUrl.origin
            ) {
              throw new Error('安全拦截：禁止 307/308 跨站重定向重放 POST 请求体');
            }

            currentUrl = nextUrl;
            redirectChain.push(currentUrl.toString());
            if (resp.status === 301 || resp.status === 302 || resp.status === 303) {
              method = 'GET';
              body = undefined;
              deleteHeaderCaseInsensitive(baseHeaders, 'Content-Type');
            }
            continue;
          }
        }

        const bodyBuffer = await readBodyWithLimit(resp, maxBytes, signal);
        let decodedText: string | undefined;
        return {
          status: resp.status,
          finalUrl: currentUrl.toString(),
          redirectChain,
          headers: resp.headers,
          bodyBuffer,
          get bodyText() {
            if (decodedText === undefined) {
              decodedText = bodyBuffer.toString('utf8');
            }
            return decodedText;
          },
        };
      } finally {
        clearTimeout(timer);
        this.activeControllers.delete(controller);
      }
    }

    throw new Error('重定向次数过多，请检查网络或校园网连接状态');
  }
}
