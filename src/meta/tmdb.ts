import { createCache, cacheKey } from "../core/cache.js";
import { containsArabic } from "../core/arabic.js";
import type { HttpClient } from "../core/http.js";
import type { MediaType } from "../core/types.js";
import { decodeHtmlEntities } from "../core/util.js";

/**
 * TMDB title bridge: searches a work's English/Latin/translated names (and original title) in one
 * fast API. Used ahead of elCinema: TMDB is fast and structured, while elCinema remains the
 * fallback for Egyptian transliterations when no TMDB key is configured or TMDB has no match.
 *
 * API key comes from the visitor's Configure profile (`tmdb.apiKey`) or the server environment
 * (`TMDB_API_KEY`). Without a key this module returns empty immediately and the existing
 * Arabic/Franco + elCinema path is untouched.
 */

const BASE = "https://api.themoviedb.org/3";
const REQUEST_TIMEOUT_MS = 3_500;
const TOTAL_TIMEOUT_MS = 5_000;

const namesCache = createCache<string[]>({ max: 600, ttlMs: 6 * 60 * 60_000 });
const detailsCache = createCache<TmdbDetails | undefined>({ max: 500, ttlMs: 6 * 60 * 60_000 });
const publicTitlesCache = createCache<string[]>({ max: 400, ttlMs: 6 * 60 * 60_000 });

export interface TmdbLookupOptions {
  title: string;
  type: MediaType;
  imdbId?: string;
  year?: number;
  /** Per-profile TMDB key from Configure; falls back to process.env.TMDB_API_KEY. */
  apiKey?: string;
  signal?: AbortSignal;
  /** Wait at most this long; past it the lookup keeps warming the cache in the background. */
  waitMs?: number;
}

interface TmdbTitle {
  id?: number;
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  original_language?: string;
  release_date?: string;
  first_air_date?: string;
}

interface TmdbFindResponse {
  movie_results?: TmdbTitle[];
  tv_results?: TmdbTitle[];
}

interface TmdbSearchResponse {
  results?: TmdbTitle[];
}

interface TmdbAltResponse {
  titles?: Array<{ iso_3166_1?: string; title?: string }>;
  results?: Array<{ iso_3166_1?: string; title?: string }>;
}

interface TmdbTranslationsResponse {
  translations?: Array<{
    iso_639_1?: string;
    data?: { title?: string; name?: string };
  }>;
}

export function tmdbApiKey(): string | undefined {
  const key = process.env.TMDB_API_KEY?.trim();
  return key || undefined;
}

/** Test hook. */
export function resetTmdbCache(): void {
  namesCache.clear();
  detailsCache.clear();
  publicTitlesCache.clear();
}

