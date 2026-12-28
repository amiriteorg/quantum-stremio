import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { arabicNormalized, containsArabic, latinFolded, normalizeDigits, plainTitle } from "../core/arabic.js";
import type { MediaType } from "../core/types.js";

/**
 * Optional local elCinema catalogue, written by the standalone `elcinema-index` tool:
 * `{ v: 1, updatedAt, works: [{ id, type, year?, ar?, en?, imdbId?, tvdbId? }] }`. Only names and
 * identifying metadata are stored. The reader is tiny and never required: without the file the
 * live elCinema bridge behaves exactly as before.
 */

export const ELCINEMA_INDEX_VERSION = 1;
export const ELCINEMA_INDEX_MAX_WORKS = 200_000;
export const ELCINEMA_MAX_PLATFORMS = 8;

/** Display names shared with release-name platform detection (`detectPlatform`). */
export const ELCINEMA_PLATFORM_NAMES = [
  "Shahid",
  "Yango",
  "Watch It",
  "OSN",
  "STARZPLAY",
  "TOD",
  "Netflix",
  "Prime Video",
  "Disney+",
  "Apple TV+",
  "HBO Max",
  "Paramount+",
  "Hulu",
  "Peacock",
] as const;

const PLATFORM_BY_KEY = new Map<string, string>(ELCINEMA_PLATFORM_NAMES.map((name) => [name.toLowerCase(), name]));
const PLATFORM_ORDER = new Map<string, number>(ELCINEMA_PLATFORM_NAMES.map((name, index) => [name, index]));

export interface ElcinemaWork {
  /** elCinema work id (`/work/<id>/`). */
  id: string;
  type: MediaType;
  year?: number;
  /** Arabic title. */
  ar?: string;
  /** English/Latin title. */
  en?: string;
  /** Optional IMDb id (`tt...`) for instant O(1) lookup. */
  imdbId?: string;
  /** Optional TheTVDB numeric id (primarily for series). */
  tvdbId?: number;
  /** Streaming platforms known to carry the work (`Shahid`, `Netflix`, ...), merged offline. */
  platforms?: string[];
  /** True when an Arabic audio track was observed on one of the merged platforms. */
  arabicAudio?: boolean;
}

export interface ElcinemaIndexState {
  works: ElcinemaWork[];
  updatedAt: number;
}

export function elcinemaIndexPath(): string {
  return resolve(process.env.ELCINEMA_INDEX_FILE ?? ".quantum-elcinema-index.json");
}

function storedTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, 300);
  return text || undefined;
}

function cleanYear(value: unknown): number | undefined {
  const year = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(year) || year < 1870 || year > 2100) return undefined;
  return year;
}

function compareIdDesc(a: string, b: string): number {
  if (a.length !== b.length) return b.length - a.length;
  return b.localeCompare(a);
}

function cleanImdbId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return /^tt\d{5,10}$/.test(trimmed) ? trimmed : undefined;
}

function cleanTvdbId(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(num) || num <= 0 || num > 999_999_999) return undefined;
  return num;
}

/** Canonical, deduplicated, bounded platform list from stored index data. */
export function cleanPlatforms(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const canonical = PLATFORM_BY_KEY.get(item.replace(/\s+/g, " ").trim().toLowerCase());
    if (!canonical || out.includes(canonical)) continue;
    out.push(canonical);
    if (out.length >= ELCINEMA_MAX_PLATFORMS) break;
  }
  if (!out.length) return undefined;
  return out.sort(
    (a, b) =>
      (PLATFORM_ORDER.get(a) ?? ELCINEMA_PLATFORM_NAMES.length) -
      (PLATFORM_ORDER.get(b) ?? ELCINEMA_PLATFORM_NAMES.length),
  );
}

function mergePlatformLists(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
  if (!a && !b) return undefined;
  return cleanPlatforms([...(a ?? []), ...(b ?? [])]);
}

function sanitizeWork(raw: unknown): ElcinemaWork | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : typeof record.id === "number" ? String(record.id) : "";
  if (!/^\d+$/.test(id)) return undefined;
  const type = record.type === "movie" || record.type === "series" ? record.type : undefined;
  if (!type) return undefined;
  const ar = storedTitle(record.ar);
  const en = storedTitle(record.en);
  if (!ar && !en) return undefined;
  const year = cleanYear(record.year);
  const imdbId = cleanImdbId(record.imdbId);
  const tvdbId = cleanTvdbId(record.tvdbId);
  const platforms = cleanPlatforms(record.platforms);
  const arabicAudio = record.arabicAudio === true ? true : undefined;
  return {
    id,
    type,
    ...(year !== undefined ? { year } : {}),
    ...(ar ? { ar } : {}),
    ...(en ? { en } : {}),
    ...(imdbId ? { imdbId } : {}),
    ...(tvdbId !== undefined ? { tvdbId } : {}),
    ...(platforms ? { platforms } : {}),
    ...(arabicAudio ? { arabicAudio } : {}),
  };
}

