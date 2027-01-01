import { createCache, cacheKey } from "../core/cache.js";
import { shortHash } from "../core/tokens.js";
import { PlaybackAccessError, UsenetPlaybackError } from "../core/playback-access.js";
import { HttpError } from "../core/http.js";
import { pace } from "../core/pacer.js";
import { extractHashFromMagnet, isVideoFile, pickVideoFile, sleep } from "../core/util.js";
import type { CachedFile, CachedResult, Candidate, ResolvedLink, SearchQuery } from "../core/types.js";
import type { DebridContext, DebridProvider, DebridResolveOptions } from "./types.js";

const BASE = "https://api.torbox.app/v1/api";

// A rejected credential should not generate a fresh failure on every card or cache batch.
const rejected = createCache<true>({ max: 1000, ttlMs: 120_000 });

export function torboxRejected(key?: string): boolean {
  return Boolean(key && rejected.get(shortHash(key, 32)));
}

const linkCache = createCache<ResolvedLink>({ max: 1200, ttlMs: 2.5 * 60 * 60_000 });
const materialCache = createCache<{ id: string }>({ max: 1000, ttlMs: 24 * 60 * 60_000 });
const listCache = createCache<TorboxItem[]>({ max: 20, ttlMs: 30_000 });
/** Files reported by `checkcached`, so a cached torrent's video can be picked without a wait. */
const cachedFiles = createCache<TorboxFile[]>({ max: 2000, ttlMs: 30 * 60_000 });

interface TorboxEnvelope<T> {
  success?: boolean;
  error?: string | null;
  detail?: string;
  data?: T;
}

interface TorboxFile {
  id?: number;
  name?: string;
  short_name?: string;
  size?: number;
}

interface TorboxItem {
  id?: number;
  hash?: string;
  name?: string;
  size?: number;
  download_state?: string;
  download_finished?: boolean;
  download_present?: boolean;
  progress?: number;
  files?: TorboxFile[];
  usenet_id?: number;
  usenetdownload_id?: number;
}

function headers(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, accept: "application/json" };
}

async function request<T>(
  ctx: DebridContext,
  path: string,
  init: { method?: string; body?: BodyInit; timeoutMs?: number } = {},
): Promise<T> {
  if (torboxRejected(ctx.key)) throw new PlaybackAccessError("torbox");
  const url = `${BASE}${path}`;
  const send = () =>
    ctx.http.json<TorboxEnvelope<T>>(url, {
      method: init.method ?? "GET",
      retries: 0,
      headers: headers(ctx.key),
      ...(init.body ? { body: init.body } : {}),
      timeoutMs: init.timeoutMs ?? 22_000,
      signal: ctx.signal,
    });
  // Reserve exactly one slot per HTTP attempt, including cache batches and creates.
  const interval = init.method === "POST" ? 160 : 140;
  await pace(`tb:${ctx.key}`, interval);
  let envelope: TorboxEnvelope<T>;
  try {
    envelope = await send();
  } catch (error) {
    // A create counts against the hourly allowance. Do not replay a rejected POST.
    if (path.startsWith("/usenet/") && error instanceof HttpError && error.status === 429) throw error;
    // TorBox answers 429/503 with `Retry-After`; one short retry keeps a search from failing.
    const retry = error instanceof HttpError ? error.retryAfterMs() : undefined;
    const retriable = error instanceof HttpError && (error.status === 429 || error.status === 503);
    if (!retriable || ctx.signal?.aborted || (retry ?? 0) > 2_000) throw describeError(error, ctx.key);
    await sleep(retry ?? 400, ctx.signal);
    await pace(`tb:${ctx.key}`, interval);
    try {
      envelope = await send();
    } catch (retryError) {
      throw describeError(retryError, ctx.key);
    }
  }
  if (envelope.success === false) {
    throw new Error(`TorBox: ${envelope.detail ?? envelope.error ?? "request failed"}`);
  }
  return (envelope.data ?? envelope) as T;
}

