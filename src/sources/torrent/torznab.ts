import { XMLParser } from "fast-xml-parser";
import type { Candidate, SearchQuery, TorznabIndexerConfig } from "../../core/types.js";
import { looksAdult, parseReleaseName } from "../../core/title.js";
import { parseSize } from "../../core/util.js";
import { asArray, firstNumber, firstString, queryTitles } from "./common.js";
import type { Source, SourceContext } from "../types.js";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  allowBooleanAttributes: true,
});

interface TorznabItem {
  title?: unknown;
  link?: unknown;
  guid?: unknown;
  pubDate?: unknown;
  size?: unknown;
  enclosure?: unknown;
  "torznab:attr"?: unknown;
  "newznab:attr"?: unknown;
}

function attrMap(item: TorznabItem): Map<string, string> {
  const map = new Map<string, string>();
  for (const attr of [...asArray(item["torznab:attr"]), ...asArray(item["newznab:attr"])]) {
    if (attr && typeof attr === "object") {
      const name = (attr as Record<string, unknown>)["@_name"];
      const value = (attr as Record<string, unknown>)["@_value"];
      if (typeof name === "string" && value !== undefined) map.set(name.toLowerCase(), String(value));
    }
  }
  return map;
}

function normalizeBaseUrl(base: string): string {
  const url = new URL(base);
  if (url.pathname === "" || url.pathname === "/") url.pathname = "/api";
  return url.toString();
}

/**
 * Generic Torznab client. Works with Jackett, Prowlarr's per-indexer endpoints,
 * and any private tracker exposing Torznab.
 */
export function createTorznabSource(indexer: TorznabIndexerConfig): Source {
  return {
    id: `torznab:${indexer.name}`,
    label: `Torznab/${indexer.name}`,
    protocol: "torrent",
    supports(query) {
      return Boolean(query.title);
    },
    async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
      const pageSize = Math.min(100, Math.max(20, limit));
      const searchOne = async (titleQuery: string): Promise<Candidate[]> => {
        const out: Candidate[] = [];
        const seen = new Set<string>();
        let offset = 0;
        for (let page = 0; page < 20 && out.length < limit; page++) {
          const url = new URL(normalizeBaseUrl(indexer.url));
          url.searchParams.set("t", "search");
          url.searchParams.set("apikey", indexer.key);
          url.searchParams.set("extended", "1");
          url.searchParams.set("limit", String(pageSize));
          if (offset > 0) url.searchParams.set("offset", String(offset));
          url.searchParams.set("q", titleQuery);
          if (indexer.categories?.length) url.searchParams.set("cat", indexer.categories.join(","));
          const response = await ctx.http.text(url.toString(), {
            timeoutMs: 14_000,
            signal: ctx.signal,
            publicOnly: true,
            headers: { accept: "application/rss+xml, application/xml, application/json" },
          });
          if (!response.body.trim()) break;
          const parsed = xmlParser.parse(response.body) as Record<string, unknown>;
          const rss = parsed.rss as Record<string, unknown> | undefined;
          const channel = (rss?.channel ?? parsed.channel) as Record<string, unknown> | undefined;
          const items = asArray(channel?.item as TorznabItem | TorznabItem[]);
          if (!items.length) break;
          let added = 0;
          for (const item of items) {
            const title = firstString(item.title);
            if (!title) continue;
            const attrs = attrMap(item);
            const magnet =
              firstString(attrs.get("magneturl"), attrs.get("magnet")) ??
              (firstString(item.link)?.startsWith("magnet:") ? firstString(item.link) : undefined);
            const infoHash = firstString(attrs.get("infohash"), attrs.get("hash"));
            const enclosure = Array.isArray(item.enclosure) ? item.enclosure[0] : item.enclosure;
            const enclosureUrl =
              enclosure && typeof enclosure === "object"
                ? firstString((enclosure as Record<string, unknown>)["@_url"])
                : undefined;
            if (!infoHash && !magnet && !enclosureUrl) continue;
            const adult = /\bxxx\b|adult|porn/i.test(title) || looksAdult(title);
            if (query.adult ? !adult : !query.includeAdult && adult) continue;
            const parsedName = parseReleaseName(title);
            const size = firstNumber(attrs.get("size"), item.size, parseSize(firstString(item.size)));
            const seeders = firstNumber(attrs.get("seeders"), attrs.get("seed"));
            const peers = firstNumber(attrs.get("peers"), attrs.get("leechers"));
            const key = infoHash ? `t:${infoHash.toLowerCase()}` : `t:torznab:${title}:${size ?? 0}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
              key,
              title,
              parsed: {
                ...parsedName,
                ...(parsedName.season === undefined && query.season !== undefined ? { season: query.season } : {}),
                ...(parsedName.episode === undefined && query.episode !== undefined ? { episode: query.episode } : {}),
                ...(parsedName.adult || adult ? { adult: true } : {}),
              },
              protocol: "torrent",
              sourceId: "torznab",
              sourceLabel: `Torznab/${indexer.name}`,
              ...(infoHash ? { infoHash: infoHash.toLowerCase() } : {}),
              ...(magnet ? { magnet } : {}),
              ...(size ? { size } : {}),
              ...(seeders !== undefined ? { seeders } : {}),
              ...(peers !== undefined ? { peers } : {}),
              ...(firstString(item.pubDate) ? { pubDate: firstString(item.pubDate) } : {}),
              ...(parsedName.year ? { year: parsedName.year } : query.year ? { year: query.year } : {}),
              ...(adult ? { adult: true } : {}),
            });
            added += 1;
            if (out.length >= limit) break;
          }
          if (items.length < pageSize || added === 0) break;
          offset += items.length;
        }
        return out;
      };
      const titles = queryTitles(query, 4);
      if (!titles.length) return [];
      if (titles.length === 1 && titles[0]) return searchOne(titles[0]);
      const settled = await Promise.allSettled(titles.map(searchOne));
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