function sanitizeWorks(raw: unknown[]): ElcinemaWork[] {
  const byId = new Map<string, ElcinemaWork>();
  for (const item of raw) {
    const work = sanitizeWork(item);
    if (!work) continue;
    const current = byId.get(work.id);
    if (!current) {
      byId.set(work.id, work);
      continue;
    }
    const year = work.year ?? current.year;
    const ar = work.ar ?? current.ar;
    const en = work.en ?? current.en;
    const imdbId = work.imdbId ?? current.imdbId;
    const tvdbId = work.tvdbId ?? current.tvdbId;
    const platforms = mergePlatformLists(current.platforms, work.platforms);
    const arabicAudio = current.arabicAudio === true || work.arabicAudio === true ? true : undefined;
    byId.set(work.id, {
      id: work.id,
      type: work.type,
      ...(year !== undefined ? { year } : {}),
      ...(ar ? { ar } : {}),
      ...(en ? { en } : {}),
      ...(imdbId ? { imdbId } : {}),
      ...(tvdbId !== undefined ? { tvdbId } : {}),
      ...(platforms ? { platforms } : {}),
      ...(arabicAudio ? { arabicAudio } : {}),
    });
  }
  return [...byId.values()].sort((a, b) => compareIdDesc(a.id, b.id)).slice(0, ELCINEMA_INDEX_MAX_WORKS);
}

/** Parse a stored index file, tolerating malformed or partial files. */
export function parseElcinemaIndex(text: string): ElcinemaIndexState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { works: [], updatedAt: 0 };
  }
  if (!raw || typeof raw !== "object") return { works: [], updatedAt: 0 };
  const record = raw as Record<string, unknown>;
  const updatedAt = typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
  const works = Array.isArray(record.works) ? record.works : [];
  return { works: sanitizeWorks(works), updatedAt };
}

export async function loadElcinemaIndex(path = elcinemaIndexPath()): Promise<ElcinemaIndexState> {
  try {
    return parseElcinemaIndex(await readFile(path, "utf8"));
  } catch {
    return { works: [], updatedAt: 0 };
  }
}

