import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { createCache, type TtlCache } from "../../core/cache.js";
import { containsArabic, parseReleaseTiming, timingMatches, titleMatches } from "../../core/arabic.js";
import type { Candidate, MediaType, SearchQuery } from "../../core/types.js";
import { parseReleaseName, seasonEpisodeLabel, looksAdult } from "../../core/title.js";
import {
  asArray,
  firstNumber,
  firstString,
  normalizeCategoryIds,
  prioritizedQueryTitles,
  searchTitleText,
} from "../torrent/common.js";
import type { Source, SourceContext } from "../types.js";

const newznabPageCaches = new WeakMap<object, TtlCache<string>>();

function pageCache(http: object): TtlCache<string> {
  let cache = newznabPageCaches.get(http);
  if (!cache) {
    cache = createCache<string>({ max: 800, ttlMs: 5 * 60_000 });
    newznabPageCaches.set(http, cache);
  }
  return cache;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  allowBooleanAttributes: true,
});

interface NewznabItem {
  title?: unknown;
  link?: unknown;
  guid?: unknown;
  pubDate?: unknown;
  category?: unknown;
  size?: unknown;
  enclosure?: unknown;
  "newznab:attr"?: unknown;
  "torznab:attr"?: unknown;
}

function attrMap(item: NewznabItem): Map<string, string> {
  const map = new Map<string, string>();
  for (const attr of [...asArray(item["newznab:attr"]), ...asArray(item["torznab:attr"])]) {
    if (attr && typeof attr === "object") {
      const name = (attr as Record<string, unknown>)["@_name"];
      const value = (attr as Record<string, unknown>)["@_value"];
      if (typeof name === "string" && value !== undefined) map.set(name.toLowerCase(), String(value));
    }
  }
  return map;
}

function categoryText(item: NewznabItem): string {
  const categories = asArray(item.category);
  return categories
    .map((c) => {
      if (typeof c === "string") return c;
      if (c && typeof c === "object") {
        const rec = c as Record<string, unknown>;
        return [rec["#text"], rec["@_name"]].filter((v) => typeof v === "string").join(" ");
      }
      return "";
    })
    .join(" ");
}

function parseSizeFromItem(item: NewznabItem, attrs: Map<string, string>): number | undefined {
  const attrSize = firstNumber(attrs.get("size"), attrs.get("filesize"));
  if (attrSize !== undefined) return attrSize;
  const direct = firstNumber(item.size);
  if (direct !== undefined) return direct;
  const enclosure = item.enclosure;
  const enclosureObj = Array.isArray(enclosure) ? enclosure[0] : enclosure;
  if (enclosureObj && typeof enclosureObj === "object") {
    return firstNumber((enclosureObj as Record<string, unknown>)["@_length"]);
  }
  return undefined;
}

function nzbLink(item: NewznabItem): string | undefined {
  const enclosure = item.enclosure;
  const enclosureObj = Array.isArray(enclosure) ? enclosure[0] : enclosure;
  if (enclosureObj && typeof enclosureObj === "object") {
    const url = (enclosureObj as Record<string, unknown>)["@_url"];
    if (typeof url === "string" && /^https?:/i.test(url)) return url;
  }
  const link = firstString(item.link, item.guid);
  if (link && /^https?:/i.test(link)) return link;
  return undefined;
}

function parseXmlItems(body: string): NewznabItem[] {
  const parsed = xmlParser.parse(body) as Record<string, unknown>;
  const rss = parsed.rss as Record<string, unknown> | undefined;
  const channel = rss?.channel as Record<string, unknown> | undefined;
  const items = channel?.item ?? (parsed.channel as Record<string, unknown> | undefined)?.item;
  return asArray(items as NewznabItem | NewznabItem[]);
}

function parseJsonItems(body: string): NewznabItem[] {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const channel = (parsed.channel ?? parsed) as Record<string, unknown>;
    const items = channel.item ?? parsed.item;
    return asArray(items as NewznabItem | NewznabItem[]);
  } catch {
    return [];
  }
}

function normalizeBaseUrl(base: string): string {
  const url = new URL(base);
  if (url.pathname === "" || url.pathname === "/") url.pathname = "/api";
  return url.toString();
}

