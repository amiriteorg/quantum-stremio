import { nonVideoLink } from "../../core/util.js";
import { adultOnlyIndexEntries, entriesForMode, isSafeCandidate, safeIndexEntries } from "./safety.js";
import { isBlockedContent } from "./blocklist.js";
import type { Candidate, Config, SearchQuery } from "../../core/types.js";
import type { HttpClient } from "../../core/http.js";
import type { Source, SourceContext } from "../types.js";
import { parseReleaseName, queryMatches } from "../../core/title.js";
import { titleHasPhrase } from "../../core/adult-detect.js";
import { hosterPlayable, type HosterId } from "../hosters/index.js";
import { createRssSource } from "./rss.js";
import { pornddSource } from "./porndd.js";
import { smgSource } from "./smg.js";
import { isArchive, withoutArchives } from "./index-source.js";
export { isArchive, withoutArchives };
import { createWebdavSource } from "./webdav.js";
import {
  matchesFileFilters,
  indexSnapshot,
  normalizeFileUrl,
  searchFileIndex,
  type FileIndexEntry,
} from "./index-store.js";

export function filesEnabled(config: Config): boolean {
  return config.files?.enabled !== false;
}

export function hasFileSources(config: Config): boolean {
  if (!filesEnabled(config)) return false;
  return (
    config.files?.porndd !== false ||
    config.files?.smg !== false ||
    Boolean(config.files?.feeds?.length) ||
    Boolean(config.files?.webdav)
  );
}

/** File-sharing forums, adult RSS feeds, the visitor's WebDAV drive and file-hoster sources. */
export function fileSources(config: Config): Source[] {
  if (!filesEnabled(config)) return [];
  const sources: Source[] = [];
  if (config.files?.porndd !== false) sources.push(pornddSource);
  if (config.files?.smg !== false) sources.push(smgSource);
  for (const feed of config.files?.feeds ?? []) sources.push(createRssSource(feed));
  // The visitor's own cloud joins every file search (catalogs, the /files tool and stream searches).
  if (config.files?.webdav) sources.push(createWebdavSource(config.files.webdav));
  return sources;
}

export interface FileSearchContext {
  http: HttpClient;
  logger: SourceContext["logger"];
  baseUrl: string;
  signal?: AbortSignal;
}

/** Live sources (PornDD, SMG, feeds) must not stall a search: the local index answers alone. */
const LIVE_FILE_SEARCH_MS = 2_500;

/**
 * Search only the file-host sources. Used by the dedicated `/files` tool and the
 * `quantum-files` catalog so users get file links without torrents/noise.
 */
const HOSTER_PRIORITY: Record<string, number> = {
  filejoker: 0,
  keep2share: 1,
  tezfiles: 2,
  gofile: 3,
  bunkr: 4,
  turbo: 5,
  rapidgator: 6,
  nitroflare: 7,
  ddownload: 8,
  "1fichier": 9,
  katfile: 10,
  turbobit: 11,
  mediafire: 12,
  porndd: 13,
};

/**
 * Sort key: the host's usual order, with the visitor's own WebDAV drive first and premium links
 * the user's own debrid account can unlock ahead of premium links it cannot (those would only
 * open in a browser with a host account).
 */
function hosterRank(candidate: Pick<Candidate, "hoster" | "webdav">, config: Config): number {
  if (candidate.webdav) return -5;
  const base = HOSTER_PRIORITY[candidate.hoster ?? "generic"] ?? 15;
  return hosterPlayable(candidate.hoster, config) ? base : base + 20;
}