export function elcinemaTitleKey(value: string): string {
  const normalized = containsArabic(value) ? arabicNormalized(value) : latinFolded(normalizeDigits(value));
  return normalized
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

interface LookupMaps {
  byTitle: Map<string, ElcinemaWork[]>;
  byPlain: Map<string, ElcinemaWork[]>;
  byImdb: Map<string, ElcinemaWork>;
  byTvdb: Map<number, ElcinemaWork>;
}

const mapsCache = new WeakMap<ElcinemaWork[], LookupMaps>();

function addToMap(map: Map<string, ElcinemaWork[]>, key: string, work: ElcinemaWork): void {
  if (!key) return;
  const list = map.get(key);
  if (!list) {
    map.set(key, [work]);
    return;
  }
  if (!list.includes(work)) list.push(work);
}

function lookupMaps(works: ElcinemaWork[]): LookupMaps {
  const cached = mapsCache.get(works);
  if (cached) return cached;
  const byTitle = new Map<string, ElcinemaWork[]>();
  const byPlain = new Map<string, ElcinemaWork[]>();
  const byImdb = new Map<string, ElcinemaWork>();
  const byTvdb = new Map<number, ElcinemaWork>();
  for (const work of works) {
    if (work.imdbId && !byImdb.has(work.imdbId)) byImdb.set(work.imdbId, work);
    if (work.tvdbId !== undefined && !byTvdb.has(work.tvdbId)) byTvdb.set(work.tvdbId, work);
    for (const title of [work.ar, work.en]) {
      if (!title) continue;
      addToMap(byTitle, elcinemaTitleKey(title), work);
      if (!containsArabic(title)) addToMap(byPlain, plainTitle(title), work);
    }
  }
  const maps = { byTitle, byPlain, byImdb, byTvdb };
  mapsCache.set(works, maps);
  return maps;
}

export interface ElcinemaLocalLookupOptions {
  year?: number;
  type?: MediaType;
  imdbId?: string;
  tvdbId?: number;
}

function yearDistance(work: ElcinemaWork, year: number | undefined): number {
  if (year === undefined) return 0;
  if (work.year === undefined) return 99;
  return Math.abs(work.year - year);
}

/** Best stored work matching an IMDb/TVDB id or exact Arabic/Latin title (and optional year/type). */
export function findElcinemaWork(
  state: ElcinemaIndexState,
  title: string,
  opts: ElcinemaLocalLookupOptions = {},
): ElcinemaWork | undefined {
  const maps = lookupMaps(state.works);
  const imdb = cleanImdbId(opts.imdbId);
  if (imdb) {
    const byId = maps.byImdb.get(imdb);
    if (byId) return byId;
  }
  const tvdb = cleanTvdbId(opts.tvdbId);
  if (tvdb !== undefined) {
    const byId = maps.byTvdb.get(tvdb);
    if (byId) return byId;
  }
  const key = elcinemaTitleKey(title);
  if (!key) return undefined;
  let candidates = maps.byTitle.get(key);
  if (!candidates && !containsArabic(title)) {
    const plain = plainTitle(title);
    if (plain.length >= 2) candidates = maps.byPlain.get(plain);
  }
  if (!candidates?.length) return undefined;
  let pool = candidates;
  if (opts.type) {
    const typed = pool.filter((work) => work.type === opts.type);
    if (typed.length) pool = typed;
  }
  return pool.slice().sort((a, b) => {
    const byYear = yearDistance(a, opts.year) - yearDistance(b, opts.year);
    if (byYear !== 0) return byYear;
    const namesA = Number(Boolean(a.ar)) + Number(Boolean(a.en));
    const namesB = Number(Boolean(b.ar)) + Number(Boolean(b.en));
    if (namesA !== namesB) return namesB - namesA;
    return compareIdDesc(a.id, b.id);
  })[0];
}

function latinLetters(value: string): number {
  let count = 0;
  for (const char of value) if (/[a-z]/i.test(char)) count += 1;
  return count;
}

/**
 * Alternative names for `title` from the local catalogue, in the same shape as the live
 * elCinema lookups: Latin names for an Arabic query, Arabic (+Latin) names for a Latin query.
 */
export function elcinemaLocalNames(
  state: ElcinemaIndexState,
  title: string,
  opts: ElcinemaLocalLookupOptions = {},
): string[] {
  const work = findElcinemaWork(state, title, opts);
  if (!work) return [];
  const query = title.trim();
  const out: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    if (trimmed.toLowerCase() === query.toLowerCase()) return;
    if (!containsArabic(trimmed) && !containsArabic(query) && plainTitle(trimmed) === plainTitle(query)) return;
    if (out.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) return;
    out.push(trimmed);
  };
  if (containsArabic(query)) {
    if (work.en && latinLetters(work.en) >= 2) push(work.en);
  } else {
    push(work.ar);
    push(work.en);
  }
  return out.slice(0, 3);
}

const RECHECK_MS = 30_000;

let runtimeCache:
  | {
      path: string;
      state: ElcinemaIndexState;
      mtimeMs: number | undefined;
      loadedAt: number;
    }
  | undefined;

/** Test hook. */
export function resetElcinemaIndexCache(): void {
  runtimeCache = undefined;
}

async function loadRuntimeIndex(): Promise<ElcinemaIndexState> {
  const path = elcinemaIndexPath();
  const now = Date.now();
  if (runtimeCache && runtimeCache.path === path && now - runtimeCache.loadedAt < RECHECK_MS) {
    return runtimeCache.state;
  }
  let mtimeMs: number | undefined;
  try {
    mtimeMs = (await stat(path)).mtimeMs;
  } catch {
    mtimeMs = undefined;
  }
  if (runtimeCache && runtimeCache.path === path && mtimeMs === runtimeCache.mtimeMs) {
    runtimeCache.loadedAt = now;
    return runtimeCache.state;
  }
  const state = mtimeMs === undefined ? { works: [], updatedAt: 0 } : await loadElcinemaIndex(path);
  runtimeCache = { path, state, mtimeMs, loadedAt: now };
  return state;
}

/** Runtime lookup against the persisted local catalogue (rechecked every 30 s). */
export async function localElcinemaNames(title: string, opts: ElcinemaLocalLookupOptions = {}): Promise<string[]> {
  const state = await loadRuntimeIndex();
  if (!state.works.length) return [];
  return elcinemaLocalNames(state, title, opts);
}

/** Runtime lookup of the stored work itself (id, year, Arabic/Latin names) from the local catalogue. */
export async function localElcinemaWork(
  title: string,
  opts: ElcinemaLocalLookupOptions = {},
): Promise<ElcinemaWork | undefined> {
  const state = await loadRuntimeIndex();
  if (!state.works.length) return undefined;
  return findElcinemaWork(state, title, opts);
}
