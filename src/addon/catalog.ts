import { createCache } from "../core/cache.js";
import { listItems, listKey, listMetas } from "../meta/lists.js";
import { sleep, truncate } from "../core/util.js";
import type { AddonMeta, Candidate, Config, Logger, MediaType } from "../core/types.js";
import type { HttpClient } from "../core/http.js";
import { topCinemeta, searchCinemeta, discoverCinemeta } from "../meta/cinemeta.js";
import { animeMovies, searchAnime, seasonAnime, trendingAnime } from "../meta/anilist.js";
import { adultEnabled, adultSites, animeEnabled, configuredDebrids, fileCatalogsEnabled } from "../core/config.js";
import { adultTagLine, detectAdultRelease } from "../core/adult-detect.js";
import { containsArabic } from "../core/arabic.js";
import { queryMatches } from "../core/title.js";
import { alternativeTitles } from "../meta/elcinema.js";
import type { AdultScene, SourceContext } from "../sources/types.js";
import { buildAdultProviders, metadataProviders } from "../sources/index.js";
import {
  indexedRecent,
  isSafeCandidate,
  pornddRecent,
  recentTitleKey,
  searchAdultIndexOnly,
  searchFilesWithIndex,
} from "../sources/files/index.js";
import { looksMainstream } from "../sources/files/safety.js";
import { posterQueryFor } from "../server/posters.js";
import { archiveSource } from "../sources/torrent/archive.js";
import { runSearch } from "../pipeline/search.js";
import { previewProxyUrl, proxyAddonImage } from "../core/images.js";
import { hasHostPreview } from "../sources/hosters/previews.js";
import { hosterPlayable } from "../sources/hosters/index.js";
import { listWebdavVideos } from "../sources/files/webdav.js";
import { browseTubeScenes } from "../sources/adult/web.js";
import { packReleaseMeta } from "./ids.js";
import { libraryMetas } from "./library.js";

export interface CatalogDeps {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  clientIp?: string;
  signal?: AbortSignal;
}

export interface CatalogExtra {
  search?: string;
  genre?: string;
  skip?: number;
}

/** Does this link have any account that could open a premium hoster? */
function hasStreamAccounts(config: Config): boolean {
  return configuredDebrids(config).length > 0 || Object.keys(config.files?.hosters ?? {}).length > 0;
}

