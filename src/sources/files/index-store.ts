import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  hasEpisodeMarker,
  normalizeText,
  quickQuality,
  significantTokens,
  isSignificantToken,
} from "../../core/title.js";
import { detectLanguages } from "../../core/languages.js";
import type { HosterId } from "../hosters/index.js";
import { hosterIdForUrl } from "../hosters/index.js";
import { isBlockedContent } from "./blocklist.js";
import { isSafeIndexEntry, prepareIndexPartitions } from "./safety.js";
import { storedImageUrl } from "./post-images.js";

/**
 * A local, persistent index of file-hoster links discovered in the feeds and
 * listing pages an operator configures. FileJoker has no public search API, so
 * this is the honest way to make it searchable: crawl once, search instantly,
 * refresh in the background.
 */

export interface FileIndexEntry {
  /** Normalised http(s) link. */
  url: string;
  /** Release/scene title as published by the source. */
  title: string;
  hoster: HosterId;
  /** Human label of the feed or page the link came from. */
  source: string;
  /** Epoch milliseconds. */
  addedAt: number;
  /** Preview picture from the post that published the link (cover or screenshot), if any. */
  image?: string;
}

export interface FileIndexState {
  entries: FileIndexEntry[];
  updatedAt: number;
}

export interface FileIndexFile extends FileIndexState {
  v: number;
}

export const FILE_INDEX_VERSION = 1;
export const FILE_INDEX_MAX_ENTRIES = 1_000_000;
/** Share of the index cap reserved for safe/mainstream releases. */
const SAFE_INDEX_SHARE = 0.3;

export function fileIndexPath(): string {
  return resolve(process.env.FILE_INDEX_FILE ?? ".quantum-file-index.json");
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Canonical form used for deduplication; undefined when not a usable link. */
export function normalizeFileUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (!url.hostname.includes(".")) return undefined;
  // Mega keeps the file's decryption key in the fragment: https://mega.nz/file/ID#KEY
  const kind = hosterIdForUrl(url.toString());
  if (kind !== "mega") url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|ref$|aff|affiliate|source$|src$)/i.test(key)) url.searchParams.delete(key);
  }
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

const STATIC_HOSTER_PATH =
  /^\/(?:pages?|login|logout|register|signup|premium|faq|terms|privacy|dmca|contact|about|api|static|assets|css|js|images?|videos?|search)(?:\/|$)/i;

/**
 * Keep file pages, drop hoster marketing/static pages that dork results often
 * surface (filejoker.net/pages/..., home pages, login screens).
 */
export function isIndexableFileUrl(raw: string, hoster?: HosterId): boolean {
  const normalized = normalizeFileUrl(raw);
  if (!normalized) return false;
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return false;
  }
  const kind = hoster ?? hosterIdForUrl(normalized);
  if (!kind) return false;
  if (STATIC_HOSTER_PATH.test(url.pathname)) return false;
  const segments = url.pathname.split("/").filter(Boolean);
  // 1fichier puts the file id in the query: https://1fichier.com/?abcdefghij
  if (kind === "1fichier") return /^\?[a-z0-9]{8,30}(?:&|$)/i.test(url.search);
  if (!segments.length) return false;
  if (kind === "filejoker") return /^[a-z0-9]{6,24}$/i.test(segments[0] ?? "");
  if (kind === "keep2share" || kind === "tezfiles") {
    return segments[0] === "file" && segments.length >= 2;
  }
  if (kind === "gofile") return segments[0] === "d" && segments.length >= 2;
  if (kind === "pixeldrain") return /^(?:u|l)$/.test(segments[0] ?? "") && segments.length >= 2;
  // Bunkr: albums (/a/), files (/f/, /v/, /d/, /i/).
  if (kind === "bunkr") return /^(?:a|f|v|d|i)$/.test(segments[0] ?? "") && segments.length >= 2;
  if (kind === "rapidgator") return segments[0] === "file" && segments.length >= 2;
  if (kind === "nitroflare") return segments[0] === "view" && segments.length >= 2;
  if (kind === "mediafire") return segments[0] === "file" && segments.length >= 2;
  if (kind === "ddownload" || kind === "katfile") return /^[a-z0-9]{12}$/i.test(segments[0] ?? "");
  if (kind === "turbobit")
    return /^[a-z0-9]{6,}(?:\.html)?$/i.test(segments.at(-1) ?? "") && segments[0] !== "download";
  if (kind === "mega") return /^(?:file|folder|embed)$/.test(segments[0] ?? "") && segments.length >= 2;
  if (kind === "gdrive")
    return (
      /^\/file\/d\//.test(url.pathname) ||
      (/^\/(?:open|uc|download)\b/.test(url.pathname) && url.searchParams.has("id"))
    );
  if (kind === "dropbox") return /^(?:s|scl)\//.test(url.pathname.replace(/^\//, ""));
  if (kind === "yandexdisk") return /^(?:i|d)\//.test(url.pathname.replace(/^\//, ""));
  if (kind === "2shared")
    return segments.length >= 2 && /^(?:file|video|audio|photo|office|archive)$/.test(segments[0] ?? "");
  if (kind === "sendspace") return segments[0] === "file" && segments.length >= 2;
  if (kind === "filer") return segments.length >= 2 && /^(?:file|dl)$/.test(segments[0] ?? "");
  if (kind === "krakenfiles") return segments[0] === "view" && segments.length >= 2;
  return true;
}

