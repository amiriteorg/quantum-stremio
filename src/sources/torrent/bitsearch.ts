import type { Candidate, SearchQuery } from "../../core/types.js";
import { looksAdult } from "../../core/title.js";
import { normalizeHash } from "../../core/util.js";
import type { Source, SourceContext } from "../types.js";
import { makeTorrentCandidate, searchPhrases } from "./common.js";

interface BitsearchHit {
  infohash?: string;
  title?: string;
  size?: string | number;
  category?: string | number;
  seeders?: string | number;
  leechers?: string | number;
  updatedAt?: string | null;
}

interface BitsearchResponse {
  success?: boolean;
  results?: BitsearchHit[];
}

/** BitSearch's category id for XXX releases, as returned by the API. */
const ADULT_CATEGORY = 10;

function toNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * BitSearch is a DHT/meta-search index (the successor of SolidTorrents). Its JSON API carries
 * infohashes directly, covers both mainstream and adult categories, and sorts by seeders; results
 * arrive as strings ("None", "0"), so every field is normalised.
 */
export const bitsearchSource: Source = {
  id: "bitsearch",
  label: "BitSearch",
  protocol: "torrent",
  supports(query) {
    return Boolean(query.title);
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.bitsearch === false) return [];
    const searchOne = async (phrase: string): Promise<Candidate[]> => {
      const out: Candidate[] = [];
      const seen = new Set<string>();
      for (let page = 1; page <= 25 && out.length < limit; page++) {
        const url = `https://bitsearch.eu/api/v1/search?q=${encodeURIComponent(phrase)}&page=${page}&sort=seeders`;
        const response = await ctx.http.json<BitsearchResponse>(url, {
          timeoutMs: 12_000,
          signal: ctx.signal,
        });
        const hits = Array.isArray(response?.results) ? response.results : [];
        if (!hits.length) break;
        let added = 0;
        for (const hit of hits) {
          if (!hit?.title) continue;
          const adultCategory = Number(hit.category) === ADULT_CATEGORY;
          const adult = adultCategory || looksAdult(hit.title);
          // Adult queries only take adult releases; ordinary queries never see the XXX category.
          if (query.adult ? !adult : !query.includeAdult && adultCategory) continue;
          const hash = normalizeHash(hit.infohash);
          if (!hash || seen.has(hash)) continue;
          seen.add(hash);
          const candidate = makeTorrentCandidate({
            title: hit.title,
            sourceId: "bitsearch",
            sourceLabel: "BitSearch",
            hash,
            size: toNumber(hit.size),
            seeders: toNumber(hit.seeders),
            peers: toNumber(hit.leechers),
            ...(hit.updatedAt ? { pubDate: hit.updatedAt } : {}),
            adult,
            query,
          });
          if (candidate) {
            out.push(candidate);
            added += 1;
          }
          if (out.length >= limit) break;
        }
        if (added === 0) break;
      }
      return out;
    };
    const phrases = searchPhrases(query);
    if (phrases.length <= 1) return phrases[0] ? searchOne(phrases[0]) : [];
    const settled = await Promise.allSettled(phrases.map(searchOne));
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
