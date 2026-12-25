import { createCache, cacheKey } from "../core/cache.js";
import type { AddonMeta, MediaType } from "../core/types.js";
import type { HttpClient } from "../core/http.js";
import { truncate } from "../core/util.js";

const API = "https://graphql.anilist.co";
const TTL = 15 * 60_000;
const META_TTL = 6 * 60 * 60_000;

const listCache = createCache<AddonMeta[]>({ max: 300, ttlMs: TTL });
const metaCache = createCache<AddonMeta | undefined>({ max: 800, ttlMs: META_TTL });

export type AnimeSeason = "WINTER" | "SPRING" | "SUMMER" | "FALL";

interface AniTitle {
  romaji?: string;
  english?: string;
  native?: string;
}

interface AniMedia {
  id?: number;
  idMal?: number;
  title?: AniTitle;
  description?: string;
  coverImage?: { extraLarge?: string; large?: string; color?: string };
  bannerImage?: string;
  startDate?: { year?: number };
  endDate?: { year?: number };
  episodes?: number;
  duration?: number;
  genres?: string[];
  averageScore?: number;
  popularity?: number;
  format?: string;
  status?: string;
  season?: string;
  seasonYear?: number;
  siteUrl?: string;
  isAdult?: boolean;
  studios?: { nodes?: Array<{ name?: string }> };
  trailer?: { id?: string; site?: string };
  nextAiringEpisode?: { episode?: number };
}

interface AniPage {
  data?: { Page?: { media?: AniMedia[] }; Media?: AniMedia };
  errors?: Array<{ message?: string }>;
}

const MEDIA_FIELDS = `
  id
  idMal
  title { romaji english native }
  description(asHtml: false)
  coverImage { extraLarge large color }
  bannerImage
  startDate { year }
  endDate { year }
  episodes
  duration
  genres
  averageScore
  popularity
  format
  status
  season
  seasonYear
  siteUrl
  isAdult
  studios { nodes { name } }
  trailer { id site }
  nextAiringEpisode { episode }
`;

function stripHtml(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function preferredTitle(media: AniMedia): string {
  return media.title?.english || media.title?.romaji || media.title?.native || `AniList ${media.id ?? ""}`.trim();
}

function animeMetaType(media: AniMedia): MediaType {
  return media.format === "MOVIE" || media.format === "SPECIAL" ? "movie" : "series";
}

function toMeta(media: AniMedia): AddonMeta | undefined {
  if (!media.id) return undefined;
  const type = animeMetaType(media);
  const title = preferredTitle(media);
  const poster = media.coverImage?.extraLarge ?? media.coverImage?.large;
  const description = stripHtml(media.description);
  const year = media.seasonYear ?? media.startDate?.year;
  const episodes = Math.max(
    0,
    Math.min(2000, Math.floor(media.episodes ?? (media.nextAiringEpisode?.episode ?? 0) - 1)),
  );
  const studio = media.studios?.nodes?.find((node) => node.name)?.name;
  const trailer =
    media.trailer?.site === "youtube" && media.trailer.id
      ? [
          {
            title: "Trailer",
            ytId: media.trailer.id,
            url: `https://www.youtube.com/watch?v=${media.trailer.id}`,
          },
        ]
      : undefined;
  return {
    id: `anilist:${media.id}`,
    type,
    name: title,
    ...(poster ? { poster } : {}),
    ...(media.bannerImage ? { background: media.bannerImage } : {}),
    ...(description ? { description: truncate(description, 4000) } : {}),
    ...(year ? { releaseInfo: String(year), year: String(year) } : {}),
    ...(media.duration ? { runtime: `${media.duration} min` } : {}),
    ...(media.genres?.length ? { genres: media.genres } : {}),
    ...(media.averageScore ? { imdbRating: (media.averageScore / 10).toFixed(1) } : {}),
    ...(media.siteUrl ? { website: media.siteUrl } : {}),
    ...(studio ? { director: [studio] } : {}),
    ...(trailer ? { trailerStreams: trailer } : {}),
    ...(type === "series" && episodes > 0
      ? {
          videos: Array.from({ length: episodes }, (_, index) => ({
            id: `anilist:${media.id}:1:${index + 1}`,
            season: 1,
            episode: index + 1,
            name: `Episode ${index + 1}`,
            ...(year ? { released: `${year}-01-01T00:00:00.000Z` } : {}),
            ...(poster ? { thumbnail: poster } : {}),
          })),
        }
      : {}),
  };
}

async function query(
  http: HttpClient,
  body: { query: string; variables: Record<string, unknown> },
  signal?: AbortSignal,
): Promise<AniPage | undefined> {
  try {
    return await http.json<AniPage>(API, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 12_000,
      signal,
    });
  } catch {
    return undefined;
  }
}

const LIST_QUERY = `
  query QuantumAnimeList($page: Int, $perPage: Int, $search: String, $sort: [MediaSort], $season: MediaSeason, $seasonYear: Int, $format: MediaFormat) {
    Page(page: $page, perPage: $perPage) {
      media(type: ANIME, search: $search, sort: $sort, season: $season, seasonYear: $seasonYear, format: $format, isAdult: false) {
        ${MEDIA_FIELDS}
      }
    }
  }
`;

