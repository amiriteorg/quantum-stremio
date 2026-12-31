import { createCache, type TtlCache } from "../core/cache.js";
import type { AddonMeta, MediaType } from "../core/types.js";
import type { HttpClient } from "../core/http.js";

const BASE = "https://v3-cinemeta.strem.io";

export interface CinemetaMeta {
  id?: string;
  imdb_id?: string;
  type?: string;
  name?: string;
  poster?: string;
  posterShape?: string;
  background?: string;
  logo?: string;
  description?: string;
  releaseInfo?: string;
  year?: string;
  runtime?: string;
  genres?: string[];
  genre?: string[];
  imdbRating?: string;
  website?: string;
  cast?: string[];
  director?: string[];
  awards?: string;
  trailers?: Array<{ source?: string; type?: string }>;
  trailerStreams?: Array<{ title?: string; ytId?: string; url?: string }>;
  videos?: Array<{
    id?: string;
    season?: number;
    episode?: number;
    name?: string;
    released?: string;
    thumbnail?: string;
    overview?: string;
  }>;
}

interface CinemetaResponse {
  meta?: CinemetaMeta;
}

function toMeta(meta: CinemetaMeta): AddonMeta {
  const type: MediaType = meta.type === "series" ? "series" : "movie";
  const id = meta.id ?? meta.imdb_id ?? "";
  const genres = meta.genres ?? meta.genre;
  const trailers =
    meta.trailerStreams ??
    (meta.trailers ?? [])
      .filter((trailer) => trailer.source)
      .map((trailer) => ({
        title: trailer.type ?? "Trailer",
        ytId: trailer.source,
        url: `https://www.youtube.com/watch?v=${trailer.source}`,
      }));
  return {
    id,
    type,
    name: meta.name ?? id,
    ...(meta.poster ? { poster: meta.poster } : {}),
    ...(meta.background ? { background: meta.background } : {}),
    ...(meta.logo ? { logo: meta.logo } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.releaseInfo ? { releaseInfo: meta.releaseInfo } : {}),
    ...(meta.year ? { year: meta.year } : {}),
    ...(meta.runtime ? { runtime: meta.runtime } : {}),
    ...(genres?.length ? { genres } : {}),
    ...(meta.website ? { website: meta.website } : {}),
    ...(meta.imdbRating ? { imdbRating: meta.imdbRating } : {}),
    ...(meta.cast?.length ? { cast: meta.cast.slice(0, 12) } : {}),
    ...(meta.director?.length ? { director: meta.director.slice(0, 6) } : {}),
    ...(meta.awards ? { awards: meta.awards } : {}),
    ...(trailers.length ? { trailerStreams: trailers.slice(0, 4) } : {}),
    ...(meta.videos?.length
      ? {
          videos: meta.videos.map((video) => ({
            id: video.id ?? "",
            ...(video.season !== undefined ? { season: video.season } : {}),
            ...(video.episode !== undefined ? { episode: video.episode } : {}),
            ...(video.name ? { name: video.name } : {}),
            ...(video.released ? { released: video.released } : {}),
            ...(video.thumbnail ? { thumbnail: video.thumbnail } : {}),
            ...(video.overview ? { overview: video.overview } : {}),
          })),
        }
      : {}),
    ...(meta.posterShape === "square" || meta.posterShape === "landscape" || meta.posterShape === "poster"
      ? { posterShape: meta.posterShape }
      : {}),
  };
}

const META_TTL_MS = 5 * 60_000;
const metaCaches = new WeakMap<HttpClient, TtlCache<AddonMeta | undefined>>();

export async function fetchCinemetaMeta(
  http: HttpClient,
  type: MediaType,
  id: string,
  signal?: AbortSignal,
): Promise<AddonMeta | undefined> {
  // Stremio series ids may carry ":season:episode"; Cinemeta wants the base id.
  const baseId = id.split(":")[0] ?? id;
  const load = async () => {
    const response = await http.json<CinemetaResponse>(`${BASE}/meta/${type}/${encodeURIComponent(baseId)}.json`, {
      timeoutMs: 9_000,
      signal,
    });
    return response.meta ? toMeta(response.meta) : undefined;
  };
  try {
    if (signal) return await load();
    let cache = metaCaches.get(http);
    if (!cache) {
      cache = createCache({ max: 128, ttlMs: META_TTL_MS });
      metaCaches.set(http, cache);
    }
    const key = `${type}:${baseId}`;
    const meta = await cache.getOrSet(key, META_TTL_MS, load);
    if (!meta) cache.delete(key);
    return structuredClone(meta);
  } catch {
    return undefined;
  }
}

interface CinemetaCatalogResponse {
  metas?: CinemetaMeta[];
}

async function catalog(
  http: HttpClient,
  type: MediaType,
  catalogId: string,
  extra: string,
  signal?: AbortSignal,
): Promise<AddonMeta[]> {
  const suffix = extra ? `/${extra}` : "";
  try {
    const response = await http.json<CinemetaCatalogResponse>(`${BASE}/catalog/${type}/${catalogId}${suffix}.json`, {
      timeoutMs: 9_000,
      signal,
    });
    return (response.metas ?? []).map(toMeta).filter((meta) => Boolean(meta.id));
  } catch {
    return [];
  }
}

export async function searchCinemeta(
  http: HttpClient,
  type: MediaType,
  query: string,
  signal?: AbortSignal,
): Promise<AddonMeta[]> {
  return catalog(http, type, "top", `search=${encodeURIComponent(query)}`, signal);
}

export async function topCinemeta(http: HttpClient, type: MediaType, signal?: AbortSignal): Promise<AddonMeta[]> {
  return catalog(http, type, "top", "", signal);
}

/** Cinemeta discovery catalog: top, year or imdbRating, optionally by genre. */
export async function discoverCinemeta(
  http: HttpClient,
  type: MediaType,
  catalogId: "top" | "year" | "imdbRating",
  options: { genre?: string; skip?: number } = {},
  signal?: AbortSignal,
): Promise<AddonMeta[]> {
  const parts: string[] = [];
  if (options.genre) parts.push(`genre=${encodeURIComponent(options.genre)}`);
  if (options.skip) parts.push(`skip=${options.skip}`);
  return catalog(http, type, catalogId, parts.join("&"), signal);
}

export { BASE as CINEMETA_BASE };
