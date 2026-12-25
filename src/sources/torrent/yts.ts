import type { Candidate, SearchQuery } from "../../core/types.js";
import type { Source, SourceContext } from "../types.js";
import { createBaseFailover, makeTorrentCandidate, queryTitles } from "./common.js";

interface YtsTorrent {
  url?: string;
  hash?: string;
  quality?: string;
  type?: string;
  size_bytes?: number;
  seeds?: number;
  peers?: number;
}

interface YtsMovie {
  id?: number;
  title?: string;
  year?: number;
  cover_image?: string;
  medium_cover_image?: string;
  large_cover_image?: string;
  torrents?: YtsTorrent[];
}

interface YtsResponse {
  data?: {
    movie_count?: number;
    movies?: YtsMovie[];
  };
}

/**
 * YTS API bases, newest first. yts.mx stopped answering in December 2026 and the API announced
 * "Base URL moving to https://movies-api.accel.li/api/v2/"; yts.pw still serves the same API.
 * The first base that answers is remembered for a while so a dead one doesn't cost every search.
 */
export const YTS_BASES = ["https://movies-api.accel.li", "https://yts.pw"];
const yts = createBaseFailover(YTS_BASES);

async function ytsList(ctx: SourceContext, term: string, limit: number): Promise<YtsResponse> {
  return yts.json<YtsResponse>(ctx, "/api/v2/list_movies.json", {
    query_term: term,
    limit: String(limit),
    sort_by: "seeds",
  });
}

/** Test hook. */
export function resetYtsBaseForTests(): void {
  yts.reset();
}

/** YTS is a high-quality, keyless movie source with clean metadata. */
export const ytsSource: Source = {
  id: "yts",
  label: "YTS",
  protocol: "torrent",
  supports(query) {
    return query.type === "movie" && !query.adult;
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.yts === false) return [];
    const titles = queryTitles(query);
    if (!titles.length) return [];
    const perTitle = Math.min(30, Math.max(10, limit));
    let responses: YtsResponse[];
    if (titles.length === 1 && titles[0]) {
      responses = [await ytsList(ctx, titles[0], perTitle)];
    } else {
      const settled = await Promise.allSettled(titles.map((title) => ytsList(ctx, title, perTitle)));
      responses = settled.map((result) => (result.status === "fulfilled" ? result.value : {}));
    }
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const response of responses) {
      const movies = response.data?.movies ?? [];
      for (const movie of movies) {
        if (!movie.title || !movie.torrents?.length) continue;
        if (query.year && movie.year && Math.abs(query.year - movie.year) > 1) continue;
        for (const torrent of movie.torrents) {
          if (!torrent.hash) continue;
          const candidate = makeTorrentCandidate({
            title: `${movie.title} (${movie.year ?? ""}) ${torrent.quality ?? ""} ${torrent.type ?? ""}`.trim(),
            sourceId: "yts",
            sourceLabel: "YTS",
            hash: torrent.hash,
            size: torrent.size_bytes,
            seeders: torrent.seeds,
            peers: torrent.peers,
            adult: false,
            poster: movie.large_cover_image ?? movie.medium_cover_image ?? movie.cover_image,
            query,
          });
          if (candidate) {
            candidate.year = movie.year ?? candidate.year;
            if (!seen.has(candidate.key)) {
              seen.add(candidate.key);
              out.push(candidate);
            }
          }
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  },
};