/** The filename part of a hoster URL, used as a fallback title and match text. */
export function fileIndexFilename(url: string): string {
  try {
    const name = decodeSegment(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    return name
      .replace(/\.html?$/i, "")
      .replace(/[_+]+/g, " ")
      .trim();
  } catch {
    return "";
  }
}

function mergeSourceLabels(a: string, b: string): string {
  if (a === b) return a;
  const labels = new Set<string>();
  for (const label of `${a}, ${b}`.split(",")) {
    const trimmed = label.trim();
    if (trimmed) labels.add(trimmed);
  }
  return [...labels].join(", ").slice(0, 160);
}

/**
 * Merge incoming entries into an existing index. Deduplicates by normalised
 * URL, keeps the more descriptive title and the earliest discovery time, and
 * caps the total so the file stays manageable.
 */
export function mergeFileIndex(
  existing: FileIndexEntry[],
  incoming: FileIndexEntry[],
  max = FILE_INDEX_MAX_ENTRIES,
): FileIndexEntry[] {
  const byUrl = new Map<string, FileIndexEntry>();
  for (const entry of existing) {
    const url = normalizeFileUrl(entry.url);
    if (url && isIndexableFileUrl(url, entry.hoster) && !isBlockedContent(entry.title, entry.source, url)) {
      byUrl.set(url, { ...entry, url, title: cleanEntryTitle(entry.title, url) });
    }
  }
  for (const entry of incoming) {
    const url = normalizeFileUrl(entry.url);
    if (!url || !isIndexableFileUrl(url, entry.hoster) || isBlockedContent(entry.title, entry.source, url)) continue;
    const current = byUrl.get(url);
    if (!current) {
      byUrl.set(url, { ...entry, url });
      continue;
    }
    const title = cleanEntryTitle(entry.title.length > current.title.length ? entry.title : current.title, url);
    byUrl.set(url, {
      ...current,
      title,
      addedAt: Math.min(current.addedAt, entry.addedAt),
      source: mergeSourceLabels(current.source, entry.source),
      // Keep the first preview found; older entries pick one up when their post is seen again.
      ...((current.image ?? entry.image) ? { image: current.image ?? entry.image } : {}),
    });
  }
  const merged = [...byUrl.values()].sort((a, b) => b.addedAt - a.addedAt);
  if (merged.length <= max) return merged;
  // Keep a share of the cap for safe/mainstream releases: adult mega-threads are re-crawled
  // constantly and would otherwise evict every older film/TV link once the index is full.
  const safe: FileIndexEntry[] = [];
  const adult: FileIndexEntry[] = [];
  for (const entry of merged) (isSafeIndexEntry(entry) ? safe : adult).push(entry);
  const safeQuota = Math.floor(max * SAFE_INDEX_SHARE);
  const safeCap = Math.min(max, Math.max(safeQuota, max - adult.length));
  const keptSafe = safe.slice(0, safeCap);
  const keptAdult = adult.slice(0, max - keptSafe.length);
  return [...keptSafe, ...keptAdult].sort((a, b) => b.addedAt - a.addedAt);
}

function cleanEntryTitle(title: string, url: string): string {
  const value = title.trim();
  if (!value || /^https?:\/\//i.test(value)) return fileIndexFilename(url) || value;
  return value;
}

export interface FileIndexSearchOptions {
  limit?: number;
  /** Skip this many ranked matches, for paging. */
  offset?: number;
  hoster?: string;
  /** Only hosters this visitor can play. An empty set allows none. */
  playableHosts?: ReadonlySet<HosterId>;
  minCoverage?: number;
  /** Only this resolution: "2160p", "1080p", "720p" or "sd" (anything lower or unknown). */
  quality?: string;
  /** Only films (no season/episode marker) or only TV (has one). */
  kind?: "movie" | "series";
  /** Only releases in this language (ISO 639-1; untagged counts as English), or "multi". */
  lang?: string;
  /** Collapse entries with the same hoster and normalized title (duplicate mirrors/spam). */
  dedupe?: boolean;
}

interface SearchDoc {
  text: string;
  quality?: string;
  series: boolean;
  /** Generic spam/listing title that should rank below a real release name. */
  spam: boolean;
  /** Fill lazily: most searches do not filter by language. */
  languages?: string[];
  multi?: boolean;
}

const docCache = new WeakMap<FileIndexEntry, SearchDoc>();

function docFor(entry: FileIndexEntry): SearchDoc {
  let doc = docCache.get(entry);
  if (!doc) {
    // Hot path: avoid the full parseReleaseName() regex battery for every entry. Only the
    // quality, episode marker and text are needed. Languages are computed on demand.
    const text = normalizeText(`${entry.title} ${fileIndexFilename(entry.url)}`);
    const quality = quickQuality(entry.title);
    doc = {
      text: ` ${text} `,
      ...(quality ? { quality } : {}),
      series: hasEpisodeMarker(text),
      spam: SPAM_TITLE.test(entry.title),
    };
    docCache.set(entry, doc);
  }
  return doc;
}

function ensureLanguages(doc: SearchDoc, entry: FileIndexEntry): void {
  if (doc.languages !== undefined) return;
  // Titles on blogs/forums are often generic headings; the file name carries the release tags.
  const { languages, multi } = detectLanguages(`${entry.title} ${fileIndexFilename(entry.url)}`.replace(/[._]+/g, " "));
  doc.languages = languages;
  doc.multi = multi;
}

/**
 * True when `a` and `b` are within one edit (insert, delete or substitute). Allocation-free:
 * the typo fallback scans every token of 100k entries, where array-allocating Levenshtein cost
 * seconds on the live index.
 */
function withinOneEdit(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (a === b) return true;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a.charCodeAt(i) === b.charCodeAt(j)) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (la > lb) i += 1;
    else if (lb > la) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  if (i < la || j < lb) edits += 1;
  return edits <= 1;
}

function searchTerm(token: string) {
  return { token, prefix: ` ${token}`, exact: ` ${token} ` };
}

function tokenScore(term: ReturnType<typeof searchTerm>, doc: SearchDoc, fuzzy: boolean): number {
  // Query tokens already exclude stop words. Spaces bound the first and last words too.
  const { text } = doc;
  const { token, prefix, exact } = term;
  if (text.includes(exact)) return 1;
  // Check longer words against the same stop list ("mov" must not match "movie").
  for (let i = text.indexOf(prefix); i >= 0; i = text.indexOf(prefix, i + 1)) {
    if (isSignificantToken(text.slice(i + 1, text.indexOf(" ", i + 1)))) return 0.9;
  }
  if (!fuzzy || token.length < 5) return 0;
  // Inspect only plausible word lengths. A single typo should not allocate token arrays
  // for every file and keep them alive until the next index refresh.
  for (let start = 1; start < text.length; ) {
    const end = text.indexOf(" ", start);
    if (Math.abs(end - start - token.length) <= 1) {
      const word = text.slice(start, end);
      if (withinOneEdit(token, word) && isSignificantToken(word)) return 0.7;
    }
    start = end + 1;
  }
  return 0;
}

const QUALITY_BONUS: Record<string, number> = { "2160p": 0.06, "1080p": 0.04, "720p": 0.02 };

/** Resolution/year/codec/source tokens: useful as filters but weak evidence of relevance. */
const TECHNICAL_QUERY_TOKEN =
  /^(?:(?:2160|1080|720|576|480|360)p?|4k|uhd|hdr\d*\+?|hdr|sdr|dv|remux|bluray|web|webdl|webrip|dl|rip|hdtv|dvdrip|hdrip|bdrip|brrip|x264|x265|h264|h265|hevc|avc|aac|ac3|eac3|ddp?\d*|dts|flac|mp3|10bit|8bit|mp4|mkv|avi|mov|wmv|webm|(?:19|20)\d{2})$/i;

/** Generic clickbait/listing titles that should not outrank a specific release. */
const SPAM_TITLE =
  /\b(?:porn video|newly released|watch online|full video|free porn|sex video|xxx video)\b|\bk2s-release\b.*\bpage\s+\d+\b/i;

/** Identity used to collapse duplicate same-host entries (ignores extension/pagination suffixes). */
function dedupeKey(entry: FileIndexEntry): string {
  const title = entry.title
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/\s*[-–—|]\s*page\s+\d+\s*$/i, "")
    .trim();
  return `${entry.hoster}|${normalizeText(title) || entry.url}`;
}

