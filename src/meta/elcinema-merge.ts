import { containsArabic } from "../core/arabic.js";
import type { MediaType } from "../core/types.js";
import {
  ELCINEMA_MAX_PLATFORMS,
  ELCINEMA_PLATFORM_NAMES,
  elcinemaTitleKey,
  type ElcinemaWork,
} from "./elcinema-index.js";

/**
 * Offline merge of external Arabic catalog metadata into the local elCinema index.
 *
 * Sources only enrich works that already exist locally (matched by normalized title, type and
 * year): missing Arabic/Latin names and streaming-platform tags. No new works are added, so the
 * index stays small and bounded.
 */

export const WATCHER_PLATFORMS: Record<string, string> = {
  netflix: "Netflix",
  amazon: "Prime Video",
  shahid: "Shahid",
  starzplay: "STARZPLAY",
  tod: "TOD",
};

const PLATFORM_ORDER = new Map<string, number>(ELCINEMA_PLATFORM_NAMES.map((name, index) => [name, index]));

export interface CatalogAliasRecord {
  ar?: string;
  en?: string;
  year?: number;
  type: MediaType;
  platform: string;
  arabicAudio?: boolean;
}

export interface MergeStats {
  records: number;
  matched: number;
  filledAr: number;
  filledEn: number;
  platformsAdded: number;
  flaggedArabicAudio: number;
  ambiguous: number;
  unmatched: number;
  invalid: number;
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, 300);
  return text || undefined;
}

function cleanYear(value: unknown): number | undefined {
  const year = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(year) || year < 1870 || year > 2100) return undefined;
  return year;
}

function latinLetters(value: string): number {
  let count = 0;
  for (const char of value) if (/[a-z]/i.test(char)) count += 1;
  return count;
}

function mediaTypeOf(value: unknown): MediaType | undefined {
  if (typeof value !== "string") return undefined;
  switch (value.trim().toUpperCase()) {
    case "MOVIE":
      return "movie";
    case "SERIES":
    case "SHOW":
      return "series";
    default:
      return undefined;
  }
}

function pushRecord(out: CatalogAliasRecord[], platform: string, raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const item = raw as Record<string, unknown>;
  const type = mediaTypeOf(item.type);
  if (!type) return;
  const titles = item.titles && typeof item.titles === "object" ? (item.titles as Record<string, unknown>) : undefined;
  const ar = cleanText(titles ? titles.ar : undefined);
  const en = cleanText(titles ? titles.en : undefined);
  if (!ar && !en) return;
  const year = cleanYear(item.year);
  out.push({
    type,
    platform,
    ...(ar ? { ar } : {}),
    ...(en ? { en } : {}),
    ...(year !== undefined ? { year } : {}),
  });
}

const ARABIC_AUDIO_CODE = /^(?:ar|ara|arabic)$/i;
const ARABIC_AUDIO_TEXT = /\barabic\b|العربية|عربي|عربية/i;

function trackFieldIsArabic(value: string): boolean {
  const trimmed = value.trim();
  return ARABIC_AUDIO_CODE.test(trimmed) || ARABIC_AUDIO_TEXT.test(trimmed);
}

function isArabicAudioTrack(value: unknown): boolean {
  if (typeof value === "string") return trackFieldIsArabic(value);
  if (!value || typeof value !== "object") return false;
  const track = value as Record<string, unknown>;
  for (const field of ["code", "language", "lang", "languageCode", "id"]) {
    if (typeof track[field] === "string" && trackFieldIsArabic(track[field])) return true;
  }
  for (const field of ["label", "title", "name", "displayName"]) {
    if (typeof track[field] === "string" && trackFieldIsArabic(track[field])) return true;
  }
  return false;
}

function isArabicAudioList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((entry) => isArabicAudioTrack(entry));
}

function metadataHasArabicAudio(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return isArabicAudioList(record.audio) || isArabicAudioList(record.audioVariants);
}

/** Whether a Watcher-Data full record observed an Arabic audio track at work, season or episode level. */
export function watcherRecordHasArabicAudio(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  if (metadataHasArabicAudio(raw)) return true;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.seasons)) return false;
  for (const season of record.seasons) {
    if (metadataHasArabicAudio(season)) return true;
    if (!season || typeof season !== "object") continue;
    const episodes = (season as Record<string, unknown>).episodes;
    if (!Array.isArray(episodes)) continue;
    for (const episode of episodes) {
      if (metadataHasArabicAudio(episode)) return true;
    }
  }
  return false;
}

/**
 * One record from a Watcher-Data `full` JSONL feed, kept only when an Arabic audio track was
 * observed. Carries the same alias fields as the compact index plus `arabicAudio`.
 */
