import { createCache, cacheKey } from "../core/cache.js";
import {
  arabicNormalized,
  containsArabic,
  francoVariants,
  latinFolded,
  originalTitleForms,
  plainTitle,
  titleMatches,
  variants,
} from "../core/arabic.js";
import type { HttpClient } from "../core/http.js";
import type { MediaType } from "../core/types.js";
import { decodeHtmlEntities } from "../core/util.js";
import { localElcinemaNames } from "./elcinema-index.js";
import { tmdbAlternativeTitles, tmdbMetaById, tmdbPublicTitles } from "./tmdb.js";
import { tvdbAlternativeTitles } from "./tvdb.js";

/**
 * elCinema bridge: Arabic works are indexed by their Arabic/Franco names on releases, while
 * Cinemeta names them in Latin/English. This looks up the other spelling on elCinema and caches
 * the answer so a stream search can query both sides.
 */

const ELCINEMA_BASE = "https://elcinema.com";
const SEARCH_TIMEOUT_MS = 4_000;
const TOTAL_TIMEOUT_MS = 6_000;

const namesCache = createCache<string[]>({ max: 400, ttlMs: 6 * 60 * 60_000 });

export interface ElcinemaLookupOptions {
  signal?: AbortSignal;
  /**
   * Wait at most this long for a cold lookup. The lookup keeps running in the background and
   * fills the cache, so the next request for the same title is instant. Omit to await fully.
   */
  waitMs?: number;
}

export interface ElcinemaTitleOptions extends ElcinemaLookupOptions {
  year?: number;
  type?: MediaType;
}

export interface AlternativeTitleOptions extends ElcinemaTitleOptions {
  type?: MediaType;
  imdbId?: string;
  /** TMDB id from Cinemeta metadata, used to resolve the Arabic title without an API key. */
  tmdbId?: number;
  /** Per-profile TMDB key from Configure (movies; series fallback). */
  tmdbApiKey?: string;
  /** Per-profile TheTVDB v4 key from Configure (series first). */
  tvdbApiKey?: string;
  tvdbPin?: string;
}

/** Test hook. */
export function resetElcinemaCache(): void {
  namesCache.clear();
}

async function lookupCached(
  key: string,
  options: ElcinemaLookupOptions,
  lookup: (signal: AbortSignal) => Promise<string[]>,
): Promise<string[]> {
  if (options.signal?.aborted) return [];
  const full = namesCache.getOrSet(key, 6 * 60 * 60_000, async () => {
    // Background warmups should survive the request that started them, so only external
    // (non-waitMs) calls are tied to the caller's abort signal.
    const deadline =
      options.waitMs === undefined ? deadlineSignal(options.signal) : AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    const value = await lookup(deadline);
    if (deadline.aborted) throw new Error("elcinema lookup timed out");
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

function titleText(page: string): string | undefined {
  const match = page.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match?.[1]) return undefined;
  return decodeHtmlEntities(match[1]).replace(/\s+/g, " ").trim();
}

function stripTags(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function h1Text(page: string): string | undefined {
  const match = page.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  return match?.[1] ? stripTags(match[1]) : undefined;
}

/** Work ids of a search page, in order, deduplicated. */
export function workIds(page: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of page.matchAll(/\/work\/(\d+)/g)) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function titleSegments(title: string): string[] {
  return title
    .replace(/\s+-\s+/g, "|")
    .replace(/\s+–\s+/g, "|")
    .replace(/\s+\|\s+/g, "|")
    .split("|")
    .map((segment) => segment.trim())
    .filter(Boolean);
}

const KIND_WORDS = new Set([
  "movie",
  "movies",
  "series",
  "play",
  "program",
  "tv show",
  "film",
  "فيلم",
  "مسلسل",
  "مسرحيه",
  "مسرحية",
  "برنامج",
  "وثائقي",
]);

function isNoiseSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  return (
    lower.includes("elcinema") ||
    lower.includes("watch online") ||
    lower.includes("showtimes") ||
    segment.includes("مشاهدة") ||
    segment.includes("اونلاين") ||
    segment.includes("أونلاين") ||
    /^\d+$/.test(segment) ||
    /^\d{4}\b/.test(segment) ||
    KIND_WORDS.has(lower)
  );
}

function latinCount(value: string): number {
  return [...value].filter((char) => /[a-z]/i.test(char)).length;
}

function arabicCount(value: string): number {
  return [...value].filter((char) => containsArabic(char)).length;
}

/**
 * The English name segment of a work page `<title>`: the segment with the most Latin letters
 * that is neither a year nor a kind word (`Movie`, `Series`, …).
 */
export function englishNameOf(page: string): string | undefined {
  const raw = titleText(page);
  if (!raw) return undefined;
  const candidates = titleSegments(raw)
    .filter((segment) => !isNoiseSegment(segment) && latinCount(segment) >= 2)
    .sort((a, b) => latinCount(b) - latinCount(a));
  const best = candidates[0];
  if (!best) return undefined;
  const withoutParen = best.match(/^(.*?)\s*\((19|20)\d{2}\)\s*$/);
  return (withoutParen?.[1] ?? best).trim() || undefined;
}

function cleanArabicName(value: string): string {
  let name = value.trim();
  for (let pass = 0; pass < 3; pass++) {
    const next = name.replace(/\s*\((?:ال)?(?:فيلم|مسلسل|مسرحيه|مسرحية|برنامج|وثائقي|جزء\s*\d+|\d{4})\)\s*$/u, "");
    if (next === name) break;
    name = next.trim();
  }
  return name;
}

/** The Arabic title on an elCinema work page (`/work/<id>/`), if it has one. */
export function arabicNameOf(page: string): string | undefined {
  const raw = titleText(page);
  if (raw) {
    const candidates = titleSegments(raw)
      .filter((segment) => !isNoiseSegment(segment) && arabicCount(segment) >= 2)
      .sort((a, b) => arabicCount(b) - arabicCount(a));
    const best = candidates[0];
    if (best) {
      const cleaned = cleanArabicName(best);
      if (containsArabic(cleaned)) return cleaned;
    }
  }
  const h1 = h1Text(page);
  if (!h1) return undefined;
  const beforeYear = h1.match(/^(.*?)\s*\((?:19|20)\d{2}\)/)?.[1]?.trim();
  if (beforeYear && containsArabic(beforeYear)) return cleanArabicName(beforeYear);
  return undefined;
}

/** Year shown in the work page title, if any. */
export function workYear(page: string): number | undefined {
  const raw = titleText(page);
  const match = raw?.match(/\b(19\d{2}|20[0-2]\d)\b/);
  return match?.[1] ? Number(match[1]) : undefined;
}

/** Latin names on a work page: the English title segment plus the H1 alternate name. */
export function latinNamesOf(page: string): string[] {
  const out: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || latinCount(trimmed) < 2 || isNoiseSegment(trimmed)) return;
    if (!out.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) out.push(trimmed);
  };
  const primary = englishNameOf(page);
  push(primary);
  const h1 = h1Text(page);
  if (h1) {
    const match = h1.match(/^(.*?)\s*\((19|20)\d{2}\)\s*(.*)$/);
    if (match) {
      const before = match[1]?.trim();
      const after = match[3]?.trim();
      if (after) push(after);
      if (before && latinCount(before) >= 2) push(before);
    }
  }
  return out;
}

