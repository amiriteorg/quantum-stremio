import { containsArabic, latinFolded, originalTitleForms, variants } from "../../core/arabic.js";
import { parseReleaseName, seasonEpisodeLabel, looksAdult } from "../../core/title.js";
import type { Candidate, SearchQuery } from "../../core/types.js";
import { buildMagnet, normalizeHash, parseDate, parseSize } from "../../core/util.js";
import type { SourceContext } from "../types.js";

export const MAX_QUERY_TITLES = 6;

/** The primary title plus alternative spellings worth querying, deduplicated and capped. */
export function queryTitles(query: SearchQuery, max = MAX_QUERY_TITLES): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || out.length >= max) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  push(query.title);
  for (const form of originalTitleForms(query.title)) push(form);
  for (const alt of query.altTitles ?? []) {
    push(alt);
    for (const form of originalTitleForms(alt)) push(form);
  }
  for (const alt of query.altTitles ?? []) {
    for (const variant of variants(alt)) push(variant);
  }
  for (const variant of variants(query.title)) push(variant);
  return out;
}

/**
 * Query titles ordered for the work: Arabic-audio searches put Arabic-script titles first, then
 * original-title/Latin aliases, and keep the canonical catalog title (often an English
 * translation) last so a generic foreign match cannot crowd out the Arabic release.
 */
export function prioritizedQueryTitles(query: SearchQuery, max = MAX_QUERY_TITLES): string[] {
  const arabicFocus = query.arabicAudio === true || containsArabic(query.title);
  if (!arabicFocus) return queryTitles(query, max);
  const rawTitles = queryTitles(query, Math.max(max, 20));
  const canonicalKey = query.title.trim().toLowerCase();
  // Latin transliterations differing only by diacritics ("Mehmed Fetihler Sultanı" / "Sultani")
  // are the same query for trackers; keep one so useful aliases fit the budget.
  const titles: string[] = [];
  for (const title of rawTitles) {
    if (!containsArabic(title)) {
      const plain = searchTitleText(title).toLowerCase();
      const folded = latinFolded(plain).toLowerCase();
      const existingIndex = titles.findIndex(
        (existing) => !containsArabic(existing) && latinFolded(searchTitleText(existing)).toLowerCase() === folded,
      );
      if (existingIndex >= 0) {
        const existing = titles[existingIndex] ?? "";
        const existingIsCanonical = existing.trim().toLowerCase() === canonicalKey;
        const currentIsCanonical = title.trim().toLowerCase() === canonicalKey;
        // Prefer the plain ASCII spelling (Easynews/trackers match `Muhtemel Ask` but not
        // `Muhtemel Aşk`) without letting it replace the canonical catalog title.
        if (!existingIsCanonical && (currentIsCanonical || (plain === folded && existing.toLowerCase() !== folded))) {
          titles[existingIndex] = title;
        }
        continue;
      }
    }
    titles.push(title);
  }
  const explicitKeys = new Set([query.title, ...(query.altTitles ?? [])].map((title) => title.trim().toLowerCase()));
  const foldedExplicitKeys = new Set(
    [query.title, ...(query.altTitles ?? [])].map((title) => latinFolded(title).toLowerCase()),
  );
  // A work can carry many Arabic aliases (full title, short title, subtitle, variants). Keep the
  // first two ahead of Latin spellings, then let original/English titles use the budget too.
  const earlyArabic = new Set<string>();
  for (const title of titles) {
    const key = title.trim().toLowerCase();
    if (key === canonicalKey || !containsArabic(title)) continue;
    if (earlyArabic.size >= 2) break;
    earlyArabic.add(key);
  }
  const ordered = [...titles].sort((a, b) => {
    const rank = (title: string): number => {
      const key = title.trim().toLowerCase();
      const canonical = key === canonicalKey;
      if (containsArabic(title)) return canonical ? 0 : earlyArabic.has(key) ? 1 : 5;
      // Explicit multi-word titles are more useful than generic one-word aliases; keep the
      // catalog title after real aliases but ahead of generated Franco spellings.
      if (!canonical && (explicitKeys.has(key) || foldedExplicitKeys.has(key))) {
        return searchTitleText(title).split(/\s+/).filter(Boolean).length > 1 ? 2 : 3;
      }
      return canonical ? 4 : 5;
    };
    return rank(a) - rank(b);
  });
  const out = ordered.slice(0, max);
  // The catalog title must always reach source search: a flood of translated aliases must never
  // push it out of the budget (NZB Atlas and torrent trackers often name releases with it).
  if (out.length && !out.includes(query.title.trim())) {
    const canonical = titles.find((title) => title.trim().toLowerCase() === canonicalKey) ?? query.title.trim();
    if (out.length >= max) out[out.length - 1] = canonical;
    else out.push(canonical);
  }
  return out;
}

