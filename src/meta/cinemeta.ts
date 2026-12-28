import type { AddonMeta, MediaType } from "../core/types.js";
import type { HttpClient } from "../core/http.js";
import { containsArabic, originalTitleForms, variants } from "../core/arabic.js";
import { elcinemaNames } from "./elcinema.js";
import { tmdbSearchTitles } from "./tmdb.js";
import { tvdbSearchTitles } from "./tvdb.js";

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
  country?: string | string[];
  language?: string;
  moviedb_id?: number;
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
  const country = Array.isArray(meta.country)
    ? meta.country.filter((value) => typeof value === "string" && value.trim()).join(", ")
    : meta.country?.trim();
  const language = meta.language?.trim();
  const tmdbId = typeof meta.moviedb_id === "number" && meta.moviedb_id > 0 ? meta.moviedb_id : undefined;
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
    ...(country ? { country } : {}),
    ...(language ? { language } : {}),
    ...(tmdbId ? { tmdbId } : {}),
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

export async function fetchCinemetaMeta(
  http: HttpClient,
  type: MediaType,
  id: string,
  signal?: AbortSignal,
): Promise<AddonMeta | undefined> {
  // Stremio series ids may carry ":season:episode"; Cinemeta wants the base id.
  const baseId = id.split(":")[0] ?? id;
  try {
    const response = await http.json<CinemetaResponse>(`${BASE}/meta/${type}/${encodeURIComponent(baseId)}.json`, {
      timeoutMs: 9_000,
      signal,
    });
    return response.meta ? toMeta(response.meta) : undefined;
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

export interface CinemetaSearchOptions {
  tmdbApiKey?: string;
  tvdbApiKey?: string;
  tvdbPin?: string;
}

export async function searchCinemeta(
  http: HttpClient,
  type: MediaType,
  query: string,
  signal?: AbortSignal,
  options: CinemetaSearchOptions = {},
): Promise<AddonMeta[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const queries: string[] = [];
  const push = (value: string | undefined) => {
    const candidate = value?.trim();
    if (!candidate || queries.length >= 5) return;
    if (!queries.some((existing) => existing.toLowerCase() === candidate.toLowerCase())) queries.push(candidate);
  };
  // Catalog rows often carry a subtitle (`طالع نازل: الحب اللي كان`); the bridged metadata lookup
  // must try the short title first, because a fuzzy search on the full subtitle can land on a
  // different show ("Up and Down") while the base title resolves the right one.
  const forms = originalTitleForms(trimmed);
  const orderedForms = forms.length > 1 ? [...forms.slice(1), trimmed] : [trimmed];
  for (const form of orderedForms) push(form);
  if (containsArabic(trimmed)) {
    // Cinemeta indexes Arabic works under Latin/Franco names or English translations. Series use
    // TheTVDB first (better English titles), movies use TMDB first; TMDB is the series fallback
    // and elCinema is only queried when the primary source returns no usable name.
    const lookupOptions = { ...(signal ? { signal } : {}) };
    const isDistinct = (name: string, compare: string) =>
      Boolean(name.trim()) && name.trim().toLowerCase() !== compare.trim().toLowerCase();
    const lookupTmdb = (form: string) =>
      tmdbSearchTitles(http, form, {
        type,
        ...lookupOptions,
        waitMs: 900,
        ...(options.tmdbApiKey ? { apiKey: options.tmdbApiKey } : {}),
      });
    const lookupTvdb = (form: string) =>
      tvdbSearchTitles(http, form, {
        type,
        ...lookupOptions,
        waitMs: 900,
        ...(options.tvdbApiKey ? { apiKey: options.tvdbApiKey } : {}),
        ...(options.tvdbPin ? { pin: options.tvdbPin } : {}),
      });
    let names: string[] = [];
    for (const form of orderedForms) {
      let found: string[] = [];
      if (type === "series") {
        found = await lookupTvdb(form);
        if (!found.some((name) => isDistinct(name, form))) found = await lookupTmdb(form);
      } else {
        found = await lookupTmdb(form);
      }
      if (found.some((name) => isDistinct(name, form))) {
        names = found;
        break;
      }
      if (!names.length) names = found;
    }
    const hasNames = names.some((name) => orderedForms.some((form) => isDistinct(name, form)));
    let elNames: string[] = [];
    if (!hasNames) {
      for (const form of orderedForms) {
        const found = await elcinemaNames(http, form, { ...lookupOptions, waitMs: 900 });
        if (found.some((name) => isDistinct(name, form))) {
          elNames = found;
          break;
        }
        if (!elNames.length) elNames = found;
      }
    }
    for (const name of names) {
      push(name);
      if (name.includes("-")) push(name.replace(/-/g, " "));
    }
    for (const name of elNames) {
      push(name);
      if (name.includes("-")) push(name.replace(/-/g, " "));
    }
    for (const form of orderedForms) {
      for (const variant of variants(form).slice(1)) push(variant);
    }
  }
  if (queries.length === 1 && queries[0]) {
    return catalog(http, type, "top", `search=${encodeURIComponent(queries[0])}`, signal);
  }
  const settled = await Promise.allSettled(
    queries.map((value) => catalog(http, type, "top", `search=${encodeURIComponent(value)}`, signal)),
  );
  const out: AddonMeta[] = [];
  const seen = new Set<string>();
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    for (const meta of result.value) {
      if (!meta.id || seen.has(meta.id)) continue;
      seen.add(meta.id);
      out.push(meta);
    }
  }
  return out;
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
