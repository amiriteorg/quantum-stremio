import type { Candidate, SearchQuery } from "../../core/types.js";
import type { Source, SourceContext } from "../types.js";
import { createBaseFailover, makeTorrentCandidate, queryTitles } from "./common.js";

interface EztvTorrent {
  title?: string;
  hash?: string;
  magnet_url?: string;
  seeds?: number;
  peers?: number;
  size_bytes?: number;
  season?: string | number;
  episode?: string | number;
  filename?: string;
  episode_url?: string;
  date_released_unix?: number;
}

interface EztvResponse {
  torrents?: EztvTorrent[];
}

/** eztv.re now redirects to eztvx.to; try the new home first and keep the old one as a fallback. */
export const EZTV_BASES = ["https://eztvx.to", "https://eztv.re"];
const eztv = createBaseFailover(EZTV_BASES);

/** Test hook. */
export function resetEztvBaseForTests(): void {
  eztv.reset();
}

/** EZTV provides exact, well-labelled TV episode torrents by IMDb id. */
export const eztvSource: Source = {
  id: "eztv",
  label: "EZTV",
  protocol: "torrent",
  supports(query) {
    return query.type === "series" && !query.adult;
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.eztv === false) return [];
    const baseParams: Record<string, string> = { limit: String(Math.min(100, Math.max(30, limit))) };
    let responses: EztvResponse[];
    if (query.imdbId) {
      baseParams.imdb_id = query.imdbId.replace(/^tt/, "");
      responses = [await eztv.json<EztvResponse>(ctx, "/api/get-torrents", baseParams, 9_000)];
    } else {
      const titles = queryTitles(query);
      if (!titles.length) return [];
      if (titles.length === 1 && titles[0]) {
        responses = [
          await eztv.json<EztvResponse>(ctx, "/api/get-torrents", { ...baseParams, search: titles[0] }, 9_000),
        ];
      } else {
        const settled = await Promise.allSettled(
          titles.map((title) =>
            eztv.json<EztvResponse>(ctx, "/api/get-torrents", { ...baseParams, search: title }, 9_000),
          ),
        );
        responses = settled.map((result) => (result.status === "fulfilled" ? result.value : {}));
      }
    }
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const response of responses) {
      const rows = Array.isArray(response.torrents) ? response.torrents : [];
      for (const row of rows) {
        if (!row?.hash || !row.title) continue;
        const season = row.season !== undefined ? Number(row.season) : undefined;
        const episode = row.episode !== undefined ? Number(row.episode) : undefined;
        if (query.season !== undefined && season !== undefined && season !== query.season) continue;
        if (query.episode !== undefined && episode !== undefined && episode !== query.episode) continue;
        const candidate = makeTorrentCandidate({
          title: row.title,
          sourceId: "eztv",
          sourceLabel: "EZTV",
          hash: row.hash,
          magnet: row.magnet_url,
          size: row.size_bytes,
          seeders: row.seeds,
          peers: row.peers,
          pubDate: row.date_released_unix,
          adult: false,
          query,
        });
        if (candidate && !seen.has(candidate.key)) {
          seen.add(candidate.key);
          if (season !== undefined) candidate.season = season;
          if (episode !== undefined) candidate.episode = episode;
          out.push(candidate);
        }
        if (out.length >= limit) return out;
      }
    }
    return out;
  },
};
