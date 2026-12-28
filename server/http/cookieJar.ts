import {
  assertSafeXjtuUrl,
  hasCookieControlChars,
  isRestrictedCasCookieName,
  isSafeCookieDomain,
} from '../security.js';

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  expiresAt?: number; // epoch ms
}

const MAX_COOKIES = 128;
const MAX_COOKIE_HEADER_BYTES = 4096;
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MB 安全响应体上限

export class CookieJar {
  private cookies = new Map<string, StoredCookie>();

  private keyFor(c: Pick<StoredCookie, 'domain' | 'path' | 'name'>): string {
    return `${c.domain}|${c.path}|${c.name}`;
  }

  public clear(): void {
    this.cookies.clear();
  }

  public size(): number {
    return this.cookies.size;
  }

  public setFromHeader(setCookieHeader: string, requestUrl: URL): void {
    if (!setCookieHeader || setCookieHeader.length > MAX_COOKIE_HEADER_BYTES) return;
    const parts = setCookieHeader.split(';').map((p) => p.trim());
    if (parts.length === 0) return;

    const eqIdx = parts[0].indexOf('=');
    if (eqIdx <= 0) return;
    const name = parts[0].slice(0, eqIdx).trim();
    const value = parts[0].slice(eqIdx + 1).trim();
    if (!name || hasCookieControlChars(name) || hasCookieControlChars(value)) return;

    const reqHost = requestUrl.hostname.toLowerCase();
    const restrictedCasCookie = isRestrictedCasCookieName(name);
    // 防跨子域 Cookie Tossing：CASTGC/TGC 等 CAS 根认证票据仅允许 login.xjtu.edu.cn 设置
    if (restrictedCasCookie && reqHost !== 'login.xjtu.edu.cn') {
      return;
    }

    let domain = reqHost;
    let hostOnly = true;
    let path = defaultPath(requestUrl.pathname);
    let secure = false;
    let expiresAt: number | undefined;
    let maxAge: number | undefined;

    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i];
      if (!attr) continue;
      const aEq = attr.indexOf('=');
      const attrName = (aEq >= 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
      const attrVal = aEq >= 0 ? attr.slice(aEq + 1).trim() : '';

      if (attrName === 'domain' && attrVal) {
        const cleaned = attrVal.replace(/^\./, '').toLowerCase();
        if (restrictedCasCookie && cleaned !== 'login.xjtu.edu.cn') {
          // 拒绝将 CAS 根认证票据扩大至父域 .xjtu.edu.cn
          return;
        }
        if (isSafeCookieDomain(reqHost, cleaned)) {
          domain = cleaned;
          hostOnly = restrictedCasCookie ? true : false;
        } else {
          // 非法或过宽的 Domain 属性，按 RFC 6265 丢弃该 Cookie
          return;
        }
      } else if (attrName === 'path' && attrVal.startsWith('/') && !hasCookieControlChars(attrVal)) {
        path = attrVal;
      } else if (attrName === 'secure') {
        secure = true;
      } else if (attrName === 'max-age') {
        if (/^-?\d+$/.test(attrVal)) maxAge = Number(attrVal);
      } else if (attrName === 'expires') {
        const parsed = Date.parse(attrVal);
        if (!Number.isNaN(parsed)) expiresAt = parsed;
      }
    }

    // Max-Age 优先于 Expires，与属性的排列顺序无关。
    const now = Date.now();
    if (maxAge !== undefined) {
      expiresAt = maxAge <= 0 ? now : now + maxAge * 1000;
    }
    const deleted = expiresAt !== undefined && expiresAt <= now;
    const key = this.keyFor({ domain, path, name });
    if (deleted || value === '') {
      this.cookies.delete(key);
      return;
    }

    if (!this.cookies.has(key) && this.cookies.size >= MAX_COOKIES) {
      const now = Date.now();
      for (const [k, existing] of this.cookies.entries()) {
        if (existing.expiresAt !== undefined && existing.expiresAt <= now) {
          this.cookies.delete(k);
        }
      }
      if (this.cookies.size >= MAX_COOKIES) {
        const oldestKey = this.cookies.keys().next().value;
        if (oldestKey !== undefined) {
          this.cookies.delete(oldestKey);
        }
      }
    }

