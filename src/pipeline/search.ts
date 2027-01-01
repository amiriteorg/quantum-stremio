import { torboxUsenetPause } from "../debrid/torbox.js";
import { createCache, type TtlCache } from "../core/cache.js";
import { resolveFilters, UNBOUNDED_SOURCE_LIMIT } from "../core/config.js";
import { rankCandidates } from "../core/scoring.js";
import type { HttpClient } from "../core/http.js";
import { parseReleaseName } from "../core/title.js";
import type { Candidate, Config, Logger, SearchQuery } from "../core/types.js";
import { sleep, uniqueBy } from "../core/util.js";
import { checkCachedForCandidates, createDebridProviders } from "../debrid/index.js";
import { libraryCandidates } from "../debrid/library.js";
import { scheduleWarmCache } from "../debrid/warm.js";
import { buildAdultProviders, buildSources, isPublicTorrentSource } from "../sources/index.js";
import type { AdultScene, SourceContext } from "../sources/types.js";
import { apibaySource, withApibayCooldown } from "../sources/torrent/apibay.js";
import { recordSource } from "./source-stats.js";

export interface SearchContext {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  clientIp?: string;
  signal?: AbortSignal;
}

function sceneToCandidate(scene: AdultScene, sourceLabel: string): Candidate | undefined {
  const url = scene.webUrl ?? scene.url;
  if (scene.protocol !== "web" || !url) return undefined;
  const parsed = parseReleaseName(scene.title);
  const siteLabel = scene.site ?? scene.extractor;
  return {
    key: `web:${url}`,
    title: scene.title,
    parsed: { ...parsed, adult: true },
    protocol: "web",
    sourceId: "web",
    sourceLabel: siteLabel ?? sourceLabel,
    webUrl: url,
    ...(scene.extractor ? { webExtractor: scene.extractor } : {}),
    adult: true,
    ...(siteLabel ? { site: siteLabel } : {}),
    ...(scene.poster ? { poster: scene.poster } : {}),
    ...(scene.background ? { background: scene.background } : {}),
    ...(scene.description ? { description: scene.description } : {}),
    ...(scene.performers.length ? { performers: scene.performers } : {}),
    ...(scene.site ? { site: scene.site } : {}),
    ...(scene.tags.length ? { tags: scene.tags } : {}),
    metadataId: scene.id,
    ...(scene.year ? { year: scene.year } : {}),
  };
}

export interface CollectOptions {
  /**
   * For search UIs that do not make the visitor choose films or series: call every source once
   * with the media type it supports (series when it only takes series, the episode-aware series
   * query when an episode was requested, otherwise films). Universal sources are not called twice.
   */
  allTypes?: boolean;
  /** Torrent/NZB catalog rows cannot display direct or file-host links. */
  releasesOnly?: boolean;
  /** The calling catalog has already collected its tube scenes. */
  skipTube?: boolean;
}

interface SourceCall {
  source: ReturnType<typeof buildSources>[number];
  query: SearchQuery;
}

function sourceCalls(sources: ReturnType<typeof buildSources>, query: SearchQuery, opts: CollectOptions): SourceCall[] {
  const calls: SourceCall[] = [];
  const movieQuery: SearchQuery = { ...query, type: "movie" };
  const seriesQuery: SearchQuery = { ...query, type: "series" };
  const wantsEpisode = query.season !== undefined || query.episode !== undefined;
  for (const source of sources) {
    if (opts.releasesOnly && source.protocol === "web") continue;
    if (source.adultOnly && query.adult !== true) continue;
    if (!opts.allTypes) {
      if (source.supports(query)) calls.push({ source, query });
      continue;
    }
    const movieOk = source.supports(movieQuery);
    const seriesOk = source.supports(seriesQuery);
    if (!movieOk && !seriesOk) continue;
    const chosen = wantsEpisode && seriesOk ? seriesQuery : movieOk ? movieQuery : seriesQuery;
    calls.push({ source, query: chosen });
  }
  return calls;
}

const PUBLIC_SEARCH_MS = 60_000;
const publicSearches = new WeakMap<HttpClient, TtlCache<Candidate[]>>();