/** Release language filter: tagged languages, "multi", and untagged names count as English. */
function languageMatches(doc: SearchDoc, entry: FileIndexEntry, wanted: string | undefined): boolean {
  if (!wanted) return true;
  ensureLanguages(doc, entry);
  const languages = doc.languages ?? [];
  if (wanted === "multi") return doc.multi === true;
  if (wanted === "en") return languages.includes("en") || (!languages.length && doc.multi !== true);
  return languages.includes(wanted);
}

function qualityMatches(doc: SearchDoc, wanted: string | undefined): boolean {
  if (!wanted) return true;
  if (wanted === "sd") return !doc.quality || !/^(2160p|1080p|720p)$/.test(doc.quality);
  return doc.quality === wanted;
}

/**
 * Rank index entries against a free-text query: token coverage (exact, prefix and substring
 * matches), an exact-phrase bonus, then resolution and recency. When nothing matches, a second
 * pass tolerates small typos ("interstelar" → "interstellar").
 */
const searchResultCache = new WeakMap<FileIndexEntry[], Map<string, FileIndexEntry[]>>();
const MAX_CACHED_QUERIES = 200;

export function searchFileIndex(
  entries: FileIndexEntry[],
  query: string,
  opts: FileIndexSearchOptions = {},
): FileIndexEntry[] {
  const tokens = significantTokens(query);
  if (!tokens.length) return [];
  const limit = Math.max(1, Math.min(500, opts.limit ?? 30));
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const minCoverage = opts.minCoverage ?? 0.6;
  const phrase = normalizeText(query);
  // Quality/year/codec words still need to match when present, but they are everywhere in a
  // file index (1080p, 2024, x264). Rank coverage on the title words; technical hits only add a
  // small bonus. A query made only of technical words keeps the old behaviour.
  const contentTokens = tokens.filter((token) => !TECHNICAL_QUERY_TOKEN.test(token));
  const coverageTokens = contentTokens.length ? contentTokens : tokens;
  const coverageSet = new Set(coverageTokens);
  const auxTokens = contentTokens.length ? tokens.filter((token) => !coverageSet.has(token)) : [];
  const cacheId = JSON.stringify([
    phrase,
    limit,
    offset,
    minCoverage,
    opts.hoster ?? "",
    opts.quality ?? "",
    opts.kind ?? "",
    opts.lang ?? "",
    opts.dedupe,
    opts.playableHosts ? [...opts.playableHosts].sort() : null,
  ]);
  const cached = searchResultCache.get(entries)?.get(cacheId);
  if (cached) return cached.slice();
  const terms = coverageTokens.map(searchTerm);
  const auxTerms = auxTokens.map(searchTerm);
  const run = (fuzzy: boolean) => {
    const scored: Array<{ entry: FileIndexEntry; score: number }> = [];
    for (const entry of entries) {
      if (opts.hoster && entry.hoster !== opts.hoster) continue;
      if (opts.playableHosts && !opts.playableHosts.has(entry.hoster)) continue;
      const doc = docFor(entry);
      if (opts.kind && (opts.kind === "series") !== doc.series) continue;
      if (!qualityMatches(doc, opts.quality)) continue;
      let hits = 0;
      for (const term of terms) hits += tokenScore(term, doc, fuzzy);
      const coverage = hits / coverageTokens.length;
      if (coverage < minCoverage || !languageMatches(doc, entry, opts.lang)) continue;
      let auxHits = 0;
      for (const term of auxTerms) auxHits += tokenScore(term, doc, fuzzy);
      const aux = auxTokens.length ? (auxHits / auxTokens.length) * 0.05 : 0;
      const exact = phrase.length >= 3 && doc.text.includes(phrase) ? 0.3 : 0;
      const spam = doc.spam ? 0.18 : 0;
      scored.push({
        entry,
        score: coverage + aux + exact + (QUALITY_BONUS[doc.quality ?? ""] ?? 0) - spam,
      });
    }
    scored.sort((a, b) => b.score - a.score || b.entry.addedAt - a.entry.addedAt);
    return scored;
  };
  let scored = run(false);
  if (!scored.length) scored = run(true);
  if (opts.dedupe) {
    const seen = new Set<string>();
    scored = scored.filter(({ entry }) => {
      const key = dedupeKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  const result = scored.slice(offset, offset + limit).map((hit) => hit.entry);
  let cache = searchResultCache.get(entries);
  if (!cache) {
    cache = new Map();
    searchResultCache.set(entries, cache);
  }
  if (cache.size >= MAX_CACHED_QUERIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cacheId, result);
  return result.slice();
}

export function matchesFileFilters(
  entry: FileIndexEntry,
  opts: Pick<FileIndexSearchOptions, "quality" | "kind" | "lang">,
): boolean {
  const doc = docFor(entry);
  if (opts.kind && (opts.kind === "series") !== doc.series) return false;
  return qualityMatches(doc, opts.quality) && languageMatches(doc, entry, opts.lang);
}

/** Entries matching only the quality/kind filters, for browsing without a query. */
export function filterFileIndex(
  entries: FileIndexEntry[],
  opts: Pick<FileIndexSearchOptions, "quality" | "kind" | "lang">,
): FileIndexEntry[] {
  if (!opts.quality && !opts.kind && !opts.lang) return entries;
  return entries.filter((entry) => matchesFileFilters(entry, opts));
}

/** Parse a stored index file, tolerating old or partial files. */
export function parseFileIndex(text: string): FileIndexState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { entries: [], updatedAt: 0 };
  }
  if (Array.isArray(raw)) {
    return { entries: sanitizeEntries(raw), updatedAt: 0 };
  }
  if (!raw || typeof raw !== "object") return { entries: [], updatedAt: 0 };
  const record = raw as Record<string, unknown>;
  const updatedAt = typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
  return {
    entries: sanitizeEntries(Array.isArray(record.entries) ? record.entries : []),
    updatedAt,
  };
}

function sanitizeEntries(raw: unknown[]): FileIndexEntry[] {
  const out: FileIndexEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const url = typeof record.url === "string" ? normalizeFileUrl(record.url) : undefined;
    if (!url) continue;
    const hoster = typeof record.hoster === "string" ? (record.hoster as HosterId) : "generic";
    const image = storedImageUrl(record.image);
    const title = cleanEntryTitle(typeof record.title === "string" ? record.title.slice(0, 400) : "", url);
    const source = typeof record.source === "string" ? record.source.slice(0, 120) : "index";
    // Blocked material is dropped on read, so it disappears from an existing index at once.
    if (isBlockedContent(title, source, url)) continue;
    out.push({
      url,
      title,
      hoster,
      source,
      addedAt: typeof record.addedAt === "number" && Number.isFinite(record.addedAt) ? record.addedAt : 0,
      ...(image ? { image } : {}),
    });
  }
  return out;
}

