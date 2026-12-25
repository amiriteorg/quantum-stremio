import { createHash } from "node:crypto";
import { cacheKey, createCache } from "../core/cache.js";
import { configuredDebrids } from "../core/config.js";
import type { CachedResult, Candidate, Config, DebridId, Logger, ResolvedLink, SearchQuery } from "../core/types.js";
import { uniqueBy } from "../core/util.js";
import { allDebridProvider, unlockWebLink } from "./alldebrid.js";
import { debridLinkProvider, addWebLink } from "./debridlink.js";
import { offcloudProvider, extractWebLink } from "./offcloud.js";
import { realDebridProvider, unrestrictWebLink } from "./realdebrid.js";
import { torboxProvider, webDownloadLink } from "./torbox.js";
import { premiumizeProvider, premiumizeWebLink } from "./premiumize.js";
import { supportsCandidate, type DebridContext, type DebridProvider } from "./types.js";
import type { HttpClient } from "../core/http.js";

const PROVIDERS: Record<DebridId, DebridProvider> = {
  realdebrid: realDebridProvider,
  torbox: torboxProvider,
  alldebrid: allDebridProvider,
  debridlink: debridLinkProvider,
  offcloud: offcloudProvider,
  premiumize: premiumizeProvider,
};

export function createDebridProviders(config: Config): DebridProvider[] {
  return configuredDebrids(config)
    .map((id) => PROVIDERS[id])
    .filter((provider): provider is DebridProvider => Boolean(provider));
}

export function providerFor(id: DebridId): DebridProvider {
  return PROVIDERS[id];
}

export interface CacheCheckOptions {
  timeoutMs: number;
  clientIp?: string;
  baseUrl: string;
  signal?: AbortSignal;
}

/**
 * Short-TTL per-account cache of provider cache checks. Repeated searches for the same title hit
 * provider APIs far less often (RD/TorBox/Debrid-Link rate limits), while positive results live a
 * little longer than negative ones so newly warmed releases become visible quickly. Scoped by
 * provider and a hash of the account key; never shared across accounts.
 */
const cacheCheckMemo = createCache<boolean>({ max: 50_000, ttlMs: 60_000 });
const CACHE_CHECK_POSITIVE_TTL_MS = 2 * 60_000;
const CACHE_CHECK_NEGATIVE_TTL_MS = 45_000;

function cacheCheckMemoKey(providerId: DebridId, key: string, hash: string): string {
  const account = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return cacheKey(["cc", providerId, account, hash.toLowerCase()]);
}

/** Test hook. */
export function resetCacheCheckMemoForTests(): void {
  cacheCheckMemo.clear();
}

export async function checkCachedForCandidates(
  candidates: Candidate[],
  providers: DebridProvider[],
  config: Config,
  ctx: DebridContext,
  timeoutMs: number,
): Promise<void> {
  const hashes = uniqueBy(
    candidates
      .filter((candidate) => candidate.protocol === "torrent" && candidate.infoHash)
      .map((candidate) => candidate.infoHash as string),
    (hash) => hash,
  );
  if (!hashes.length) return;
  const eligible = providers.filter((provider) => provider.supportsCacheCheck && provider.supportsTorrent);
  if (!eligible.length) return;

  const results = await Promise.allSettled(
    eligible.map(async (provider) => {
      const key = config.debrid[provider.id];
      if (!key) return { id: provider.id, map: new Map<string, CachedResult>() };
      const map = new Map<string, CachedResult>();
      const pending: string[] = [];
      for (const hash of hashes) {
        const memo = cacheCheckMemo.get(cacheCheckMemoKey(provider.id, key, hash));
        if (memo === undefined) pending.push(hash);
        else map.set(hash, { cached: memo });
      }
      if (pending.length) {
        const signal = ctx.signal
          ? AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs);
        const fresh = await provider.checkCached(pending, { ...ctx, key, signal });
        for (const [hash, result] of fresh) {
          map.set(hash, result);
          cacheCheckMemo.set(
            cacheCheckMemoKey(provider.id, key, hash),
            Boolean(result.cached),
            result.cached ? CACHE_CHECK_POSITIVE_TTL_MS : CACHE_CHECK_NEGATIVE_TTL_MS,
          );
        }
      }
      return { id: provider.id, map };
    }),
  );

  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const [hash, cached] of result.value.map) {
      if (!cached.cached) continue;
      for (const candidate of candidates) {
        if (candidate.infoHash?.toLowerCase() !== hash.toLowerCase()) continue;
        candidate.cachedBy = [...new Set([...(candidate.cachedBy ?? []), result.value.id])];
      }
    }
  }
}