export async function searchFiles(
  config: Config,
  query: SearchQuery,
  ctx: FileSearchContext,
  limit = 30,
): Promise<Candidate[]> {
  const sources = fileSources(config).filter((source) => source.supports(query));
  if (!sources.length) return [];
  const deadline = AbortSignal.timeout(LIVE_FILE_SEARCH_MS);
  const sourceCtx: SourceContext = {
    config,
    http: ctx.http,
    logger: ctx.logger,
    baseUrl: ctx.baseUrl,
    signal: ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline,
  };
  const settled = await Promise.allSettled(
    sources.map((source) => source.search(query, sourceCtx, Math.min(40, limit))),
  );
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    for (const candidate of result.value) {
      if (seen.has(candidate.key) || isBlockedContent(candidate.title, candidate.sourceLabel, candidate.webUrl))
        continue;
      // Split archives download but cannot stream; search rows keep only playable files.
      if (candidate.webUrl && isArchive({ title: candidate.title, url: candidate.webUrl })) continue;
      seen.add(candidate.key);
      out.push(candidate);
    }
  }
  // FileJoker first, then the other premium hosts, then keyless sources. A premium link the user's
  // debrid cannot unlock sinks below the ones it can.
  out.sort((a, b) => hosterRank(a, config) - hosterRank(b, config));
  return out.slice(0, limit);
}

export { pornddRecent } from "./porndd.js";
export { type ContentMode, isSafeCandidate, safeIndexEntries } from "./safety.js";
export { createRssSource, itemCandidates, parseFeed } from "./rss.js";

export { resetIndexSnapshot as resetIndexEntriesCache } from "./index-store.js";

function filenameTitle(url: string): string {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    return name
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      .replace(/[._+]+/g, " ")
      .replace(/-+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  } catch {
    return "";
  }
}

/**
 * The title to show for an index result: the stored heading normally, but when the request names
 * a performer/scene that only the file name carries (forum collection headings often do not),
 * show the file name instead of an unrelated-looking thread title.
 */
export function searchEntryTitle(entry: Pick<FileIndexEntry, "title" | "url">, queryTitle: string): string {
  const title = indexEntryTitle(entry) || cleanIndexTitle(entry.title) || entry.title;
  if (!queryTitle || queryMatches(queryTitle, [title])) return title;
  const fromFilename = filenameTitle(entry.url);
  return fromFilename && queryMatches(queryTitle, [fromFilename]) ? fromFilename : title;
}

function entryToCandidate(entry: FileIndexEntry, queryTitle?: string): Candidate {
  const title = queryTitle
    ? searchEntryTitle(entry, queryTitle)
    : indexEntryTitle(entry) || cleanIndexTitle(entry.title) || entry.title;
  return {
    key: `web:${entry.url}`,
    title,
    parsed: parseReleaseName(title),
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: entry.url,
    hoster: entry.hoster,
    webExtractor: entry.hoster,
    ...(entry.image ? { poster: entry.image } : {}),
  };
}

/** Anchors that name the action instead of the file ("Click here to watch"). */
const GENERIC_TITLE =
  /^(?:click\s+here|click\s+to|watch\s+here|watch\s+now|download\s+now|play\s+now|stream\s+online|download\s+(?:from|via)|file\s+download)\b/i;

/** "Download file X" / "DOWNLOAD --->>> X" → "X"; a bare "Download" anchor carries no title. */
export function cleanIndexTitle(title: string): string {
  return title
    .replace(/^\s*(?:download(?:ing)?|dl)\s+(?:file|link)\b\s*[:\-–—>.]*\s*/i, "")
    .replace(/^\s*file\s+download\b\s*[:\-–—>.]*\s*/i, "")
    .replace(/^\s*[>\-–—=»›.]+\s*/, "")
    .replace(/^\s*download(?:ing)?\b\s*[-–—=>»›:.]*\s*/i, "")
    .replace(/\s*[<>«»›]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function lastUrlSegment(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return (parts.pop() ?? "").replace(/\.[a-z0-9]{2,4}$/i, "");
  } catch {
    return "";
  }
}

function urlFilename(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const name = decodeURIComponent(parts.pop() ?? "");
    return /\.[a-z0-9]{2,4}$/i.test(name) ? name : "";
  } catch {
    return "";
  }
}

/** The title a browse row should show: cleaned anchor text, or the file name when the anchor is generic. */
export function indexEntryTitle(entry: Pick<FileIndexEntry, "title" | "url">): string {
  const title = cleanIndexTitle(entry.title);
  const anchor = entry.title.replace(/^[^a-z0-9]+/i, "");
  if (title && !GENERIC_TITLE.test(title) && !GENERIC_TITLE.test(anchor)) return title;
  return urlFilename(entry.url);
}

