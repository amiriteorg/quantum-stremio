import { arabicNormalized, latinFolded, normalizeDigits, variants } from "./arabic.js";
import { detectLanguages } from "./languages.js";
import type { ParsedRelease } from "./types.js";

const QUALITY_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:2160p?|4k|uhd)\b/i, "2160p"],
  [/\b1080p?\b/i, "1080p"],
  [/\b720p?\b/i, "720p"],
  [/\b576p?\b/i, "576p"],
  [/\b480p?\b/i, "480p"],
  [/\b360p?\b/i, "360p"],
];

const SOURCE_PATTERNS: Array<[RegExp, string]> = [
  [/\bremux\b/i, "REMUX"],
  [/\bblu-?ray\b/i, "BluRay"],
  [/\bweb-?dl\b/i, "WEB-DL"],
  [/\bweb-?rip\b/i, "WEBRip"],
  [/\bweb\b/i, "WEB"],
  [/\bhdtv\b/i, "HDTV"],
  [/\bdvd-?rip\b/i, "DVDRip"],
  [/\bbr-?rip\b/i, "BRRip"],
  [/\bhd-?rip\b/i, "HDRip"],
  [/\bhdcam\b/i, "HDCAM"],
  [/\bcam\b/i, "CAM"],
  [/\btele-?sync\b|\bts\b/i, "TS"],
  [/\btc\b|\btelecine\b/i, "TC"],
  [/\bpdvd\b/i, "PDVD"],
  [/\br5\b/i, "R5"],
];

const CODEC_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:x[ .]?265|h[ .]?265|hevc)\b/i, "x265"],
  [/\b(?:x[ .]?264|h[ .]?264|avc)\b/i, "x264"],
  [/\bav1\b/i, "AV1"],
  [/\bvp9\b/i, "VP9"],
  [/\b(?:xvid|divx)\b/i, "XviD"],
];

const AUDIO_PATTERNS: Array<[RegExp, string]> = [
  [/\batmos\b/i, "Atmos"],
  [/\btrue-?hd\b/i, "TrueHD"],
  [/\bdts-?hd(?:[ .]?ma)?\b/i, "DTS-HD"],
  [/\bdts\b/i, "DTS"],
  [/\b(?:(?:ddp?|dd\+)[ .]?[257][ .]?[01]|eac3|ac3)\b/i, "DD"],
  [/\baac\b/i, "AAC"],
  [/\bflac\b/i, "FLAC"],
  [/\bmp3\b/i, "MP3"],
  // Bare channel layouts, mainly so `stripKnownTags` removes "5.1"/"7.1" from the title.
  [/\b[257][ .][01]\b/i, "Surround"],
];

/**
 * Streaming platforms read from the release name. Arabic services come first; tags may be
 * separated by dots/spaces, in brackets (`[Shahid] Name`) or Arabic script (`شاهد`).
 */
const PLATFORM_PATTERNS: Array<[RegExp, string]> = [
  [/(?:\bshahid\b|شاهد)/iu, "Shahid"],
  [/(?:\byango\b|يانجو)/iu, "Yango"],
  [/(?:\bwatch\s*-?\s*it\b|ويتش\s*ات|ويتشات)/iu, "Watch It"],
  [/\bosn\b/i, "OSN"],
  [/\bstarz(?:\s*play)?\b/i, "STARZPLAY"],
  [/\btod\s*tv\b|\btodtv\b/i, "TOD"],
  [/\b(?:netflix|nf)\b/i, "Netflix"],
  [/\b(?:amzn|amazon\s*prime|prime\s*video)\b/i, "Prime Video"],
  [/\b(?:dsnp|disney(?:\s*(?:plus|\+))?)\b/i, "Disney+"],
  [/\b(?:atvp|apple\s*tv(?:\s*(?:plus|\+))?)\b/i, "Apple TV+"],
  [/\b(?:hbo\s*max|hmax)\b/i, "HBO Max"],
  [/\b(?:pmtp|paramount(?:\s*(?:plus|\+))?)\b/i, "Paramount+"],
  [/\bhulu\b/i, "Hulu"],
  [/\bpeacock\b/i, "Peacock"],
];

/** Streaming platform named in a release title, when known. */
export function detectPlatform(input: string): string | undefined {
  const spaced = input.replace(/[._]+/g, " ");
  for (const [pattern, platform] of PLATFORM_PATTERNS) {
    if (pattern.test(spaced)) return platform;
  }
  return undefined;
}

