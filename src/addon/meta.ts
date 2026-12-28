import type { AddonMeta, Candidate, Config, Logger, MediaType } from "../core/types.js";
import type { HttpClient } from "../core/http.js";
import { createCache, cacheKey } from "../core/cache.js";
import { containsArabic, isArabicCountry, isArabicLanguage } from "../core/arabic.js";
import { looksAdult, normalizeText } from "../core/title.js";
import { adultTagLine, detectAdultRelease } from "../core/adult-detect.js";
import { formatBytes } from "../core/util.js";
import { hosterLabel } from "../sources/hosters/index.js";
import { fetchCinemetaMeta, searchCinemeta } from "../meta/cinemeta.js";
import { fetchAnimeMeta, parseAnilistId } from "../meta/anilist.js";
import { alternativeTitles } from "../meta/elcinema.js";
import { resolveExternalId } from "../meta/external-id.js";
import { posterQueryFor } from "../server/posters.js";
import { buildAdultProviders } from "../sources/index.js";
import { sceneToMeta } from "./catalog.js";
import { parseStremioId, unpackReleaseMeta } from "./ids.js";
import { unpackWebScene } from "../sources/adult/tpdb.js";
import { proxyAddonImage } from "../core/images.js";

export interface MetaDeps {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  signal?: AbortSignal;
}

const releaseMetaCache = createCache<AddonMeta | undefined>({ max: 200, ttlMs: 6 * 60 * 60_000 });

function metaYear(meta: AddonMeta | undefined): number | undefined {
  const match = (meta?.year ?? meta?.releaseInfo)?.match(/\b(19\d{2}|20\d{2})\b/);
  return match?.[1] ? Number(match[1]) : undefined;
}

/**
 * Warm the title bridges while the user is reading the detail page, so the stream request that
 * follows finds alternative spellings already cached (series via TVDB first, movies via TMDB).
 */