function describeError(error: unknown, key: string): unknown {
  if (!(error instanceof HttpError)) return error;
  if (error.status === 401) {
    rejected.set(shortHash(key, 32), true);
    return new PlaybackAccessError("torbox");
  }
  let parsed: { error?: unknown; detail?: unknown; message?: unknown };
  try {
    parsed = JSON.parse(error.body) as { error?: unknown; detail?: unknown; message?: unknown };
  } catch {
    return error;
  }
  const value = parsed.detail ?? parsed.error ?? parsed.message;
  const apiError = typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : undefined;
  if (!apiError) return error;
  return new HttpError(
    `TorBox: ${apiError} (HTTP ${error.status})`,
    error.status,
    error.body,
    error.url,
    error.headers,
  );
}

async function myList(ctx: DebridContext, id?: string): Promise<TorboxItem[]> {
  const cacheId = cacheKey(["tb-list", ctx.key, id]);
  return listCache.getOrSet(cacheId, id ? 2_000 : 30_000, async () => {
    const url = `/torrents/mylist?bypass_cache=true${id ? `&id=${encodeURIComponent(id)}` : ""}`;
    const data = await request<TorboxItem | TorboxItem[]>(ctx, url, { timeoutMs: 16_000 });
    return Array.isArray(data) ? data : data ? [data] : [];
  });
}

function isReady(item: TorboxItem): boolean {
  const state = (item.download_state ?? "").toLowerCase();
  // TorBox documents that `download_state: completed` is not a reliable completion flag;
  // rely on the explicit presence/finished booleans, or the cached state.
  if (/processing|extracting|unpacking|repairing|verifying|failed|error|missing/.test(state)) return false;
  return (
    item.download_present === true ||
    state === "cached" ||
    (item.download_finished === true && item.download_present !== false)
  );
}

function toCachedFile(file: TorboxFile): CachedFile {
  return {
    ...(file.id !== undefined ? { id: file.id } : {}),
    name: file.name ?? file.short_name ?? "",
    ...(file.size ? { size: file.size } : {}),
  };
}

function filesFrom(item: TorboxItem): CachedFile[] {
  return (item.files ?? []).map(toCachedFile);
}

async function createTorrent(ctx: DebridContext, magnet: string, cachedOnly: boolean): Promise<string | undefined> {
  const form = new FormData();
  form.append("magnet", magnet);
  form.append("seed", "3");
  form.append("allow_zip", "false");
  if (cachedOnly) form.append("add_only_if_cached", "true");
  const data = await request<{ torrent_id?: number; id?: number }>(ctx, "/torrents/createtorrent", {
    method: "POST",
    body: form,
    timeoutMs: 30_000,
  });
  const id = data?.torrent_id ?? data?.id;
  return id !== undefined ? String(id) : undefined;
}

function isNotCached(error: unknown): boolean {
  if (error instanceof HttpError && error.status === 404) return true;
  return /DOWNLOAD_NOT_CACHED|not cached/i.test(error instanceof Error ? error.message : String(error));
}

/**
 * Queue an uncached torrent without waiting. `asynccreatetorrent` returns as soon as TorBox has the
 * metadata, which is what auto-caching needs.
 */
async function createTorrentAsync(ctx: DebridContext, magnet: string): Promise<string | undefined> {
  const form = new FormData();
  form.append("magnet", magnet);
  form.append("seed", "3");
  form.append("allow_zip", "false");
  const data = await request<{ torrent_id?: number; id?: number } | null>(ctx, "/torrents/asynccreatetorrent", {
    method: "POST",
    body: form,
    timeoutMs: 30_000,
  });
  // TorBox documents that this endpoint returns no torrent id; it is fire-and-forget.
  const id = data?.torrent_id ?? data?.id;
  return id !== undefined ? String(id) : undefined;
}

async function waitTorrent(ctx: DebridContext, id: string, deadline: number): Promise<TorboxItem> {
  let last = "";
  let missing = 0;
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw new Error("TorBox resolve aborted");
    const item = (await myList(ctx, id))[0];
    if (!item) {
      // A cached id that is no longer in the account (deleted, or a different token) should fail
      // fast instead of burning the whole resolve budget.
      if (++missing >= 4) throw new Error("TorBox torrent is not in this account");
      await sleep(800, ctx.signal);
      continue;
    }
    missing = 0;
    last = item.download_state ?? "";
    if (isReady(item)) return item;
    if (/error|failed|missing/i.test(last)) throw new Error(`TorBox torrent failed: ${last}`);
    await sleep(900, ctx.signal);
  }
  throw new Error(`TorBox timed out (last state: ${last || "unknown"})`);
}