/** Unambiguous adult markers (studios, explicit acts/sites). */
const ADULT_STRONG_WORDS =
  /\b(?:xxx|porn|porno|hentai|jav|uncensored|milf|gilf|anal|creampie|threesome|gangbang|bdsm|fetish|squirt|deepthroat|blowjob|handjob|footjob|stepmom|stepsister|big ?tits|big ?cock|shemale|cumshot|orgy|bondage|latex|brazzers|realitykings|bangbros|naughtyamerica|teamskeet|mofos|evilangel|adulttime|puretaboo|digitalplayground|onlyfans|fansly|fancentro|loyalfans|justforfans|clips4sale|avnstars|chaturbate|stripchat|camsoda|myfreecams|livejasmin|sexlikereal|bellesa|slayed|milfy|manyvids|pornhub|xvideos|xhamster|redtube|youporn|hqporner|spankbang|xnxx|txxx)\b/i;

/**
 * Words that appear in adult titles but also in ordinary film names ("Happy Feet", "Teen Titans").
 * One on its own is not enough; two distinct markers or a scene-style date code are.
 */
const ADULT_CONTEXT_WORDS = /\b(?:adult|ebony|latina|lesbian|interracial|teen|trans|feet|cosplay|pov|dp)\b/gi;
const ADULT_SCENE_DATE = /(?:^|[._ ])\d{2}[._ ]\d{2}[._ ]\d{2}(?:[._ ]|$)/;

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "from",
  "by",
  "is",
  "are",
  "vol",
  "part",
  "full",
  "movie",
  "film",
]);

const ASCII_ONLY = /^[\x20-\x7e\s]*$/;

export function normalizeText(value: string): string {
  // Pure ASCII dominates release names; skip the Unicode folding pipeline wholesale.
  if (ASCII_ONLY.test(value)) {
    return value
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return arabicNormalized(
    normalizeDigits(
      latinFolded(value)
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, ""),
    ),
  )
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(" ")
    .filter((token) => token.length > 0);
}

export function significantTokens(value: string): string[] {
  return tokenize(value).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Significant tokens from a string that is already `normalizeText`-normalised. */
export function tokensFromNormalized(normalized: string): string[] {
  const out: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = normalized.indexOf(" ", start);
    if (end < 0) end = normalized.length;
    const token = normalized.slice(start, end);
    if (token.length > 1 && !STOPWORDS.has(token)) out.push(token);
    start = end + 1;
  }
  return out;
}

const QUALITY_QUICK = /\b(2160p?|4k|uhd|1080p?|720p?|576p?|480p?|360p?)\b/i;

function qualityFromMatch(match: RegExpExecArray | null): string | undefined {
  const token = match?.[1]?.toLowerCase();
  if (!token) return undefined;
  if (token === "4k" || token === "uhd" || token.startsWith("2160")) return "2160p";
  if (token.startsWith("1080")) return "1080p";
  if (token.startsWith("720")) return "720p";
  if (token.startsWith("576")) return "576p";
  if (token.startsWith("480")) return "480p";
  return "360p";
}

/** Quality tag only: the hot path for index search does not need the full release parse. */
export function quickQuality(value: string): string | undefined {
  return qualityFromMatch(QUALITY_QUICK.exec(value.replace(/[._]+/g, " ")));
}

/** `quickQuality` for text that is already `normalizeText`-normalised (no separators to replace). */
export function quickQualityNormalized(normalized: string): string | undefined {
  return qualityFromMatch(QUALITY_QUICK.exec(normalized));
}

/** Season/episode/pack marker only (no full release parse). */
export function hasEpisodeMarker(text: string): boolean {
  return /\bs\d{1,2}[ ._-]?e\d{1,3}\b|\b\d{1,2}x\d{1,3}\b|\bseason[ ._-]?\d{1,2}\b|\bs\d{1,2}\b(?!e)|\bep[ ._-]?\d{1,3}\b/i.test(
    text,
  );
}

/**
 * How much of the query (0..1) appears as whole words in the given fields. Prefix/plural matches
 * count slightly less. Used to keep actor/actress and scene searches from returning unrelated
 * content that only shares a word.
 */
function coverageForTokens(tokens: readonly string[], fields: ReadonlyArray<string | undefined | null>): number {
  const hay = significantTokens(fields.filter((value): value is string => Boolean(value)).join(" "));
  const haySet = new Set(hay);
  let hits = 0;
  for (const token of tokens) {
    if (haySet.has(token)) {
      hits += 1;
      continue;
    }
    if (token.length >= 4 && hay.some((word) => word.startsWith(token) && word.length - token.length <= 2)) {
      hits += 0.9;
      continue;
    }
    if (token.length >= 4 && haySet.has(`${token}s`)) hits += 0.9;
  }
  return hits / tokens.length;
}