function warmArabicTitles(config: Config, http: HttpClient, meta: AddonMeta | undefined): void {
  if (!meta?.name) return;
  if ((meta.genres ?? []).some((genre) => /^(?:adult|erotic|erotica)$/i.test(genre))) return;
  if (looksAdult(meta.name)) return;
  const year = metaYear(meta);
  const imdbId = /^tt\d+$/i.test(meta.id) ? meta.id : undefined;
  const arabicMeta = containsArabic(meta.name) || isArabicCountry(meta.country) || isArabicLanguage(meta.language);
  void alternativeTitles(http, meta.name, {
    type: meta.type,
    ...(imdbId ? { imdbId } : {}),
    ...(arabicMeta && meta.tmdbId ? { tmdbId: meta.tmdbId } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
    ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
    ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
  }).catch(() => []);
}

/**
 * Cinemeta metadata for a mainstream release name, so a file-index detail page shows a real
 * synopsis, background art, genres, cast and rating instead of a bare file name. Looked up once per
 * title and cached for six hours; adult rows never reach here.
 */
async function cinemetaForRelease(
  config: Config,
  candidate: Candidate,
  deps: MetaDeps,
): Promise<AddonMeta | undefined> {
  const q = posterQueryFor(candidate.title);
  if (!q) return undefined;
  const key = cacheKey(["release-meta", q.type, q.title.toLowerCase(), q.year ?? 0]);
  return releaseMetaCache.getOrSet(key, 6 * 60 * 60_000, async () => {
    try {
      const results = await searchCinemeta(deps.http, q.type, q.title, deps.signal, {
        ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
        ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
        ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
      });
      const wanted = normalizeText(q.title);
      const best = results.find((result) => {
        const name = normalizeText(result.name);
        if (name !== wanted && !name.includes(wanted) && !wanted.includes(name)) return false;
        const year = Number(result.year);
        if (q.year && Number.isFinite(year) && year > 0 && Math.abs(year - q.year) > 1) return false;
        return true;
      });
      if (!best) return undefined;
      const meta = await fetchCinemetaMeta(deps.http, q.type, best.id, deps.signal);
      warmArabicTitles(config, deps.http, meta);
      return meta;
    } catch {
      return undefined;
    }
  });
}

async function handleMetaInner(
  config: Config,
  type: MediaType,
  id: string,
  deps: MetaDeps,
): Promise<{ meta?: AddonMeta }> {
  if (id.startsWith("quantum:a:") || id.startsWith("quantum:s:") || id.startsWith("quantum:f:")) {
    const providers = buildAdultProviders(config).filter((provider) => provider.find);
    const ctx = {
      config,
      http: deps.http,
      logger: deps.logger,
      baseUrl: deps.baseUrl,
      ...(deps.signal ? { signal: deps.signal } : {}),
    };
    for (const provider of providers) {
      try {
        const scene = await provider.find!(id, ctx);
        if (scene) return { meta: sceneToMeta(scene) };
      } catch (error) {
        deps.logger.debug({ err: String(error), id }, "adult meta lookup failed");
      }
    }
    return {};
  }

  if (id.startsWith("quantum:w:")) {
    const scene = unpackWebScene(id);
    if (!scene) return {};
    const tags = scene.tags ?? [];
    const genres = [...new Set(["Adult", ...(scene.extractor ? [scene.extractor] : []), ...tags])].slice(0, 6);
    const rating = scene.rating
      ? Math.min(10, scene.rating > 10 ? scene.rating / 10 : scene.rating).toFixed(1)
      : undefined;
    return {
      meta: {
        id,
        type: "movie",
        name: scene.title,
        ...(scene.poster ? { poster: scene.poster } : {}),
        ...(scene.duration ? { runtime: `${scene.duration} min` } : {}),
        ...(scene.url
          ? {
              website: scene.url,
              description: `Full scene on ${scene.extractor ?? "the source site"}.${
                tags.length ? ` Tags: ${tags.join(", ")}.` : ""
              }`,
            }
          : {}),
        ...(rating ? { imdbRating: rating } : {}),
        genres,
      },
    };
  }

  if (id.startsWith("quantum:r:")) {
    const candidate = unpackReleaseMeta(id);
    if (!candidate) return {};
    const isAdult = Boolean(candidate.adult || candidate.parsed.adult);
    const extra = isAdult ? undefined : await cinemetaForRelease(config, candidate, deps);
    const detection = isAdult ? detectAdultRelease(candidate.title) : undefined;
    const adultGenres = isAdult
      ? [
          ...new Set([
            "Adult",
            ...(detection?.studio ? [detection.studio] : []),
            ...(candidate.tags ?? []),
            ...(detection?.tags ?? []),
          ]),
        ].slice(0, 6)
      : [];
    const adultDescription = isAdult
      ? (candidate.description ??
        [
          adultTagLine(detection ?? { tags: [] }),
          candidate.parsed.quality,
          candidate.size ? formatBytes(candidate.size) : undefined,
          candidate.hoster ? hosterLabel(candidate.hoster) : undefined,
        ]
          .filter(Boolean)
          .join(" · "))
      : "";
    return {
      meta: {
        id,
        type: "movie",
        name: candidate.title,
        ...((candidate.poster ?? extra?.poster) ? { poster: candidate.poster ?? extra?.poster } : {}),
        ...(extra?.background ? { background: extra.background } : {}),
        ...(extra?.logo ? { logo: extra.logo } : {}),
        ...(isAdult
          ? adultDescription
            ? { description: adultDescription }
            : {}
          : extra?.description
            ? { description: extra.description }
            : {}),
        ...(extra?.released ? { released: extra.released } : {}),
        ...((candidate.parsed.quality ?? extra?.releaseInfo)
          ? { releaseInfo: candidate.parsed.quality ?? extra?.releaseInfo }
          : {}),
        ...(candidate.year ? { year: String(candidate.year) } : extra?.year ? { year: extra.year } : {}),
        ...(extra?.genres?.length
          ? { genres: extra.genres }
          : isAdult
            ? { genres: adultGenres }
            : candidate.tags?.length
              ? { genres: candidate.tags.slice(0, 5) }
              : {}),
        ...(extra?.cast?.length
          ? { cast: extra.cast }
          : candidate.performers?.length
            ? { cast: candidate.performers }
            : {}),
        ...(extra?.imdbRating ? { imdbRating: extra.imdbRating } : {}),
        ...(extra?.trailerStreams?.length ? { trailerStreams: extra.trailerStreams } : {}),
        ...(candidate.webUrl ? { website: candidate.webUrl } : extra?.website ? { website: extra.website } : {}),
      },
    };
  }

  if (id.startsWith("anilist:")) {
    // Anime ids are `anilist:<id>` (or `anilist:<id>:<season>:<episode>` for episode streams).
    // The detail page always wants the series meta; Cinemeta has no entry for these ids.
    const parsed = parseAnilistId(id);
    if (!parsed) return {};
    const meta = await fetchAnimeMeta(deps.http, parsed.id, deps.signal);
    return meta ? { meta } : {};
  }

  const { baseId } = parseStremioId(id);
  if (baseId.startsWith("tt")) {
    const meta = await fetchCinemetaMeta(deps.http, type, baseId, deps.signal);
    warmArabicTitles(config, deps.http, meta);
    return meta ? { meta } : {};
  }
  const resolved = await resolveExternalId(config, deps.http, type, baseId, {
    ...(deps.signal ? { signal: deps.signal } : {}),
    logger: deps.logger,
  });
  if (resolved.meta) {
    warmArabicTitles(config, deps.http, resolved.meta);
    return { meta: resolved.meta };
  }
  return {};
}

/** Meta handler that routes posters through the image proxy. */
export async function handleMeta(
  config: Config,
  type: MediaType,
  id: string,
  deps: MetaDeps,
): Promise<{ meta?: AddonMeta }> {
  const result = await handleMetaInner(config, type, id, deps);
  return result.meta ? { meta: proxyAddonImage(deps.baseUrl, result.meta) } : result;
}