/** Add a torrent: ask for cached-only first so an uncached release is not queued by accident. */
async function addTorrent(ctx: DebridContext, magnet: string): Promise<string> {
  try {
    const cached = await createTorrent(ctx, magnet, true);
    if (cached) return cached;
  } catch (error) {
    // Only DOWNLOAD_NOT_CACHED (404) falls through to a normal add; auth/rate-limit
    // failures must surface instead of issuing a duplicate request.
    if (!isNotCached(error)) throw error;
  }
  const id = await createTorrent(ctx, magnet, false);
  if (!id) throw new Error("TorBox did not return a torrent id");
  return id;
}

async function requestDownload(
  ctx: DebridContext,
  basePath: "torrents" | "usenet",
  id: string,
  fileId: string,
  appendName: boolean,
): Promise<string> {
  const query = new URLSearchParams({
    token: ctx.key,
    [basePath === "torrents" ? "torrent_id" : "usenet_id"]: id,
    file_id: fileId,
    redirect: "false",
    ...(appendName ? { append_name: "true" } : {}),
    ...(ctx.clientIp ? { user_ip: ctx.clientIp } : {}),
  });
  const data = await request<string | { url?: string }>(ctx, `/${basePath}/requestdl?${query.toString()}`, {
    timeoutMs: 25_000,
  });
  if (typeof data === "string") return data;
  if (data?.url) return data.url;
  throw new Error("TorBox returned no download URL");
}

async function resolveTorrent(
  candidate: Candidate,
  query: SearchQuery,
  ctx: DebridContext,
  opts: DebridResolveOptions,
): Promise<ResolvedLink> {
  const hash = (candidate.infoHash ?? extractHashFromMagnet(candidate.magnet ?? "") ?? "").toLowerCase();
  const magnet =
    candidate.magnet ?? (hash ? `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(candidate.title)}` : undefined);
  if (!hash || !magnet) throw new Error("TorBox needs an info hash or magnet");
  const cacheId = cacheKey(["tb-link", ctx.key, ctx.clientIp, hash, query.season, query.episode, opts.fileHint]);
  const cached = linkCache.get(cacheId);
  if (cached) return cached;

  const deadline = Date.now() + Math.max(12_000, opts.timeoutMs);
  let known: TorboxItem | undefined;
  try {
    known = (await myList(ctx)).find((entry) => entry.hash?.toLowerCase() === hash);
  } catch (error) {
    if (error instanceof PlaybackAccessError) throw error;
    // Do not fall through to a blind add when the account list could not be read: that can
    // create duplicate torrents. Only a cached material id from this process may continue.
    if (!materialCache.get(cacheKey(["tb-mat", ctx.key, hash]))?.id) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`TorBox could not read your torrent list (nothing was added): ${message}`);
    }
  }
  let id = known?.id !== undefined ? String(known.id) : materialCache.get(cacheKey(["tb-mat", ctx.key, hash]))?.id;
  if (!id) {
    id = await addTorrent(ctx, magnet);
    listCache.clear();
    materialCache.set(cacheKey(["tb-mat", ctx.key, hash]), { id });
  }
  if (!id) throw new Error("TorBox could not resolve the torrent id");
  const ready = known && isReady(known) && known.files?.length ? known : await waitTorrent(ctx, id, deadline);
  const files = filesFrom(ready).length ? filesFrom(ready) : (cachedFiles.get(hash) ?? []).map(toCachedFile);
  const picked = pickVideoFile(files, query);
  if (picked?.file.id == null) throw new Error("TorBox torrent contains no video files");
  const url = await requestDownload(ctx, "torrents", id, String(picked.file.id), true);
  const resolved: ResolvedLink = {
    url,
    ...(picked.file.name ? { filename: picked.file.name } : {}),
    ...(picked.file.size ? { size: picked.file.size } : {}),
    provider: "torbox",
  };
  linkCache.set(cacheId, resolved);
  return resolved;
}

