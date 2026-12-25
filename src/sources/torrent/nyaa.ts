import { XMLParser } from "fast-xml-parser";
import type { Candidate, SearchQuery } from "../../core/types.js";
import { looksAdult, parseReleaseName } from "../../core/title.js";
import { buildMagnet, parseSize } from "../../core/util.js";
import { asArray, firstNumber, firstString, queryTitles, searchPhraseFor } from "./common.js";
import type { Source, SourceContext } from "../types.js";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

interface NyaaItem {
  title?: unknown;
  link?: unknown;
  guid?: unknown;
  pubDate?: unknown;
  "nyaa:infoHash"?: unknown;
  "nyaa:seeders"?: unknown;
  "nyaa:leechers"?: unknown;
  "nyaa:size"?: unknown;
  "nyaa:category"?: unknown;
  "nyaa:categoryId"?: unknown;
}

function animePhrase(query: SearchQuery, title: string): string {
  if (query.anime && query.episode !== undefined) {
    return `${title} ${String(query.episode).padStart(2, "0")}`.trim();
  }
  return searchPhraseFor(query, title);
}

/** Nyaa is the canonical anime tracker: fast RSS, magnets and seeders, no key. */
export const nyaaSource: Source = {
  id: "nyaa",
  label: "Nyaa",
  protocol: "torrent",
  supports(query) {
    return Boolean(query.title) && (query.anime === true || query.type === "series");
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.nyaa === false) return [];
    const fetchItems = async (title: string): Promise<NyaaItem[]> => {
      const url = new URL("https://nyaa.si/");
      url.searchParams.set("page", "rss");
      url.searchParams.set("q", animePhrase(query, title));
      url.searchParams.set("c", "1_0");
      url.searchParams.set("f", "0");
      const response = await ctx.http.text(url.toString(), {
        timeoutMs: 12_000,
        signal: ctx.signal,
        headers: { accept: "application/rss+xml, application/xml" },
      });
      const parsed = xmlParser.parse(response.body) as Record<string, unknown>;
      const rss = parsed.rss as Record<string, unknown> | undefined;
      const channel = (rss?.channel ?? parsed.channel) as Record<string, unknown> | undefined;
      return asArray(channel?.item as NyaaItem | NyaaItem[]);
    };
    const titles = queryTitles(query);
    if (!titles.length) return [];
    let itemBatches: NyaaItem[][];
    if (titles.length === 1 && titles[0]) {
      itemBatches = [await fetchItems(titles[0])];
    } else {
      const settled = await Promise.allSettled(titles.map(fetchItems));
      itemBatches = settled.map((result) => (result.status === "fulfilled" ? result.value : []));
    }
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const items of itemBatches) {
      for (const item of items) {
        const title = firstString(item.title);
        const hash = firstString(item["nyaa:infoHash"]);
        if (!title || !hash) continue;
        const key = `t:${hash.toLowerCase()}`;
        if (seen.has(key)) continue;
        const adult = looksAdult(title) || /hentai/i.test(firstString(item["nyaa:category"]) ?? "");
        if (query.adult ? !adult : !query.includeAdult && adult) continue;
        seen.add(key);
        const parsedName = parseReleaseName(title);
        const seeders = firstNumber(item["nyaa:seeders"]);
        const peers = firstNumber(item["nyaa:leechers"]);
        const sizeText = firstString(item["nyaa:size"]);
        const size = sizeText ? (parseSize(sizeText.replace(/\s+/g, "")) ?? parseSize(sizeText)) : undefined;
        out.push({
          key,
          title,
          parsed: {
            ...parsedName,
            ...(parsedName.season === undefined && query.season !== undefined ? { season: query.season } : {}),
            ...(parsedName.episode === undefined && query.episode !== undefined ? { episode: query.episode } : {}),
            ...(adult ? { adult: true } : {}),
          },
          protocol: "torrent",
          sourceId: "nyaa",
          sourceLabel: "Nyaa",
          infoHash: hash.toLowerCase(),
          magnet: buildMagnet(hash.toLowerCase(), title),
          ...(size ? { size } : {}),
          ...(seeders !== undefined ? { seeders } : {}),
          ...(peers !== undefined ? { peers } : {}),
          ...(firstString(item.pubDate) ? { pubDate: firstString(item.pubDate) } : {}),
          ...(parsedName.year ? { year: parsedName.year } : query.year ? { year: query.year } : {}),
          ...(adult ? { adult: true } : {}),
        });
        if (out.length >= limit) return out;
      }
    }
    return out;
  },
};