export async function loadFileIndex(path = fileIndexPath()): Promise<FileIndexState> {
  try {
    return parseFileIndex(await readFile(path, "utf8"));
  } catch {
    return { entries: [], updatedAt: 0 };
  }
}

interface IndexReader {
  path: string;
  snapshot?: { stamp: string; state: FileIndexState; checkedAt: number };
  pending?: Promise<FileIndexState>;
}

// One immutable snapshot for streams, catalogs and HTTP readers. The indexer still reads fresh
// state with loadFileIndex. Replacing the reader detaches pending reads of an older generation.
let reader: IndexReader | undefined;

export function resetIndexSnapshot(): void {
  reader = undefined;
}

async function readSnapshot(current: IndexReader): Promise<FileIndexState> {
  try {
    const file = await stat(current.path);
    const stamp = [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs].join(":");
    if (current.snapshot?.stamp === stamp) {
      current.snapshot.checkedAt = Date.now();
      return current.snapshot.state;
    }
    const state = parseFileIndex(await readFile(current.path, "utf8"));
    // Prepare each new generation once. The indexer uses loadFileIndex and skips this work.
    await prepareIndexPartitions(state.entries, docFor, () => reader !== current);
    current.snapshot = { stamp, state, checkedAt: Date.now() };
    return state;
  } catch {
    // A missing file must not keep serving removed links or poison a later successful read.
    current.snapshot = undefined;
    return { entries: [], updatedAt: 0 };
  }
}