// A warm job and multiple player probes can all refer to the same NZB. Share the
// account's download ID, never a signed URL between clients. Do not retain source credentials.
const usenetJobs = createCache<string>({ max: 2000, ttlMs: 6 * 60 * 60_000 });
const usenetPolls = createCache<TorboxItem | undefined>({ max: 1000, ttlMs: 200 });
const usenetPauses = createCache<{ status: 403 | 422 | 429; until: number }>({ max: 2000, ttlMs: 60_000 });

function jobKey(key: string, candidate: Candidate): string {
  return shortHash(JSON.stringify([key, candidate.nzbUrl, candidate.nzbHeaders]), 32);
}

export function torboxUsenetPause(key: string | undefined, candidate: Candidate): UsenetPlaybackError | undefined {
  if (!key || candidate.protocol !== "nzb") return;
  const job = jobKey(key, candidate);
  if (usenetJobs.get(job)) return;
  const pause = usenetPauses.get(shortHash(key, 32)) ?? usenetPauses.get(job);
  if (!pause || pause.until <= Date.now()) return;
  return new UsenetPlaybackError(pause.status, Math.ceil((pause.until - Date.now()) / 1000));
}

function pauseUsenet(key: string, candidate: Candidate, error: HttpError): UsenetPlaybackError {
  let code: unknown;
  try {
    code = JSON.parse(error.body).error;
  } catch {
    /* No provider text is sent to the client. */
  }
  const status = error.status === 429 ? 429 : 403;
  // A specific NZB may be forbidden even when the account can open others.
  const accountWide = status === 429 || code === "PLAN_RESTRICTED_FEATURE";
  const ms = Math.min(24 * 60 * 60_000, Math.max(1000, error.retryAfterMs() ?? (status === 403 ? 300_000 : 60_000)));
  usenetPauses.set(accountWide ? shortHash(key, 32) : jobKey(key, candidate), { status, until: Date.now() + ms }, ms);
  return new UsenetPlaybackError(status, Math.ceil(ms / 1000));
}

async function usenetJob(ctx: DebridContext, candidate: Candidate): Promise<string> {
  const job = jobKey(ctx.key, candidate);
  return usenetJobs.getOrSet(job, 6 * 60 * 60_000, async () => {
    const pause = torboxUsenetPause(ctx.key, candidate);
    if (pause) throw pause;
    const id = await createUsenet(ctx, candidate);
    if (!id) throw new Error("TorBox did not return a usenet id");
    return id;
  });
}

async function createUsenet(ctx: DebridContext, candidate: Candidate): Promise<string | undefined> {
  if (!candidate.nzbUrl) throw new Error("TorBox usenet candidate has no NZB URL");
  const form = new FormData();
  try {
    const nzb = await ctx.http.buffer(candidate.nzbUrl, {
      headers: { ...(candidate.nzbHeaders ?? {}), accept: "application/x-nzb, application/xml, */*" },
      timeoutMs: 25_000,
      signal: ctx.signal,
      publicOnly: true,
    });
    const bytes = new Uint8Array(nzb.data.byteLength);
    bytes.set(nzb.data);
    form.append("file", new Blob([bytes], { type: "application/x-nzb" }), `${candidate.title.slice(0, 60)}.nzb`);
  } catch {
    form.append("link", candidate.nzbUrl);
  }
  form.append("post_processing", "-1");
  const data = await request<{ usenetdownload_id?: number; usenet_id?: number; id?: number }>(
    ctx,
    "/usenet/createusenetdownload",
    { method: "POST", body: form, timeoutMs: 40_000 },
  ).catch((error) => {
    if (error instanceof HttpError && (error.status === 403 || error.status === 429))
      throw pauseUsenet(ctx.key, candidate, error);
    throw error;
  });
  const id = data?.usenetdownload_id ?? data?.usenet_id ?? data?.id;
  return id !== undefined ? String(id) : undefined;
}

function unavailableUsenet(job: string): UsenetPlaybackError {
  const ms = 10 * 60_000;
  usenetJobs.delete(job);
  usenetPauses.set(job, { status: 422, until: Date.now() + ms }, ms);
  return new UsenetPlaybackError(422, ms / 1000);
}

