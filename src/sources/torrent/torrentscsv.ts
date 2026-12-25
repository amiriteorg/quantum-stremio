import type { Candidate, SearchQuery } from "../../core/types.js";
import { looksAdult } from "../../core/title.js";
import type { Source, SourceContext } from "../types.js";
import { makeTorrentCandidate, searchPhrases } from "./common.js";

interface TorrentsCsvRow {
  infohash?: string;
  name?: string;
  size_bytes?: number;
  created_unix?: number;
  seeders?: number;
  leechers?: number;
}

interface TorrentsCsvResponse {
  torrents?: TorrentsCsvRow[];
}

/** A large, free, keyless torrent search index with fast JSON responses. */
export const torrentsCsvSource: Source = {
  id: "torrentscsv",
  label: "TorrentsCSV",
  protocol: "torrent",
  supports(query) {
    return Boolean(query.title);
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.torrentscsv === false) return [];
    const size = Math.min(100, Math.max(20, limit));
    const fetchRows = (phrase: string) =>
      ctx.http.json<TorrentsCsvResponse>(
        `https://torrents-csv.com/service/search?q=${encodeURIComponent(phrase)}&size=${size}`,
        { timeoutMs: 9_000, signal: ctx.signal },
      );
    const phrases = searchPhrases(query);
    let batches: TorrentsCsvRow[][];
    if (phrases.length <= 1) {
      const response = phrases[0] ? await fetchRows(phrases[0]) : {};
      batches = [Array.isArray(response.torrents) ? response.torrents : []];
    } else {
      const settled = await Promise.allSettled(phrases.map(fetchRows));
      batches = settled.map((result) =>
        result.status === "fulfilled" && Array.isArray(result.value.torrents) ? result.value.torrents : [],
      );
    }
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const rows of batches) {
      for (const row of rows) {
        if (!row?.infohash || !row.name) continue;
        const adult = looksAdult(row.name);
        if (query.adult ? !adult : !query.includeAdult && adult) continue;
        const candidate = makeTorrentCandidate({
          title: row.name,
          sourceId: "torrentscsv",
          sourceLabel: "TorrentsCSV",
          hash: row.infohash,
          size: row.size_bytes,
          seeders: row.seeders,
          peers: row.leechers,
          pubDate: row.created_unix,
          adult,
          query,
        });
        if (candidate && !seen.has(candidate.key)) {
          seen.add(candidate.key);
          out.push(candidate);
        }
        if (out.length >= limit) return out;
      }
    }
    return out;
  },
};
