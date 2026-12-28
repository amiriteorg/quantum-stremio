import type { Candidate, SearchQuery } from "../../core/types.js";
import { looksAdult, significantTokens } from "../../core/title.js";
import { buildMagnet, normalizeHash } from "../../core/util.js";
import type { Source, SourceContext } from "../types.js";
import { makeTorrentCandidate, normalizeCategoryIds, searchPhrases } from "./common.js";

interface KnabenHit {
  bytes?: number;
  category?: string;
  categoryId?: number[] | number;
  date?: string;
  hash?: string | null;
  magnetUrl?: string | null;
  link?: string | null;
  title?: string;
  seeders?: number;
  peers?: number;
  tracker?: string;
  trackerId?: string;
  details?: string;
}

interface KnabenResponse {
  hits?: KnabenHit[];
}

const ADULT_CATEGORY_MIN = 5000000;
const ADULT_CATEGORY_MAX = 6000000;

/**
 * Knaben is a meta-indexer over dozens of public trackers. It is the broadest
 * free source and has a large adult section.
 */
export const knabenSource: Source = {
  id: "knaben",
  label: "Knaben",
  protocol: "torrent",
  supports(query) {
    return Boolean(query.title);
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.knaben === false) return [];
    const pageSize = Math.min(150, Math.max(25, Math.min(limit, 150)));
    const searchOne = async (phrase: string): Promise<Candidate[]> => {
      const tokens = significantTokens(phrase);
      const out: Candidate[] = [];
      const seen = new Set<string>();
      let from = 0;
      for (let page = 0; page < 20 && out.length < limit; page++) {
        const body: Record<string, unknown> = {
          search_type: tokens.length <= 5 ? "100%" : "75%",
          search_field: "title",
          query: phrase,
          order_by: "seeders",
          order_direction: "desc",
          from,
          size: pageSize,
          hide_unsafe: true,
          hide_xxx: !query.adult && !query.includeAdult,
        };
        const response = await ctx.http.json<KnabenResponse>("https://api.knaben.org/v1", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          timeoutMs: 12_000,
          signal: ctx.signal,
        });
        const hits = Array.isArray(response.hits) ? response.hits : [];
        if (!hits.length) break;
        let added = 0;
        for (const hit of hits) {
          if (!hit?.title) continue;
          const categories = normalizeCategoryIds(hit.categoryId);
          const adultCategory =
            categories.some((id) => id >= ADULT_CATEGORY_MIN && id < ADULT_CATEGORY_MAX) ||
            (typeof hit.category === "string" && /\b(?:xxx|porn|adult)\b/i.test(hit.category));
          const adult = adultCategory || looksAdult(hit.title);
          if (query.adult ? !adult : !query.includeAdult && adultCategory) continue;
          const hash = normalizeHash(hit.hash) ?? (hit.magnetUrl ? normalizeHash(hit.magnetUrl) : undefined);
          if (!hash || seen.has(hash)) continue;
          seen.add(hash);
          const magnet = hit.magnetUrl ?? buildMagnet(hash, hit.title);
          const candidate = makeTorrentCandidate({
            title: hit.title,
            sourceId: "knaben",
            sourceLabel: hit.tracker ? `Knaben/${hit.tracker}` : "Knaben",
            hash,
            magnet,
            size: hit.bytes,
            seeders: hit.seeders,
            peers: hit.peers,
            pubDate: hit.date,
            adult,
            query,
          });
          if (candidate) {
            out.push(candidate);
            added += 1;
          }
          if (out.length >= limit) break;
        }
        if (hits.length < pageSize || added === 0) break;
        from += hits.length;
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