async function waitUsenet(ctx: DebridContext, id: string, deadline: number, job: string): Promise<TorboxItem> {
  let interval = 1000;
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw new Error("TorBox usenet resolve aborted");
    const item = await usenetPolls.getOrSet(cacheKey([job, id]), 200, async () => {
      const data = await request<TorboxItem | TorboxItem[]>(
        ctx,
        `/usenet/mylist?id=${encodeURIComponent(id)}&bypass_cache=true&files=true`,
        { timeoutMs: Math.max(100, Math.min(16_000, deadline - Date.now())) },
      );
      return (Array.isArray(data) ? data : [data]).find((row) => String(row?.id) === id);
    });
    if (item) {
      if (/error|failed|missing/i.test(item.download_state ?? "")) {
        throw unavailableUsenet(job);
      }
      if (isReady(item) && item.files?.length) return item;
    }
    await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), ctx.signal);
    interval = Math.min(3000, interval + 500);
  }
  throw new UsenetPlaybackError(409, 15);
}

async function resolveUsenet(
  candidate: Candidate,
  query: SearchQuery,
  ctx: DebridContext,
  opts: DebridResolveOptions,
): Promise<ResolvedLink> {
  const job = jobKey(ctx.key, candidate);
  const cacheId = JSON.stringify(["tb-usenet", job, ctx.clientIp, query.season, query.episode, opts.fileHint]);
  const cached = linkCache.get(cacheId);
  if (cached) return cached;
  const deadline = Date.now() + opts.timeoutMs;
  const id = await usenetJob(ctx, candidate);
  const ready = await waitUsenet(ctx, id, deadline, job).catch((error) => {
    if (error instanceof HttpError && error.status === 404) usenetJobs.delete(job);
    throw error;
  });
  const picked = pickVideoFile(
    filesFrom(ready).filter((file) => file.id != null && isVideoFile(file.name) && !/\.iso$/i.test(file.name)),
    query,
  );
  if (picked?.file.id == null) throw unavailableUsenet(job);
  const url = await requestDownload(ctx, "usenet", id, String(picked.file.id), true);
  const resolved: ResolvedLink = {
    url,
    ...(picked.file.name ? { filename: picked.file.name } : {}),
    ...(picked.file.size ? { size: picked.file.size } : {}),
    provider: "torbox",
  };
  linkCache.set(cacheId, resolved);
  return resolved;
}

async function requestWebDownload(ctx: DebridContext, id: string, fileId: string): Promise<string> {
  const query = new URLSearchParams({
    token: ctx.key,
    web_id: id,
    file_id: fileId,
    redirect: "false",
    append_name: "true",
    ...(ctx.clientIp ? { user_ip: ctx.clientIp } : {}),
  });
  const data = await request<string | { url?: string }>(ctx, `/webdl/requestdl?${query.toString()}`, {
    timeoutMs: 25_000,
  });
  if (typeof data === "string") return data;
  if (data?.url) return data.url;
  throw new Error("TorBox returned no web download URL");
}

/** Unrestrict a hoster link (FileJoker, K2S, TezFiles…) through TorBox web downloads. */
export async function webDownloadLink(
  ctx: DebridContext,
  link: string,
  timeoutMs = 75_000,
): Promise<ResolvedLink | undefined> {
  // TorBox documents this endpoint as application/x-www-form-urlencoded.
  const form = new URLSearchParams({ link });
  const created = await request<{ webdownload_id?: number; web_id?: number; id?: number }>(
    ctx,
    "/webdl/createwebdownload",
    { method: "POST", body: form, timeoutMs: 40_000 },
  );
  const rawId = created?.webdownload_id ?? created?.web_id ?? created?.id;
  if (rawId === undefined) throw new Error("TorBox did not return a web download id");
  const id = String(rawId);
  const deadline = Date.now() + Math.max(20_000, timeoutMs);
  let last = "";
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw new Error("TorBox web resolve aborted");
    const data = await request<TorboxItem | TorboxItem[]>(
      ctx,
      `/webdl/mylist?id=${encodeURIComponent(id)}&bypass_cache=true`,
      { timeoutMs: 16_000 },
    );
    const item = Array.isArray(data) ? data[0] : data;
    if (item) {
      last = item.download_state ?? "";
      if (isReady(item)) {
        const picked = pickVideoFile(filesFrom(item), { title: "" });
        const file = picked?.file ?? filesFrom(item)[0];
        if (file?.id == null) throw new Error("TorBox web download contains no files");
        const url = await requestWebDownload(ctx, id, String(file.id));
        return {
          url,
          ...(file.name ? { filename: file.name } : {}),
          ...(file.size ? { size: file.size } : {}),
          provider: "torbox",
        };
      }
      if (/error|failed|missing/i.test(last)) throw new Error(`TorBox web download failed: ${last}`);
    }
    await sleep(900, ctx.signal);
  }
  throw new Error(`TorBox web download timed out (last state: ${last || "unknown"})`);
}