function buildItem(item: NewznabItem, indexerName: string, query: SearchQuery): Candidate | undefined {
  const title = firstString(item.title);
  if (!title) return undefined;
  const attrs = attrMap(item);
  const category = `${categoryText(item)} ${attrs.get("category") ?? ""}`;
  const categoryIds = normalizeCategoryIds(category.match(/\b\d{4,7}\b/g)?.join(","));
  const adultCategory = categoryIds.some((id) => id >= 6000 && id < 7000) || /\bxxx\b|adult|porn/i.test(category);
  const adult = adultCategory || looksAdult(title);
  if (query.adult ? !adult : !query.includeAdult && adultCategory) return undefined;
  const nzbUrl = nzbLink(item);
  if (!nzbUrl) return undefined;
  const size = parseSizeFromItem(item, attrs);
  const pubDate = firstString(item.pubDate);
  const parsed = parseReleaseName(title);
  const guid = firstString(item.guid) ?? nzbUrl;
  return {
    key: `nzb:${guid}`,
    title,
    parsed: {
      ...parsed,
      ...(parsed.season === undefined && query.season !== undefined ? { season: query.season } : {}),
      ...(parsed.episode === undefined && query.episode !== undefined ? { episode: query.episode } : {}),
      ...(adult ? { adult: true } : {}),
    },
    protocol: "nzb",
    sourceId: "newznab",
    sourceLabel: `NZB/${indexerName}`,
    nzbUrl,
    ...(size ? { size } : {}),
    ...(firstNumber(attrs.get("seeders"), attrs.get("seed")) !== undefined
      ? { seeders: firstNumber(attrs.get("seeders"), attrs.get("seed")) }
      : {}),
    ...(pubDate ? { pubDate } : {}),
    ...(parsed.year ? { year: parsed.year } : query.year ? { year: query.year } : {}),
    ...(adult ? { adult: true } : {}),
  };
}

