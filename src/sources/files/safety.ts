import { setImmediate } from "node:timers/promises";
import type { Candidate } from "../../core/types.js";
import type { FileIndexEntry } from "./index-store.js";

/**
 * Content safety for file search.
 *
 * File search is safe by default: adult results only appear when the visitor opts into 18+ mode
 * (web) or the addon config enables adult catalogs (Stremio). Most hoster links in the index are
 * not labelled, so safe mode is deliberately strict:
 *
 * - anything from an adult source, or with adult markers in its title, is hidden;
 * - indexed links must also look like a mainstream release (a year, an episode marker or a
 *   fansub-style name). Unlabelled "Name - Clip" titles are hidden rather than guessed at.
 *
 * Erring towards hiding is intentional: a false negative in safe mode is far worse than a
 * mainstream release that only shows up in 18+ mode.
 */

export type ContentMode = "safe" | "adult";

/** Source labels that only ever carry adult material (presets, forums, adult tubes). */
const ADULT_SOURCE =
  /\b(akiba|smg forum|social ?media ?girls|porn\w*|jav|xxx|nsfw|onlyfans|adult|hentai|erotic\w*|vipergirls|planetsuzy|forumophilia)\b/i;

const ADULT_TITLE: RegExp[] = [
  /\bxxx\b/i,
  /\[?\b18\+/,
  /\b(akiba|split scenes?|siterips?|flavou?r of the month|pet of the (month|year))\b/i,
  // Adult forums and boards that titles often credit.
  /\b(vipergirls|viper ?girls|planetsuzy|forumophilia|kitty-?kats|pornbb|intporn|freeones|sexyforums|phun\.org|adultdvdtalk)\b/i,
  /porn/i,
  /\bnsfw\b/i,
  /\b(onlyfans|fansly|manyvids|clips4sale|chaturbate|stripchat|camsoda|myfreecams|pornhub|xvideos|xhamster)\b/i,
  /\b(brazzers|bangbros|reality ?kings|naughty ?america|mofos|blacked(raw)?|tushy(raw)?|evil ?angel|digital ?playground|team ?skeet|modern ?day ?sins|dorcel|kink\.com|pure ?taboo|adult ?time|nubiles|letsdoeit|fakehub|public ?agent|21 ?sextury|hegre|met-?art|x-art|sexart|wowgirls|ultrafilms|joymii|twistys|playboy ?plus|penthouse|hustler|vixen\.com|deeper\.com|slayed|private\.com)\b/i,
  /\b(hentai|milf|anal|blow ?job|hand ?job|creampie|gangbang|bukkake|cumshot|cum|deepthroat|threesome|orgasm\w*|dildo\w*|lingerie|nude|nudes|naked|topless|fetish|bdsm|femdom|step ?(mom|sis|sister|daughter|bro)|hardcore|softcore|erotic\w*|uncensored|gravure|cock|pussy|tits|titty|boobs|masturbat\w*|squirt\w*|lesbian|horny|sexy|busty|stripper|escort|camgirl|webcam ?show|backstage ?4k|jav)\b/i,
  // JAV product codes such as SSIS-123 or IPX-456 (case-sensitive on purpose).
  /\b[A-Z]{2,6}-\d{3,5}\b/,
  // Scene naming: Studio.YY.MM.DD.Performer
  /\b[a-z0-9]+\.\d{2}\.\d{2}\.\d{2}\.[a-z]/i,
  // Amateur clips dated DD.MM.YYYY instead of a release year ("Name_28.11.2025_1080p").
  /(?<!\d)\d{2}\.\d{2}\.(?:19|20)\d{2}(?!\d)/,
];

/**
 * Positive signals that a title is an ordinary film, TV or anime release name. Only structured
 * release names count; free-text titles ("Name - Clip (1080p)") never qualify on their own.
 */
// Keep every pattern linear-time: a nested quantifier class shared between token and separator
// characters caused catastrophic backtracking on long index titles (27 s to filter 100k entries).
// Token classes here exclude `.` and `_`, so the separators are unambiguous and the repeat counts
// are bounded.
const MAINSTREAM: RegExp[] = [
  // Scene style: Title.Words.2019.1080p… A bare "Name.2025.11.07" is a clip date, not a release.
  /^[A-Za-z0-9'&!+-]+(?:[._][A-Za-z0-9'&!+-]+){0,24}[._](?:19[2-9]\d|20[0-4]\d)[._ ](?:[A-Za-z0-9'&!+-]+[._ ]){0,3}(?:480p|720p|1080p|2160p|WEB(?:-?DL|Rip)?|BluRay|BDRip|BRRip|HDTV|DVDRip|HDRip|REMUX)\b/i,
  // Episodes and season packs: Show.S01E02, Show S03 Complete
  /[._ ]S\d{1,2}E\d{1,3}(?:[._ ]|$)/i,
  /[._ ]S\d{1,2}[._ ](?:complete|480p|720p|1080p|2160p)/i,
  // Fansub style: [Group] Title - 01 (1080p)
  /^\[[^\]]{2,40}\][ ._]?.+[ ._]-[ ._]\d{1,4}\b/,
  // Space-separated release titles: Get Away 2024 1080p Blu-ray Remux
  /^[^()[\]]{1,80} (19[2-9]\d|20[0-4]\d) (?:[\w.+-]+ ){0,3}(?:480|720|1080|2160)p\b/i,
  // Title (2019) [1080p] / Title (2019) 1080p
  /^[^()[\]]{2,80} \((19[2-9]\d|20[0-4]\d)\) \[?(?:480|720|1080|2160)p/,
];

export function isAdultText(title: string, source = ""): boolean {
  if (source && ADULT_SOURCE.test(source)) return true;
  return ADULT_TITLE.some((pattern) => pattern.test(title));
}

export function looksMainstream(title: string): boolean {
  return MAINSTREAM.some((pattern) => pattern.test(title));
}

/** Hosts whose files are overwhelmingly adult: only shown in 18+ mode. */
const ADULT_ONLY_HOST = /(?:^|\.)(?:porndd\.com|bunkr\.[a-z]+)$/i;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** An index entry may appear in safe mode. */
export function isSafeIndexEntry(entry: Pick<FileIndexEntry, "title" | "source" | "url">): boolean {
  if (ADULT_SOURCE.test(entry.source) || ADULT_ONLY_HOST.test(hostOf(entry.url))) return false;
  const filename = safeDecode(entry.url.split("/").pop() ?? "").replace(/\.html?$/i, "");
  const text = `${entry.title} ${filename}`;
  return !isAdultText(text) && (looksMainstream(entry.title) || looksMainstream(filename));
}

/** A live search candidate may appear in safe mode. Live sources are already non-adult in safe mode. */
export function isSafeCandidate(candidate: Pick<Candidate, "title" | "sourceLabel" | "hoster" | "adult">): boolean {
  if (candidate.adult === true || candidate.hoster === "porndd" || candidate.hoster === "bunkr") return false;
  return !isAdultText(candidate.title, candidate.sourceLabel);
}

interface Partitions {
  safe: FileIndexEntry[];
  other: FileIndexEntry[];
}
const partitions = new WeakMap<FileIndexEntry[], Partitions>();

function classify(parts: Partitions, entry: FileIndexEntry): void {
  (isSafeIndexEntry(entry) ? parts.safe : parts.other).push(entry);
}

/** Build both views before publishing a snapshot. Yield regularly so unrelated routes can run. */
export async function prepareIndexPartitions(
  entries: FileIndexEntry[],
  prepare: (entry: FileIndexEntry) => void,
  obsolete: () => boolean,
): Promise<void> {
  const parts: Partitions = { safe: [], other: [] };
  let deadline = performance.now() + 6;
  for (const [i, entry] of entries.entries()) {
    prepare(entry);
    classify(parts, entry);
    if (i % 256 === 255 && performance.now() >= deadline) {
      await setImmediate();
      if (obsolete()) return;
      deadline = performance.now() + 6;
    }
  }
  partitions.set(entries, parts);
}

function splitEntries(entries: FileIndexEntry[]) {
  let parts = partitions.get(entries);
  if (!parts) {
    parts = { safe: [], other: [] };
    for (const entry of entries) classify(parts, entry);
    partitions.set(entries, parts);
  }
  return parts;
}

export function safeIndexEntries(entries: FileIndexEntry[]): FileIndexEntry[] {
  return splitEntries(entries).safe;
}

/** The complement of safe mode, including unclassified entries. Only for opt-in rows. */
export function adultOnlyIndexEntries(entries: FileIndexEntry[]): FileIndexEntry[] {
  return splitEntries(entries).other;
}

export function entriesForMode(entries: FileIndexEntry[], mode: ContentMode): FileIndexEntry[] {
  return mode === "adult" ? entries : safeIndexEntries(entries);
}

export const MODE_COOKIE = "qntm_mode";

/** Read the visitor's file-search mode from a Cookie header. */
export function modeFromCookie(header: string | undefined): ContentMode {
  if (!header) return "safe";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === MODE_COOKIE) return rest.join("=").trim() === "adult" ? "adult" : "safe";
  }
  return "safe";
}
