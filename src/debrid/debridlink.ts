import { createHash } from "node:crypto";
import { createCache, cacheKey } from "../core/cache.js";
import { HttpError } from "../core/http.js";
import { pace } from "../core/pacer.js";
import { extractHashFromMagnet, isVideoFile, pickVideoFile, sleep } from "../core/util.js";
import type { CachedResult, Candidate, ResolvedLink, SearchQuery } from "../core/types.js";
import type { DebridContext, DebridProvider, DebridResolveOptions } from "./types.js";

const BASE = "https://debrid-link.com/api/v2";

const unavailableCacheRoute = createCache<boolean>({ max: 1000, ttlMs: 5 * 60_000 });
const linkCache = createCache<ResolvedLink>({ max: 1200, ttlMs: 5 * 60 * 60_000 });
const listCache = createCache<DlTorrent[]>({ max: 20, ttlMs: 30_000 });
const materialCache = createCache<{ id: string }>({ max: 800, ttlMs: 24 * 60 * 60_000 });

interface DlEnvelope<T> {
  success?: boolean;
  error?: string;
  error_description?: string;
  value?: T;
}

interface DlFile {
  id?: string | number;
  name?: string;
  size?: number;
  downloadUrl?: string;
  downloadPercent?: number;
}

interface DlTorrent {
  id?: string;
  hashString?: string;
  name?: string;
  status?: number;
  downloadPercent?: number;
  isZip?: boolean;
  files?: DlFile[];
}

function headers(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, accept: "application/json" };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeError(error: unknown): unknown {
  if (!(error instanceof HttpError)) return error;
  if (error.status === 401 || error.status === 403) {
    return new HttpError(
      `Debrid-Link: key rejected or expired — check or renew your Debrid-Link key (HTTP ${error.status})`,
      error.status,
      error.body,
      error.url,
      error.headers,
    );
  }
  return error;
}

