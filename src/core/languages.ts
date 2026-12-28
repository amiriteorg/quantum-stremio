/**
 * Language tags in release names.
 *
 * Scene and P2P releases mark non-English audio or subtitles with words such as FRENCH, GERMAN,
 * iTA, MULTi or NORDiC. Untagged releases are almost always English. Only the part of the name
 * after the title is scanned (from the year, episode or first quality tag on), so a film called
 * "The French Dispatch" is not mistaken for a French release.
 */

export interface Language {
  code: string;
  name: string;
  /** ISO 3166 region used for the flag. */
  region: string;
  pattern: RegExp;
}

export const LANGUAGES: readonly Language[] = [
  { code: "en", name: "English", region: "GB", pattern: /\b(?:english|eng)\b/i },
  { code: "fr", name: "French", region: "FR", pattern: /\b(?:french|truefrench|vff|vfq|vfi|vf2|vf|vostfr)\b/i },
  { code: "de", name: "German", region: "DE", pattern: /\b(?:german|deutsch|ger)\b/i },
  { code: "es", name: "Spanish", region: "ES", pattern: /\b(?:spanish|espanol|castellano|latino|esp|spa)\b/i },
  { code: "it", name: "Italian", region: "IT", pattern: /\b(?:italian|ita)\b/i },
  { code: "pt", name: "Portuguese", region: "PT", pattern: /\b(?:portuguese|dublado|pt[ -]?br)\b/i },
  { code: "nl", name: "Dutch", region: "NL", pattern: /\b(?:dutch|flemish)\b/i },
  { code: "sv", name: "Swedish", region: "SE", pattern: /\b(?:swedish|swe)\b/i },
  { code: "da", name: "Danish", region: "DK", pattern: /\bdanish\b/i },
  { code: "no", name: "Norwegian", region: "NO", pattern: /\bnorwegian\b/i },
  { code: "fi", name: "Finnish", region: "FI", pattern: /\bfinnish\b/i },
  { code: "pl", name: "Polish", region: "PL", pattern: /\b(?:polish|pldub|lektor|pol)\b/i },
  { code: "cs", name: "Czech", region: "CZ", pattern: /\b(?:czech|cze)\b/i },
  { code: "hu", name: "Hungarian", region: "HU", pattern: /\b(?:hungarian|hun)\b/i },
  { code: "ro", name: "Romanian", region: "RO", pattern: /\bromanian\b/i },
  { code: "el", name: "Greek", region: "GR", pattern: /\bgreek\b/i },
  { code: "tr", name: "Turkish", region: "TR", pattern: /\b(?:turkish|tur)\b/i },
  { code: "ru", name: "Russian", region: "RU", pattern: /\b(?:russian|rus)\b/i },
  { code: "uk", name: "Ukrainian", region: "UA", pattern: /\b(?:ukrainian|ukr)\b/i },
  {
    code: "ar",
    name: "Arabic",
    region: "SA",
    pattern: /\barabic\b|\b(?:ara|ar)\b|عربي|عربى|عربية|بالعربية|مدبلج|مدبلجة|دبلجة/iu,
  },
  { code: "he", name: "Hebrew", region: "IL", pattern: /\bhebrew\b/i },
  { code: "hi", name: "Hindi", region: "IN", pattern: /\bhindi\b/i },
  { code: "ta", name: "Tamil", region: "IN", pattern: /\btamil\b/i },
  { code: "te", name: "Telugu", region: "IN", pattern: /\btelugu\b/i },
  { code: "ja", name: "Japanese", region: "JP", pattern: /\b(?:japanese|jpn)\b/i },
  { code: "ko", name: "Korean", region: "KR", pattern: /\b(?:korean|kor)\b/i },
  { code: "zh", name: "Chinese", region: "CN", pattern: /\b(?:chinese|mandarin|cantonese|chs|cht)\b/i },
  { code: "th", name: "Thai", region: "TH", pattern: /\bthai\b/i },
  { code: "vi", name: "Vietnamese", region: "VN", pattern: /\bvietnamese\b/i },
];

const BY_CODE = new Map(LANGUAGES.map((language) => [language.code, language]));
const NORDIC = /\bnordic\b/i;
const MULTI = /\b(?:multi(?:[ -]?(?:audio|lang|subs?))?|dual[ -]?audio|dual)\b/i;
/** Arabic subtitle-only releases do not count as Arabic audio. */
const ARABIC_SUBTITLES_ONLY =
  /\barabic\b[\s._-]*(?:subs?|subbed|subtitles?|subtitle)\b|(?:^|[^\p{L}])(?:مترجم|مترجمة|ترجمة)(?=$|[^\p{L}])/iu;
const ARABIC_AUDIO_TAG =
  /\barabic\b[\s._-]*(?:dub|dubbed|audio)\b|(?:^|[^\p{L}])(?:مدبلج|مدبلجة|دبلجة)(?=$|[^\p{L}])/iu;