/** One row per adult release, across metadata providers and file mirrors. */
function adultMetaKey(name: string): string {
  return recentTitleKey(name) || name.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Genre pills that name a hoster; the rest of `FILE_GENRES` are content or quality words. */
const FILE_GENRE_HOSTER: Record<string, string> = {
  FileJoker: "filejoker",
  K2S: "keep2share",
  TezFiles: "tezfiles",
  Rapidgator: "rapidgator",
  Nitroflare: "nitroflare",
  DDownload: "ddownload",
  "1Fichier": "1fichier",
  GoFile: "gofile",
  Bunkr: "bunkr",
  Turbo: "turbo",
  "Turbo.cr": "turbo",
  Mega: "mega",
  MediaFire: "mediafire",
  FileFactory: "filefactory",
};

/** Genre pills that filter the release instead of its title text. */
const FILE_GENRE_QUALITY: Record<string, string> = {
  "4K": "2160p",
  "1080p": "1080p",
  "720p": "720p",
};

const FILE_GENRE_KIND: Record<string, "movie" | "series"> = {
  TV: "series",
  Films: "movie",
};

/** Curated adult feed: vlogs, behind-the-scenes and tender/romantic scenes. */
const ADULT_VLOG_GROUPS: Record<string, { tube: string[]; index: string[] }> = {
  Vlog: { tube: ["vlog", "amateur vlog", "day in my life"], index: ["vlog", "vlogging", "amateur"] },
  "Behind the Scenes": {
    tube: ["behind the scenes", "bts", "making of"],
    index: ["behind the scenes", "bts", "making of"],
  },
  Tender: {
    tube: ["tender", "romantic", "passionate", "intimate"],
    index: ["tender", "romantic", "passionate", "intimate", "softcore"],
  },
};

const vlogCache = createCache<AddonMeta[]>({ max: 40, ttlMs: 10 * 60_000 });

/** Read the browse-row filters a genre pill asks for, and any word to add to a text search. */
function fileGenreFilter(genre: string | undefined): {
  hoster?: string;
  word?: string;
  quality?: string;
  kind?: "movie" | "series";
  extraTerms?: string[];
} {
  if (!genre) return {};
  const hoster = FILE_GENRE_HOSTER[genre];
  if (hoster) return { hoster };
  const quality = FILE_GENRE_QUALITY[genre];
  if (quality) return { quality };
  const kind = FILE_GENRE_KIND[genre];
  if (kind) return { kind };
  return { word: genre, extraTerms: [genre] };
}

export function sceneToMeta(scene: AdultScene): AddonMeta {
  const rating = scene.rating ? Math.min(10, scene.rating > 10 ? scene.rating / 10 : scene.rating) : undefined;
  const site = scene.site ?? scene.extractor;
  const genres = [...new Set(["Adult", ...(site ? [site] : []), ...scene.tags])].slice(0, 6);
  return {
    id: scene.id,
    type: "movie",
    name: scene.title,
    ...(scene.poster ? { poster: scene.poster } : {}),
    ...(scene.background ? { background: scene.background } : {}),
    ...(scene.description ? { description: truncate(scene.description, 600) } : {}),
    ...(scene.year ? { year: String(scene.year) } : {}),
    ...(scene.date && /^\d{4}-\d{2}-\d{2}$/.test(scene.date) ? { released: `${scene.date}T00:00:00.000Z` } : {}),
    ...(scene.durationMinutes ? { runtime: `${scene.durationMinutes} min` } : {}),
    ...(scene.performers.length ? { cast: scene.performers } : {}),
    genres,
    ...(rating ? { imdbRating: rating.toFixed(1) } : {}),
    ...(scene.url ? { website: scene.url } : {}),
    ...(scene.url ? { links: [{ name: site ?? "Source", category: "studio", url: scene.url }] } : {}),
    ...(scene.trailer ? { trailerStreams: [{ title: "Trailer", url: scene.trailer }] } : {}),
    behaviorHints: { adult: true },
  };
}

/**
 * Fill missing art and cast on indexed adult rows from the metadata providers. Only a handful of
 * rows per page are looked up, and the provider caches answers by title, so a browse page never
 * turns into dozens of API calls.
 */
async function enrichAdultCandidates(
  candidates: Candidate[],
  config: Config,
  deps: CatalogDeps,
  max = 8,
): Promise<Candidate[]> {
  const providers = metadataProviders(config);
  const missing = candidates.filter((candidate) => !candidate.poster).slice(0, max);
  if (!providers.length || !missing.length) return candidates;
  const ctx = {
    config,
    http: deps.http,
    logger: deps.logger,
    baseUrl: deps.baseUrl,
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  const settled = await Promise.allSettled(
    missing.map(async (candidate) => {
      for (const provider of providers) {
        try {
          const scenes = await provider.search(candidate.title, ctx, 1);
          const scene = scenes.find((entry) => entry.poster);
          if (scene) return { key: candidate.key, scene };
        } catch (error) {
          deps.logger.debug({ err: String(error), provider: provider.id }, "adult index enrichment failed");
        }
      }
      return undefined;
    }),
  );
  const byKey = new Map<string, AdultScene>();
  for (const result of settled) {
    if (result.status === "fulfilled" && result.value) byKey.set(result.value.key, result.value.scene);
  }
  if (!byKey.size) return candidates;
  return candidates.map((candidate) => {
    const scene = byKey.get(candidate.key);
    if (!scene) return candidate;
    return {
      ...candidate,
      ...(scene.poster ? { poster: scene.poster } : {}),
      ...(scene.background ? { background: scene.background } : {}),
      ...(scene.description ? { description: scene.description } : {}),
      ...(scene.year ? { year: scene.year } : {}),
      performers: scene.performers,
      ...(scene.site ? { site: scene.site } : {}),
      tags: scene.tags,
    };
  });
}

async function adultMetadata(config: Config, query: string, deps: CatalogDeps, limit: number): Promise<AdultScene[]> {
  const providers = metadataProviders(config);
  if (!providers.length) return [];
  const ctx = {
    config,
    http: deps.http,
    logger: deps.logger,
    baseUrl: deps.baseUrl,
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  const settled = await Promise.allSettled(providers.map((provider) => provider.search(query, ctx, limit)));
  const scenes: AdultScene[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") scenes.push(...result.value);
  }
  const seen = new Set<string>();
  return scenes.filter((scene) => {
    const key = scene.url ?? scene.id;
    if (seen.has(key)) return false;
    if (!queryMatches(query, [scene.title, ...scene.performers, ...scene.tags])) return false;
    seen.add(key);
    return true;
  });
}

function candidateToMeta(candidate: Candidate, adult = candidate.adult === true): AddonMeta {
  const detection = adult ? detectAdultRelease(candidate.title) : undefined;
  const tags = (candidate.tags?.length ? candidate.tags : (detection?.tags ?? [])).slice(0, adult ? 4 : 5);
  const siteTag =
    candidate.site ?? (candidate.hoster === "porndd" || candidate.sourceId === "porndd" ? "PornDD" : undefined);
  const genres = adult
    ? [
        ...new Set(["Adult", ...(siteTag ? [siteTag] : []), ...(detection?.studio ? [detection.studio] : []), ...tags]),
      ].slice(0, 6)
    : tags.length
      ? tags
      : [candidate.sourceLabel];
  // Adult rows carry a readable line (studio, tags and resolution) instead of a bare filename.
  const summary = adult
    ? [adultTagLine(detection ?? { tags: [] }), candidate.parsed.quality].filter(Boolean).join(" · ")
    : "";
  const description = candidate.description ?? (summary || undefined);
  return {
    // Adult rows always pack the adult flag so their detail page keeps the adult meta path.
    id: packReleaseMeta(adult && !candidate.adult ? { ...candidate, adult: true } : candidate),
    type: "movie",
    name: candidate.title,
    ...(candidate.poster ? { poster: candidate.poster } : {}),
    ...(description ? { description: truncate(description, 700) } : {}),
    ...(candidate.year ? { year: String(candidate.year) } : {}),
    ...(candidate.performers?.length ? { cast: candidate.performers } : {}),
    ...(candidate.parsed.quality ? { releaseInfo: candidate.parsed.quality } : {}),
    genres,
    ...(adult ? { behaviorHints: { adult: true } } : {}),
  };
}

async function archiveMetas(config: Config, search: string, deps: CatalogDeps, limit: number): Promise<AddonMeta[]> {
  if (!search) return [];
  const ctx: SourceContext = {
    config,
    http: deps.http,
    logger: deps.logger,
    baseUrl: deps.baseUrl,
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  try {
    const altTitles = containsArabic(search)
      ? await alternativeTitles(deps.http, search, {
          type: "movie",
          ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
          ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
          ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
          ...(deps.signal ? { signal: deps.signal } : {}),
          waitMs: 900,
        })
      : [];
    const candidates = await archiveSource.search(
      { type: "movie", title: search, ...(altTitles.length ? { altTitles } : {}) },
      ctx,
      limit,
    );
    return candidates.map((candidate) => candidateToMeta(candidate));
  } catch (error) {
    deps.logger.debug({ err: String(error) }, "archive catalog failed");
    return [];
  }
}

async function handleCatalogInner(
  config: Config,
  type: MediaType,
  id: string,
  extra: CatalogExtra,
  deps: CatalogDeps,
): Promise<{ metas: AddonMeta[] }> {
  const search = extra.search?.trim() ?? "";
  const skip = extra.skip ?? 0;

  if (id === "quantum-library") {
    try {
      const metas = await libraryMetas(config, type, deps);
      return { metas: metas.slice(skip, skip + 100) };
    } catch (error) {
      deps.logger.debug({ err: String(error) }, "library catalog failed");
      return { metas: [] };
    }
  }

  if (id.startsWith("quantum-list-")) {
    const list = config.lists?.[Number(id.slice("quantum-list-".length))];
    const key = list ? listKey(config, list.source) : undefined;
    if (!list || !key) return { metas: [] };
    try {
      const items = await listItems(deps.http, list, key, deps.signal);
      return { metas: listMetas(items, type).slice(skip, skip + 100) };
    } catch (error) {
      deps.logger.debug({ err: String(error), list: list.source }, "list catalog failed");
      return { metas: [] };
    }
  }

  if (id === "quantum-movies" || id === "quantum-series") {
    const metas = search
      ? await searchCinemeta(deps.http, type, search, deps.signal, {
          ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
          ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
          ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
        })
      : await topCinemeta(deps.http, type, deps.signal);
    if (search && type === "movie") {
      metas.push(...(await archiveMetas(config, search, deps, 6)));
    }
    return { metas: metas.slice(skip, skip + 60) };
  }

  if (id === "quantum-movies-discover" || id === "quantum-series-discover") {
    const metas = await discoverCinemeta(
      deps.http,
      id.startsWith("quantum-movies") ? "movie" : "series",
      "top",
      { ...(extra.genre ? { genre: extra.genre } : {}), ...(skip ? { skip } : {}) },
      deps.signal,
    );
    return { metas: metas.slice(0, 60) };
  }

  if (id === "quantum-movies-rating" || id === "quantum-series-rating") {
    const metas = await discoverCinemeta(
      deps.http,
      id.startsWith("quantum-movies") ? "movie" : "series",
      "imdbRating",
      { ...(extra.genre ? { genre: extra.genre } : {}), ...(skip ? { skip } : {}) },
      deps.signal,
    );
    return { metas: metas.slice(0, 60) };
  }

  if (id.startsWith("quantum-anime")) {
    if (!animeEnabled(config)) return { metas: [] };
    if (id === "quantum-anime-trending") {
      return { metas: (await trendingAnime(deps.http, 40, deps.signal)).slice(skip, skip + 60) };
    }
    if (id === "quantum-anime-season") {
      return { metas: (await seasonAnime(deps.http, 40, deps.signal)).slice(skip, skip + 60) };
    }
    if (id === "quantum-anime-movies") {
      const metas = await animeMovies(deps.http, search || undefined, 40, deps.signal);
      return { metas: metas.slice(skip, skip + 60) };
    }
    const metas = search
      ? await searchAnime(deps.http, search, 40, deps.signal)
      : await trendingAnime(deps.http, 40, deps.signal);
    return { metas: metas.slice(skip, skip + 60) };
  }

  if (id === "quantum-archive") {
    const metas = await archiveMetas(config, search, deps, 24);
    return { metas: metas.slice(skip, skip + 60) };
  }

  if (id === "quantum-webdav") {
    const webdav = config.files?.webdav;
    if (!webdav) return { metas: [] };
    let candidates: Candidate[] = [];
    try {
      candidates = await listWebdavVideos(
        webdav,
        {
          config,
          http: deps.http,
          logger: deps.logger,
          baseUrl: deps.baseUrl,
          ...(deps.signal ? { signal: deps.signal } : {}),
        },
        skip + 60,
      );
    } catch (error) {
      deps.logger.debug({ err: String(error) }, "WebDAV catalog failed");
    }
    // Adult-looking files on the drive follow the same opt-in rule as everywhere else.
    const visible = adultEnabled(config) ? candidates : candidates.filter((candidate) => !candidate.adult);
    return { metas: visible.slice(skip, skip + 60).map((candidate) => candidateToMeta(candidate)) };
  }

  if (id === "quantum-torrents" || id === "quantum-adult-torrents") {
    const adult = id === "quantum-adult-torrents";
    if (adult && !adultEnabled(config)) return { metas: [] };
    if (!search) return { metas: [] };
    let candidates: Candidate[] = [];
    try {
      const altTitles = adult
        ? []
        : await alternativeTitles(deps.http, search, {
            type: "movie",
            ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
            ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
            ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
            ...(deps.signal ? { signal: deps.signal } : {}),
            waitMs: 900,
          });
      candidates = await runSearch(
        config,
        { type: "movie", title: search, ...(altTitles.length ? { altTitles } : {}), ...(adult ? { adult: true } : {}) },
        {
          http: deps.http,
          logger: deps.logger,
          baseUrl: deps.baseUrl,
          ...(deps.clientIp ? { clientIp: deps.clientIp } : {}),
          ...(deps.signal ? { signal: deps.signal } : {}),
        },
      );
    } catch (error) {
      deps.logger.debug({ err: String(error), catalog: id }, "torrent search catalog failed");
      return { metas: [] };
    }
    const rows = candidates
      .filter((candidate) => candidate.protocol === "torrent" || candidate.protocol === "nzb")
      .slice(skip, skip + 60);
    return {
      metas: rows.map((candidate) => ({
        id: packReleaseMeta(adult && !candidate.adult ? { ...candidate, adult: true } : candidate),
        type: "movie",
        name: candidate.title,
        ...(candidate.poster ? { poster: candidate.poster } : {}),
        ...(candidate.parsed.quality ? { releaseInfo: candidate.parsed.quality } : {}),
        genres: adult
          ? ["Adult", ...(candidate.sourceLabel ? [candidate.sourceLabel] : []), ...(candidate.tags?.slice(0, 2) ?? [])]
          : [candidate.sourceLabel],
        ...(adult ? { behaviorHints: { adult: true } } : {}),
      })),
    };
  }

  if (id === "quantum-adult-vlogs") {
    if (!adultEnabled(config)) return { metas: [] };
    const genre = extra.genre?.trim();
    const selected = genre && ADULT_VLOG_GROUPS[genre] ? [genre] : Object.keys(ADULT_VLOG_GROUPS);
    const key = `vlogs:${selected.join(",")}:${skip}:${config.adult?.web?.sites?.join(",") ?? "all"}:${config.adult?.web?.enabled !== false ? 1 : 0}`;
    const metas = await vlogCache.getOrSet(key, 10 * 60_000, async () => {
      const ctx = {
        config,
        http: deps.http,
        logger: deps.logger,
        baseUrl: deps.baseUrl,
        ...(deps.signal ? { signal: deps.signal } : {}),
      };
      const scenes: AdultScene[] = [];
      // Tube sites: use the fast JSON API site (RedTube) when it is enabled so the feed stays
      // responsive; no yt-dlp fan-out on a browse row.
      if (config.adult?.web?.enabled !== false) {
        const apiSites = adultSites(config).filter((site) => site === "redtube");
        if (apiSites.length) {
          const fastConfig: Config = {
            ...config,
            adult: { ...config.adult, web: { ...config.adult?.web, sites: apiSites } },
          };
          const tubeProvider = buildAdultProviders(fastConfig).find((provider) => provider.id === "web");
          if (tubeProvider) {
            const queries = selected.flatMap((name) => ADULT_VLOG_GROUPS[name]?.tube.slice(0, 2) ?? []);
            const settled = await Promise.allSettled(
              queries.slice(0, 6).map((query) => tubeProvider.search(query, { ...ctx, config: fastConfig }, 8)),
            );
            for (const result of settled) {
              if (result.status === "fulfilled") scenes.push(...result.value);
            }
          }
        }
      }
      // Optional metadata providers (TPDB/StashDB/FansDB) when configured.
      if (metadataProviders(config).length) {
        const metadata = await Promise.allSettled(
          selected.map((name) => {
            const query = ADULT_VLOG_GROUPS[name]?.tube[0];
            return query ? adultMetadata(config, query, deps, 6) : Promise.resolve([]);
          }),
        );
        for (const result of metadata) {
          if (result.status === "fulfilled") scenes.push(...result.value);
        }
      }
      const indexCandidates: Candidate[] = [];
      for (const name of selected) {
        for (const query of ADULT_VLOG_GROUPS[name]?.index.slice(0, 2) ?? []) {
          indexCandidates.push(...(await searchAdultIndexOnly(query, 16)));
        }
      }
      const seen = new Set<string>();
      const out: AddonMeta[] = [];
      const add = (meta: AddonMeta) => {
        const dedupeKey = adultMetaKey(meta.name);
        if (!dedupeKey || seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        out.push(meta);
      };
      for (const candidate of indexCandidates) {
        if (hasStreamAccounts(config) && candidate.hoster && !hosterPlayable(candidate.hoster, config)) continue;
        add(candidateToMeta(candidate, true));
      }
      for (const scene of scenes) add(sceneToMeta(scene));
      return out;
    });
    return { metas: metas.slice(skip, skip + 60) };
  }

  if (id === "quantum-adult-tube") {
    if (!adultEnabled(config) || config.adult?.web?.enabled === false) return { metas: [] };
    const page = Math.floor(skip / 60) + 1;
    let scenes: AdultScene[] = [];
    try {
      scenes = await browseTubeScenes(
        config,
        {
          config,
          http: deps.http,
          logger: deps.logger,
          baseUrl: deps.baseUrl,
          ...(deps.signal ? { signal: deps.signal } : {}),
        },
        page,
        60,
      );
    } catch (error) {
      deps.logger.debug({ err: String(error) }, "adult tube catalog failed");
    }
    return { metas: scenes.slice(0, 60).map(sceneToMeta) };
  }

  if (id === "quantum-adult-files" || id === "quantum-adult-studios" || id === "quantum-adult-tags") {
    if (!adultEnabled(config) || !fileCatalogsEnabled(config)) return { metas: [] };
    const genre = extra.genre?.trim();
    const filter = fileGenreFilter(genre);
    let candidates: Candidate[] = [];
    try {
      candidates = await indexedRecent(skip + 60, "adultOnly", skip, filter);
      candidates = await enrichAdultCandidates(candidates, config, deps);
    } catch (error) {
      deps.logger.debug({ err: String(error) }, "adult file catalog failed");
    }
    // With any account configured, only rows something can actually open: a FileJoker row for a
    // visitor whose debrids dropped the host and who has no FileJoker login is a dead end.
    if (hasStreamAccounts(config)) {
      candidates = candidates.filter((candidate) => !candidate.hoster || hosterPlayable(candidate.hoster, config));
    }
    const withPreviews = candidates.map((candidate) => {
      const link = candidate.webUrl;
      if (!link) return candidate;
      const fromIndex = candidate.sourceId === "index" ? candidate.poster : undefined;
      if (!fromIndex && (candidate.poster || !hasHostPreview(link))) return candidate;
      // A dead index image falls back to the neutral 18+ cover instead of a broken tile.
      return { ...candidate, poster: previewProxyUrl(deps.baseUrl, link, fromIndex, "adult") };
    });
    return { metas: withPreviews.slice(0, 60).map((candidate) => candidateToMeta(candidate, true)) };
  }

  if (id === "quantum-adult" || id === "quantum-adult-recent") {
    const genre = extra.genre?.trim();
    const query = search || (genre && genre !== "Trending" ? genre : "");
    const seen = new Set<string>();
    const dedupe = (metas: AddonMeta[]): AddonMeta[] => {
      const out: AddonMeta[] = [];
      for (const meta of metas) {
        const key = adultMetaKey(meta.name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(meta);
      }
      return out;
    };

    // Playable files and tube scenes lead; metadata-only scenes follow when there are not enough
    // of them. This keeps the first rows clickable with the visitor's debrid accounts.
    const page = Math.floor(skip / 60) + 1;
    const hasProviders = metadataProviders(config).length > 0;
    // Tube scenes stream directly through the proxy, so they belong in every search — not only as a
    // sparse-results fallback. The yt-dlp fan-out runs in parallel with the file search behind a
    // hard deadline; whatever answers in time is cached for the next search of the same phrase.
    const tubeProvider = buildAdultProviders(config).find((provider) => provider.id === "web");
    const tubeScenes: Promise<AdultScene[]> = search
      ? (async () => {
          if (!tubeProvider) return [];
          try {
            return await Promise.race([
              tubeProvider
                .search(
                  search,
                  {
                    config,
                    http: deps.http,
                    logger: deps.logger,
                    baseUrl: deps.baseUrl,
                    signal: AbortSignal.any([AbortSignal.timeout(9_000), ...(deps.signal ? [deps.signal] : [])]),
                  },
                  12,
                )
                .catch((error) => {
                  deps.logger.debug({ err: String(error) }, "adult tube search failed");
                  return [] as AdultScene[];
                }),
              sleep(9_500).then(() => [] as AdultScene[]),
            ]);
          } catch (error) {
            deps.logger.debug({ err: String(error) }, "adult tube search failed");
            return [];
          }
        })()
      : Promise.resolve([]);
    const scenes = query
      ? await adultMetadata(config, query, deps, 60)
      : await adultRecent(config, genre, deps, 60, page);
    const providerScenes = scenes.map(sceneToMeta);
    const word = genre && genre !== "Trending" ? genre : undefined;
    const accounts = hasStreamAccounts(config);
    let metas: AddonMeta[];
    if (search) {
      let found: Candidate[] = [];
      try {
        found = await searchFilesWithIndex(
          config,
          { type: "movie", title: search, adult: true },
          {
            http: deps.http,
            logger: deps.logger,
            baseUrl: deps.baseUrl,
            ...(deps.signal ? { signal: deps.signal } : {}),
          },
          Math.min(200, skip + 60),
          { adultOnly: true },
        );
      } catch (error) {
        deps.logger.debug({ err: String(error) }, "adult index search failed");
      }
      const playable = accounts
        ? found.filter((candidate) => !candidate.hoster || hosterPlayable(candidate.hoster, config))
        : found;
      const tube = await tubeScenes;
      metas = dedupe([
        ...playable.map((candidate) => candidateToMeta(candidate, true)),
        ...tube.map(sceneToMeta),
        ...providerScenes,
      ]).slice(0, 60);
    } else {
      const indexed = await indexedRecent(60, "adultOnly", skip, word ? { word } : {});
      const playable = accounts
        ? indexed.filter((candidate) => !candidate.hoster || hosterPlayable(candidate.hoster, config))
        : indexed;
      metas = dedupe([...playable.map((candidate) => candidateToMeta(candidate, true)), ...providerScenes]).slice(
        0,
        60,
      );
    }

    // Keyless fallback / extra variety: adult torrents and web scenes when no metadata key is
    // configured. With metadata providers, this path would only add latency.
    if (!hasProviders && skip === 0 && metas.length < 20) {
      if (query) {
        const web = buildAdultProviders(config).find((provider) => provider.id === "web");
        if (web) {
          try {
            const scenes = await web.search(
              query,
              {
                config,
                http: deps.http,
                logger: deps.logger,
                baseUrl: deps.baseUrl,
                ...(deps.signal ? { signal: deps.signal } : {}),
              },
              12,
            );
            for (const meta of dedupe(scenes.map(sceneToMeta))) {
              metas.push(meta);
              if (metas.length >= 25) break;
            }
          } catch (error) {
            deps.logger.debug({ err: String(error) }, "adult web catalog failed");
          }
        }
      }
      const torrentQuery = query || (genre && genre !== "Trending" ? genre : "xxx");
      try {
        const candidates = await runSearch(
          config,
          {
            type: "movie",
            title: torrentQuery,
            adult: true,
            ...(genre ? { extraTerms: [genre] } : {}),
          },
          {
            http: deps.http,
            logger: deps.logger,
            baseUrl: deps.baseUrl,
            ...(deps.clientIp ? { clientIp: deps.clientIp } : {}),
            ...(deps.signal ? { signal: deps.signal } : {}),
          },
        );
        for (const candidate of candidates) {
          if (metas.length >= 25) break;
          if (!candidate.adult) continue;
          const packed =
            candidate.protocol === "web" && candidate.metadataId?.startsWith("quantum:w:")
              ? candidate.metadataId
              : packReleaseMeta(candidate);
          const meta: AddonMeta = {
            id: packed,
            type: "movie",
            name: candidate.title,
            ...(candidate.poster ? { poster: candidate.poster } : {}),
            ...(candidate.protocol === "web" ? { genres: ["Stream"] } : {}),
            ...(candidate.parsed.quality ? { releaseInfo: candidate.parsed.quality } : {}),
          };
          for (const fresh of dedupe([meta])) metas.push(fresh);
        }
      } catch (error) {
        deps.logger.debug({ err: String(error) }, "adult torrent catalog failed");
      }
    }

    return { metas: metas.slice(0, 60) };
  }

  if (id === "quantum-files" || id === "quantum-files-recent") {
    const ctx = {
      http: deps.http,
      logger: deps.logger,
      baseUrl: deps.baseUrl,
      ...(deps.signal ? { signal: deps.signal } : {}),
    };
    const genre = extra.genre?.trim();
    // The ordinary file catalog stays safe even when adult catalogs are enabled; adult content
    // only joins it when the visitor explicitly enabled "Include adult sources in ordinary
    // movie searches" (and otherwise stays in the dedicated quantum-adult-* rows).
    const adult = adultEnabled(config) && config.adult?.showInMain === true;
    const browsing = id === "quantum-files-recent" || !search;
    const { extraTerms, ...recentFilter } = fileGenreFilter(genre);
    let candidates: Candidate[] = [];
    try {
      if (browsing) {
        // Paged over the whole index, with one row per release. Adult-enabled configs get a mix
        // of mainstream and adult rows instead of whichever refresh batch happened to be newest.
        candidates = await indexedRecent(skip + 60, adult ? "mixed" : "safe", skip, recentFilter);
        if (adult && skip === 0) {
          try {
            candidates.push(...(await pornddRecent({ config, ...ctx }, 20)));
          } catch (error) {
            deps.logger.debug({ err: String(error) }, "recent file source failed");
          }
        }
      } else {
        const altTitles =
          !adult && search
            ? await alternativeTitles(deps.http, search, {
                type: "movie",
                ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
                ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
                ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
                ...(deps.signal ? { signal: deps.signal } : {}),
                waitMs: 900,
              })
            : [];
        candidates = await searchFilesWithIndex(
          config,
          {
            type: "movie",
            title: search || recentFilter.word || "onlyfans",
            adult,
            ...(altTitles.length ? { altTitles } : {}),
            ...(search && extraTerms ? { extraTerms } : {}),
          },
          ctx,
          Math.min(200, skip + 60),
        );
        // Mirrors on other hosts collapse to the best-ranked copy: one row per release.
        const seen = new Set<string>();
        candidates = candidates.filter((candidate) => {
          const key = recentTitleKey(candidate.title) ?? candidate.title.toLowerCase().replace(/\s+/g, " ").trim();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      }
    } catch (error) {
      deps.logger.debug({ err: String(error) }, "file catalog failed");
      candidates = [];
    }
    // With any stream account attached, keep only file links something can actually open (the
    // visitor's debrids or host logins); dead hosts are hidden like they are in the adult rows.
    if (hasStreamAccounts(config)) {
      candidates = candidates.filter((candidate) => !candidate.hoster || hosterPlayable(candidate.hoster, config));
    }
    // Index previews (the publishing post's picture) and host thumbnails go through the
    // pass-through preview route, so the server never keeps the pictures.
    const withPreviews = candidates.map((candidate) => {
      const link = candidate.webUrl;
      if (!link) return candidate;
      const fromIndex = candidate.sourceId === "index" ? candidate.poster : undefined;
      if (!fromIndex && (candidate.poster || !hasHostPreview(link))) return candidate;
      return { ...candidate, poster: previewProxyUrl(deps.baseUrl, link, fromIndex) };
    });
    // Mainstream releases without a post picture get a Cinemeta poster, resolved lazily by the
    // poster route when Stremio asks for the image. Adult rows never get a poster lookup.
    const withArt = withPreviews.map((candidate) => {
      if (candidate.poster || !isSafeCandidate(candidate) || !looksMainstream(candidate.title)) return candidate;
      const query = posterQueryFor(candidate.title);
      if (!query) return candidate;
      const params = new URLSearchParams({
        t: query.title,
        k: query.type,
        ...(query.year ? { y: String(query.year) } : {}),
      });
      return { ...candidate, poster: `${deps.baseUrl}/files/poster?${params.toString()}` };
    });
    const metas = withArt.map((candidate) => candidateToMeta(candidate));
    return { metas: browsing ? metas.slice(0, 60) : metas.slice(skip, skip + 60) };
  }

  return { metas: [] };
}

/** Catalog handler that routes every poster/background through the image proxy. */
export async function handleCatalog(
  config: Config,
  type: MediaType,
  id: string,
  extra: CatalogExtra,
  deps: CatalogDeps,
): Promise<{ metas: AddonMeta[] }> {
  const result = await handleCatalogInner(config, type, id, extra, deps);
  const metas = result.metas.map((meta) => proxyAddonImage(deps.baseUrl, meta));
  // Discreet mode: catalog rows show a neutral 18+ cover; opening the item still shows the real
  // poster, backdrop and metadata on the detail page.
  if (config.adult?.discreet === true && id.startsWith("quantum-adult")) {
    const cover = `${deps.baseUrl}/assets/adult-cover.png`;
    return {
      metas: metas.map((meta) => {
        const next: AddonMeta = { ...meta, poster: cover };
        delete next.background;
        return next;
      }),
    };
  }
  // Adult rows from the file index often have no post picture; a neutral 18+ cover keeps the
  // board readable instead of empty tiles.
  if (id.startsWith("quantum-adult")) {
    const cover = `${deps.baseUrl}/assets/adult-cover.png`;
    return { metas: metas.map((meta) => (meta.poster ? meta : { ...meta, poster: cover })) };
  }
  return { metas };
}

async function adultRecent(
  config: Config,
  genre: string | undefined,
  deps: CatalogDeps,
  limit: number,
  page = 1,
): Promise<AdultScene[]> {
  const providers = buildAdultProviders(config).filter((provider) => provider.id !== "web" && provider.recent);
  if (!providers.length) return [];
  const ctx = {
    config,
    http: deps.http,
    logger: deps.logger,
    baseUrl: deps.baseUrl,
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  const settled = await Promise.allSettled(
    providers.map((provider) => provider.recent!(ctx, limit, genre && genre !== "Trending" ? genre : undefined, page)),
  );
  const scenes: AdultScene[] = [];
  for (const result of settled) if (result.status === "fulfilled") scenes.push(...result.value);
  return scenes;
}