export function queryCoverage(query: string, fields: ReadonlyArray<string | undefined | null>): number {
  const bases = variants(query);
  if (!bases.length) return 1;
  let best = 0;
  for (const base of bases) {
    const tokens = significantTokens(base);
    if (!tokens.length) return 1;
    best = Math.max(best, coverageForTokens(tokens, fields));
  }
  return best;
}

/**
 * True when the fields name the query's words: every word for one- and two-word queries, two of
 * three for three-word queries, and at least 75% for longer queries.
 */
export function queryMatches(query: string, fields: ReadonlyArray<string | undefined | null>): boolean {
  const bases = variants(query);
  if (!bases.length) return true;
  for (const base of bases) {
    const tokens = significantTokens(base);
    if (!tokens.length) return true;
    const required = tokens.length <= 2 ? 1 : tokens.length === 3 ? 2 / 3 : 0.75;
    if (coverageForTokens(tokens, fields) >= required - 1e-6) return true;
  }
  return false;
}

function stripKnownTags(input: string): string {
  let text = input;
  for (const [re] of QUALITY_PATTERNS) text = text.replace(re, " ");
  for (const [re] of SOURCE_PATTERNS) text = text.replace(re, " ");
  for (const [re] of CODEC_PATTERNS) text = text.replace(re, " ");
  for (const [re] of AUDIO_PATTERNS) text = text.replace(re, " ");
  for (const [re] of PLATFORM_PATTERNS) {
    text = text.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`), " ");
  }
  text = text
    .replace(
      /\b(?:10bit|8bit|hdr10\+?|hdr|sdr|dovi|dv|dolby[ .]?vision|proper|repack|extended|uncut|unrated|remastered|imax|multi|dual|subs?|dubbed|dub)\b/gi,
      " ",
    )
    .replace(/\b(?:x|h)\.?26[45]\b/gi, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ");
  return text;
}

function findYear(input: string): number | undefined {
  const matches = [...input.matchAll(/\b(19\d{2}|20[0-2]\d)\b/g)];
  if (!matches.length) return undefined;
  const value = Number(matches[matches.length - 1]?.[1]);
  if (value < 1900 || value > 2099) return undefined;
  return value;
}

function findSeasonEpisode(input: string): {
  season?: number;
  episode?: number;
  episodeEnd?: number;
  pack?: boolean;
} {
  const sxe = input.match(/\bS(\d{1,2})[ ._-]?E(\d{1,3})(?:[ ._-]?E?(\d{1,3}))?\b/i);
  if (sxe) {
    return {
      season: Number(sxe[1]),
      episode: Number(sxe[2]),
      ...(sxe[3] ? { episodeEnd: Number(sxe[3]) } : {}),
    };
  }
  const x = input.match(/\b(\d{1,2})x(\d{1,3})\b/i);
  if (x) return { season: Number(x[1]), episode: Number(x[2]) };
  const seasonPack = input.match(/\bS(\d{1,2})\b(?!E)/i);
  if (seasonPack) return { season: Number(seasonPack[1]), pack: true };
  const seasonWord = input.match(/\bseason[ ._-]?(\d{1,2})\b/i);
  if (seasonWord) return { season: Number(seasonWord[1]), pack: true };
  const complete = /\b(?:complete|full)[ ._-]+(?:series|season)\b/i.test(input);
  if (complete) return { pack: true };
  return {};
}

function findGroup(input: string): string | undefined {
  const bracket = [...input.matchAll(/[\[(]([a-z0-9@._-]{2,24})[\])]\s*$/gi)].pop();
  if (bracket?.[1] && !/^\d{3,4}p?$/i.test(bracket[1])) return bracket[1];
  const trailing = input.match(/-([a-z0-9@._]{2,20})$/i);
  if (trailing?.[1] && !/^(?:mkv|mp4|avi)$/i.test(trailing[1])) return trailing[1];
  return undefined;
}

function stripTrailingGroup(text: string): string {
  // Scene groups are virtually always uppercase/digits (RARBG, YIFY, KOGi).
  // Avoid eating the "Man" in Spider-Man.
  const match = text.match(/-([A-Za-z0-9@._]{2,20})$/);
  if (match?.[1] && /^[A-Z0-9@._]+$/.test(match[1])) {
    return text.slice(0, match.index);
  }
  return text;
}

function cleanTitle(input: string, year?: number): string {
  let text = stripKnownTags(input);
  if (year) text = text.replace(new RegExp(`\\b${year}\\b`, "g"), " ");
  text = text
    .replace(/\bS\d{1,2}(?:[ ._-]?E\d{1,3})?(?:[ ._-]?E?\d{1,3})?\b/gi, " ")
    .replace(/\b\d{1,2}x\d{1,3}\b/gi, " ")
    .replace(/\bseason[ ._-]?\d{1,2}\b/gi, " ")
    .replace(/\b(?:complete|full)[ ._-]+(?:series|season)\b/gi, " ")
    .replace(/\bxxx\b/gi, " ")
    .replace(/\b(?:1080|720|480|2160)[pi]\b/gi, " ")
    .replace(/[._]+/g, " ");
  text = stripTrailingGroup(text.trim());
  text = text
    .replace(/[-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, "")
    .trim();
  text = stripTrailingGroup(text);
  return text || input.trim();
}

export function parseReleaseName(rawTitle: string): ParsedRelease {
  const raw = rawTitle.replace(/\.[a-z0-9]{2,5}$/i, "");
  const spaced = raw.replace(/[._]+/g, " ");
  const year = findYear(spaced);
  const episodeInfo = findSeasonEpisode(spaced);
  let quality: string | undefined;
  for (const [re, value] of QUALITY_PATTERNS) {
    if (re.test(spaced)) {
      quality = value;
      break;
    }
  }
  let source: string | undefined;
  for (const [re, value] of SOURCE_PATTERNS) {
    if (re.test(spaced)) {
      source = value;
      break;
    }
  }
  let codec: string | undefined;
  for (const [re, value] of CODEC_PATTERNS) {
    if (re.test(spaced)) {
      codec = value;
      break;
    }
  }
  let audio: string | undefined;
  for (const [re, value] of AUDIO_PATTERNS) {
    if (re.test(spaced)) {
      audio = value;
      break;
    }
  }
  const hdr = /dolby[ .]?vision|\bdovi\b|\bdv\b/i.test(spaced)
    ? "DV"
    : /\bhdr10\s?\+/i.test(spaced)
      ? "HDR10+"
      : /\bhdr10\b/i.test(spaced)
        ? "HDR10"
        : /\bhdr\b/i.test(spaced)
          ? "HDR"
          : undefined;
  const platform = detectPlatform(spaced);
  const clean = cleanTitle(spaced, year);
  const { languages, multi } = detectLanguages(spaced);
  return {
    title: rawTitle,
    cleanTitle: clean,
    ...(year ? { year } : {}),
    ...(episodeInfo.season !== undefined ? { season: episodeInfo.season } : {}),
    ...(episodeInfo.episode !== undefined ? { episode: episodeInfo.episode } : {}),
    ...(episodeInfo.episodeEnd !== undefined ? { episodeEnd: episodeInfo.episodeEnd } : {}),
    ...(episodeInfo.pack ? { isPack: true } : {}),
    ...(quality ? { quality } : {}),
    ...(source ? { source } : {}),
    ...(codec ? { codec } : {}),
    ...(audio ? { audio } : {}),
    ...(hdr ? { hdr } : {}),
    group: findGroup(raw),
    ...(languages.length ? { languages } : {}),
    ...(multi ? { multi: true } : {}),
    ...(platform ? { platform } : {}),
    ...(looksAdult(spaced) ? { adult: true } : {}),
    ...(/\b(?:cam|hdcam|ts|tc|pdvd|telecine)\b/i.test(spaced) ? { cam: true } : {}),
    ...(/\b(?:3d|half[- .]?sbs|hsbs)\b/i.test(spaced) ? { threeD: true } : {}),
  };
}

export function looksAdult(text: string): boolean {
  if (ADULT_STRONG_WORDS.test(text)) return true;
  const ambiguous = new Set((text.toLowerCase().match(ADULT_CONTEXT_WORDS) ?? []).map((word) => word));
  if (!ambiguous.size) return false;
  return ambiguous.size >= 2 || ADULT_SCENE_DATE.test(text);
}

export function seasonEpisodeLabel(season?: number, episode?: number): string {
  if (season === undefined) return "";
  if (episode === undefined) return `S${String(season).padStart(2, "0")}`;
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}
