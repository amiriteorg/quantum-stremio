import { torboxUsenetPause } from "./torbox.js";
import { createCache } from "../core/cache.js";
import { resolveFilters, resolvePlayback } from "../core/config.js";
import type { HttpClient } from "../core/http.js";
import { shortHash } from "../core/tokens.js";
import type { Candidate, Config, Logger } from "../core/types.js";
import { createDebridProviders } from "./index.js";
import { supportsCandidate, type DebridProvider } from "./types.js";

/**
 * Auto-cache: when a search turns up releases the user's debrid accounts do not have yet, hand the
 * best few to every configured account that can fetch them (Real-Debrid, TorBox, AllDebrid,
 * Debrid-Link, Premiumize, Offcloud). The next search (and the next episode) then finds them
 * cached, which is what makes "cached first" actually pay off.
 *
 * Bounded: a few releases per search, once per release per account (a failed attempt is retried on
 * a later search), never when the user asked for cached results only, and never for a protocol the
 * provider cannot fetch.
 */

export interface WarmContext {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  clientIp?: string;
  signal?: AbortSignal;
}

const MAX_CONCURRENT = 2;
let running = 0;
const queue: Array<() => Promise<void>> = [];
const recent = createCache<true>({ max: 4000, ttlMs: 6 * 60 * 60_000 });

function pump(): void {
  while (running < MAX_CONCURRENT && queue.length) {
    const job = queue.shift();
    if (!job) break;
    running += 1;
    void job().finally(() => {
      running -= 1;
      pump();
    });
  }
}

function releaseKey(candidate: Candidate): string {
  return (candidate.infoHash ?? candidate.nzbUrl ?? candidate.key).toLowerCase();
}

/** "provider:account:release": one user's warm never hides another user's on a shared server. */
function warmKey(provider: DebridProvider, config: Config, candidate: Candidate): string {
  const account = shortHash(config.debrid[provider.id] ?? "", 12);
  return `${provider.id}:${account}:${releaseKey(candidate)}`;
}

/**
 * Queue the best uncached torrents for caching and return how many were queued. Candidate objects
 * are marked `warming` so the stream list can say so.
 */
export function scheduleWarmCache(
  config: Config,
  candidates: Candidate[],
  ctx: WarmContext,
  limitOverride?: number,
): number {
  const playback = resolvePlayback(config);
  if (playback.autoCache === false) return 0;
  if (resolveFilters(config).requireCached) return 0;
  const limit = Math.max(0, Math.min(20, limitOverride ?? playback.autoCacheLimit));
  if (!limit) return 0;
  const providers = createDebridProviders(config).filter(
    (provider) => Boolean(config.debrid[provider.id]) && Boolean(provider.warm),
  );
  if (!providers.length) return 0;

  let releases = 0;
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (releases >= limit) break;
    if (candidate.protocol === "torrent" && !candidate.infoHash) continue;
    if (candidate.protocol === "nzb" && !candidate.nzbUrl) continue;
    if (candidate.protocol !== "torrent" && candidate.protocol !== "nzb") continue;
    // Cache the release on every configured account that can fetch it: whichever service is ready
    // first serves the stream, and the rest keep it in their cloud for later. Providers that
    // already report the release cached are skipped, the others still get it. NZBs go to the
    // Usenet-capable providers (TorBox, Offcloud); the others skip them via supportsCandidate.
    let queuedForCandidate = 0;
    for (const provider of providers) {
      if (!provider.warm || !supportsCandidate(provider, candidate)) continue;
      if (candidate.cachedBy?.includes(provider.id)) continue;
      if (provider.id === "torbox" && candidate.protocol === "nzb") {
        // Reserve limited NZB submissions for explicit plays by default.
        if (config.playback?.autoCache !== true || torboxUsenetPause(config.debrid.torbox, candidate)) continue;
      }
      const key = warmKey(provider, config, candidate);
      if (seen.has(key) || recent.get(key)) continue;
      seen.add(key);
      recent.set(key, true);
      queuedForCandidate += 1;
      queue.push(() => runWarm(provider, candidate, config, ctx, key));
      pump();
    }
    if (queuedForCandidate > 0) {
      candidate.warming = true;
      releases += 1;
    }
  }
  return releases;
}

async function runWarm(
  provider: DebridProvider,
  candidate: Candidate,
  config: Config,
  ctx: WarmContext,
  key: string,
): Promise<void> {
  try {
    await provider.warm?.(candidate, {
      http: ctx.http,
      logger: ctx.logger,
      key: config.debrid[provider.id] ?? "",
      baseUrl: ctx.baseUrl,
      signal: AbortSignal.timeout(45_000),
      ...(ctx.clientIp ? { clientIp: ctx.clientIp } : {}),
    });
  } catch (error) {
    // Let a later search retry a failed hand-off instead of waiting out the six-hour window.
    recent.delete(key);
    ctx.logger.debug(
      { provider: provider.id, title: candidate.title.slice(0, 80), err: String(error) },
      "auto-cache failed",
    );
  }
}

export function resetWarmCacheForTests(): void {
  recent.clear();
  running = 0;
}