export const torboxProvider: DebridProvider = {
  id: "torbox",
  label: "TorBox",
  supportsTorrent: true,
  supportsUsenet: true,
  supportsCacheCheck: true,
  async warm(candidate, ctx) {
    if (candidate.protocol === "nzb") {
      if (!candidate.nzbUrl) return;
      await usenetJob(ctx, candidate);
      listCache.clear();
      return;
    }
    if (candidate.protocol !== "torrent") return;
    const hash = (candidate.infoHash ?? extractHashFromMagnet(candidate.magnet ?? "") ?? "").toLowerCase();
    const magnet =
      candidate.magnet ?? (hash ? `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(candidate.title)}` : undefined);
    if (!hash || !magnet) return;
    const id = await createTorrentAsync(ctx, magnet);
    if (id) materialCache.set(cacheKey(["tb-mat", ctx.key, hash]), { id });
    listCache.clear();
  },
  async library(ctx) {
    return (await myList(ctx))
      .filter((item) => isReady(item) && item.name)
      .map((item) => ({ name: item.name as string, ...(item.hash ? { hash: item.hash.toLowerCase() } : {}) }));
  },
  async checkCached(hashes, ctx): Promise<Map<string, CachedResult>> {
    const out = new Map<string, CachedResult>();
    if (!hashes.length) return out;
    for (let i = 0; i < hashes.length; i += 50) {
      if (ctx.signal?.aborted) break;
      const batch = hashes.slice(i, i + 50);
      try {
        const data = await request<
          Array<{ hash?: string; files?: TorboxFile[] }> | Record<string, { files?: TorboxFile[] } | null> | null
        >(ctx, `/torrents/checkcached?hash=${encodeURIComponent(batch.join(","))}&format=list&list_files=true`, {
          timeoutMs: 9_000,
        });
        if (Array.isArray(data)) {
          for (const item of data) {
            if (!item.hash) continue;
            const hash = item.hash.toLowerCase();
            if (item.files?.length) cachedFiles.set(hash, item.files);
            out.set(hash, {
              cached: true,
              ...(item.files?.length ? { files: item.files.map(toCachedFile) } : {}),
            });
          }
        } else if (data && typeof data === "object") {
          for (const [rawHash, value] of Object.entries(data)) {
            if (!value || typeof value !== "object") continue;
            const hash = rawHash.toLowerCase();
            if (value.files?.length) cachedFiles.set(hash, value.files);
            out.set(hash, {
              cached: true,
              ...(value.files?.length ? { files: value.files.map(toCachedFile) } : {}),
            });
          }
        }
        // Only a completed check can establish a negative result for the account memo.
        for (const hash of batch) if (!out.has(hash.toLowerCase())) out.set(hash, { cached: false });
      } catch (error) {
        ctx.logger.debug({ err: String(error) }, "TorBox cache check failed");
        break;
      }
    }

    return out;
  },
  async resolve(candidate, query, ctx, opts): Promise<ResolvedLink> {
    if (candidate.protocol !== "nzb") return resolveTorrent(candidate, query, ctx, opts);
    try {
      return await resolveUsenet(candidate, query, ctx, opts);
    } catch (error) {
      // Read or link limits must not block unrelated submissions. Keep the existing job.
      if (error instanceof HttpError && (error.status === 429 || error.status === 403)) {
        throw new UsenetPlaybackError(
          error.status,
          error.status === 429 ? Math.max(1, Math.ceil((error.retryAfterMs() ?? 60000) / 1000)) : undefined,
        );
      }
      throw error;
    }
  },
};

export function resetTorboxCachesForTests(): void {
  rejected.clear();
  usenetPauses.clear();
  usenetJobs.clear();
  usenetPolls.clear();
  linkCache.clear();
  materialCache.clear();
  listCache.clear();
  cachedFiles.clear();
}

export { isVideoFile };