export function isArabicSubtitlesOnly(text: string): boolean {
  const spaced = text.replace(/[._]+/g, " ");
  return ARABIC_SUBTITLES_ONLY.test(spaced) && !ARABIC_AUDIO_TAG.test(spaced);
}
/** Where the title ends: year, episode marker, resolution or source tag. */
const TAGS_START =
  /\b(?:(?:19|20)\d{2}|S\d{1,2}(?:E\d{1,3})?|\d{1,2}x\d{2,3}|\d{3,4}p|4k|uhd|web(?:-?dl|rip)?|blu-?ray|bdrip|brrip|hdtv|dvdrip|hdrip|remux)\b/i;

const ANY_LANGUAGE_TAG = new RegExp(
  `(?:${[...LANGUAGES.map((language) => language.pattern.source), NORDIC.source, MULTI.source].join("|")})`,
  "iu",
);

function isLanguageWord(word: string): boolean {
  return ANY_LANGUAGE_TAG.test(word);
}

/** Quality and source tags: where the technical part of a release name reliably starts. */
const QUALITY_START = /\b(?:\d{3,4}p|4k|uhd|web(?:-?dl|rip)?|blu-?ray|bdrip|brrip|hdtv|dvdrip|hdrip|remux)\b/i;
/** Year, episode and dual/sub markers: skipped (not counted) while walking back over language words. */
const MARKER = /^(?:(?:19|20)\d{2}|S\d{1,2}(?:E\d{1,3})?|\d{1,2}x\d{2,3}|DL|DUAL|DUBBED|SUBBED|SUBS?|AUDIO)$/i;

/**
 * The tag part of a release name, where language tags live: from the first quality/source tag,
 * plus language words right before it (years and episode numbers in between are skipped). Episode
 * titles ("…S22E05.The.Italian.Job.1080p…") and the trailing release group ("-KOR") are left out,
 * so they can't pass for language tags. Names without a quality tag fall back to the first year
 * or episode marker.
 */
function tagTail(spacedName: string): string {
  const name = spacedName.replace(/-[A-Za-z0-9]{2,12}$/, "");
  let start = name.search(QUALITY_START);
  if (start < 0) start = name.search(TAGS_START);
  if (start <= 0) return name;
  const words = name.slice(0, start).trim().split(/\s+/);
  const kept: string[] = [];
  for (let i = words.length - 1; i > 0; i--) {
    const word = words[i] ?? "";
    if (MARKER.test(word)) continue;
    if (!isLanguageWord(word)) break;
    kept.unshift(word);
  }
  return [...kept, name.slice(start)].join(" ");
}

export function isLanguageCode(value: string): boolean {
  return BY_CODE.has(value);
}

export function languageName(code: string): string {
  return BY_CODE.get(code)?.name ?? code;
}

export function languageFlag(code: string): string {
  const region = BY_CODE.get(code)?.region;
  if (!region) return code.toUpperCase();
  return String.fromCodePoint(...[...region].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/** Language codes and the multi-language marker found after the title. */
export function detectLanguages(spacedName: string): { languages: string[]; multi: boolean } {
  const tail = tagTail(spacedName);
  // Untagged releases are the common case; one combined scan beats 30 pattern tests.
  if (!ANY_LANGUAGE_TAG.test(tail)) return { languages: [], multi: false };
  const subtitlesOnly = ARABIC_SUBTITLES_ONLY.test(spacedName) && !ARABIC_AUDIO_TAG.test(spacedName);
  const languages: string[] = [];
  for (const language of LANGUAGES) {
    if (language.code === "ar" && subtitlesOnly) continue;
    if (language.pattern.test(tail)) languages.push(language.code);
  }
  if (NORDIC.test(tail))
    for (const code of ["sv", "da", "no", "fi"]) if (!languages.includes(code)) languages.push(code);
  return { languages, multi: MULTI.test(tail) };
}

/**
 * How well a release matches the preferred languages, best first: 1 for the first choice,
 * less for later choices, 0.8 for a multi-language release that might contain it, 0 for none.
 * Untagged releases count as English.
 */
export function languageMatch(
  release: { languages?: string[]; multi?: boolean },
  preferred: readonly string[],
): number {
  const tagged = release.languages ?? [];
  let best = 0;
  preferred.forEach((code, index) => {
    const weight = Math.max(0.4, 1 - index * 0.25);
    let score = 0;
    if (tagged.includes(code)) score = weight;
    else if (code === "en" && (tagged.length === 0 || release.multi)) score = weight;
    else if (release.multi) score = weight * 0.8;
    best = Math.max(best, score);
  });
  return best;
}

/** Flags for a stream title: "🇫🇷 🇬🇧", "🌐 Multi", or nothing for untagged English. */
export function languageBadge(release: { languages?: string[]; multi?: boolean }): string {
  const flags = (release.languages ?? []).slice(0, 4).map(languageFlag);
  if (release.multi) flags.push(flags.length ? "🌐" : "🌐 Multi");
  return flags.join(" ");
}