async function lookupCached(
  key: string,
  options: { signal?: AbortSignal; waitMs?: number },
  lookup: (signal: AbortSignal) => Promise<string[]>,
): Promise<string[]> {
  if (options.signal?.aborted) return [];
  const full = namesCache.getOrSet(key, 6 * 60 * 60_000, async () => {
    const deadline =
      options.waitMs === undefined
        ? AbortSignal.any([AbortSignal.timeout(TOTAL_TIMEOUT_MS), ...(options.signal ? [options.signal] : [])])
        : AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    const value = await lookup(deadline);
    if (deadline.aborted) throw new Error("tmdb lookup timed out");
    return value;
  });
  const safe = full.catch(() => [] as string[]);
  if (options.waitMs === undefined) return safe;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => resolve([]), Math.max(0, options.waitMs ?? 0));
    timer.unref?.();
  });
  try {
    return await Promise.race([safe, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function itemYear(item: TmdbTitle): number | undefined {
  const date = item.release_date ?? item.first_air_date;
  const match = date?.match(/^(\d{4})/);
  return match?.[1] ? Number(match[1]) : undefined;
}

function pickSearchResult(results: TmdbTitle[] | undefined, year?: number): TmdbTitle | undefined {
  const rows = (results ?? []).filter((row) => typeof row.id === "number" && row.id > 0);
  if (!rows.length) return undefined;
  if (year === undefined) return rows[0];
  let best = rows[0];
  let bestDiff = 99;
  for (const row of rows) {
    const rowYear = itemYear(row);
    const diff = rowYear === undefined ? 99 : Math.abs(rowYear - year);
    if (diff < bestDiff) {
      best = row;
      bestDiff = diff;
    }
  }
  return bestDiff <= 1 ? best : undefined;
}

/** Release trackers use Latin/Arabic names; translations in other scripts only waste query budget. */
function isLatinOrArabicTitle(value: string): boolean {
  for (const char of value) {
    if (!/\p{Letter}/u.test(char)) continue;
    if (!/[\p{Script=Latin}\p{Script=Arabic}]/u.test(char)) return false;
  }
  return true;
}

const ARABIC_COUNTRIES = new Set([
  "AE",
  "BH",
  "DZ",
  "EG",
  "IQ",
  "JO",
  "KW",
  "LB",
  "LY",
  "MA",
  "OM",
  "PS",
  "QA",
  "SA",
  "SD",
  "SY",
  "TN",
  "YE",
]);
const ENGLISH_COUNTRIES = new Set(["AU", "CA", "GB", "IE", "NZ", "US"]);
const USEFUL_TRANSLATION_LANGUAGES = new Set(["ar", "en", "tr"]);

function isUsefulAltCountry(country: string | undefined): boolean {
  const code = country?.trim().toUpperCase() ?? "";
  return ARABIC_COUNTRIES.has(code) || ENGLISH_COUNTRIES.has(code) || code === "TR";
}

function addRanked(
  english: string[],
  latin: string[],
  other: string[],
  value: string | undefined,
  englishHint: boolean,
): void {
  const trimmed = value?.trim();
  if (!trimmed || !isLatinOrArabicTitle(trimmed)) return;
  const key = trimmed.toLowerCase();
  if ([...english, ...latin, ...other].some((existing) => existing.toLowerCase() === key)) return;
  if (containsArabic(trimmed)) other.push(trimmed);
  else if (englishHint) english.push(trimmed);
  else latin.push(trimmed);
}

/** Builds the alias list from a TMDB work and its alternative-title/translation payloads. */
export function collectTmdbNames(
  work: TmdbTitle | undefined,
  alt: TmdbAltResponse | undefined,
  translations: TmdbTranslationsResponse | undefined,
): string[] {
  const english: string[] = [];
  const latin: string[] = [];
  const other: string[] = [];
  if (work) {
    addRanked(english, latin, other, work.title ?? work.name, true);
    addRanked(english, latin, other, work.original_title ?? work.original_name, false);
  }
  // An Arabic translation exists for almost every TMDB title; keep it only for Arabic/Turkish
  // works (or when the original title itself is Arabic), or foreign films start searching
  // Arabic-audio releases and drop their normal English copies.
  const original = work?.original_title ?? work?.original_name ?? "";
  const keepArabic =
    !work?.original_language ||
    ["ar", "tr"].includes(work.original_language.toLowerCase()) ||
    containsArabic(original) ||
    containsArabic(work.title ?? work.name ?? "");
  const altRows = [...(alt?.titles ?? []), ...(alt?.results ?? [])];
  for (const row of altRows) {
    if (typeof row.title !== "string") continue;
    if (!keepArabic && containsArabic(row.title)) continue;
    const country = row.iso_3166_1 ?? "";
    if (!isUsefulAltCountry(country)) continue;
    const englishHint = ENGLISH_COUNTRIES.has(country.toUpperCase());
    addRanked(english, latin, other, row.title, englishHint);
  }
  for (const row of translations?.translations ?? []) {
    const title = row.data?.title ?? row.data?.name;
    if (typeof title !== "string") continue;
    const language = (row.iso_639_1 ?? "").toLowerCase();
    if (!USEFUL_TRANSLATION_LANGUAGES.has(language)) continue;
    if (language === "ar" && !keepArabic) continue;
    addRanked(english, latin, other, title, language === "en");
  }
  return [...english.slice(0, 3), ...latin.slice(0, 2), ...other.slice(0, 3)].slice(0, 8);
}

/**
 * Alternative titles of one work, best first: English/Latin spellings first, then Arabic/other
 * names (including the original title when it differs from the search title).
 */
export async function tmdbAlternativeTitles(http: HttpClient, options: TmdbLookupOptions): Promise<string[]> {
  const apiKey = options.apiKey?.trim() || tmdbApiKey();
  const title = options.title.trim();
  if (!apiKey || (!title && !options.imdbId)) return [];
  const imdb = options.imdbId?.trim().split(":")[0];
  const key = cacheKey([
    "tmdb",
    options.type,
    imdb && /^tt\d+$/.test(imdb) ? imdb.toLowerCase() : title.toLowerCase(),
    options.year,
  ]);
  return lookupCached(key, options, async (signal) => {
    const request = { timeoutMs: REQUEST_TIMEOUT_MS, retries: 0, signal };
    const kind = options.type === "series" ? "tv" : "movie";
    let work: TmdbTitle | undefined;
    if (imdb && /^tt\d+$/.test(imdb)) {
      const find = await http.json<TmdbFindResponse>(
        `${BASE}/find/${encodeURIComponent(imdb)}?api_key=${encodeURIComponent(apiKey)}&external_source=imdb_id&language=en-US`,
        request,
      );
      const rows = options.type === "series" ? find.tv_results : find.movie_results;
      work = rows?.find((row) => typeof row.id === "number" && row.id > 0);
    } else if (title) {
      const params = new URLSearchParams({
        api_key: apiKey,
        query: title,
        language: "en-US",
        include_adult: "false",
        page: "1",
      });
      if (options.year !== undefined) {
        params.set(options.type === "series" ? "first_air_date_year" : "year", String(options.year));
      }
      const search = await http.json<TmdbSearchResponse>(`${BASE}/search/${kind}?${params.toString()}`, request);
      work = pickSearchResult(search.results, options.year);
    }
    if (!work?.id) return [];
    const path = `${BASE}/${kind === "tv" ? `tv/${work.id}` : `movie/${work.id}`}`;
    const [alt, translations] = await Promise.allSettled([
      http.json<TmdbAltResponse>(`${path}/alternative_titles?api_key=${encodeURIComponent(apiKey)}`, request),
      http.json<TmdbTranslationsResponse>(`${path}/translations?api_key=${encodeURIComponent(apiKey)}`, request),
    ]);
    return collectTmdbNames(
      work,
      alt.status === "fulfilled" ? alt.value : undefined,
      translations.status === "fulfilled" ? translations.value : undefined,
    );
  });
}

interface TmdbDetailsResponse extends TmdbTitle {
  overview?: string;
  genres?: Array<{ name?: string }>;
  adult?: boolean;
  imdb_id?: string;
  external_ids?: { imdb_id?: string };
  poster_path?: string | null;
  backdrop_path?: string | null;
  original_language?: string;
  production_countries?: Array<{ iso_3166_1?: string; name?: string }>;
}

export interface TmdbDetails {
  title: string;
  originalTitle?: string;
  year?: number;
  imdbId?: string;
  genres: string[];
  overview?: string;
  poster?: string;
  background?: string;
  adult: boolean;
  originalLanguage?: string;
  countries?: string[];
}

function tmdbImage(path: string | null | undefined, size: "w500" | "w1280"): string | undefined {
  const trimmed = path?.trim();
  return trimmed ? `https://image.tmdb.org/t/p/${size}/${trimmed.replace(/^\/+/, "")}` : undefined;
}

function tmdbPageMeta(html: string): TmdbDetails | undefined {
  let title: string | undefined;
  let originalTitle: string | undefined;
  let year: number | undefined;
  let imdbId: string | undefined;
  let overview: string | undefined;
  let poster: string | undefined;
  let background: string | undefined;
  let adult = false;
  let genres: string[] = [];
  let countries: string[] = [];
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1] ?? "") as Record<string, unknown> | Array<Record<string, unknown>>;
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      for (const row of rows) {
        const type = String(row["@type"] ?? "");
        if (!/^(?:TVSeries|Movie|TVMiniSeries)$/i.test(type)) continue;
        const rawName = typeof row.name === "string" ? row.name.trim() : "";
        if (rawName) title = rawName;
        if (typeof row.description === "string" && row.description.trim()) overview = row.description.trim();
        if (typeof row.image === "string" && /^https?:\/\//i.test(row.image)) poster = row.image;
        const date =
          typeof row.startDate === "string"
            ? row.startDate
            : typeof row.dateCreated === "string"
              ? row.dateCreated
              : "";
        const yearMatch = date.match(/^(\d{4})/);
        if (yearMatch?.[1]) year = Number(yearMatch[1]);
        const genreValue = row.genre;
        if (Array.isArray(genreValue)) {
          genres = genreValue
            .filter((name): name is string => typeof name === "string" && Boolean(name.trim()))
            .slice(0, 8);
        } else if (typeof genreValue === "string" && genreValue.trim()) {
          genres = [genreValue.trim()];
        }
        const sameAs = Array.isArray(row.sameAs) ? row.sameAs : typeof row.sameAs === "string" ? [row.sameAs] : [];
        for (const value of sameAs) {
          if (typeof value !== "string") continue;
          const imdb = value.match(/imdb\.com\/title\/(tt\d+)/i);
          if (imdb?.[1]) imdbId = imdb[1].toLowerCase();
        }
        if (/^(?:adult|erotic|erotica)$/i.test(String((row as { contentRating?: unknown }).contentRating ?? "")))
          adult = true;
        if (genres.some((genre) => /^(?:adult|erotic|erotica)$/i.test(genre))) adult = true;
        const origin = row.countryOfOrigin;
        const originRows = Array.isArray(origin) ? origin : origin ? [origin] : [];
        const parsedCountries: string[] = [];
        for (const entry of originRows) {
          if (typeof entry === "string" && entry.trim()) parsedCountries.push(entry.trim());
          else if (entry && typeof entry === "object") {
            const name = (entry as { name?: unknown }).name;
            if (typeof name === "string" && name.trim()) parsedCountries.push(name.trim());
          }
        }
        if (parsedCountries.length) countries = parsedCountries.slice(0, 8);
      }
    } catch {
      // Ignore malformed JSON-LD blocks; the page title below is still useful.
    }
  }
  if (!title) {
    const og = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
    if (og?.[1]) title = og[1].trim();
  }
  if (!title) {
    const pageTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    if (pageTitle) title = pageTitle.replace(/\s*\([^)]*\d{4}[^)]*\)[\s\S]*$/i, "").trim();
  }
  if (!title) return undefined;
  if (!imdbId) {
    const imdb = html.match(/https?:\/\/(?:www\.)?imdb\.com\/title\/(tt\d+)/i);
    if (imdb?.[1]) imdbId = imdb[1].toLowerCase();
  }
  if (!year) {
    const yearMatch = html.match(/<title[^>]*>[^<]*\((?:[^)]*?)((?:19|20)\d{2})[^)]*\)/i);
    if (yearMatch?.[1]) year = Number(yearMatch[1]);
  }
  const canonical =
    html.match(/rel=["']canonical["'][^>]*href=["'][^"']*\/(?:tv|movie)\/\d+-([^"?#]+)/i) ??
    html.match(/property=["']og:url["'][^>]*content=["'][^"']*\/(?:tv|movie)\/\d+-([^"?#]+)/i);
  if (canonical?.[1]) {
    try {
      const slugTitle = decodeURIComponent(canonical[1]).replace(/[-_]+/g, " ").trim();
      if (slugTitle && slugTitle.toLowerCase() !== title.toLowerCase()) originalTitle = slugTitle;
    } catch {
      // Keep the page title only.
    }
  }
  return {
    title,
    ...(originalTitle ? { originalTitle } : {}),
    ...(year ? { year } : {}),
    ...(imdbId ? { imdbId } : {}),
    genres,
    ...(countries.length ? { countries } : {}),
    ...(overview ? { overview: overview.slice(0, 2000) } : {}),
    ...(poster ? { poster } : {}),
    ...(background ? { background } : {}),
    adult,
  };
}

/**
 * Public TMDB title-translation table by id, for no-key profiles. The `/titles` page carries the
 * release-friendly transliterations (e.g. `Tale' Nazel: El Hob Elli Kan`) that the main page and
 * elCinema's English H1 miss (`Talae Nazil`).
 */
export async function tmdbPublicTitles(
  http: HttpClient,
  options: { id: number; type: MediaType; language?: string; signal?: AbortSignal },
): Promise<string[]> {
  const id = Math.trunc(options.id);
  if (!Number.isFinite(id) || id <= 0) return [];
  const kind = options.type === "series" ? "tv" : "movie";
  const language = options.language?.trim() || "ar";
  const key = cacheKey(["tmdb-public-titles", kind, id, language.toLowerCase()]);
  return publicTitlesCache.getOrSet(key, 6 * 60 * 60_000, async () => {
    const deadline = options.signal
      ? AbortSignal.any([AbortSignal.timeout(TOTAL_TIMEOUT_MS), options.signal])
      : AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    try {
      const response = await http.text(
        `https://www.themoviedb.org/${kind}/${id}/titles?language=${encodeURIComponent(language)}`,
        {
          timeoutMs: REQUEST_TIMEOUT_MS,
          retries: 0,
          signal: deadline,
          headers: { accept: "text/html", "user-agent": "QuantumStremio/1.0" },
        },
      );
      if (response.status !== 200) return [];
      const out: string[] = [];
      for (const match of response.body.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)) {
        const text = decodeHtmlEntities(String(match[1] ?? "").replace(/<[^>]+>/g, " "))
          .replace(/\s+/g, " ")
          .trim();
        if (!text || text.length > 180 || !/[\p{L}]/u.test(text) || !isLatinOrArabicTitle(text)) continue;
        if (!out.includes(text)) out.push(text);
        if (out.length >= 12) break;
      }
      return out;
    } catch {
      return [];
    }
  });
}

/**
 * One work by its TMDB id: used when another addon's catalog item embeds a TMDB id (e.g. the
 * `tmdb:<id>` addon or Tarboosh's `...-d<tmdb id>` series ids) instead of a Cinemeta IMDb id.
 * Uses the TMDB API when a key is configured, and falls back to the public TMDB page (which
 * carries the same title/year/IMDb link) so ids resolve even without a key.
 */
export async function tmdbMetaById(
  http: HttpClient,
  options: { id: number; type: MediaType; apiKey?: string; language?: string; signal?: AbortSignal },
): Promise<TmdbDetails | undefined> {
  const apiKey = options.apiKey?.trim() || tmdbApiKey();
  const id = Math.trunc(options.id);
  if (!Number.isFinite(id) || id <= 0) return undefined;
  const kind = options.type === "series" ? "tv" : "movie";
  const language = options.language?.trim() || "en-US";
  const key = cacheKey(["tmdb-meta", kind, id, language.toLowerCase()]);
  return detailsCache.getOrSet(key, 6 * 60 * 60_000, async () => {
    const deadline = options.signal
      ? AbortSignal.any([AbortSignal.timeout(TOTAL_TIMEOUT_MS), options.signal])
      : AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    if (apiKey) {
      try {
        const data = await http.json<TmdbDetailsResponse>(
          `${BASE}/${kind}/${id}?api_key=${encodeURIComponent(apiKey)}&language=${encodeURIComponent(language)}&append_to_response=external_ids`,
          { timeoutMs: REQUEST_TIMEOUT_MS, retries: 0, signal: deadline },
        );
        const title =
          (kind === "tv" ? data.name : data.title)?.trim() ||
          (kind === "tv" ? data.original_name : data.original_title)?.trim();
        if (title) {
          const originalTitle = (kind === "tv" ? data.original_name : data.original_title)?.trim() || undefined;
          const date = (kind === "tv" ? data.first_air_date : data.release_date)?.trim();
          const yearMatch = date?.match(/^(\d{4})/);
          const rawImdb = data.imdb_id?.trim() || data.external_ids?.imdb_id?.trim();
          const imdbId = rawImdb && /^tt\d+$/i.test(rawImdb) ? rawImdb.toLowerCase() : undefined;
          const genres = (data.genres ?? [])
            .map((genre) => genre.name?.trim())
            .filter((name): name is string => Boolean(name))
            .slice(0, 8);
          const poster = tmdbImage(data.poster_path, "w500");
          const background = tmdbImage(data.backdrop_path, "w1280");
          const originalLanguage = data.original_language?.trim();
          const countries = (data.production_countries ?? [])
            .map((country) => country.name?.trim() || country.iso_3166_1?.trim())
            .filter((value): value is string => Boolean(value));
          return {
            title,
            ...(originalTitle ? { originalTitle } : {}),
            ...(yearMatch?.[1] ? { year: Number(yearMatch[1]) } : {}),
            ...(imdbId ? { imdbId } : {}),
            genres,
            ...(data.overview?.trim() ? { overview: data.overview.trim().slice(0, 2000) } : {}),
            ...(poster ? { poster } : {}),
            ...(background ? { background } : {}),
            ...(originalLanguage ? { originalLanguage } : {}),
            ...(countries.length ? { countries } : {}),
            adult: data.adult === true || genres.some((genre) => /^(?:adult|erotic|erotica)$/i.test(genre)),
          };
        }
      } catch {
        // Fall through to the public page below.
      }
    }
    try {
      const response = await http.text(
        `https://www.themoviedb.org/${kind}/${id}?language=${encodeURIComponent(language)}`,
        {
          timeoutMs: REQUEST_TIMEOUT_MS,
          retries: 0,
          // TMDB's CDN answers browser-like user agents with a 403 challenge; identify the
          // server directly so the public page fallback resolves ids without an API key.
          headers: { accept: "text/html", "user-agent": "QuantumStremio/1.0" },
          ...(options.signal ? { signal: options.signal } : {}),
        },
      );
      if (response.status >= 200 && response.status < 300 && response.body) {
        return tmdbPageMeta(response.body);
      }
    } catch {
      // No metadata source could resolve this id.
    }
    return undefined;
  });
}

export interface TmdbSearchOptions {
  type: MediaType;
  /** Per-profile TMDB key from Configure; falls back to process.env.TMDB_API_KEY. */
  apiKey?: string;
  signal?: AbortSignal;
  waitMs?: number;
}

/**
 * Titles found by a TMDB search query (e.g. an Arabic catalog search): English/Latin spellings
 * first, then the original title when it differs. Used to ask Cinemeta for the Latin title too.
 */
export async function tmdbSearchTitles(http: HttpClient, query: string, options: TmdbSearchOptions): Promise<string[]> {
  const apiKey = options.apiKey?.trim() || tmdbApiKey();
  const trimmed = query.trim();
  if (!apiKey || !trimmed) return [];
  const key = cacheKey(["tmdb-search", options.type, trimmed.toLowerCase()]);
  return lookupCached(key, options, async (signal) => {
    const kind = options.type === "series" ? "tv" : "movie";
    const params = new URLSearchParams({
      api_key: apiKey,
      query: trimmed,
      language: "en-US",
      include_adult: "false",
      page: "1",
    });
    const body = await http.json<TmdbSearchResponse>(`${BASE}/search/${kind}?${params.toString()}`, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      retries: 0,
      signal,
    });
    const english: string[] = [];
    const latin: string[] = [];
    const other: string[] = [];
    for (const row of (body.results ?? []).slice(0, 8)) {
      addRanked(english, latin, other, row.title ?? row.name, true);
      addRanked(english, latin, other, row.original_title ?? row.original_name, false);
    }
    return [...english, ...latin, ...other].slice(0, 6);
  });
}
