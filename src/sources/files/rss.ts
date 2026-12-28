import { XMLParser } from "fast-xml-parser";
import type { Candidate, RssFeedConfig, SearchQuery } from "../../core/types.js";
import { parseReleaseName, queryMatches } from "../../core/title.js";
import { titleMatches as arabicTitleMatches } from "../../core/arabic.js";
import { decodeHtmlEntities, isVideoFile, truncate } from "../../core/util.js";
import { hosterIdForUrl, hosterLabel, extractHosterLinks } from "../hosters/index.js";
import { htmlToText } from "../hosters/scrape.js";
import { queryTitles } from "../torrent/common.js";
import type { Source, SourceContext } from "../types.js";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

export interface FeedItem {
  title: string;
  link?: string;
  description?: string;
  enclosure?: string;
  pubDate?: string;
  guid?: string;
  image?: string;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    return text || undefined;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["#text", "_", "@_url", "@_href"]) {
      const found = firstString(record[key]);
      if (found) return found;
    }
  }
  return undefined;
}

/** Pick the readable link: Atom entries can list self, enclosure and alternate links. */
function entryLink(value: unknown): string | undefined {
  const candidates = asArray(value as unknown)
    .map((entry) => {
      if (typeof entry === "string") return { href: entry.trim(), rel: "" };
      if (!entry || typeof entry !== "object") return undefined;
      const record = entry as Record<string, unknown>;
      const href = firstString(record["@_href"]) ?? firstString(record.href) ?? firstString(record["#text"]);
      const rel = firstString(record["@_rel"]) ?? firstString(record.rel) ?? "";
      return href ? { href, rel } : undefined;
    })
    .filter((entry): entry is { href: string; rel: string } => Boolean(entry?.href));
  const alternate = candidates.find((entry) => !entry.rel || /^alternate$/i.test(entry.rel));
  return (alternate ?? candidates[0])?.href;
}

/** Parse an RSS/Atom document into normalized items. */
export function parseFeed(xml: string): FeedItem[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = xmlParser.parse(xml) as Record<string, unknown>;
  } catch {
    return [];
  }
  const rss = parsed.rss as Record<string, unknown> | undefined;
  const channel = (rss?.channel ?? parsed.channel) as Record<string, unknown> | undefined;
  const atom = parsed.feed as Record<string, unknown> | undefined;
  const entries: Array<Record<string, unknown>> = [
    ...asArray(channel?.item as Record<string, unknown>).map((item) => item as Record<string, unknown>),
    ...asArray(atom?.entry as Record<string, unknown>).map((item) => item as Record<string, unknown>),
  ];
  const out: FeedItem[] = [];
  for (const entry of entries) {
    const title = decodeHtmlEntities(firstString(entry.title) ?? "");
    if (!title) continue;
    const enclosure = asArray(entry.enclosure as Record<string, unknown>)[0];
    const enclosureUrl =
      enclosure && typeof enclosure === "object"
        ? firstString((enclosure as Record<string, unknown>)["@_url"])
        : undefined;
    const media = entry["media:content"] ?? entry["media:thumbnail"];
    const mediaRecord = asArray(media as Record<string, unknown>)[0];
    const mediaUrl =
      mediaRecord && typeof mediaRecord === "object"
        ? firstString((mediaRecord as Record<string, unknown>)["@_url"])
        : undefined;
    const description =
      firstString(entry["content:encoded"]) ??
      firstString(entry.description) ??
      firstString(entry.summary) ??
      firstString(entry.content);
    const link = entryLink(entry.link) ?? firstString(entry.guid);
    const image = mediaUrl && /\.(?:jpe?g|png|webp|gif)/i.test(mediaUrl) ? mediaUrl : undefined;
    out.push({
      title,
      ...(link ? { link } : {}),
      ...(description ? { description } : {}),
      ...(enclosureUrl ? { enclosure: enclosureUrl } : {}),
      ...((firstString(entry.pubDate) ?? firstString(entry.updated))
        ? { pubDate: firstString(entry.pubDate) ?? firstString(entry.updated) }
        : {}),
      ...(firstString(entry.guid) ? { guid: firstString(entry.guid) } : {}),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

export function itemText(item: FeedItem): string {
  return [item.title, item.description ?? "", item.enclosure ?? "", item.link ?? ""].join("\n");
}

export function titleMatches(item: FeedItem, query: SearchQuery): boolean {
  const bases = queryTitles(query, 4);
  return bases.some((base) => queryMatches(base, [item.title])) || arabicTitleMatches(bases, item.title);
}

/**
 * Turn an RSS item into playable web candidates: direct video enclosures,
 * hoster links, and any media URL embedded in the description.
 */
export function itemCandidates(item: FeedItem, feed: RssFeedConfig, query: SearchQuery): Candidate[] {
  const parsed = parseReleaseName(item.title);
  const text = itemText(item);
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  const adult = feed.adult ?? Boolean(query.adult);
  const poster = item.image;
  const base: Omit<Candidate, "key" | "webUrl" | "sourceLabel"> = {
    title: item.title,
    parsed: { ...parsed, ...(adult ? { adult: true } : {}) },
    protocol: "web",
    sourceId: "rss",
    ...(poster ? { poster } : {}),
    ...(item.description ? { description: truncate(htmlToText(item.description), 600) } : {}),
    ...(parsed.year ? { year: parsed.year } : {}),
    ...(adult ? { adult: true } : {}),
  };

  const push = (url: string, label: string, direct: boolean) => {
    if (seen.has(url)) return;
    seen.add(url);
    const hoster = hosterIdForUrl(url);
    candidates.push({
      ...base,
      key: `web:${url}`,
      sourceLabel: label,
      webUrl: url,
      ...(direct ? { direct: true } : {}),
      ...(hoster ? { hoster } : {}),
      ...(hoster ? { webExtractor: hoster } : { webExtractor: "rss" }),
    });
  };

  if (item.enclosure && isVideoFile(item.enclosure)) {
    push(item.enclosure, `${feed.name} · direct`, true);
  }
  for (const link of extractHosterLinks(text)) {
    push(link.url, hosterLabel(link.hoster), false);
  }
  return candidates.slice(0, 6);
}

export function createRssSource(feed: RssFeedConfig): Source {
  return {
    id: `rss:${feed.name}`,
    label: feed.name,
    protocol: "web",
    adultOnly: feed.adult === true,
    supports(query) {
      if (feed.adult && !query.adult && !query.includeAdult) return false;
      return Boolean(query.title);
    },
    async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
      if (ctx.config.files?.enabled === false) return [];
      let xml: string;
      try {
        const response = await ctx.http.text(feed.url, {
          timeoutMs: 12_000,
          signal: ctx.signal,
          publicOnly: true,
          headers: { accept: "application/rss+xml, application/xml, text/xml" },
        });
        xml = response.body;
      } catch (error) {
        ctx.logger.debug({ err: String(error), feed: feed.name }, "rss feed failed");
        return [];
      }
      const out: Candidate[] = [];
      for (const item of parseFeed(xml)) {
        if (!titleMatches(item, query)) continue;
        for (const candidate of itemCandidates(item, feed, query)) {
          out.push(candidate);
          if (out.length >= limit) return out;
        }
      }
      return out;
    },
  };
}
