import { createCache, cacheKey } from "../core/cache.js";
import { encodeBasic, type HttpClient } from "../core/http.js";
import { containsArabic, parseReleaseTiming, timingMatches, titleMatches } from "../core/arabic.js";
import { isArabicSubtitlesOnly } from "../core/languages.js";
import { normalizeText, parseReleaseName, seasonEpisodeLabel, significantTokens } from "../core/title.js";
import type { Candidate, Config, EasynewsConfig, Logger, SearchQuery } from "../core/types.js";
import { prioritizedQueryTitles, searchTitleText } from "./torrent/common.js";
import type { Source, SourceContext } from "./types.js";

/**
 * Easynews: a Usenet provider with its own search engine and HTTPS streaming, so it needs neither
 * an indexer nor a debrid account. Results are `web` candidates whose URL is the Easynews download
 * link; playback goes through Quantum's proxy, which adds the user's login as a header, so the
 * password never reaches the player.
 */

const SEARCH_URL = "https://members.easynews.com/2.0/search/solr-search/advanced";
const VIDEO_EXTENSIONS = "m4v,mov,avi,mpg,mpeg,mp4,mkv,wmv,ts,webm";

interface EasynewsItem {
  /** Post hash. */
  "0"?: string;
  /** Size, formatted ("1.4 GB"). */
  "4"?: string;
  /** File name without extension. */
  "10"?: string;
  /** Extension with the dot (".mkv"). */
  "11"?: string;
  /** Duration ("1h:52m:10s"). */
  "14"?: string;
  rawSize?: number;
  passwd?: boolean;
  virus?: boolean;
  type?: string;
}

interface EasynewsResponse {
  data?: EasynewsItem[];
  downURL?: string;
  dlFarm?: string;
  dlPort?: number | string;
}

export function easynewsAuth(account: EasynewsConfig): Record<string, string> {
  return { authorization: encodeBasic(account.username, account.password) };
}

export function isEasynewsUrl(url: string): boolean {
  try {
    return new URL(url).hostname === "members.easynews.com";
  } catch {
    return false;
  }
}

function searchTerms(query: SearchQuery, title = query.title): string {
  const base = searchTitleText(title);
  if (query.type === "series" && query.season !== undefined) {
    return `${base} ${seasonEpisodeLabel(query.season, query.episode)}`.trim();
  }
  return query.year ? `${base} ${query.year}`.trim() : base;
}

/**
 * Easynews matches words literally, so Arabic releases named `... الحلقة 1` (or bare titles when
 * a pack/year tag is absent) would never appear under `... S01E01`. Tried only after the primary
 * form for Arabic-audio searches finds no usable release.
 */