async function searchSource({ source, query }: SourceCall, ctx: SourceContext, limit: number): Promise<Candidate[]> {
  const measuredSearch = async () => {
    const started = performance.now();
    try {
      const found = await source.search(query, ctx, limit);
      recordSource(source.id, performance.now() - started, true);
      return found;
    } catch (error) {
      recordSource(source.id, performance.now() - started, false);
      throw error;
    }
  };
  const fetchResults = source === apibaySource ? () => withApibayCooldown(ctx, measuredSearch) : measuredSearch;
  // Never tie another request to a caller's cancellation or retain oversized searches.
  if (ctx.signal || limit > 100 || !isPublicTorrentSource(source)) return fetchResults();
  let cache = publicSearches.get(ctx.http);
  if (!cache) {
    cache = createCache({ max: 256, ttlMs: PUBLIC_SEARCH_MS });
    publicSearches.set(ctx.http, cache);
  }
  const key = JSON.stringify([source.id, query, limit]);
  // Ranking and debrid checks mutate candidates. Even the first caller needs its own copy.
  return structuredClone(await cache.getOrSet(key, PUBLIC_SEARCH_MS, fetchResults));
}

export async function collectCandidates(
  config: Config,
  query: SearchQuery,
  ctx: SearchContext,
  opts: CollectOptions = {},
): Promise<Candidate[]> {
  const filters = resolveFilters(config);
  const perSourceLimit = filters.maxPerSource > 0 ? filters.maxPerSource : UNBOUNDED_SOURCE_LIMIT;
  const sourceCtx: SourceContext = {
    config,
    http: ctx.http,
    logger: ctx.logger,
    baseUrl: ctx.baseUrl,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  };
  const calls = sourceCalls(buildSources(config), query, opts);
  // Adult queries also search the tube sites (yt-dlp) — in parallel with the other sources, behind
  // a hard deadline: the fan-out can run a minute cold, and a stream request must answer within the
  // search budget. Whatever finishes late still lands in the provider's 8-minute search cache.
  const tubeScenes: Promise<AdultScene[]> =
    query.adult && !opts.releasesOnly && !opts.skipTube
      ? (async () => {
          const web = buildAdultProviders(config).find((provider) => provider.id === "web");
          if (!web) return [];
          try {
            return await Promise.race([
              web.search(query.title, sourceCtx, 12).catch((error) => {
                ctx.logger.debug({ err: String(error) }, "adult web search failed");
                return [] as AdultScene[];
              }),
              sleep(10_000).then(() => [] as AdultScene[]),
            ]);
          } catch (error) {
            ctx.logger.debug({ err: String(error) }, "adult web search failed");
            return [];
          }
        })()
      : Promise.resolve([]);
  // The visitor's own debrid libraries (opt-in via `library: true`) join the search as already
  // cached releases, so content they already downloaded can play without waiting on a download.
  const library: Promise<Candidate[]> =
    config.library === true
      ? libraryCandidates(config, query, {
          http: ctx.http,
          logger: ctx.logger,
          baseUrl: ctx.baseUrl,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }).catch((error) => {
          ctx.logger.debug({ err: String(error) }, "library search failed");
          return [] as Candidate[];
        })
      : Promise.resolve([]);
  const settled = await Promise.allSettled(calls.map((call) => searchSource(call, sourceCtx, perSourceLimit)));
  const candidates: Candidate[] = [];
  settled.forEach((result, index) => {
    const call = calls[index];
    if (result.status === "fulfilled") {
      candidates.push(...result.value);
    } else {
      ctx.logger.debug({ source: call?.source.id, err: String(result.reason) }, "source search failed");
    }
  });

  for (const scene of await tubeScenes) {
    const candidate = sceneToCandidate(scene, "Stream");
    if (candidate) candidates.push(candidate);
  }
  for (const candidate of await library) candidates.push(candidate);

  return uniqueBy(candidates, (candidate) => candidate.key);
}

/** Full search: fan out, cache-check, rank. */
export async function runSearch(
  config: Config,
  query: SearchQuery,
  ctx: SearchContext,
  opts: CollectOptions = {},
): Promise<Candidate[]> {
  const filters = resolveFilters(config);
  const candidates = await collectCandidates(config, query, ctx, opts);
  const providers = createDebridProviders(config);
  if (providers.length && candidates.length) {
    await checkCachedForCandidates(
      candidates,
      providers,
      config,
      {
        http: ctx.http,
        logger: ctx.logger,
        key: "",
        baseUrl: ctx.baseUrl,
        ...(ctx.clientIp ? { clientIp: ctx.clientIp } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
      filters.cacheCheckTimeoutMs,
    );
  }
  const eligible = config.debrid.offcloud
    ? candidates
    : candidates.filter(
        (candidate) =>
          candidate.protocol !== "nzb" || (config.debrid.torbox && !torboxUsenetPause(config.debrid.torbox, candidate)),
      );
  const ranked = rankCandidates(eligible, query, config);
  // Hand the best uncached releases to the user's own debrid account in the background; a later
  // search for the same title then finds them cached.
  if (ranked.length && query.title) scheduleWarmCache(config, ranked, ctx);
  return ranked;
}

export { sceneToCandidate };