/** Generic Newznab (and Torznab) client used by nzb.life, NZBgeek, etc. */
export function createNewznabSource(indexer: {
  name: string;
  url: string;
  key: string;
  categories?: number[];
}): Source {
  return {
    id: `newznab:${indexer.name}`,
    label: `NZB/${indexer.name}`,
    protocol: "nzb",
    supports(query) {
      return Boolean(query.title);
    },
    async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
      const base = normalizeBaseUrl(indexer.url);
      const series = query.type === "series";
      const arabicFocus = query.arabicAudio === true;
      const pageSize = Math.min(100, Math.max(20, limit));
      interface SearchRequest {
        titleQuery: string;
        /** A plain `t=search` fallback for Arabic `الحلقة N` release names that TV search misses. */
        generic?: boolean;
      }
      const searchOne = async (request: SearchRequest | string, signal?: AbortSignal): Promise<Candidate[]> => {
        const spec: SearchRequest = typeof request === "string" ? { titleQuery: request } : request;
        const generic = spec.generic === true;
        const titleQuery = spec.titleQuery;
        const requestSignal = signal && ctx.signal ? AbortSignal.any([signal, ctx.signal]) : (signal ?? ctx.signal);
        const out: Candidate[] = [];
        const seen = new Set<string>();
        let offset = 0;
        for (let page = 0; page < 20 && out.length < limit; page++) {
          const url = new URL(base);
          url.searchParams.set("t", series && query.season !== undefined && !generic ? "tvsearch" : "search");
          url.searchParams.set("apikey", indexer.key);
          url.searchParams.set("extended", "1");
          url.searchParams.set("limit", String(pageSize));
          if (offset > 0) url.searchParams.set("offset", String(offset));
          if (titleQuery) url.searchParams.set("q", titleQuery);
          if (series && !generic) {
            if (query.season !== undefined) url.searchParams.set("season", String(query.season));
            if (query.episode !== undefined) url.searchParams.set("ep", String(query.episode));
            if (query.imdbId && query.season === undefined)
              url.searchParams.set("imdbid", query.imdbId.replace(/^tt/, ""));
          } else if (query.imdbId && !generic) {
            url.searchParams.set("imdbid", query.imdbId.replace(/^tt/, ""));
          }
          if (indexer.categories?.length) url.searchParams.set("cat", indexer.categories.join(","));
          const urlString = url.toString();
          const cacheKey = createHash("sha256").update(urlString).digest("hex");
          const cache = pageCache(ctx.http);
          let body = cache.get(cacheKey);
          if (body === undefined) {
            const response = await ctx.http.text(urlString, {
              timeoutMs: 10_000,
              ...(requestSignal ? { signal: requestSignal } : {}),
              publicOnly: true,
              headers: { accept: "application/rss+xml, application/xml, application/json" },
            });
            body = response.body;
            cache.set(cacheKey, body);
          }
          const items = body.trim().startsWith("{") ? parseJsonItems(body) : parseXmlItems(body);
          if (!items.length) break;
          let added = 0;
          for (const item of items) {
            const candidate = buildItem(item, indexer.name, query);
            if (candidate && !seen.has(candidate.key)) {
              seen.add(candidate.key);
              out.push(candidate);
              added += 1;
            }
            if (out.length >= limit) break;
          }
          if (items.length < pageSize || added === 0) break;
          offset += items.length;
        }
        return out;
      };
      const titles = prioritizedQueryTitles(query, arabicFocus ? 6 : 4);
      if (!titles.length) return [];
      const out: Candidate[] = [];
      const seen = new Set<string>();
      const addRows = (rows: Candidate[]) => {
        for (const candidate of rows) {
          if (seen.has(candidate.key)) continue;
          seen.add(candidate.key);
          out.push(candidate);
          if (out.length >= limit) return true;
        }
        return false;
      };
      if (!series) {
        const settled = await Promise.allSettled(titles.map((title) => searchOne({ titleQuery: title })));
        for (const result of settled) {
          if (result.status !== "fulfilled") continue;
          if (addRows(result.value)) return out;
        }
        return out;
      }
      // Indexed TV search is fast; one request catches the common case, then the slow free-text
      // fallback below handles missing/dubbed episode releases without stacking timeouts.
      const primaryTitle = titles[0];
      if (primaryTitle) {
        try {
          if (addRows(await searchOne({ titleQuery: primaryTitle })) || out.length >= limit) return out;
        } catch (error) {
          ctx.logger.debug({ err: String(error), source: `newznab:${indexer.name}` }, "newznab title search failed");
        }
      }
      if (out.length || query.season === undefined) return out;

      // Many indexers (NZB Atlas included) do not expose dubbed/Arabic series through tvsearch's
      // separate season/ep fields, but their free-text search finds the exact `Title SxxEyy` /
      // `Title الحلقة N` release names. Free-text search is much slower, so try the canonical and
      // original Latin titles first, then Arabic forms, and abandon the slowest request once a
      // sibling query in the pair returns results.
      const label = seasonEpisodeLabel(query.season, query.episode);
      const latinOrder = titles.filter((title) => !containsArabic(title));
      const arabicTitles = titles.filter((title) => containsArabic(title)).sort((a, b) => a.length - b.length);
      const matchBases = prioritizedQueryTitles(query, 16);
      const fallbackQueries: string[] = [];
      const pushFallback = (value: string) => {
        const trimmed = value.replace(/\s+/g, " ").trim();
        if (trimmed && !fallbackQueries.includes(trimmed)) fallbackQueries.push(trimmed);
      };
      for (const title of latinOrder) {
        const base = searchTitleText(title);
        if (label) pushFallback(`${base} ${label}`);
      }
      for (const title of arabicTitles) {
        const base = searchTitleText(title);
        if (query.episode !== undefined) pushFallback(`${base} الحلقة ${query.episode}`);
        if (label) pushFallback(`${base} ${label}`);
      }
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), 12_000);
      timer.unref?.();
      try {
        for (let index = 0; index < fallbackQueries.length; index += 2) {
          if (deadline.signal.aborted || ctx.signal?.aborted) break;
          const batch = fallbackQueries.slice(index, index + 2);
          const isRelevant = (candidate: Candidate) =>
            titleMatches(matchBases, candidate.title) &&
            timingMatches(parseReleaseTiming(candidate.title), query.season, query.episode, query.year);
          const rows = await new Promise<Candidate[]>((resolve) => {
            const local = new AbortController();
            const signal = AbortSignal.any([local.signal, deadline.signal]);
            let left = batch.length;
            let settled = false;
            const finish = (value: Candidate[]) => {
              if (settled) return;
              settled = true;
              local.abort();
              resolve(value);
            };
            for (const fallbackTitle of batch) {
              searchOne({ titleQuery: fallbackTitle, generic: true }, signal)
                .then((found) => {
                  const relevant = found.filter(isRelevant);
                  if (relevant.length) finish(relevant);
                  else if (--left === 0) finish([]);
                })
                .catch(() => {
                  if (--left === 0) finish([]);
                });
            }
          });
          if (rows.length && addRows(rows)) break;
          if (out.length) break;
        }
      } finally {
        clearTimeout(timer);
      }
      return out;
    },
  };
}

