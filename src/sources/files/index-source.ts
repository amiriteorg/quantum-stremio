import { parseReleaseName } from "../../core/title.js";
import type { Candidate, Config, SearchQuery } from "../../core/types.js";
import { configuredDebrids } from "../../core/config.js";
import { DEBRID_ONLY_HOSTERS, hosterHasLogin, hosterPlayable, type HosterId } from "../hosters/index.js";
import type { Source, SourceContext } from "../types.js";
import { indexSnapshot, searchFileIndex, type FileIndexEntry } from "./index-store.js";
import { entriesForMode } from "./safety.js";

/**
 * Streams from the local file-host index.
 *
 * Mainstream film and TV releases the indexer collected (Rapidgator, Nitroflare, DDownload,
 * FileJoker, K2S…) appear next to torrents in Stremio. Premium hosts only play through a debrid
 * account, so the source runs only when the user configured one, and it only offers entries that
 * pass safe-mode classification (adult releases stay in the opt-in adult catalogs).
 */

const PLAYABLE_HOSTS = new Set<HosterId>([
  ...DEBRID_ONLY_HOSTERS,
  "filejoker",
  "keep2share",
  "tezfiles",
  "gofile",
  "pixeldrain",
  "bunkr",
  "turbo",
]);

export { resetIndexSnapshot as resetIndexSourceCache } from "./index-store.js";

export function indexStreamsEnabled(config: Config): boolean {
  if (config.files?.enabled === false || config.files?.streams === false) return false;
  if (configuredDebrids(config).length > 0) return true;
  return ["filejoker", "keep2share", "tezfiles"].some((host) => hosterHasLogin(host, config));
}

/** Split or packed archives (".part1.rar", ".zip") download fine but cannot stream. */
export function isArchive(entry: Pick<FileIndexEntry, "title" | "url">): boolean {
  const name = `${entry.title} ${entry.url}`.toLowerCase();
  return /\.(?:rar|zip|7z|r\d{2})(?:\.html?)?(?:\s|$)|\bpart\d+[ .]rar\b/.test(name);
}

// Keep a stable array per visibility mode so repeated web and companion searches hit the
// ranked-result cache. Filtering still happens before pagination.
const unpacked = new WeakMap<FileIndexEntry[], FileIndexEntry[]>();

export function withoutArchives(entries: FileIndexEntry[]): FileIndexEntry[] {
  let visible = unpacked.get(entries);
  if (!visible) {
    visible = entries.filter((entry) => !isArchive(entry));
    unpacked.set(entries, visible);
  }
  return visible;
}

function matches(entry: FileIndexEntry, query: SearchQuery): boolean {
  const parsed = parseReleaseName(entry.title);
  if (query.type === "series") {
    if (query.season === undefined) return true;
    if (parsed.season !== undefined && parsed.season !== query.season) return false;
    if (query.episode !== undefined && parsed.episode !== undefined && parsed.episode !== query.episode) return false;
    return parsed.season !== undefined;
  }
  // Films: an episode marker means it is not the film.
  if (parsed.season !== undefined || parsed.episode !== undefined) return false;
  if (query.year !== undefined && parsed.year !== undefined && Math.abs(parsed.year - query.year) > 1) return false;
  return true;
}

export const indexSource: Source = {
  id: "index",
  label: "Index",
  protocol: "web",
  supports(query) {
    return !query.anime && Boolean(query.title);
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (!indexStreamsEnabled(ctx.config)) return [];
    let hits: FileIndexEntry[];
    try {
      // Only links this visitor can actually open (their debrid account or their host login) enter
      // the search pool at all: filtering after scoring could let a FileJoker-heavy top window
      // push playable K2S/Rapidgator mirrors out of the result slice.
      const playableHosts = new Set([...PLAYABLE_HOSTS].filter((host) => hosterPlayable(host, ctx.config)));
      const pool = withoutArchives(entriesForMode((await indexSnapshot()).entries, query.adult ? "adult" : "safe"));
      hits = searchFileIndex(pool, query.title, { playableHosts, limit: Math.max(1, limit * 3), minCoverage: 0.75 })
        .filter((entry) => matches(entry, query))
        .slice(0, Math.max(1, limit));
    } catch {
      return [];
    }
    return hits.map(
      (entry): Candidate => ({
        key: `web:${entry.url}`,
        title: entry.title,
        parsed: parseReleaseName(entry.title),
        protocol: "web",
        sourceId: "index",
        sourceLabel: "Index",
        webUrl: entry.url,
        hoster: entry.hoster,
        webExtractor: entry.hoster,
        ...(query.adult ? { adult: true } : {}),
      }),
    );
  },
};