export function indexSnapshot(path = fileIndexPath()): Promise<FileIndexState> {
  path = resolve(path);
  if (reader?.path !== path) reader = { path };
  const current = reader;
  if (current.pending) return current.pending;
  if (current.snapshot && Date.now() - current.snapshot.checkedAt < 30_000) {
    return Promise.resolve(current.snapshot.state);
  }
  current.pending = readSnapshot(current).finally(() => {
    current.pending = undefined;
  });
  return current.pending;
}

/** Write atomically so a crash cannot truncate the index. */
export async function saveFileIndex(state: FileIndexState, path = fileIndexPath()): Promise<void> {
  const payload: FileIndexFile = { v: FILE_INDEX_VERSION, ...state };
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(payload), "utf8");
  await rename(tmp, path);
  if (reader?.path === resolve(path)) resetIndexSnapshot();
}

export interface FileIndexOverview {
  total: number;
  /** Links per hoster id. */
  hosts: Record<string, number>;
  /** Distinct source labels (feeds, pages, dork queries) that contributed links. */
  sources: number;
}

const overviewCache = new WeakMap<FileIndexEntry[], FileIndexOverview>();

/** Counts for the public index overview, memoised per loaded entries array. */
export function fileIndexOverview(entries: FileIndexEntry[]): FileIndexOverview {
  const cached = overviewCache.get(entries);
  if (cached) return cached;
  const hosts: Record<string, number> = {};
  const sources = new Set<string>();
  for (const entry of entries) {
    hosts[entry.hoster] = (hosts[entry.hoster] ?? 0) + 1;
    for (const label of entry.source.split(",")) {
      const trimmed = label.trim();
      if (trimmed) sources.add(trimmed);
    }
  }
  const overview = { total: entries.length, hosts, sources: sources.size };
  overviewCache.set(entries, overview);
  return overview;
}

/** Newest-first slice of the index for browsing without a query. */
export function browseFileIndex(
  entries: FileIndexEntry[],
  opts: { hoster?: string; page?: number; perPage?: number } = {},
): { entries: FileIndexEntry[]; hasMore: boolean; page: number } {
  const perPage = Math.max(1, Math.min(120, opts.perPage ?? 48));
  const page = Math.max(1, Math.min(500, Math.floor(opts.page ?? 1)));
  const filtered = (opts.hoster ? entries.filter((e) => e.hoster === opts.hoster) : entries)
    .slice()
    .sort((a, b) => b.addedAt - a.addedAt);
  const start = (page - 1) * perPage;
  return { entries: filtered.slice(start, start + perPage), hasMore: filtered.length > start + perPage, page };
}