/** Punctuation-free search text for trackers whose title search is a literal filename match. */
export function searchTitleText(title: string): string {
  return title
    .replace(/[:：|]/g, " ")
    .replace(/['’`]/g, "")
    .replace(/\s+[-–—]\s+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function searchPhraseFor(query: SearchQuery, title: string): string {
  let phrase = title.trim();
  if (query.type === "series" && query.season !== undefined) {
    phrase += ` ${seasonEpisodeLabel(query.season, query.episode)}`;
  } else if (query.year && !query.adult) {
    phrase += ` ${query.year}`;
  }
  if (query.extraTerms?.length) {
    phrase += ` ${query.extraTerms.slice(0, 4).join(" ")}`;
  }
  return phrase.replace(/\s+/g, " ").trim();
}

export function searchPhrase(query: SearchQuery): string {
  return searchPhraseFor(query, query.title);
}

export function titleOnly(query: SearchQuery): string {
  return query.title.trim();
}

export function searchPhrases(query: SearchQuery): string[] {
  return queryTitles(query).map((title) => searchPhraseFor(query, title));
}

export function makeTorrentCandidate(opts: {
  title: string;
  sourceId: string;
  sourceLabel: string;
  hash?: string;
  magnet?: string;
  size?: number;
  seeders?: number;
  peers?: number;
  pubDate?: string | number;
  adult?: boolean;
  poster?: string;
  query: SearchQuery;
  fileCount?: number;
  description?: string;
}): Candidate | undefined {
  const hash = normalizeHash(opts.hash) ?? (opts.magnet ? normalizeHash(opts.magnet) : undefined);
  if (!hash && !opts.magnet) return undefined;
  const parsed = parseReleaseName(opts.title);
  const adult = opts.adult ?? parsed.adult ?? looksAdult(opts.title);
  const size = opts.size !== undefined && opts.size > 0 ? parseSize(opts.size) : undefined;
  const pubDateMs = parseDate(opts.pubDate);
  return {
    key: hash ? `t:${hash}` : `t:${opts.sourceId}:${opts.title}:${size ?? 0}`,
    title: opts.title,
    parsed: {
      ...parsed,
      ...(adult ? { adult: true } : {}),
      ...(parsed.season === undefined && opts.query.season !== undefined ? { season: opts.query.season } : {}),
      ...(parsed.episode === undefined && opts.query.episode !== undefined ? { episode: opts.query.episode } : {}),
    },
    protocol: "torrent",
    sourceId: opts.sourceId,
    sourceLabel: opts.sourceLabel,
    ...(hash ? { infoHash: hash } : {}),
    ...(opts.magnet || hash ? { magnet: opts.magnet ?? buildMagnet(hash as string, opts.title) } : {}),
    ...(size ? { size } : {}),
    ...(opts.seeders !== undefined ? { seeders: Math.max(0, Math.round(opts.seeders)) } : {}),
    ...(opts.peers !== undefined ? { peers: Math.max(0, Math.round(opts.peers)) } : {}),
    ...(pubDateMs ? { pubDate: new Date(pubDateMs).toISOString() } : {}),
    ...(adult ? { adult: true } : {}),
    ...(parsed.year ? { year: parsed.year } : opts.query.year ? { year: opts.query.year } : {}),
    ...(opts.poster ? { poster: opts.poster } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.fileCount ? { fileCount: opts.fileCount } : {}),
  };
}

export function isVideoCategory(categoryId: number | string | undefined): boolean {
  const id = Number(categoryId);
  if (!Number.isFinite(id)) return true;
  return id >= 200 && id < 300;
}

export function isAdultCategory(categoryId: number | string | undefined): boolean {
  const id = Number(categoryId);
  if (!Number.isFinite(id)) return false;
  return id >= 500 && id < 600;
}

export function normalizeCategoryIds(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.map((v) => Number(v)).filter((v) => Number.isFinite(v));
  }
  if (typeof value === "number") return [value];
  if (typeof value === "string") {
    return value
      .split(/[,\s]+/)
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v));
  }
  return [];
}

export function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

/**
 * Public torrent APIs move between domains. A failover tries each base in order, remembers the
 * first that answers for 30 minutes, and only fails when every base does.
 */
export function createBaseFailover(bases: readonly string[]) {
  let preferred = 0;
  let until = 0;
  return {
    bases,
    async json<T>(
      ctx: { http: SourceContext["http"]; signal?: AbortSignal },
      path: string,
      params: Record<string, string>,
      timeoutMs = 7_000,
    ): Promise<T> {
      const now = Date.now();
      const order = [...new Set(now < until ? [preferred, ...bases.keys()] : [...bases.keys()])];
      let lastError: unknown;
      for (const i of order) {
        const url = new URL(`${bases[i]}${path}`);
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        try {
          const body = await ctx.http.json<T>(url.toString(), { timeoutMs, retries: 0, signal: ctx.signal });
          // Remember the base that answered for 30 minutes from when it took over — not from every
          // success — so the primary is tried again once that window ends.
          if (i !== preferred || now >= until) {
            preferred = i;
            until = now + 30 * 60_000;
          }
          return body;
        } catch (error) {
          lastError = error;
          if (ctx.signal?.aborted) break;
        }
      }
      throw lastError instanceof Error ? lastError : new Error("All API bases failed");
    },
    reset(): void {
      preferred = 0;
      until = 0;
    },
  };
}