export async function searchAnime(
  http: HttpClient,
  search: string,
  limit = 30,
  signal?: AbortSignal,
): Promise<AddonMeta[]> {
  if (!search.trim()) return [];
  const key = cacheKey(["anilist-search", search.toLowerCase(), limit]);
  return listCache.getOrSet(key, TTL, async () => {
    const response = await query(
      http,
      {
        query: LIST_QUERY,
        variables: {
          page: 1,
          perPage: Math.min(40, Math.max(5, limit)),
          search,
          sort: ["SEARCH_MATCH", "POPULARITY_DESC"],
        },
      },
      signal,
    );
    return (response?.data?.Page?.media ?? []).map(toMeta).filter((meta): meta is AddonMeta => Boolean(meta));
  });
}

export async function trendingAnime(http: HttpClient, limit = 30, signal?: AbortSignal): Promise<AddonMeta[]> {
  return listCache.getOrSet(cacheKey(["anilist-trending", limit]), TTL, async () => {
    const response = await query(
      http,
      {
        query: LIST_QUERY,
        variables: { page: 1, perPage: Math.min(40, Math.max(5, limit)), sort: ["TRENDING_DESC", "POPULARITY_DESC"] },
      },
      signal,
    );
    return (response?.data?.Page?.media ?? []).map(toMeta).filter((meta): meta is AddonMeta => Boolean(meta));
  });
}

export function currentSeason(date = new Date()): { season: AnimeSeason; year: number } {
  const month = date.getUTCMonth();
  const season: AnimeSeason = month < 3 ? "WINTER" : month < 6 ? "SPRING" : month < 9 ? "SUMMER" : "FALL";
  return { season, year: date.getUTCFullYear() };
}

export async function seasonAnime(http: HttpClient, limit = 30, signal?: AbortSignal): Promise<AddonMeta[]> {
  const { season, year } = currentSeason();
  return listCache.getOrSet(cacheKey(["anilist-season", season, year, limit]), TTL, async () => {
    const response = await query(
      http,
      {
        query: LIST_QUERY,
        variables: {
          page: 1,
          perPage: Math.min(40, Math.max(5, limit)),
          season,
          seasonYear: year,
          sort: ["POPULARITY_DESC", "SCORE_DESC"],
        },
      },
      signal,
    );
    return (response?.data?.Page?.media ?? []).map(toMeta).filter((meta): meta is AddonMeta => Boolean(meta));
  });
}

export async function animeMovies(
  http: HttpClient,
  search: string | undefined,
  limit = 30,
  signal?: AbortSignal,
): Promise<AddonMeta[]> {
  const key = cacheKey(["anilist-movies", search?.toLowerCase(), limit]);
  return listCache.getOrSet(key, TTL, async () => {
    const response = await query(
      http,
      {
        query: LIST_QUERY,
        variables: {
          page: 1,
          perPage: Math.min(40, Math.max(5, limit)),
          ...(search ? { search } : {}),
          format: "MOVIE",
          sort: search ? ["SEARCH_MATCH"] : ["POPULARITY_DESC", "SCORE_DESC"],
        },
      },
      signal,
    );
    return (response?.data?.Page?.media ?? []).map(toMeta).filter((meta): meta is AddonMeta => Boolean(meta));
  });
}

const META_QUERY = `
  query QuantumAnimeMeta($id: Int) {
    Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} }
  }
`;

export async function fetchAnimeMeta(
  http: HttpClient,
  id: number,
  signal?: AbortSignal,
): Promise<AddonMeta | undefined> {
  return metaCache.getOrSet(cacheKey(["anilist-meta", id]), META_TTL, async () => {
    const response = await query(http, { query: META_QUERY, variables: { id } }, signal);
    return response?.data?.Media ? toMeta(response.data.Media) : undefined;
  });
}

const MAL_QUERY = `
  query QuantumAnimeMetaByMal($id: Int) {
    Media(idMal: $id, type: ANIME) { ${MEDIA_FIELDS} }
  }
`;

/** Anime metadata for another addon's `mal:<id>` catalog ids. */
export async function fetchAnimeMetaByMal(
  http: HttpClient,
  id: number,
  signal?: AbortSignal,
): Promise<AddonMeta | undefined> {
  if (!Number.isFinite(id) || id <= 0) return undefined;
  return metaCache.getOrSet(cacheKey(["anilist-mal", id]), META_TTL, async () => {
    const response = await query(http, { query: MAL_QUERY, variables: { id } }, signal);
    return response?.data?.Media ? toMeta(response.data.Media) : undefined;
  });
}

export function parseAnilistId(id: string): { id: number; season?: number; episode?: number } | undefined {
  if (!id.startsWith("anilist:")) return undefined;
  const parts = id.split(":");
  const idNum = Number(parts[1]);
  if (!Number.isFinite(idNum)) return undefined;
  const season = parts[2] !== undefined ? Number(parts[2]) : undefined;
  const episode = parts[3] !== undefined ? Number(parts[3]) : undefined;
  return {
    id: idNum,
    ...(Number.isFinite(season) ? { season } : {}),
    ...(Number.isFinite(episode) ? { episode } : {}),
  };
}
