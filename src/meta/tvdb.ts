import { createCache, cacheKey } from "../core/cache.js";
import { containsArabic, latinFolded } from "../core/arabic.js";
import type { HttpClient } from "../core/http.js";
import type { MediaType } from "../core/types.js";

/**
 * TheTVDB title bridge for series: TVDB usually carries the better English/translated series
 * name (e.g. "Yalan" instead of TMDB's "Lie") plus Arabic translations. Movies stay on TMDB.
 *
 * API key comes from the visitor's Configure profile (`tvdb.apiKey`, optional `pin`) or the
 * server environment (`TVDB_API_KEY` / `TVDB_PIN`). Without a key this module returns empty.
 */

const BASE = "https://api4.thetvdb.com/v4";
const REQUEST_TIMEOUT_MS = 3_500;
const TOTAL_TIMEOUT_MS = 5_000;

const namesCache = createCache<string[]>({ max: 600, ttlMs: 6 * 60 * 60_000 });
const tokenCache = createCache<string>({ max: 20, ttlMs: 24 * 60 * 60_000 });

export interface TvdbBaseOptions {
  apiKey?: string;
  pin?: string;
  signal?: AbortSignal;
  waitMs?: number;
}

export interface TvdbLookupOptions extends TvdbBaseOptions {
  title?: string;
  type: MediaType;
  imdbId?: string;
  year?: number;
}

export interface TvdbSearchOptions extends TvdbBaseOptions {
  type: MediaType;
}

interface TvdbSeries {
  id?: number | string;
  tvdb_id?: number | string;
  name?: string;
  title?: string;
  year?: string | number;
  aliases?: Array<string | { name?: string }>;
  translations?: unknown;
}

interface TvdbTranslation {
  name?: string;
  aliases?: string[];
}

interface TvdbResponse<T> {
  data?: T;
}

export function tvdbCredentials(options: { apiKey?: string; pin?: string } = {}): {
  apiKey?: string;
  pin?: string;
} {
  const apiKey = options.apiKey?.trim() || process.env.TVDB_API_KEY?.trim() || undefined;
  const pin = options.pin?.trim() || process.env.TVDB_PIN?.trim() || undefined;
  return { ...(apiKey ? { apiKey } : {}), ...(pin ? { pin } : {}) };
}

/** Test hook. */
export function resetTvdbCache(): void {
  namesCache.clear();
  tokenCache.clear();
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
    if (deadline.aborted) throw new Error("tvdb lookup timed out");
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

async function login(
  http: HttpClient,
  apiKey: string,
  pin: string | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  const key = cacheKey(["tvdb-token", apiKey, pin ?? ""]);
  try {
    return await tokenCache.getOrSet(key, 24 * 60 * 60_000, async () => {
      const body = JSON.stringify({ apikey: apiKey, ...(pin ? { pin } : {}) });
      const response = await http.json<TvdbResponse<{ token?: string }>>(`${BASE}/login`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body,
        timeoutMs: REQUEST_TIMEOUT_MS,
        retries: 0,
        signal,
      });
      const token = response?.data?.token;
      if (!token) throw new Error("TVDB login failed");
      return token;
    });
  } catch {
    return undefined;
  }
}

/** Release trackers use Latin/Arabic names; aliases in other scripts only waste query budget. */
function isLatinOrArabicTitle(value: string): boolean {
  for (const char of value) {
    if (!/\p{Letter}/u.test(char)) continue;
    if (!/[\p{Script=Latin}\p{Script=Arabic}]/u.test(char)) return false;
  }
  return true;
}

function isUsefulTranslationLanguage(value: unknown): boolean {
  const language = String(value ?? "").toLowerCase();
  return language.startsWith("en") || language.startsWith("ar") || language.startsWith("tr");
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
  if (!containsArabic(trimmed)) {
    const folded = latinFolded(trimmed).toLowerCase();
    if (
      [...english, ...latin].some(
        (existing) => !containsArabic(existing) && latinFolded(existing).toLowerCase() === folded,
      )
    ) {
      return;
    }
  }
  if (containsArabic(trimmed)) other.push(trimmed);
  else if (englishHint) english.push(trimmed);
  else latin.push(trimmed);
}

