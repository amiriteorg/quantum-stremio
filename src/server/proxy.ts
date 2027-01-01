import { Readable, pipeline } from "node:stream";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { HttpClient } from "../core/http.js";
import type { Logger } from "../core/types.js";
import { open, seal } from "../core/tokens.js";

export interface ProxyPayload {
  /** Purpose: only stream-proxy tokens open `/x/` (image and link tokens share the key). */
  p: "px";
  u: string;
  h?: Record<string, string>;
  /** force attachment */
  a?: string;
  /** The visitor's own WebDAV drive: private (LAN/Tailscale) destinations are their point. */
  pv?: true;
}

/**
 * Types `/x/` passes through: media and playlists. Anything else (an HTML error page, or a page an
 * attacker points a feed at) is refused, so nothing can run script on this origin.
 */
const MEDIA_TYPE =
  /^(?:video\/|audio\/|application\/(?:octet-stream|vnd\.apple\.mpegurl|x-mpegurl|mp4|x-matroska|dash\+xml|force-download|x-download)|binary\/octet-stream)/i;

/** Headers on every proxied response: no sniffing, and no script even if a type slips through. */
const SAFE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
} as const;

export function proxyUrl(
  baseUrl: string,
  target: string,
  headers?: Record<string, string>,
  attachment?: string,
  allowPrivate = false,
): string {
  const payload: ProxyPayload = {
    p: "px",
    u: target,
    ...(headers && Object.keys(headers).length ? { h: headers } : {}),
    ...(attachment ? { a: attachment } : {}),
    ...(allowPrivate ? { pv: true as const } : {}),
  };
  return `${baseUrl}/x/${seal(payload)}`;
}

function isPlaylist(url: string, contentType: string | null): boolean {
  if (contentType && /mpegurl/i.test(contentType)) return true;
  try {
    return /\.m3u8(?:$|\?)/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function headersForChild(headers: Record<string, string> | undefined, parent: string, child: string) {
  if (!headers || new URL(parent).origin === new URL(child).origin) return headers;
  return Object.fromEntries(
    Object.entries(headers).filter(([key]) => /^(?:user-agent|referer|origin|accept)$/i.test(key)),
  );
}

async function readPlaylist(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    void reader.cancel().catch(() => {});
  }, 15_000);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return expired ? undefined : Buffer.concat(chunks).toString("utf8");
      size += value.byteLength;
      if (size > 4 * 1024 * 1024) return undefined;
      chunks.push(value);
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
  }
}

function rewritePlaylist(body: string, baseUrl: string, target: string, headers?: Record<string, string>): string {
  let base: URL;
  try {
    base = new URL(target);
  } catch {
    return body;
  }
  const rewrite = (uri: string): string => {
    try {
      const child = new URL(uri, base).toString();
      return proxyUrl(baseUrl, child, headersForChild(headers, target, child));
    } catch {
      return uri;
    }
  };
  return body
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => `URI="${rewrite(uri)}"`);
      }
      return rewrite(trimmed);
    })
    .join("\n");
}

