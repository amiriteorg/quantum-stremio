import { destinationAllowed, PrivateDestinationError, privateUrlPolicy } from "./net.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  timeoutMs?: number;
  /** Stop the connect timer once headers arrive. The media proxy enforces an idle deadline. */
  streaming?: boolean;
  signal?: AbortSignal;
  retries?: number;
  /** Throw on non-2xx (default true). */
  throwOnError?: boolean;
  redirect?: RequestRedirect;
  /**
   * The address came from a user's configuration (indexer, feed, NZB link). When the server sets
   * `PRIVATE_URLS=block`, private destinations are refused, including through redirects.
   */
  publicOnly?: boolean;
}

export interface HttpResponse {
  status: number;
  headers: Headers;
  body: string;
  url: string;
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
    readonly url: string,
    readonly headers?: Headers,
  ) {
    super(message);
    this.name = "HttpError";
  }

  /** The server's `Retry-After` (seconds or a date), in milliseconds, when it sent one. */
  retryAfterMs(): number | undefined {
    const raw = this.headers?.get("retry-after")?.trim();
    if (!raw) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Number(raw) * 1000);
    const when = Date.parse(raw);
    return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
  }
}

export interface HttpClient {
  json<T = unknown>(url: string, opts?: HttpOptions): Promise<T>;
  text(url: string, opts?: HttpOptions): Promise<HttpResponse>;
  buffer(url: string, opts?: HttpOptions): Promise<{ data: Buffer; headers: Headers; status: number }>;
  raw(url: string, opts?: HttpOptions): Promise<Response>;
}

const DEFAULT_TIMEOUT = 12_000;
const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 QuantumStremio/1.0";

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function createHttp(fetchImpl: FetchLike = fetch, userAgent = DEFAULT_UA): HttpClient {
  /**
   * Follow redirects by hand, checking each destination, for `publicOnly` requests. Like fetch's
   * own redirect handling, credentials (cookies, authorization, API keys) are dropped when a hop
   * leaves the original origin, and a 303 (or a 301/302 after a POST) continues as a plain GET.
   */
  async function guarded(url: string, opts: HttpOptions): Promise<Response> {
    let target = url;
    let headers = { ...(opts.headers ?? {}) };
    let method = opts.method;
    let body = opts.body;
    const origin = new URL(url).origin;
    for (let hop = 0; hop < 6; hop++) {
      const current = new URL(target);
      if (!(await destinationAllowed(current))) throw new PrivateDestinationError(current.hostname);
      const response = await raw(target, {
        ...opts,
        headers,
        ...(method ? { method } : {}),
        body: body ?? null,
        publicOnly: false,
        redirect: "manual",
        throwOnError: false,
      });
      const location = response.headers.get("location");
      const isRedirect = response.status >= 300 && response.status < 400;
      if (isRedirect && location && opts.redirect !== "manual") {
        await response.body?.cancel().catch(() => undefined);
        const next = new URL(location, target);
        if (next.protocol !== "http:" && next.protocol !== "https:") throw new Error("Unsupported redirect");
        if (next.origin !== origin) {
          headers = Object.fromEntries(
            Object.entries(headers).filter(
              ([name]) => !/^(?:cookie|authorization|proxy-authorization|x-api-key)$/i.test(name),
            ),
          );
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
          method = "GET";
          body = undefined;
        }
        target = next.toString();
        continue;
      }
      if (!response.ok && opts.throwOnError !== false && !isRedirect) {
        if (opts.streaming) await response.body?.cancel().catch(() => {});
        const text = opts.streaming ? "" : await response.text().catch(() => "");
        throw new HttpError(`HTTP ${response.status} for ${current.host}`, response.status, text.slice(0, 500), target);
      }
      return response;
    }
    throw new Error("Too many redirects");
  }

  async function raw(url: string, opts: HttpOptions = {}): Promise<Response> {
    if (opts.publicOnly && privateUrlPolicy() === "block") return guarded(url, opts);
    const method = (opts.method ?? "GET").toUpperCase();
    const retries = opts.retries ?? (method === "GET" || method === "HEAD" ? 1 : 0);
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ms = opts.timeoutMs ?? DEFAULT_TIMEOUT;
      const controller = opts.streaming ? new AbortController() : undefined;
      const timer =
        controller && setTimeout(() => controller.abort(new DOMException("Connection timeout", "TimeoutError")), ms);
      const timeout = controller?.signal ?? AbortSignal.timeout(ms);
      const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
      try {
        const response = await fetchImpl(url, {
          method,
          headers: {
            "user-agent": userAgent,
            accept: "*/*",
            ...(opts.headers ?? {}),
          },
          body: opts.body ?? undefined,
          signal,
          redirect: opts.redirect ?? "follow",
        });
        if (!response.ok && opts.throwOnError !== false) {
          if (opts.streaming) await response.body?.cancel().catch(() => {});
          const body = opts.streaming ? "" : await response.text().catch(() => "");
          throw new HttpError(
            `HTTP ${response.status} for ${new URL(url).host}${new URL(url).pathname}`,
            response.status,
            body.slice(0, 500),
            url,
            response.headers,
          );
        }
        return response;
      } catch (error) {
        lastError = error;
        const retryable =
          !(error instanceof HttpError) ||
          error.status === 429 ||
          error.status === 502 ||
          error.status === 503 ||
          error.status === 504;
        if (attempt >= retries || !retryable || opts.signal?.aborted) break;
        // Honour `Retry-After` when the server sends one, but never stall a stream request for long.
        const wait = error instanceof HttpError ? Math.min(2_000, error.retryAfterMs() ?? 0) : 0;
        await sleep(wait || 180 * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async function text(url: string, opts: HttpOptions = {}): Promise<HttpResponse> {
    const response = await raw(url, opts);
    const body = await response.text();
    return { status: response.status, headers: response.headers, body, url: response.url || url };
  }

  async function json<T>(url: string, opts: HttpOptions = {}): Promise<T> {
    const response = await raw(url, {
      ...opts,
      headers: { accept: "application/json", ...(opts.headers ?? {}) },
    });
    const body = await response.text();
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new HttpError(
        `Invalid JSON from ${new URL(url).host}${new URL(url).pathname}`,
        response.status,
        body.slice(0, 300),
        url,
        response.headers,
      );
    }
  }

  async function buffer(
    url: string,
    opts: HttpOptions = {},
  ): Promise<{ data: Buffer; headers: Headers; status: number }> {
    const response = await raw(url, opts);
    return {
      data: Buffer.from(await response.arrayBuffer()),
      headers: response.headers,
      status: response.status,
    };
  }

  return { json, text, buffer, raw };
}

/** URLSearchParams helper that keeps array values like magnets[]=a&magnets[]=b. */
export function formBody(values: Record<string, string | number | boolean | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item);
    } else {
      params.append(key, String(value));
    }
  }
  return params;
}

export function encodeBasic(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}