/** A link titled only with its own hoster id ("nk9upbrkbhwo") tells a browser nothing. */
function looksLikeHosterId(entry: FileIndexEntry): boolean {
  const title = cleanIndexTitle(entry.title);
  if (/\s/.test(title) || title.length < 6 || title.length > 20) return false;
  const stem = lastUrlSegment(entry.url);
  return stem.length > 0 && stem.toLowerCase() === title.toLowerCase();
}

/**
 * Dedupe key for the "new files" rows: the release name without its extension, quality tags,
 * brackets or punctuation. "Movie.2024.1080p.mkv" and "Movie.2024.2160p.mkv" collapse to one
 * row, while episodes ("Show.S01E02…") stay distinct.
 */
export function recentTitleKey(title: string): string {
  return cleanIndexTitle(title)
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/, "")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(
      /\b(?:480p|540p|576p|720p|1080p|1440p|2160p|4k|uhd|hdr(?:10)?|sdr|dv|remux|bluray|blu-ray|web-?dl|webrip|hdrip|dvdrip|bdrip|hdtv|hdts|x264|x265|h264|h265|hevc|avc|aac|ac3|eac3|ddp?\d*(?:[._]\d)?|flac|dts|10bit|8bit|proper|repack|internal|complete|extended|uncut)\b/g,
      " ",
    )
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type RecentMode = "safe" | "adult" | "adultOnly" | "mixed";

export interface RecentFilter {
  playableHosts?: ReadonlySet<HosterId>;
  preferArt?: boolean;
  /** Only entries served by this hoster id (e.g. "filejoker"). */
  hoster?: string;
  /** Only entries whose title contains this word, case-insensitive. */
  word?: string;
  /** Only this resolution: "2160p", "1080p", "720p" or "sd". */
  quality?: string;
  /** Only films (no season/episode marker) or only TV (has one). */
  kind?: "movie" | "series";
}

const newestFirst = new WeakMap<FileIndexEntry[], FileIndexEntry[]>();

function recentList(entries: FileIndexEntry[], filter: RecentFilter, need: number): FileIndexEntry[] {
  let sorted = newestFirst.get(entries);
  if (!sorted) {
    sorted = entries.slice().sort((a, b) => b.addedAt - a.addedAt || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
    newestFirst.set(entries, sorted);
  }
  // An inaccessible or lower-resolution mirror must not claim the release's only slot.
  // Stop as soon as the requested page is full instead of parsing every title in the index.
  const seen = new Set<string>();
  const out: FileIndexEntry[] = [];
  for (const entry of sorted) {
    if (filter.playableHosts && !filter.playableHosts.has(entry.hoster)) continue;
    if (filter.hoster && entry.hoster !== filter.hoster) continue;
    if (filter.word && !titleHasPhrase(entry.title, filter.word)) continue;
    if ((filter.quality || filter.kind) && !matchesFileFilters(entry, filter)) continue;
    if (looksLikeHosterId(entry) || isArchive(entry) || nonVideoLink(entry.hoster, entry.url, entry.title)) continue;
    const key = recentTitleKey(indexEntryTitle(entry));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= need) break;
  }
  return out;
}

/**
 * Newest indexed links, for the "New files" / "Adult new" catalogs. `mode` decides which
 * entries may appear; `offset` and `limit` page through the stable, deduplicated list.
 */
