import { entriesForMode, isSafeCandidate, isSafeIndexEntry, safeIndexEntries } from "./safety.js";
import { isBlockedContent } from "./blocklist.js";
import type { Candidate, Config, SearchQuery } from "../../core/types.js";
import type { HttpClient } from "../../core/http.js";
import type { Source, SourceContext } from "../types.js";
import { parseReleaseName, queryMatches } from "../../core/title.js";
import { titleHasPhrase } from "../../core/adult-detect.js";
import { hosterPlayable } from "../hosters/index.js";
import { createRssSource } from "./rss.js";
import { pornddSource } from "./porndd.js";
import { smgSource } from "./smg.js";
import { isArchive } from "./index-source.js";
export { isArchive };
import { createWebdavSource } from "./webdav.js";
import { queryTitles } from "../torrent/common.js";
import {
  filterFileIndex,
  loadFileIndex,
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

let cachedIndex: { at: number; entries: FileIndexEntry[] } | undefined;
const INDEX_CACHE_MS = 60_000;

async function currentIndexEntries(): Promise<FileIndexEntry[]> {
  if (cachedIndex && Date.now() - cachedIndex.at < INDEX_CACHE_MS) return cachedIndex.entries;
  const state = await loadFileIndex();
  cachedIndex = { at: Date.now(), entries: state.entries };
  return state.entries;
}

/** Test hook: forget the cached index snapshot (the server keeps it for a minute). */
export function resetIndexEntriesCache(): void {
  cachedIndex = undefined;
}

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

/** Rows the "new files" catalogs may show: a usable title, newest first, one per release. */
function recentList(entries: FileIndexEntry[]): FileIndexEntry[] {
  const sorted = entries.slice().sort((a, b) => b.addedAt - a.addedAt || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  const seen = new Set<string>();
  const out: FileIndexEntry[] = [];
  for (const entry of sorted) {
    if (looksLikeHosterId(entry) || isArchive(entry)) continue;
    const title = indexEntryTitle(entry);
    if (!title) continue;
    const key = recentTitleKey(title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

export type RecentMode = "safe" | "adult" | "adultOnly" | "mixed";

export interface RecentFilter {
  /** Only entries served by this hoster id (e.g. "filejoker"). */
  hoster?: string;
  /** Only entries whose title contains this word, case-insensitive. */
  word?: string;
  /** Only this resolution: "2160p", "1080p", "720p" or "sd". */
  quality?: string;
  /** Only films (no season/episode marker) or only TV (has one). */
  kind?: "movie" | "series";
}

const recentCache = new WeakMap<FileIndexEntry[], Map<RecentMode, FileIndexEntry[]>>();

function recentBase(entries: FileIndexEntry[], mode: RecentMode): FileIndexEntry[] {
  let perMode = recentCache.get(entries);
  if (!perMode) {
    perMode = new Map();
    recentCache.set(entries, perMode);
  }
  const cached = perMode.get(mode);
  if (cached) return cached;
  const safe = new Set(safeIndexEntries(entries));
  let list: FileIndexEntry[];
  if (mode === "safe") {
    list = recentList(entries.filter((entry) => safe.has(entry)));
  } else if (mode === "adultOnly") {
    list = recentList(entries.filter((entry) => !safe.has(entry)));
  } else if (mode === "mixed") {
    // Interleave mainstream and adult rows: the index is adult-heavy, and one kind should not
    // bury the other in a browse row.
    const mainstream = recentList(entries.filter((entry) => safe.has(entry)));
    const all = recentList(entries);
    const mainstreamSet = new Set(mainstream);
    const adult = all.filter((entry) => !mainstreamSet.has(entry));
    list = [];
    for (let index = 0; index < Math.max(mainstream.length, adult.length); index += 1) {
      if (index < mainstream.length) list.push(mainstream[index]!);
      if (index < adult.length) list.push(adult[index]!);
    }
  } else {
    list = recentList(entries);
  }
  perMode.set(mode, list);
  return list;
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
    const entries = await currentIndexEntries();
    let list = recentBase(entries, mode);
    if (filter.hoster) list = list.filter((entry) => entry.hoster === filter.hoster);
    if (filter.word) list = list.filter((entry) => titleHasPhrase(entry.title, filter.word as string));
    if (filter.quality || filter.kind) {
      list = filterFileIndex(list, {
        ...(filter.quality ? { quality: filter.quality } : {}),
        ...(filter.kind ? { kind: filter.kind } : {}),
      });
    }
    const start = Math.max(0, Math.trunc(offset));
    const take = Math.max(1, Math.min(200, Math.trunc(limit)));
    return list.slice(start, start + take).map((entry) => entryToCandidate(entry));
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
    const entries = (await currentIndexEntries()).filter((entry) => !isSafeIndexEntry(entry));
    return searchFileIndex(entries, title, { limit, minCoverage: 0.6 })
      .filter((entry) => !isArchive(entry))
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
  opts: { adultOnly?: boolean } = {},
): Promise<Candidate[]> {
  const adult = query.adult === true;
  const live = (await searchFiles(config, query, ctx, limit)).filter((candidate) =>
    opts.adultOnly ? candidate.adult === true || !isSafeCandidate(candidate) : adult || isSafeCandidate(candidate),
  );
  let indexed: Candidate[] = [];
  try {
    const entries = entriesForMode(await currentIndexEntries(), adult ? "adult" : "safe");
    const pool = opts.adultOnly ? entries.filter((entry) => !isSafeIndexEntry(entry)) : entries;
    const seenEntries = new Set<string>();
    const found: Candidate[] = [];
    for (const title of queryTitles(query, 4)) {
      const hits = searchFileIndex(pool, title, { limit, minCoverage: 0.6 }).filter((entry) => !isArchive(entry));
      for (const entry of hits) {
        if (seenEntries.has(entry.url)) continue;
        seenEntries.add(entry.url);
        found.push(entryToCandidate(entry, title));
        if (found.length >= limit) break;
      }
      if (found.length >= limit) break;
    }
    indexed = found;
  } catch {
    indexed = [];
  }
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