    this.cookies.set(key, {
      name,
      value,
      domain,
      hostOnly,
      path,
      secure,
      expiresAt,
    });
  }

  public getCookieHeader(targetUrl: URL): string {
    const now = Date.now();
    const host = targetUrl.hostname.toLowerCase();
    const reqPath = targetUrl.pathname || '/';
    const isHttps = targetUrl.protocol === 'https:';

    const matched: StoredCookie[] = [];
    for (const [key, c] of this.cookies.entries()) {
      if (c.expiresAt !== undefined && c.expiresAt <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (c.secure && !isHttps) continue;
      if (c.hostOnly ? host !== c.domain : !domainMatches(host, c.domain)) continue;
      if (!pathMatches(reqPath, c.path)) continue;
      matched.push(c);
    }

    // RFC 6265: longer path first; tie-break host-only cookies ahead of domain cookies
    matched.sort(
      (a, b) =>
        b.path.length - a.path.length ||
        Number(b.hostOnly) - Number(a.hostOnly) ||
        b.domain.length - a.domain.length,
    );
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

function defaultPath(pathname: string): string {
  if (!pathname || !pathname.startsWith('/')) return '/';
  const lastSlash = pathname.lastIndexOf('/');
  if (lastSlash <= 0) return '/';
  return pathname.slice(0, lastSlash);
}

function domainMatches(host: string, domain: string): boolean {
  if (host === domain) return true;
  return host.endsWith(`.${domain}`);
}

function pathMatches(reqPath: string, cookiePath: string): boolean {
  if (reqPath === cookiePath) return true;
  if (reqPath.startsWith(cookiePath)) {
    if (cookiePath.endsWith('/')) return true;
    if (reqPath[cookiePath.length] === '/') return true;
  }
  return false;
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

  const contentLenRaw = resp.headers.get('content-length');
  if (contentLenRaw) {
    const declared = Number(contentLenRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await resp.body?.cancel().catch(() => undefined);
      throw new Error(`安全拦截：上游响应体积超过上限 (${Math.round(maxBytes / 1024)} KB)`);
    }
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
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`安全拦截：上游响应体积超过上限 (${Math.round(maxBytes / 1024)} KB)`);
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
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

const UA_LIST = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
];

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

/**
 * 持久化 CookieJar 的 HTTP 会话客户端。
 * 显式采用 redirect: 'manual' 逐跳追踪重定向，确保跨域 CAS -> xkfw 跳转时
 * 每一跳的 Set-Cookie 都能完整写入 CookieJar，同时执行严格主机白名单、体积限额与防凭据跨站重放。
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

  public clearDefaultHeader(name: string): void {
    delete this.defaultHeaders[name];
  }

  public abortAll(): void {
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    this.activeControllers.clear();
  }

  public reset(): void {
    this.abortAll();
    this.jar.clear();
    this.defaultHeaders = {};
  }

  public async request(urlStr: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    const followRedirects = opts.followRedirects ?? true;
    const maxRedirects = opts.maxRedirects ?? 15;
    const timeoutMs = opts.timeoutMs ?? 15000;
    const totalTimeoutMs = opts.totalTimeoutMs ?? Math.max(timeoutMs * 2, 30000);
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
      for (const [k, v] of Object.entries(opts.form)) {
        params.append(k, v);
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
      // 安全边界：每一跳（含初始请求与所有重定向目标）均强制校验 HTTPS + 西交官方主机白名单 + 严禁写入接口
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
      // 仅在 HTTPS 且域名严格为 xkfw.xjtu.edu.cn 时附带选课专用 Token（大小写不敏感剥离）
      if (currentUrl.protocol !== 'https:' || currentUrl.hostname.toLowerCase() !== 'xkfw.xjtu.edu.cn') {
        deleteHeaderCaseInsensitive(reqHeaders, 'Token');
      }
      // 跨 Origin 重定向时剥离鉴权头与同源上下文头，防止 Referer / X-Requested-With 泄漏至认证域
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

        // 捕获每一跳的 Set-Cookie
        const setCookies =
          typeof resp.headers.getSetCookie === 'function'
            ? resp.headers.getSetCookie()
            : [];
        for (const sc of setCookies) {
          this.jar.setFromHeader(sc, currentUrl);
        }

        const isRedirect =
          resp.status === 301 ||
          resp.status === 302 ||
          resp.status === 303 ||
          resp.status === 307 ||
          resp.status === 308;

        if (followRedirects && isRedirect) {
          const loc = resp.headers.get('location');
          if (loc) {
            // 立即取消响应流以释放底层连接，不无界缓冲重定向页内容
            await resp.body?.cancel().catch(() => undefined);
            const nextUrl = new URL(loc, currentUrl);

            // 安全防护：禁止 307/308 跨 Origin 重定向时重放包含密码或 MFA 凭据的 POST 请求体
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

        // 在同一超时定时器与 activeControllers 保护域内完成响应体流式读取，杜绝 Slowloris/断流永久挂死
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

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

function deleteHeaderCaseInsensitive(headers: Record<string, string>, name: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      delete headers[key];
    }
  }
}