function addAliases(
  english: string[],
  latin: string[],
  other: string[],
  aliases: TvdbSeries["aliases"] | undefined,
  englishHint: boolean,
): void {
  if (!Array.isArray(aliases)) return;
  for (const alias of aliases) {
    const value = typeof alias === "string" ? alias : alias?.name;
    if (typeof value !== "string") continue;
    const language = typeof alias === "string" ? undefined : (alias as { language?: string }).language;
    if (language && !isUsefulTranslationLanguage(language)) continue;
    addRanked(english, latin, other, value, englishHint || Boolean(language?.toLowerCase().startsWith("en")));
  }
}

function addTranslations(english: string[], latin: string[], other: string[], translations: unknown): void {
  if (!translations) return;
  if (Array.isArray(translations)) {
    for (const entry of translations) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const language = row.language ?? row.iso_639_1;
      if (!isUsefulTranslationLanguage(language)) continue;
      const name = row.name ?? row.title;
      if (typeof name === "string") {
        addRanked(
          english,
          latin,
          other,
          name,
          String(language ?? "")
            .toLowerCase()
            .startsWith("en"),
        );
      }
      addAliases(english, latin, other, row.aliases as TvdbSeries["aliases"], false);
    }
    return;
  }
  if (typeof translations === "object") {
    for (const [language, value] of Object.entries(translations as Record<string, unknown>)) {
      if (typeof value !== "string" || !isUsefulTranslationLanguage(language)) continue;
      addRanked(english, latin, other, value, language.toLowerCase().startsWith("en"));
    }
  }
}

function numericId(value: number | string | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const digits = value.match(/\d+/)?.[0];
  return digits ? Number(digits) : undefined;
}