async function getPage(http: HttpClient, url: string, signal?: AbortSignal): Promise<string | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await http.text(url, {
        timeoutMs: SEARCH_TIMEOUT_MS,
        retries: 0,
        ...(signal ? { signal } : {}),
        headers: { accept: "text/html" },
      });
      if (response.status === 429 && attempt === 0) {
        // elCinema rate-limits short bursts; back off once before giving up.
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (response.status < 200 || response.status >= 300) return undefined;
      return typeof response.body === "string" ? response.body : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function deadlineSignal(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

function plainPrefix(query: string, candidate: string): boolean {
  const q = plainTitle(query);
  const c = plainTitle(candidate);
  if (!q || !c) return false;
  if (c === q) return true;
  return c.startsWith(q) || q.startsWith(c);
}

function latinRelevance(query: string, names: readonly string[]): number {
  const bases = [...variants(query), ...originalTitleForms(query)];
  let best = 0;
  for (const name of names) {
    if (titleMatches(bases, name)) best = Math.max(best, 3);
    else if (plainPrefix(query, name)) best = Math.max(best, 2);
    else {
      const queryWords = latinFolded(query)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length >= 3);
      const nameWords = new Set(
        latinFolded(name)
          .split(/[^\p{L}\p{N}]+/u)
          .filter((word) => word.length >= 3),
      );
      if (queryWords.some((word) => nameWords.has(word))) best = Math.max(best, 1);
    }
  }
  return best;
}

/**
 * English/Latin names of an Arabic title from elCinema (search → work pages), best first.
 * Includes both the transliterated release name and the translated English name when present.
 */
export async function elcinemaNames(
  http: HttpClient,
  title: string,
  options: ElcinemaTitleOptions = {},
): Promise<string[]> {
  const trimmed = title.trim();
  if (!containsArabic(trimmed)) return [];
  if (options.signal?.aborted) return [];
  const local = await localElcinemaNames(trimmed, {
    ...(options.year !== undefined ? { year: options.year } : {}),
    ...(options.type ? { type: options.type } : {}),
  });
  if (local.length) return local;
  const key = cacheKey(["ar", arabicNormalized(trimmed)]);
  return lookupCached(key, options, async (controllerSignal) => {
    const searchPage = await getPage(
      http,
      `${ELCINEMA_BASE}/search/?q=${encodeURIComponent(trimmed)}`,
      controllerSignal,
    );
    if (!searchPage) return [];
    const ids = workIds(searchPage).slice(0, 3);
    if (!ids.length) return [];
    const franco = [...francoVariants(trimmed), ...francoVariants(trimmed.replace(/ة/g, "ا"))];
    const bases = franco.length ? franco : variants(trimmed);
    const out: string[] = [];
    // Work pages are fetched one at a time: elCinema answers concurrent bursts with 429s. All
    // names come from the first work that validates, so a sequel's name never joins this query.
    for (const id of ids) {
      const page = await getPage(http, `${ELCINEMA_BASE}/en/work/${id}/`, controllerSignal);
      if (!page) continue;
      const names = latinNamesOf(page);
      const validated = names.some((name) => titleMatches(bases, name));
      if (!validated) continue;
      for (const name of names) {
        if (out.length >= 2) break;
        if (!out.some((existing) => existing.toLowerCase() === name.toLowerCase())) out.push(name);
      }
      if (out.length) break;
    }
    return out;
  });
}

/**
 * Arabic names of a Latin/English title from elCinema (`/en/search/` → `/work/<id>/`). Used when
 * Cinemeta gives a Latin title for an Egyptian/Arabic work whose releases use the Arabic name.
 */
export async function elcinemaArabicNames(
  http: HttpClient,
  title: string,
  options: ElcinemaTitleOptions = {},
): Promise<string[]> {
  const trimmed = title.trim();
  if (!trimmed || containsArabic(trimmed)) return [];
  if (options.signal?.aborted) return [];
  const local = await localElcinemaNames(trimmed, {
    ...(options.year !== undefined ? { year: options.year } : {}),
    ...(options.type ? { type: options.type } : {}),
  });
  if (local.length) return local;
  const key = cacheKey(["en", latinFolded(trimmed), options.year]);
  return lookupCached(key, options, async (controllerSignal) => {
    const searchPage = await getPage(
      http,
      `${ELCINEMA_BASE}/en/search/?q=${encodeURIComponent(trimmed)}`,
      controllerSignal,
    );
    if (!searchPage) return [];
    const ids = workIds(searchPage).slice(0, 3);
    if (!ids.length) return [];
    const entries: Array<{ arabic: string; latinNames: string[]; relevance: number; year?: number; order: number }> =
      [];
    // The Arabic work page carries the Arabic title, year and Latin transliteration; the English
    // page adds the translated English name when the query used that instead. Requests run one
    // at a time to avoid elCinema's 429 burst limit.
    for (const [order, id] of ids.entries()) {
      const page = await getPage(http, `${ELCINEMA_BASE}/work/${id}/`, controllerSignal);
      if (!page) continue;
      const arabic = arabicNameOf(page);
      if (!arabic) continue;
      const year = workYear(page);
      let latinNames = latinNamesOf(page);
      let relevance = latinRelevance(trimmed, latinNames);
      if (relevance === 0) {
        const englishPage = await getPage(http, `${ELCINEMA_BASE}/en/work/${id}/`, controllerSignal);
        if (!englishPage) continue;
        const englishNames = latinNamesOf(englishPage);
        relevance = latinRelevance(trimmed, englishNames);
        if (relevance === 0) continue;
        latinNames = [...latinNames, ...englishNames];
      }
      entries.push({
        arabic,
        latinNames,
        relevance,
        ...(year !== undefined ? { year } : {}),
        order,
      });
      const exactYear = options.year === undefined || (year !== undefined && Math.abs(year - options.year) <= 1);
      if (relevance >= 3 && exactYear) break;
    }
    entries.sort((a, b) => {
      if (b.relevance !== a.relevance) return b.relevance - a.relevance;
      if (options.year !== undefined) {
        const diffA = a.year !== undefined ? Math.abs(a.year - options.year) : 99;
        const diffB = b.year !== undefined ? Math.abs(b.year - options.year) : 99;
        if (diffA !== diffB) return diffA - diffB;
      }
      return a.order - b.order;
    });
    const best = entries[0];
    if (!best) return [];
    const out = [best.arabic];
    for (const name of best.latinNames) {
      if (out.length >= 3) break;
      if (name.toLowerCase() === trimmed.toLowerCase()) continue;
      if (out.some((existing) => existing.toLowerCase() === name.toLowerCase())) continue;
      out.push(name);
    }
    return out;
  });
}

/**
 * Alternative spellings to search for a title: TheTVDB English/Arabic names first for series,
 * TMDB English/Latin/translated names first for movies (TMDB is also the series fallback when
 * TVDB has no key/match), then local Arabic/Franco forms. When no API key yields names, the
 * public TMDB page (Arabic title by id) and elCinema are queried together.
 */
export async function alternativeTitles(
  http: HttpClient,
  title: string,
  options: AlternativeTitleOptions = {},
): Promise<string[]> {
  const out: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || trimmed.toLowerCase() === title.trim().toLowerCase()) return;
    if (!out.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) out.push(trimmed);
  };
  const pushName = (value: string | undefined) => {
    push(value);
    // Other addons/catalog rows often omit the subtitle (`طالع نازل: الحب اللي كان` -> `طالع نازل`);
    // keep both forms so trackers named with either spelling are reached.
    for (const form of originalTitleForms(value?.trim() ?? "")) push(form);
  };
  const allVariants = variants(title).slice(1);
  const forms = originalTitleForms(title).slice(1);
  const lookupElcinema = (lookupOptions: ElcinemaLookupOptions) =>
    containsArabic(title) ? elcinemaNames(http, title, lookupOptions) : elcinemaArabicNames(http, title, lookupOptions);
  const type = options.type ?? "movie";
  // Instant O(1) lookup by IMDb id in the local elCinema index before hitting remote APIs.
  if (options.imdbId) {
    const localById = await localElcinemaNames(title, {
      imdbId: options.imdbId,
      type,
      ...(options.year !== undefined ? { year: options.year } : {}),
    });
    if (localById.length) {
      for (const name of localById) pushName(name);
      for (const variant of allVariants) push(variant);
      for (const form of forms) push(form);
      return out.slice(0, 8);
    }
  }
  const lookupOptions = {
    title,
    type,
    ...(options.imdbId ? { imdbId: options.imdbId } : {}),
    ...(options.year !== undefined ? { year: options.year } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.waitMs !== undefined ? { waitMs: options.waitMs } : {}),
  };
  const lookupTmdb = () =>
    tmdbAlternativeTitles(http, {
      ...lookupOptions,
      ...(options.tmdbApiKey ? { apiKey: options.tmdbApiKey } : {}),
    });
  const lookupTvdb = () =>
    tvdbAlternativeTitles(http, {
      ...lookupOptions,
      ...(options.tvdbApiKey ? { apiKey: options.tvdbApiKey } : {}),
      ...(options.tvdbPin ? { pin: options.tvdbPin } : {}),
    });
  let names: string[] = [];
  if (type === "series") {
    names = await lookupTvdb();
    if (!names.some((name) => name.trim() && name.trim().toLowerCase() !== title.trim().toLowerCase())) {
      names = await lookupTmdb();
    }
  } else {
    names = await lookupTmdb();
  }
  const hasNames = names.some((name) => name.trim() && name.trim().toLowerCase() !== title.trim().toLowerCase());
  let elNames: string[] = [];
  if (!hasNames) {
    const lookupPublicTmdb = async (): Promise<string[]> => {
      if (!options.tmdbId) return [];
      const pending = Promise.all([
        tmdbMetaById(http, {
          id: options.tmdbId,
          type,
          ...(options.tmdbApiKey ? { apiKey: options.tmdbApiKey } : {}),
          language: "ar",
          ...(options.signal ? { signal: options.signal } : {}),
        }),
        tmdbPublicTitles(http, {
          id: options.tmdbId,
          type,
          language: "ar",
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      ]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout =
        options.waitMs === undefined
          ? undefined
          : new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), Math.max(0, options.waitMs ?? 0));
              timer.unref?.();
            });
      let result: Awaited<typeof pending> | undefined;
      try {
        result = timeout ? await Promise.race([pending, timeout]) : await pending;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (!result) return [];
      const [detail, titles] = result;
      return [...(detail ? [detail.title, detail.originalTitle] : []), ...titles].filter((value): value is string =>
        Boolean(value?.trim()),
      );
    };
    const [publicResult, elResult] = await Promise.allSettled([lookupPublicTmdb(), lookupElcinema(options)]);
    const publicNames = publicResult.status === "fulfilled" ? publicResult.value : [];
    elNames = elResult.status === "fulfilled" ? elResult.value : [];
    if (publicNames.length) names = [...publicNames, ...names];
  }
  if (containsArabic(title)) {
    // Keep the normalized Arabic spelling and the most useful Franco forms around the
    // TVDB/TMDB/elCinema Latin names, which are usually the exact release spelling.
    for (const variant of allVariants.slice(0, 1)) push(variant);
    for (const name of names) pushName(name);
    for (const name of elNames) pushName(name);
    for (const variant of allVariants.slice(1)) push(variant);
    for (const form of forms) push(form);
  } else {
    for (const name of names) pushName(name);
    for (const name of elNames) pushName(name);
    for (const variant of allVariants) push(variant);
    for (const form of forms) push(form);
  }
  return out.slice(0, 8);
}