function safeFilename(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return (
    value
      .replace(/[\r\n"]/g, "")
      .trim()
      .slice(0, 180) || undefined
  );
}

export interface ProxyDeps {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
}

/** Last two labels of a host name ("dl.easynews.com" -> "easynews.com"). */
function siteOf(host: string): string {
  return host.split(".").slice(-2).join(".");
}

/**
 * Fetch, following redirects by hand when the request carries credentials. `fetch` drops the
 * Authorization header on any cross-origin redirect; services such as Easynews redirect to a
 * download farm on a sibling host, so credentials are kept for hosts on the same site and dropped
 * everywhere else.
 */
async function fetchKeepingAuth(
  http: HttpClient,
  url: string,
  headers: Record<string, string>,
  allowPrivate = false,
): Promise<Response> {
  // Targets can come from users' feeds and indexers: honour PRIVATE_URLS=block on every hop.
  if (!headers.authorization)
    return http.raw(url, { headers, streaming: true, timeoutMs: 60_000, retries: 1, publicOnly: !allowPrivate });
  const site = siteOf(new URL(url).hostname);
  let target = url;
  let sendHeaders = headers;
  for (let hop = 0; hop < 5; hop++) {
    const response = await http.raw(target, {
      headers: sendHeaders,
      streaming: true,
      timeoutMs: 60_000,
      retries: 1,
      redirect: "manual",
      throwOnError: false,
      publicOnly: !allowPrivate,
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) {
      if (response.status >= 400) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${response.status} for ${new URL(target).host}`);
      }
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    const next = new URL(location, target);
    if (next.protocol !== "https:" && next.protocol !== "http:") throw new Error("Unsupported redirect");
    if (siteOf(next.hostname) !== site) {
      const { authorization: _drop, ...rest } = sendHeaders;
      sendHeaders = rest;
    }
    target = next.toString();
  }
  throw new Error("Too many redirects");
}

export async function handleProxy(req: FastifyRequest, reply: FastifyReply, deps: ProxyDeps): Promise<void> {
  const token = (req.params as { token?: string }).token;
  if (!token) {
    reply.code(400).send("Missing proxy token");
    return;
  }
  let payload: ProxyPayload;
  try {
    payload = open<ProxyPayload>(token);
  } catch {
    reply.code(400).send("Invalid proxy token");
    return;
  }
  if (payload?.p !== "px" || typeof payload.u !== "string" || !/^https?:\/\//i.test(payload.u)) {
    reply.code(400).send("Invalid proxy target");
    return;
  }

  const headers: Record<string, string> = { ...(payload.h ?? {}) };
  const range = req.headers.range;
  if (typeof range === "string" && !isPlaylist(payload.u, null)) headers.range = range;

  let upstream: Response;
  try {
    upstream = await fetchKeepingAuth(deps.http, payload.u, headers, payload.pv === true);
  } catch {
    deps.logger.warn({}, "proxy upstream failed");
    reply.code(502).send("Upstream fetch failed");
    return;
  }

  const contentType = upstream.headers.get("content-type");
  const finalUrl = upstream.url || payload.u;
  if (isPlaylist(finalUrl, contentType) || isPlaylist(payload.u, contentType)) {
    // Redirects can move the playlist to another directory or CDN. Use its actual base
    // and never reattach private headers on a cross-origin redirect or child URI.
    const childHeaders = headersForChild(payload.h, payload.u, finalUrl);
    const text = await readPlaylist(upstream).catch(() => undefined);
    if (text === undefined || !text.trimStart().startsWith("#EXTM3U")) {
      reply.code(502).send("Invalid upstream playlist");
      return;
    }
    reply
      .code(upstream.status)
      .header("content-type", "application/vnd.apple.mpegurl")
      .header("cache-control", "no-cache")
      .headers(SAFE_HEADERS)
      .send(rewritePlaylist(text, deps.baseUrl, finalUrl, childHeaders));
    return;
  }

  const upstreamType = (contentType ?? "").split(";")[0]?.trim() ?? "";
  if (!payload.a && upstreamType && !MEDIA_TYPE.test(upstreamType) && upstream.status < 300) {
    await upstream.body?.cancel().catch(() => undefined);
    deps.logger.debug({ type: upstreamType }, "proxy refused a non-media response");
    reply.code(415).headers(SAFE_HEADERS).send("Not a media file");
    return;
  }

  const out: Record<string, string> = { ...SAFE_HEADERS };
  for (const name of [
    "content-type",
    "content-length",
    "accept-ranges",
    "content-range",
    "etag",
    "last-modified",
    "cache-control",
  ]) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
  if (payload.a) {
    // Downloads can be any file type: always hand them over as opaque attachments.
    out["content-disposition"] = `attachment; filename="${safeFilename(payload.a) ?? "download"}"`;
    if (!MEDIA_TYPE.test(upstreamType)) out["content-type"] = "application/octet-stream";
  }
  if (upstream.status >= 300 && !MEDIA_TYPE.test(upstreamType)) out["content-type"] = "text/plain; charset=utf-8";

  if (req.method === "HEAD") {
    await upstream.body?.cancel().catch(() => {});
    reply.hijack();
    reply.raw.writeHead(upstream.status, out);
    reply.raw.end();
    return;
  }
  if (!upstream.body) {
    reply.code(upstream.status).headers(out).send();
    return;
  }

  // Fastify's reply.send() does not reliably drain a web-stream-derived
  // Readable, so write straight to the socket.
  reply.hijack();
  reply.raw.writeHead(upstream.status, out);
  const stream = Readable.fromWeb(upstream.body as never);
  const idle = setTimeout(() => stream.destroy(new Error("Media stream stalled")), 60_000);
  stream.on("data", () => idle.refresh());
  pipeline(stream, reply.raw, (error) => {
    clearTimeout(idle);
    if (error) {
      deps.logger.debug({}, "proxy stream ended early");
      reply.raw.destroy();
    }
  });
}