function resultYear(row: TvdbSeries): number | undefined {
  const value = row.year;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const match = value.match(/\b(19\d{2}|20[0-2]\d)\b/);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

function pickSeries(rows: TvdbSeries[], year?: number): TvdbSeries | undefined {
  if (!rows.length) return undefined;
  if (year === undefined) return rows[0];
  let best = rows[0];
  let bestDiff = 99;
  for (const row of rows) {
    const rowYear = resultYear(row);
    const diff = rowYear === undefined ? 99 : Math.abs(rowYear - year);
    if (diff < bestDiff) {
      best = row;
      bestDiff = diff;
    }
  }
  return bestDiff <= 1 ? best : undefined;
}

/** Builds ordered aliases from a TVDB search series record and its English/Arabic translations. */
export function collectTvdbNames(
  series: TvdbSeries | undefined,
  english: TvdbTranslation | undefined,
  arabic: TvdbTranslation | undefined,
): string[] {
  const orderedEnglish: string[] = [];
  const orderedLatin: string[] = [];
  const other: string[] = [];
  if (series) {
    addRanked(orderedEnglish, orderedLatin, other, series.name ?? series.title, true);
    addAliases(orderedEnglish, orderedLatin, other, series.aliases, false);
    addTranslations(orderedEnglish, orderedLatin, other, series.translations);
  }
  if (english?.name) addRanked(orderedEnglish, orderedLatin, other, english.name, true);
  addAliases(orderedEnglish, orderedLatin, other, english?.aliases as TvdbSeries["aliases"], true);
  if (arabic?.name) addRanked(orderedEnglish, orderedLatin, other, arabic.name, false);
  addAliases(orderedEnglish, orderedLatin, other, arabic?.aliases as TvdbSeries["aliases"], false);
  return [...orderedEnglish.slice(0, 4), ...other.slice(0, 3), ...orderedLatin.slice(0, 1)].slice(0, 8);
}

/**
 * English/Arabic title aliases of a series from TVDB (search by IMDb id or title, then its
 * English/Arabic translations). Movies return empty: TMDB is the movie source.
 */
export async function tvdbAlternativeTitles(http: HttpClient, options: TvdbLookupOptions): Promise<string[]> {
  if (options.type !== "series") return [];
  const { apiKey, pin } = tvdbCredentials(options);
  const title = options.title?.trim() ?? "";
  const imdb = options.imdbId?.trim().split(":")[0];
  if (!apiKey || (!title && !(imdb && /^tt\d+$/i.test(imdb)))) return [];
  const key = cacheKey([
    "tvdb",
    imdb && /^tt\d+$/i.test(imdb) ? imdb.toLowerCase() : title.toLowerCase(),
    options.year,
  ]);
  return lookupCached(key, options, async (signal) => {
    const token = await login(http, apiKey, pin, signal);
    if (!token) return [];
    const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
    const request = { headers, timeoutMs: REQUEST_TIMEOUT_MS, retries: 0, signal };
    let series: TvdbSeries | undefined;
    if (imdb && /^tt\d+$/i.test(imdb)) {
      const response = await http.json<TvdbResponse<TvdbSeries[] | TvdbSeries>>(
        `${BASE}/search/remoteid/${encodeURIComponent(imdb)}`,
        request,
      );
      const rows = Array.isArray(response.data) ? response.data : response.data ? [response.data] : [];
      const wrapped = rows.find((row) => row && typeof row === "object" && "series" in row) as
        | { series?: TvdbSeries }
        | undefined;
      series = wrapped?.series ?? rows.find((row) => row && typeof row === "object" && numericId(row.id) !== undefined);
      if (options.year !== undefined && series && resultYear(series) !== undefined) {
        series = pickSeries([series], options.year) ?? series;
      }
    } else if (title) {
      const params = new URLSearchParams({ query: title, type: "series", limit: "10" });
      if (options.year !== undefined) params.set("year", String(options.year));
      const response = await http.json<TvdbResponse<TvdbSeries[]>>(`${BASE}/search?${params.toString()}`, request);
      const rows = Array.isArray(response.data) ? response.data : [];
      series = pickSeries(
        rows.filter((row) => numericId(row.tvdb_id ?? row.id) !== undefined),
        options.year,
      );
    }
    const id = numericId(series?.tvdb_id ?? series?.id);
    if (!id) return [];
    const [eng, ara] = await Promise.allSettled([
      http.json<TvdbResponse<TvdbTranslation>>(`${BASE}/series/${id}/translations/eng`, request),
      http.json<TvdbResponse<TvdbTranslation>>(`${BASE}/series/${id}/translations/ara`, request),
    ]);
    return collectTvdbNames(
      series,
      eng.status === "fulfilled" ? eng.value.data : undefined,
      ara.status === "fulfilled" ? ara.value.data : undefined,
    );
  });
}

/** Series names found by a TVDB search query (English/Latin first), for Cinemeta catalog search. */
export async function tvdbSearchTitles(http: HttpClient, query: string, options: TvdbSearchOptions): Promise<string[]> {
  if (options.type !== "series") return [];
  const { apiKey, pin } = tvdbCredentials(options);
  const trimmed = query.trim();
  if (!apiKey || !trimmed) return [];
  const key = cacheKey(["tvdb-search", trimmed.toLowerCase()]);
  return lookupCached(key, options, async (signal) => {
    const token = await login(http, apiKey, pin, signal);
    if (!token) return [];
    const params = new URLSearchParams({ query: trimmed, type: "series", limit: "10" });
    const response = await http.json<TvdbResponse<TvdbSeries[]>>(`${BASE}/search?${params.toString()}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      timeoutMs: REQUEST_TIMEOUT_MS,
      retries: 0,
      signal,
    });
    const rows = Array.isArray(response.data) ? response.data : [];
    const english: string[] = [];
    const latin: string[] = [];
    const other: string[] = [];
    for (const row of rows.slice(0, 8)) {
      addRanked(english, latin, other, row.name ?? row.title, true);
      addAliases(english, latin, other, row.aliases, false);
      addTranslations(english, latin, other, row.translations);
    }
    return [...english, ...latin, ...other].slice(0, 6);
  });
}