export function parseWatcherFullRecord(platformKey: string, raw: unknown): CatalogAliasRecord | undefined {
  const platform = WATCHER_PLATFORMS[platformKey];
  if (!platform || !raw || typeof raw !== "object") return undefined;
  if (!watcherRecordHasArabicAudio(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  const type = mediaTypeOf(item.type);
  if (!type) return undefined;
  const titles = item.titles && typeof item.titles === "object" ? (item.titles as Record<string, unknown>) : undefined;
  const ar = cleanText(titles ? titles.ar : undefined);
  const en = cleanText(titles ? titles.en : undefined);
  if (!ar && !en) return undefined;
  const year = cleanYear(item.year);
  return {
    type,
    platform,
    arabicAudio: true,
    ...(ar ? { ar } : {}),
    ...(en ? { en } : {}),
    ...(year !== undefined ? { year } : {}),
  };
}

/** Shahid-artwork-index `data/catalog.json`: `{ titles: [{ title_ar, title_en, type, year, available }] }`. */
export function parseShahidCatalog(raw: unknown): CatalogAliasRecord[] {
  if (!raw || typeof raw !== "object") return [];
  const list = (raw as Record<string, unknown>).titles;
  if (!Array.isArray(list)) return [];
  const out: CatalogAliasRecord[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (item.available === false) continue;
    const type = mediaTypeOf(item.type);
    if (!type) continue;
    const ar = cleanText(item.title_ar);
    const en = cleanText(item.title_en);
    if (!ar && !en) continue;
    const year = cleanYear(item.year);
    out.push({
      type,
      platform: "Shahid",
      ...(ar ? { ar } : {}),
      ...(en ? { en } : {}),
      ...(year !== undefined ? { year } : {}),
    });
  }
  return out;
}

/** Watcher-Data `platforms/<platform>/index.json`: compact index records with localized titles. */
export function parseWatcherIndex(platformKey: string, raw: unknown): CatalogAliasRecord[] {
  const platform = WATCHER_PLATFORMS[platformKey];
  if (!platform || !Array.isArray(raw)) return [];
  const out: CatalogAliasRecord[] = [];
  for (const entry of raw) pushRecord(out, platform, entry);
  return out;
}

function platformRank(value: string): number {
  return PLATFORM_ORDER.get(value) ?? ELCINEMA_PLATFORM_NAMES.length;
}

function addPlatform(work: ElcinemaWork, platform: string): boolean {
  const current = work.platforms ?? [];
  if (current.includes(platform)) return false;
  if (current.length >= ELCINEMA_MAX_PLATFORMS) return false;
  work.platforms = [...current, platform].sort((a, b) => platformRank(a) - platformRank(b));
  return true;
}

function addToTitleMap(map: Map<string, ElcinemaWork[]>, title: string | undefined, work: ElcinemaWork): void {
  if (!title) return;
  const key = elcinemaTitleKey(title);
  if (!key) return;
  const list = map.get(key);
  if (!list) {
    map.set(key, [work]);
    return;
  }
  if (!list.includes(work)) list.push(work);
}

function pickWork(pool: ElcinemaWork[], year: number | undefined): { work?: ElcinemaWork; ambiguous?: boolean } {
  const withinYear = (work: ElcinemaWork) =>
    year === undefined || work.year === undefined || Math.abs(work.year - year) <= 1;
  if (pool.length === 1) {
    const only = pool[0];
    return only && withinYear(only) ? { work: only } : {};
  }
  if (year === undefined) return { ambiguous: true };
  const exact = pool.filter((work) => work.year === year);
  if (exact.length === 1) return { work: exact[0] };
  if (exact.length > 1) return { ambiguous: true };
  const near = pool.filter((work) => work.year !== undefined && Math.abs(work.year - year) <= 1);
  if (near.length === 1) return { work: near[0] };
  return { ambiguous: near.length > 1 };
}

/** Enrich existing works in place from parsed source records. Never adds or removes works. */
export function mergeCatalogAliases(works: ElcinemaWork[], records: CatalogAliasRecord[]): MergeStats {
  const stats: MergeStats = {
    records: 0,
    matched: 0,
    filledAr: 0,
    filledEn: 0,
    platformsAdded: 0,
    flaggedArabicAudio: 0,
    ambiguous: 0,
    unmatched: 0,
    invalid: 0,
  };
  const byTitle = new Map<string, ElcinemaWork[]>();
  for (const work of works) {
    addToTitleMap(byTitle, work.ar, work);
    addToTitleMap(byTitle, work.en, work);
  }
  for (const record of records) {
    stats.records += 1;
    if (!record.platform) {
      stats.invalid += 1;
      continue;
    }
    const candidates = new Set<ElcinemaWork>();
    for (const title of [record.ar, record.en]) {
      if (!title) continue;
      const key = elcinemaTitleKey(title);
      for (const work of byTitle.get(key) ?? []) candidates.add(work);
    }
    const typed = [...candidates].filter((work) => work.type === record.type);
    if (!typed.length) {
      stats.unmatched += 1;
      continue;
    }
    const picked = pickWork(typed, record.year);
    if (!picked.work) {
      if (picked.ambiguous) stats.ambiguous += 1;
      else stats.unmatched += 1;
      continue;
    }
    const work = picked.work;
    stats.matched += 1;
    if (record.en && latinLetters(record.en) >= 2 && !containsArabic(record.en)) {
      const existingEn = work.en;
      if (!existingEn || containsArabic(existingEn) || latinLetters(existingEn) < 2) {
        if (existingEn !== record.en) {
          work.en = record.en;
          stats.filledEn += 1;
        }
      }
    }
    if (record.ar && containsArabic(record.ar) && !work.ar) {
      work.ar = record.ar;
      stats.filledAr += 1;
    }
    if (addPlatform(work, record.platform)) stats.platformsAdded += 1;
    if (record.arabicAudio === true && work.arabicAudio !== true) {
      work.arabicAudio = true;
      stats.flaggedArabicAudio += 1;
    }
  }
  return stats;
}