function extraSearchTerms(query: SearchQuery, title: string): string[] {
  const out: string[] = [];
  const push = (value: string) => {
    const trimmed = value.replace(/\s+/g, " ").trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  const forms = [title, searchTitleText(title)].filter(
    (value, index, all) => value && all.findIndex((other) => other.toLowerCase() === value.toLowerCase()) === index,
  );
  if (query.type === "series" && query.season !== undefined) {
    if (query.episode !== undefined) {
      for (const form of forms) {
        if (containsArabic(form)) push(`${form} الحلقة ${query.episode}`);
      }
    }
    // Bare titles catch releases named `Show.2026.S1E1` instead of literal `S01E01`.
    for (const form of forms) push(form);
    if (query.episode !== undefined) {
      for (const form of forms) push(`${form} EP${String(query.episode).padStart(2, "0")}`);
    }
  } else if (query.year) {
    for (const form of forms) push(form);
  }
  return out;
}

/** A result that is explicitly Arabic audio (or an Arabic-titled release with no foreign tag). */
function hasArabicAudio(candidate: Candidate): boolean {
  if (isArabicSubtitlesOnly(candidate.title)) return false;
  const languages = candidate.parsed.languages ?? [];
  if (languages.includes("ar")) return true;
  return languages.length === 0 && containsArabic(candidate.title);
}

function durationSeconds(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const h = Number(value.match(/(\d+)h/)?.[1] ?? 0);
  const m = Number(value.match(/(\d+)m/)?.[1] ?? 0);
  const s = Number(value.match(/(\d+)s/)?.[1] ?? 0);
  const total = h * 3600 + m * 60 + s;
  return total > 0 ? total : undefined;
}

function itemSize(item: EasynewsItem): number | undefined {
  if (item.rawSize && item.rawSize > 0) return item.rawSize;
  const match = item["4"]?.match(/([\d.,]+)\s*([KMGT]?B)/i);
  if (!match?.[1] || !match[2]) return undefined;
  const value = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return undefined;
  const unit = match[2].toUpperCase();
  const multiplier = unit === "TB" ? 1e12 : unit === "GB" ? 1e9 : unit === "MB" ? 1e6 : unit === "KB" ? 1e3 : 1;
  return Math.round(value * multiplier);
}

const easynewsSearchCaches = new WeakMap<HttpClient, ReturnType<typeof createCache<Candidate[]>>>();

function searchCache(http: HttpClient) {
  let cache = easynewsSearchCaches.get(http);
  if (!cache) {
    cache = createCache<Candidate[]>({ max: 500, ttlMs: 10 * 60_000 });
    easynewsSearchCaches.set(http, cache);
  }
  return cache;
}

async function searchEasynews(
  config: Config,
  query: SearchQuery,
  http: HttpClient,
  logger: Logger,
  opts: {
    limit?: number;
    signal?: AbortSignal;
    preferredTerms?: string[];
    /** NZB Atlas release being looked up: its own release name may differ from the catalogue title. */
    matchCandidate?: Candidate;
  } = {},
): Promise<Candidate[]> {
  const account = config.easynews;
  const limit = Math.max(1, opts.limit ?? 30);
  if (!account) return [];
  const arabicFocus = query.arabicAudio === true;
  // Arabic-audio searches need more spellings (Arabic-script title, its normalized form and the
  // Latin/Turkish aliases) to reach a dubbed release; other queries keep the 6-title budget.
  const matchTitles = prioritizedQueryTitles(query, 12);
  const allTitles = prioritizedQueryTitles(query, arabicFocus ? 5 : 6);
  if (!allTitles.length) return [];
  // Latin spellings first: they match Easynews' release names most reliably, and the loop stops
  // once a spelling returns a release that passes title and timing checks. Arabic-audio searches
  // put Arabic-script titles first, then original-title aliases ahead of the canonical (often
  // English) catalog title, so dubbed releases are not crowded out by foreign-audio results.
  const titles = arabicFocus
    ? allTitles
    : allTitles.length > 1
      ? [...allTitles].sort((a, b) => Number(containsArabic(a)) - Number(containsArabic(b)))
      : allTitles;
  const cache = searchCache(http);
  const searchOne = (terms: string): Promise<Candidate[]> =>
    cache.getOrSet(terms, 10 * 60_000, async () => {
      const url = new URL(SEARCH_URL);
      const params: Record<string, string> = {
        st: "adv",
        sb: "1",
        fex: VIDEO_EXTENSIONS,
        "fty[]": "VIDEO",
        spamf: "1",
        u: "1",
        gx: "1",
        pno: "1",
        sS: "3",
        s1: "relevance",
        s1d: "-",
        pby: "80",
        gps: terms,
      };
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      const response = await http.text(url.toString(), {
        headers: { ...easynewsAuth(account), accept: "application/json" },
        timeoutMs: 6_000,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      let data: EasynewsResponse = {};
      if (response.body.trim()) {
        try {
          data = JSON.parse(response.body) as EasynewsResponse;
        } catch {
          // Easynews sometimes answers an unsupported phrase with a 200 empty/HTML body; treat it
          // like no results instead of aborting the rest of the spellings.
          logger.debug({ source: "easynews" }, "easynews returned non-JSON body");
          return [];
        }
      }
      const base = (data.downURL ?? "https://members.easynews.com/dl").replace(/\/+$/, "");
      const farm = data.dlFarm ?? "auto";
      const port = String(data.dlPort ?? 443);
      const out: Candidate[] = [];
      for (const item of data.data ?? []) {
        const hash = item["0"];
        const name = item["10"];
        const ext = item["11"] ?? ".mkv";
        if (!hash || !name || item.passwd || item.virus) continue;
        if (item.type && item.type.toUpperCase() !== "VIDEO") continue;
        const seconds = durationSeconds(item["14"]);
        // Trailers and samples are short; a real episode is at least ~10 minutes.
        if ((seconds !== undefined && seconds < 600) || /\bsample\b/i.test(name)) continue;
        const minutes = seconds ? Math.round(seconds / 60) : undefined;
        const title = `${name}${ext}`;
        const webUrl = `${base}/${encodeURIComponent(farm)}/${encodeURIComponent(port)}/${encodeURIComponent(hash + ext)}/${encodeURIComponent(title)}`;
        if (!isEasynewsUrl(webUrl)) continue;
        const size = itemSize(item);
        out.push({
          key: `easynews:${hash}`,
          title,
          parsed: parseReleaseName(title),
          protocol: "web",
          sourceId: "easynews",
          sourceLabel: "Easynews",
          webUrl,
          direct: true,
          ...(size ? { size } : {}),
          ...(minutes ? { durationMinutes: minutes } : {}),
        });
        if (out.length >= 100) break;
      }
      return out;
    });
  const preferredTerms = (opts.preferredTerms ?? [])
    .map((term) => term.replace(/\s+/g, " ").trim())
    .filter((term, index, all) => term && all.indexOf(term) === index);
  const target = opts.matchCandidate;
  const matchesTarget = (candidate: Candidate): boolean => {
    if (!target) return false;
    const timing = parseReleaseTiming(candidate.title);
    const season = target.parsed.season ?? query.season;
    const episode = target.parsed.episode ?? query.episode;
    const year = target.parsed.year ?? query.year;
    if (!timingMatches(timing, season, episode, year)) return false;
    const targetBases = [target.title.replace(/\.[a-z0-9]{2,4}$/i, ""), target.parsed.cleanTitle ?? ""].filter(Boolean);
    if (targetBases.length && titleMatches(targetBases, candidate.title)) return true;
    return releaseMatchScore(target, candidate) >= 30;
  };
  const matchesQuery = (candidate: Candidate): boolean => {
    if (matchesTarget(candidate)) return true;
    const timing = parseReleaseTiming(candidate.title);
    return timingMatches(timing, query.season, query.episode, query.year) && titleMatches(matchTitles, candidate.title);
  };
  if (!arabicFocus) {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    const attempted: string[] = [];
    const addAttempt = (term: string) => {
      const trimmed = term.replace(/\s+/g, " ").trim();
      if (trimmed && !attempted.includes(trimmed)) attempted.push(trimmed);
    };
    for (const titleQuery of titles) {
      addAttempt(searchTerms(query, titleQuery));
      for (const extra of extraSearchTerms(query, titleQuery)) addAttempt(extra);
    }
    for (const term of preferredTerms) addAttempt(term);
    for (const term of attempted) {
      if (!term) continue;
      let rows: Candidate[];
      try {
        rows = await searchOne(term);
      } catch (error) {
        logger.debug({ err: String(error), source: "easynews" }, "easynews search failed");
        continue;
      }
      const matching = rows.filter(matchesQuery);
      for (const candidate of matching) {
        if (seen.has(candidate.key)) continue;
        seen.add(candidate.key);
        out.push(candidate);
        if (out.length >= limit) return out;
      }
      if (matching.length) break;
    }
    return out;
  }
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const maxRequests = 8;
  let requests = 0;
  let rateLimited = false;
  const preferredSet = new Set(preferredTerms);
  const tryTerm = async (term: string): Promise<boolean> => {
    if (requests >= maxRequests || opts.signal?.aborted || rateLimited) return false;
    requests += 1;
    let rows: Candidate[];
    try {
      rows = await searchOne(term);
    } catch (error) {
      const message = String(error);
      if (message.includes("429")) rateLimited = true;
      logger.debug({ err: message, source: "easynews" }, "easynews search failed");
      return false;
    }
    let strong = false;
    let matched = 0;
    for (const candidate of rows) {
      if (!matchesQuery(candidate) || seen.has(candidate.key)) continue;
      seen.add(candidate.key);
      out.push(candidate);
      matched += 1;
      if (hasArabicAudio(candidate)) strong = true;
    }
    return strong || (matched > 0 && preferredSet.has(term));
  };
  const primaryTerms: string[] = [];
  const arabicEpisodes: string[] = [];
  const latinBare: string[] = [];
  const arabicBare: string[] = [];
  const epTerms: string[] = [];
  const addUnique = (list: string[], value: string) => {
    const trimmed = value.replace(/\s+/g, " ").trim();
    if (!trimmed) return;
    if ([primaryTerms, arabicEpisodes, latinBare, arabicBare, epTerms].some((group) => group.includes(trimmed))) {
      return;
    }
    list.push(trimmed);
  };
  for (const term of preferredTerms) addUnique(primaryTerms, term);
  for (const titleQuery of titles) {
    addUnique(primaryTerms, searchTerms(query, titleQuery));
    for (const extra of extraSearchTerms(query, titleQuery)) {
      if (extra.includes("الحلقة")) addUnique(arabicEpisodes, extra);
      else if (/\bEP\d+\b/i.test(extra)) addUnique(epTerms, extra);
      else if (containsArabic(extra)) addUnique(arabicBare, extra);
      else addUnique(latinBare, extra);
    }
  }
  // Keep every title spelling ahead of the episode-name variants so the catalog title and
  // original alias always fit the fixed request budget. Short core titles come first because
  // release names often insert the subtitle between the title and `الحلقة N`.
  arabicEpisodes.sort((a, b) => a.length - b.length);
  const seenTerms = new Set<string>();
  for (const term of [...primaryTerms, ...arabicEpisodes, ...latinBare, ...arabicBare, ...epTerms]) {
    const key = term.toLowerCase();
    if (seenTerms.has(key)) continue;
    if (seenTerms.size >= maxRequests) break;
    seenTerms.add(key);
    if (await tryTerm(term)) break;
    if (rateLimited || opts.signal?.aborted) break;
  }
  // Keep dubbed releases ahead of untagged/foreign copies when the per-source limit trims results.
  out.sort((a, b) => Number(hasArabicAudio(b)) - Number(hasArabicAudio(a)));
  return out.slice(0, limit);
}

const releaseLookupCache = createCache<Candidate | null>({ max: 300, ttlMs: 10 * 60_000 });

function releaseTokens(title: string): Set<string> {
  return new Set(significantTokens(title.replace(/\.[a-z0-9]{2,4}$/i, "")));
}

/** Higher means a closer release match (same filename/group/quality/size wins). */
function releaseMatchScore(target: Candidate, easy: Candidate): number {
  let score = 0;
  if (normalizeText(target.title) === normalizeText(easy.title)) score += 100;
  const a = releaseTokens(target.title);
  const b = releaseTokens(easy.title);
  let common = 0;
  for (const token of a) if (b.has(token)) common += 1;
  if (a.size || b.size) score += (common / Math.max(1, Math.max(a.size, b.size))) * 20;
  if (
    target.parsed.group &&
    easy.parsed.group &&
    target.parsed.group.toLowerCase() === easy.parsed.group.toLowerCase()
  ) {
    score += 12;
  }
  if (target.parsed.quality && easy.parsed.quality && target.parsed.quality === easy.parsed.quality) score += 4;
  if (target.parsed.source && easy.parsed.source && target.parsed.source === easy.parsed.source) score += 2;
  if (target.size && easy.size) {
    const ratio = Math.max(target.size, easy.size) / Math.min(target.size, easy.size);
    if (ratio <= 1.05) score += 8;
    else if (ratio <= 1.15) score += 3;
    else if (ratio > 1.5) score -= 4;
  }
  return score;
}

/**
 * Find the Easynews copy of a Usenet release from another indexer (NZB Atlas, Prowlarr, Newznab).
 * The user's Easynews login streams the matching file directly, so a normal TorBox plan that
 * cannot fetch Usenet is not required for NZB Atlas playback.
 */
export async function findEasynewsRelease(
  config: Config,
  candidate: Candidate,
  query: SearchQuery,
  ctx: { http: HttpClient; logger: Logger; signal?: AbortSignal },
): Promise<Candidate | undefined> {
  if (!config.easynews || candidate.adult) return undefined;
  const parsed = candidate.parsed;
  const cleanTitle = parsed.cleanTitle || query.title || candidate.title;
  const baseTitle = query.title || cleanTitle;
  const altTitles: string[] = [];
  for (const value of [query.title, ...(query.altTitles ?? []), cleanTitle]) {
    const trimmed = value?.trim();
    if (!trimmed || trimmed === baseTitle || altTitles.includes(trimmed)) continue;
    altTitles.push(trimmed);
  }
  const year = parsed.year ?? query.year;
  const season = parsed.season ?? query.season;
  const episode = parsed.episode ?? query.episode;
  const lookupQuery: SearchQuery = {
    ...query,
    title: baseTitle,
    altTitles,
    adult: false,
    ...(year !== undefined ? { year } : {}),
    ...(season !== undefined ? { season } : {}),
    ...(episode !== undefined ? { episode } : {}),
  };
  const preferredTerms = [
    candidate.title
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      .replace(/[._]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ].filter((term) => term.length >= 3);
  const cacheId = cacheKey([
    "easynews-release",
    baseTitle,
    altTitles.join(","),
    year,
    season,
    episode,
    candidate.title,
  ]);
  const cached = releaseLookupCache.get(cacheId);
  if (cached !== undefined) return cached ?? undefined;
  try {
    const found = await searchEasynews(config, lookupQuery, ctx.http, ctx.logger, {
      limit: 30,
      preferredTerms,
      matchCandidate: candidate,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    if (!found.length) {
      releaseLookupCache.set(cacheId, null);
      return undefined;
    }
    found.sort((a, b) => releaseMatchScore(candidate, b) - releaseMatchScore(candidate, a));
    const best = found[0]!;
    releaseLookupCache.set(cacheId, best);
    return best;
  } catch (error) {
    ctx.logger.debug(
      { err: String(error), source: "easynews", release: candidate.title.slice(0, 80) },
      "easynews release lookup failed",
    );
    return undefined;
  }
}

export const easynewsSource: Source = {
  id: "easynews",
  label: "Easynews",
  protocol: "web",
  supports(query) {
    return !query.adult && Boolean(query.title);
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    return searchEasynews(ctx.config, query, ctx.http, ctx.logger, {
      limit,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
  },
};

export { searchEasynews };