/** Prowlarr unifies Torznab/Newznab indexers; one key covers everything. */
export function createProwlarrSource(config: { url: string; key: string; indexerIds?: number[] }): Source {
  return {
    id: "prowlarr",
    label: "Prowlarr",
    protocol: "torrent",
    supports(query) {
      return Boolean(query.title);
    },
    async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
      const base = config.url.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
      const pageSize = Math.min(100, Math.max(20, limit));
      const searchOne = async (titleQuery: string): Promise<Candidate[]> => {
        const out: Candidate[] = [];
        const seen = new Set<string>();
        let offset = 0;
        for (let page = 0; page < 20 && out.length < limit; page++) {
          const url = new URL(`${base}/api/v1/search`);
          url.searchParams.set("query", titleQuery);
          url.searchParams.set("type", "search");
          url.searchParams.set("limit", String(pageSize));
          if (offset > 0) url.searchParams.set("offset", String(offset));
          if (config.indexerIds?.length) url.searchParams.set("indexerIds", config.indexerIds.join(","));
          const response = await ctx.http.json<unknown>(url.toString(), {
            timeoutMs: 16_000,
            signal: ctx.signal,
            publicOnly: true,
            headers: { "x-api-key": config.key, accept: "application/json" },
          });
          const rows = asArray(response as unknown[] | Record<string, unknown>);
          if (!rows.length) break;
          let added = 0;
          for (const raw of rows) {
            if (!raw || typeof raw !== "object") continue;
            const row = raw as Record<string, unknown>;
            const title = firstString(row.title);
            if (!title) continue;
            const protocol = firstString(row.protocol)?.toLowerCase();
            const isUsenet = protocol === "usenet" || (!row.magnetUrl && !row.infoHash && Boolean(row.downloadUrl));
            const size = firstNumber(row.size);
            const seeders = firstNumber(row.seeders, row.seed);
            const pubDate = firstString(row.publishDate);
            const indexer = firstString(row.indexer, row.indexerName) ?? "indexer";
            const categories = asArray(row.categories as unknown[] | Record<string, unknown>);
            const adultCategory = categories.some((c) => {
              if (!c || typeof c !== "object") return false;
              const id = firstNumber((c as Record<string, unknown>).id);
              const name = firstString((c as Record<string, unknown>).name) ?? "";
              return (id !== undefined && id >= 6000 && id < 7000) || /\bxxx\b|adult|porn/i.test(name);
            });
            const adult = adultCategory || looksAdult(title);
            if (query.adult ? !adult : !query.includeAdult && adultCategory) continue;
            const parsed = parseReleaseName(title);
            let candidate: Candidate | undefined;
            if (isUsenet) {
              const downloadUrl = firstString(row.downloadUrl, row.guid);
              if (!downloadUrl) continue;
              candidate = {
                key: `nzb:${firstString(row.guid) ?? downloadUrl}`,
                title,
                parsed: {
                  ...parsed,
                  ...(parsed.season === undefined && query.season !== undefined ? { season: query.season } : {}),
                  ...(parsed.episode === undefined && query.episode !== undefined ? { episode: query.episode } : {}),
                },
                protocol: "nzb",
                sourceId: "prowlarr",
                sourceLabel: `Prowlarr/${indexer}`,
                nzbUrl: downloadUrl,
                ...(size ? { size } : {}),
                ...(pubDate ? { pubDate } : {}),
                ...(adult ? { adult: true } : {}),
              };
            } else {
              const magnet = firstString(row.magnetUrl);
              const hash =
                firstString(row.infoHash) ?? (magnet ? magnet.match(/urn:btih:([a-zA-Z0-9]+)/)?.[1] : undefined);
              if (!hash && !magnet) continue;
              candidate = {
                key: hash ? `t:${hash}` : `t:prowlarr:${title}`,
                title,
                parsed,
                protocol: "torrent",
                sourceId: "prowlarr",
                sourceLabel: `Prowlarr/${indexer}`,
                ...(hash ? { infoHash: hash.toLowerCase() } : {}),
                ...(magnet ? { magnet } : {}),
                ...(size ? { size } : {}),
                ...(seeders !== undefined ? { seeders } : {}),
                ...(pubDate ? { pubDate } : {}),
                ...(adult ? { adult: true } : {}),
              };
            }
            if (candidate && !seen.has(candidate.key)) {
              seen.add(candidate.key);
              out.push(candidate);
              added += 1;
            }
            if (out.length >= limit) break;
          }
          if (rows.length < pageSize || added === 0) break;
          offset += rows.length;
        }
        return out;
      };
      const titles = prioritizedQueryTitles(query, query.arabicAudio === true ? 6 : 4);
      if (!titles.length) return [];
      if (titles.length === 1 && titles[0]) return searchOne(titles[0]);
      const settled = await Promise.allSettled(titles.map((title) => searchOne(title)));
      const out: Candidate[] = [];
      const seen = new Set<string>();
      for (const result of settled) {
        if (result.status !== "fulfilled") continue;
        for (const candidate of result.value) {
          if (seen.has(candidate.key)) continue;
          seen.add(candidate.key);
          out.push(candidate);
          if (out.length >= limit) return out;
        }
      }
      return out;
    },
  };
}

export function newznabQueryForSeries(query: SearchQuery): string {
  return `${query.title} ${seasonEpisodeLabel(query.season, query.episode)}`.trim();
}

export type { MediaType };