async function request<T>(
  ctx: DebridContext,
  path: string,
  init: { method?: string; json?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const send = () =>
    ctx.http.json<DlEnvelope<T>>(`${BASE}${path}`, {
      method: init.method ?? "GET",
      retries: 0,
      headers: {
        ...headers(ctx.key),
        ...(init.json !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
      timeoutMs: init.timeoutMs ?? 22_000,
      signal: ctx.signal,
    });
  await pace(`dl:${ctx.key}`, 180);
  let envelope: DlEnvelope<T>;
  try {
    envelope = await send();
  } catch (error) {
    const retriable =
      error instanceof HttpError && (error.status === 429 || error.status === 503) && !ctx.signal?.aborted;
    if (!retriable || (error.retryAfterMs() ?? 0) > 2_000) throw describeError(error);
    await sleep(error.retryAfterMs() ?? 400, ctx.signal);
    await pace(`dl:${ctx.key}`, 180);
    try {
      envelope = await send();
    } catch (retryError) {
      throw describeError(retryError);
    }
  }
  if (envelope.success === false) {
    const message = envelope.error_description ?? envelope.error ?? "request failed";
    if (/auth|token|key|expired|unauthor/i.test(`${envelope.error ?? ""} ${message}`)) {
      throw new Error(`Debrid-Link: key rejected or expired — check or renew your Debrid-Link key (${message})`);
    }
    throw new Error(`Debrid-Link: ${message}`);
  }
  return envelope.value as T;
}

async function listTorrents(ctx: DebridContext, id?: string): Promise<DlTorrent[]> {
  const cacheId = cacheKey(["dl-list", ctx.key, id]);
  return listCache.getOrSet(cacheId, id ? 1_500 : 30_000, async () => {
    const path = id ? `/seedbox/list?ids=${encodeURIComponent(id)}` : "/seedbox/list?perPage=100";
    const value = await request<DlTorrent | DlTorrent[]>(ctx, path, { timeoutMs: 18_000 });
    return Array.isArray(value) ? value : value ? [value] : [];
  });
}

function isReady(torrent: DlTorrent): boolean {
  return torrent.status === 100 || torrent.downloadPercent === 100;
}

async function waitReady(ctx: DebridContext, id: string, deadline: number): Promise<DlTorrent> {
  let last = "";
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw new Error("Debrid-Link resolve aborted");
    const torrent = (await listTorrents(ctx, id))[0];
    if (torrent) {
      last = `status ${torrent.status ?? "?"} / ${torrent.downloadPercent ?? "?"}%`;
      if (isReady(torrent)) return torrent;
    }
    await sleep(900, ctx.signal);
  }
  throw new Error(`Debrid-Link timed out (last: ${last || "unknown"})`);
}

async function addTorrent(ctx: DebridContext, magnet: string): Promise<string | undefined> {
  const value = await request<DlTorrent>(ctx, "/seedbox/add", {
    method: "POST",
    json: { url: magnet },
    timeoutMs: 30_000,
  });
  return value?.id;
}

/** Unrestrict a hoster link through Debrid-Link's seedbox. */
export async function addWebLink(
  ctx: DebridContext,
  link: string,
  timeoutMs = 70_000,
): Promise<ResolvedLink | undefined> {
  const deadline = Date.now() + Math.max(15_000, timeoutMs);
  const added = await request<DlTorrent>(ctx, "/seedbox/add", {
    method: "POST",
    json: { url: link },
    timeoutMs: 30_000,
  });
  const fromAdded = (added?.files ?? []).find((file) => file.downloadUrl);
  if (fromAdded?.downloadUrl) {
    return {
      url: fromAdded.downloadUrl,
      ...(fromAdded.name ? { filename: fromAdded.name } : {}),
      ...(fromAdded.size ? { size: fromAdded.size } : {}),
      provider: "debridlink",
    };
  }
  const id = added?.id;
  if (!id) return undefined;
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw new Error("Debrid-Link web resolve aborted");
    const value = await request<DlTorrent | DlTorrent[]>(ctx, `/seedbox/list?ids=${encodeURIComponent(String(id))}`, {
      timeoutMs: 18_000,
    });
    const torrent = Array.isArray(value) ? value[0] : value;
    if (torrent) {
      const files = (torrent.files ?? []).filter((file) => file.downloadUrl);
      const chosen = files.find((file) => file.name && isVideoFile(file.name)) ?? files[0];
      if (chosen?.downloadUrl) {
        return {
          url: chosen.downloadUrl,
          ...(chosen.name ? { filename: chosen.name } : {}),
          ...(chosen.size ? { size: chosen.size } : {}),
          provider: "debridlink",
        };
      }
      if (isReady(torrent) && !files.length) return undefined;
    }
    await sleep(900, ctx.signal);
  }
  return undefined;
}

export const debridLinkProvider: DebridProvider = {
  id: "debridlink",
  label: "Debrid-Link",
  supportsTorrent: true,
  supportsUsenet: false,
  supportsCacheCheck: true,
  /** Auto-cache: add the magnet to the seedbox so Debrid-Link starts caching it. */
  async warm(candidate, ctx) {
    if (candidate.protocol !== "torrent") return;
    const hash = candidate.infoHash ?? extractHashFromMagnet(candidate.magnet ?? "");
    const magnet =
      candidate.magnet ?? (hash ? `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(candidate.title)}` : undefined);
    if (!hash || !magnet) return;
    await addTorrent(ctx, magnet);
  },
  async library(ctx) {
    return (await listTorrents(ctx))
      .filter((t) => isReady(t) && t.name)
      .map((t) => ({ name: t.name as string, ...(t.hashString ? { hash: t.hashString.toLowerCase() } : {}) }));
  },
  async checkCached(hashes, ctx): Promise<Map<string, CachedResult>> {
    const out = new Map<string, CachedResult>();
    if (!hashes.length) return out;
    const account = createHash("sha256").update(ctx.key).digest("base64url");
    if (unavailableCacheRoute.get(account)) return out;
    for (let i = 0; i < hashes.length; i += 20) {
      if (ctx.signal?.aborted) break;
      const batch = hashes.slice(i, i + 20);
      try {
        const value = await request<Record<string, unknown>>(
          ctx,
          `/seedbox/cached/${encodeURIComponent(batch.join(","))}`,
          { timeoutMs: 9_000 },
        );
        const entries =
          value && typeof value === "object"
            ? new Map(Object.entries(value).map(([key, entry]) => [key.toLowerCase(), entry]))
            : new Map<string, unknown>();
        for (const hash of batch) {
          const entry = entries.get(hash.toLowerCase());
          const cached =
            typeof entry === "boolean"
              ? entry
              : Boolean(entry && typeof entry === "object" && (entry as { cached?: boolean }).cached);
          out.set(hash, { cached });
        }
      } catch (error) {
        // A missing endpoint is not a cache miss. Leave the account's other APIs available.
        if (error instanceof HttpError && error.status === 404 && /"error"\s*:\s*"unknowR"/.test(error.body)) {
          unavailableCacheRoute.set(account, true);
          break;
        }
        ctx.logger.debug({ err: String(error) }, "Debrid-Link cache check failed");
        if (error instanceof HttpError && [401, 403, 429, 503].includes(error.status)) break;
      }
    }
    return out;
  },
  async resolve(
    candidate: Candidate,
    query: SearchQuery,
    ctx: DebridContext,
    opts: DebridResolveOptions,
  ): Promise<ResolvedLink> {
    const hash = candidate.infoHash ?? extractHashFromMagnet(candidate.magnet ?? "");
    const magnet =
      candidate.magnet ?? (hash ? `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(candidate.title)}` : undefined);
    if (!hash || !magnet) throw new Error("Debrid-Link needs an info hash or magnet");
    const cacheId = cacheKey(["dl-link", ctx.key, hash, query.season, query.episode, opts.fileHint]);
    const cached = linkCache.get(cacheId);
    if (cached) return cached;

    const deadline = Date.now() + Math.max(10_000, opts.timeoutMs);
    let id = materialCache.get(cacheKey(["dl-mat", ctx.key, hash]))?.id;
    if (!id) {
      let existing: DlTorrent | undefined;
      try {
        existing = (await listTorrents(ctx)).find((torrent) => torrent.hashString?.toLowerCase() === hash);
      } catch (error) {
        // A failed list read must not fall through to an add that can duplicate the torrent.
        throw new Error(`Debrid-Link could not read your torrent list (nothing was added): ${errorMessage(error)}`);
      }
      id = existing?.id;
      if (id) materialCache.set(cacheKey(["dl-mat", ctx.key, hash]), { id });
    }
    if (!id) {
      id = await addTorrent(ctx, magnet);
      if (!id) throw new Error("Debrid-Link did not return a torrent id");
      materialCache.set(cacheKey(["dl-mat", ctx.key, hash]), { id });
      listCache.delete(cacheKey(["dl-list", ctx.key]));
    }
    const torrent = await waitReady(ctx, id, deadline);
    const files = (torrent.files ?? []).map((file) => ({
      ...(file.id !== undefined ? { id: file.id } : {}),
      name: file.name ?? "",
      ...(file.size ? { size: file.size } : {}),
      ...(file.downloadUrl ? { url: file.downloadUrl } : {}),
      ...(file.downloadPercent !== undefined ? { percent: file.downloadPercent } : {}),
    }));
    const picked = pickVideoFile(files, query);
    const chosen = picked ? files[picked.index] : files.find((file) => file.url);
    if (!chosen?.url) throw new Error("Debrid-Link returned no downloadable file");
    const resolved: ResolvedLink = {
      url: chosen.url,
      ...(chosen.name ? { filename: chosen.name } : {}),
      ...(chosen.size ? { size: chosen.size } : {}),
      provider: "debridlink",
    };
    linkCache.set(cacheId, resolved);
    return resolved;
  },
};

export function resetDebridLinkCachesForTests(): void {
  unavailableCacheRoute.clear();
  linkCache.clear();
  listCache.clear();
  materialCache.clear();
}

export { DlFile };