export async function indexedRecent(
  limit = 30,
  mode: RecentMode = "safe",
  offset = 0,
  filter: RecentFilter = {},
): Promise<Candidate[]> {
  try {
    const { entries } = await indexSnapshot();
    const start = Math.max(0, Math.trunc(offset));
    const take = Math.max(1, Math.min(200, Math.trunc(limit)));
    const need = start + take;
    // Rank fixed windows so fetching the next page cannot reorder the previous one.
    // Repeated post screenshots count only once within a window.
    const adultRows = () => {
      const window = 180;
      const n = filter.preferArt ? Math.ceil(need / window) * window : need;
      const rows = recentList(adultOnlyIndexEntries(entries), filter, n);
      if (!filter.preferArt) return rows;
      const out: FileIndexEntry[] = [];
      for (let offset = 0; offset < rows.length; offset += window) {
        const pictured: FileIndexEntry[] = [],
          others: FileIndexEntry[] = [];
        const seen = new Set<string>();
        for (const entry of rows.slice(offset, offset + window)) {
          const distinct = entry.image && !seen.has(entry.image);
          if (entry.image) seen.add(entry.image);
          (distinct || entry.hoster === "bunkr" || entry.hoster === "pixeldrain" ? pictured : others).push(entry);
        }
        out.push(...pictured, ...others);
      }
      return out;
    };
    const adultSet = new Set<FileIndexEntry>();
    let list: FileIndexEntry[] = [];
    if (mode === "mixed") {
      const safe = recentList(safeIndexEntries(entries), filter, need);
      const adult = adultRows();
      for (let i = 0; i < Math.max(safe.length, adult.length) && list.length < need; i++) {
        if (safe[i]) list.push(safe[i]!);
        if (adult[i]) {
          list.push(adult[i]!);
          adultSet.add(adult[i]!);
        }
      }
    } else {
      list = mode === "adultOnly" ? adultRows() : recentList(entriesForMode(entries, mode), filter, need);
    }
    return list.slice(start, need).map((entry) => ({
      ...entryToCandidate(entry),
      ...(mode === "adultOnly" || adultSet.has(entry) ? { adult: true } : {}),
    }));
  } catch {
    return [];
  }
}

/**
 * Live file-host search merged with the local index. The index supplies
 * FileJoker links instantly; live sources add anything newer.
 */
/** Index-only adult search for curated catalog feeds (no live sources, fast and cached). */
export async function searchAdultIndexOnly(title: string, limit = 20): Promise<Candidate[]> {
  try {
    const entries = adultOnlyIndexEntries((await indexSnapshot()).entries);
    return searchFileIndex(entries, title, { limit, minCoverage: 0.6 })
      .filter((entry) => !isArchive(entry) && !nonVideoLink(entry.hoster, entry.url, entry.title))
      .map((entry) => entryToCandidate(entry, title));
  } catch {
    return [];
  }
}

export async function searchFilesWithIndex(
  config: Config,
  query: SearchQuery,
  ctx: FileSearchContext,
  limit = 30,
  opts: { adultOnly?: boolean; playableHosts?: ReadonlySet<HosterId>; hoster?: string } = {},
): Promise<Candidate[]> {
  const adult = query.adult === true;
  if (opts.adultOnly && !adult) return [];
  const liveSearch = searchFiles(config, query, ctx, limit).catch(() => []);
  let indexed: Candidate[] = [];
  try {
    const { entries } = await indexSnapshot();
    const pool = opts.adultOnly ? adultOnlyIndexEntries(entries) : entriesForMode(entries, adult ? "adult" : "safe");
    indexed = searchFileIndex(withoutArchives(pool), query.title, {
      limit,
      minCoverage: 0.6,
      playableHosts: opts.playableHosts,
      hoster: opts.hoster,
      dedupe: true,
    })
      .filter((entry) => !nonVideoLink(entry.hoster, entry.url, entry.title))
      .map((entry) => entryToCandidate(entry, query.title));
  } catch {
    indexed = [];
  }
  const live = (await liveSearch).filter((candidate) => {
    if (candidate.webUrl && nonVideoLink(candidate.hoster, candidate.webUrl, candidate.title)) return false;
    if (opts.hoster && candidate.hoster !== opts.hoster) return false;
    if (opts.playableHosts && candidate.hoster && !hosterPlayable(candidate.hoster, config)) return false;
    return opts.adultOnly
      ? candidate.adult === true || !isSafeCandidate(candidate)
      : adult || isSafeCandidate(candidate);
  });
  const seen = new Set<string>();
  for (const candidate of live) {
    if (!candidate.webUrl) continue;
    const url = normalizeFileUrl(candidate.webUrl);
    if (url) seen.add(url);
  }
  const merged = [
    ...indexed.filter((candidate) => {
      const url = candidate.webUrl ? normalizeFileUrl(candidate.webUrl) : undefined;
      return Boolean(url) && !seen.has(url as string);
    }),
    ...live,
  ];
  merged.sort((a, b) => hosterRank(a, config) - hosterRank(b, config));
  return merged.slice(0, limit);
}
