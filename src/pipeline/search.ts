import { containsArabic } from "../core/arabic.js";
import { resolveFilters, UNBOUNDED_SOURCE_LIMIT } from "../core/config.js";
import { rankCandidates } from "../core/scoring.js";
import type { HttpClient } from "../core/http.js";
import { parseReleaseName } from "../core/title.js";
import type { Candidate, Config, Logger, SearchQuery } from "../core/types.js";
import { sleep, uniqueBy } from "../core/util.js";
import { checkCachedForCandidates, createDebridProviders } from "../debrid/index.js";
import { libraryCandidates } from "../debrid/library.js";
import { scheduleWarmCache } from "../debrid/warm.js";
import { buildAdultProviders, buildSources } from "../sources/index.js";
import type { AdultScene, SourceContext } from "../sources/types.js";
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
}

interface SourceCall {
  source: ReturnType<typeof buildSources>[number];
  query: SearchQuery;
}

/** Public torrent indexes are best-effort; don't let a slow/blocked site hold the response. */
const PUBLIC_SOURCE_IDS = new Set(["apibay", "knaben", "bitsearch", "yts", "eztv", "torrentscsv", "nyaa", "archive"]);
export const PUBLIC_SOURCE_BUDGET_MS = 2_500;
export const SOURCE_BUDGET_MS = 7_500;
export const EASYNEWS_BUDGET_MS = 5_000;
export const ARABIC_SOURCE_BUDGET_MS = 10_000;
export const ARABIC_EASYNEWS_BUDGET_MS = 9_000;

export function sourceBudgetMs(sourceId: string, arabicFocus = false): number {
  if (sourceId === "easynews") return arabicFocus ? ARABIC_EASYNEWS_BUDGET_MS : EASYNEWS_BUDGET_MS;
  if (arabicFocus && (sourceId === "arabp2p" || sourceId.startsWith("newznab:"))) {
    return ARABIC_SOURCE_BUDGET_MS;
  }
  return PUBLIC_SOURCE_IDS.has(sourceId) || sourceId.startsWith("torznab:")
    ? PUBLIC_SOURCE_BUDGET_MS
    : SOURCE_BUDGET_MS;
}

/** Race a source against its budget and abort its HTTP requests when the budget runs out. */
export async function withSourceBudget<T>(task: Promise<T>, controller: AbortController, budgetMs: number): Promise<T> {
  let rejectDeadline: ((reason: Error) => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    rejectDeadline = reject;
  });
  const timer = setTimeout(() => {
    controller.abort();
    rejectDeadline?.(new Error("source search timed out"));
  }, budgetMs);
  timer.unref?.();
  try {
    return await Promise.race([task, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function sourceCalls(sources: ReturnType<typeof buildSources>, query: SearchQuery, opts: CollectOptions): SourceCall[] {
  const calls: SourceCall[] = [];
  const movieQuery: SearchQuery = { ...query, type: "movie" };
  const seriesQuery: SearchQuery = { ...query, type: "series" };
  const wantsEpisode = query.season !== undefined || query.episode !== undefined;
  for (const source of sources) {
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
    query.adult === true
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
  const arabicFocus =
    query.arabicAudio === true ||
    containsArabic(query.title) ||
    (query.altTitles ?? []).some((title) => containsArabic(title));
  const settled = await Promise.allSettled(
    calls.map(async ({ source, query: sourceQuery }) => {
      const started = performance.now();
      const controller = new AbortController();
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
      const callCtx: SourceContext = { ...sourceCtx, signal };
      try {
        const found = await withSourceBudget(
          source.search(sourceQuery, callCtx, perSourceLimit),
          controller,
          sourceBudgetMs(source.id, arabicFocus),
        );
        recordSource(source.id, performance.now() - started, true);
        return found;
      } catch (error) {
        recordSource(source.id, performance.now() - started, false);
        throw error;
      }
    }),
  );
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
export async function runSearch(config: Config, query: SearchQuery, ctx: SearchContext): Promise<Candidate[]> {
  const filters = resolveFilters(config);
  const candidates = await collectCandidates(config, query, ctx);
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
  const ranked = rankCandidates(candidates, query, config);
  // Hand the best uncached releases to the user's own debrid account in the background; a later
  // search for the same title then finds them cached.
  if (ranked.length && query.title) scheduleWarmCache(config, ranked, ctx);
  return ranked;
}

export { sceneToCandidate };