/** The provider order used for a stream: cached providers first, then config order. */
export function providerChain(candidate: Candidate, providers: DebridProvider[]): DebridId[] {
  const eligible = providers.filter((provider) => supportsCandidate(provider, candidate));
  const cached = new Set(candidate.cachedBy ?? []);
  return [
    ...eligible.filter((provider) => cached.has(provider.id)).map((provider) => provider.id),
    ...eligible.filter((provider) => !cached.has(provider.id)).map((provider) => provider.id),
  ];
}

export async function resolveWithFallback(
  config: Config,
  candidate: Candidate,
  query: SearchQuery,
  chain: DebridId[],
  ctx: DebridContext,
  timeoutMs: number,
): Promise<ResolvedLink> {
  if (!chain.length) throw new Error("No debrid provider supports this result");
  const deadline = Date.now() + Math.max(5_000, timeoutMs);
  let lastError: unknown;
  for (const id of chain) {
    const remaining = deadline - Date.now();
    if (remaining <= 1_000) break;
    const provider = PROVIDERS[id];
    const key = config.debrid[id];
    if (!provider || !key) continue;
    try {
      const resolved = await provider.resolve(
        candidate,
        query,
        { ...ctx, key },
        {
          timeoutMs: Math.min(remaining, 65_000),
        },
      );
      return resolved;
    } catch (error) {
      lastError = error;
      ctx.logger.warn(
        {
          provider: id,
          candidate: candidate.title.slice(0, 100),
          err: error instanceof Error ? error.message : String(error),
        },
        "debrid resolve failed",
      );
    }
  }
  throw lastError instanceof Error ? lastError : new Error("All debrid providers failed");
}

export interface WebUnrestrictContext {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  clientIp?: string;
  signal?: AbortSignal;
}

/**
 * Unrestrict a file-hoster link (FileJoker, K2S, TezFiles…) using the first
 * configured debrid service that supports it. This is what lets debrid-only
 * users stream premium file hosts without a hoster account.
 */
export async function unrestrictWithDebrid(
  link: string,
  config: Config,
  ctx: WebUnrestrictContext,
  preferred: readonly DebridId[] = [],
): Promise<ResolvedLink | undefined> {
  const ids = configuredDebrids(config);
  // Providers that list this host go first: a web-download provider earlier in the visitor's
  // order must not spend a minute polling for a link another provider opens instantly.
  const order = preferred.length
    ? [...ids.filter((id) => preferred.includes(id)), ...ids.filter((id) => !preferred.includes(id))]
    : ids;
  for (const id of order) {
    const key = config.debrid[id];
    if (!key) continue;
    const debridCtx: DebridContext = { ...ctx, key };
    try {
      const resolved =
        id === "realdebrid"
          ? await unrestrictWebLink(debridCtx, link)
          : id === "alldebrid"
            ? await unlockWebLink(debridCtx, link)
            : id === "debridlink"
              ? await addWebLink(debridCtx, link)
              : id === "offcloud"
                ? await extractWebLink(debridCtx, link)
                : id === "premiumize"
                  ? await premiumizeWebLink(debridCtx, link)
                  : await webDownloadLink(debridCtx, link);
      if (resolved?.url) return resolved;
    } catch (error) {
      ctx.logger.debug(
        {
          provider: id,
          link: link.slice(0, 120),
          err: error instanceof Error ? error.message : String(error),
        },
        "debrid hoster unrestrict failed",
      );
    }
  }
  return undefined;
}

export type { DebridProvider, DebridContext };
export { providerBadge, providerLabel, supportsCandidate } from "./types.js";
