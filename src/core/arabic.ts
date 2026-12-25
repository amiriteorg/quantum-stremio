/**
 * Arabic, Franco (Arabizi) and Latin-diacritic title handling, ported from the Nuvio
 * implementation (`crates/nuvio-app/src/services/title_names.rs`).
 *
 * Every helper here is pure and synchronous; the elCinema HTTP bridge lives in
 * `src/meta/elcinema.ts`. Variants are only used as search queries, never shown as titles.
 */

const MAX_VARIANTS = 8;

const ARAB_COUNTRY =
  /\b(?:egypt|syria|lebanon|saudi arabia|kuwait|bahrain|qatar|united arab emirates|uae|jordan|iraq|morocco|algeria|tunisia|libya|sudan|yemen|oman|palestine|state of palestine|mauritania|somalia|djibouti|comoros)\b|مصر|سوريا|لبنان|السعودية|الكويت|البحرين|قطر|الامارات|الإمارات|الأردن|العراق|المغرب|الجزائر|تونس|ليبيا|السودان|اليمن|عمان|فلسطين|موريتانيا|الصومال|جيبوتي|جزر القمر/iu;

/** Whether metadata country names an Arabic-speaking country. */
export function isArabicCountry(value: string | undefined): boolean {
  return Boolean(value && ARAB_COUNTRY.test(value));
}

/** Whether metadata language names Arabic. */
export function isArabicLanguage(value: string | undefined): boolean {
  return Boolean(value && /\barabic\b|عربي|عربى|عربية/iu.test(value));
}

/** True when the title contains Arabic-script letters. */
export function containsArabic(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x0600 && code <= 0x06ff) return true;
  }
  return false;
}

/** Removes Arabic diacritics, Qur'anic marks and tatweel without changing letters. */
function stripArabicMarks(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code === 0x0640 ||
      (code >= 0x064b && code <= 0x065f) ||
      code === 0x0670 ||
      (code >= 0x06d6 && code <= 0x06ed)
    ) {
      continue;
    }
    out += char;
  }
  return out;
}

/**
 * Arabic normalization: no diacritics/tatweel, all hamza forms folded (`أ إ آ ٱ→ا`, `ؤ→و`,
 * `ئ→ي`, standalone `ء` dropped), `ى→ي`, `ة→ه`, spaces collapsed.
 */
export function arabicNormalized(value: string): string {
  let out = "";
  for (const char of stripArabicMarks(value)) {
    if (char === "أ" || char === "إ" || char === "آ" || char === "ٱ") out += "ا";
    else if (char === "ؤ") out += "و";
    else if (char === "ئ") out += "ي";
    else if (char === "ء") continue;
    else if (char === "ى") out += "ي";
    else if (char === "ة") out += "ه";
    else out += char;
  }
  return out.split(/\s+/).filter(Boolean).join(" ");
}

/** Arabic-Indic digits to ASCII digits (`٠١٢…` / `۰۱۲…`). */
export function normalizeDigits(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x0660 && code <= 0x0669) out += String.fromCharCode(0x30 + code - 0x0660);
    else if (code >= 0x06f0 && code <= 0x06f9) out += String.fromCharCode(0x30 + code - 0x06f0);
    else out += char;
  }
  return out;
}

function francoChar(char: string): string | undefined {
  switch (char) {
    case "ا":
    case "أ":
    case "ع":
      return "a";
    case "إ":
      return "i";
    case "آ":
      return "aa";
    case "ب":
      return "b";
    case "ت":
    case "ط":
      return "t";
    case "ث":
      return "th";
    case "ج":
      return "j";
    case "ح":
      return "h";
    case "خ":
      return "kh";
    case "د":
      return "d";
    case "ذ":
      return "dh";
    case "ر":
      return "r";
    case "ز":
      return "z";
    case "س":
    case "ص":
      return "s";
    case "ش":
      return "sh";
    case "ض":
      return "d";
    case "ظ":
      return "z";
    case "غ":
      return "gh";
    case "ف":
      return "f";
    case "ق":
      return "q";
    case "ك":
      return "k";
    case "ل":
      return "l";
    case "م":
      return "m";
    case "ن":
      return "n";
    case "ه":
      return "h";
    case "و":
      return "w";
    case "ي":
      return "ee";
    case "ة":
    case "ى":
      return "a";
    case "ء":
      return "";
    case "ئ":
      return "i";
    case "ؤ":
      return "u";
    default:
      return undefined;
  }
}

/**
 * Arabizi (Franco) spellings of an Arabic title: base form, joined, hyphenated, `Al↔El` and the
 * common letter swaps (`ee→i`, `j→g`, `q→k`, `kh→k`, `gh→g`, `w→wa`). Empty when there is no
 * Arabic script.
 */
export function francoVariants(value: string): string[] {
  if (!containsArabic(value)) return [];
  // Keep the original hamza carriers (ؤ→u, ئ→i, أ/إ/آ and ة/ى) for transliteration; the
  // search normalization folds them, but Franco spelling needs the letter they stand for.
  const cleaned = stripArabicMarks(value).replace(/ٱ/g, "ا");
  let hadArticle = false;
  let body = cleaned;
  if (cleaned.startsWith("ال")) {
    const rest = cleaned.slice(2).trimStart();
    if (rest.trim()) {
      hadArticle = true;
      body = rest;
    }
  }
  let transliterated = "";
  for (const char of body) {
    const latin = francoChar(char);
    if (latin !== undefined) transliterated += latin;
    else if (/[\p{L}\p{N}]/u.test(char)) transliterated += char;
    else if (/\s/.test(char) || char === "-" || char === "." || char === "_") transliterated += " ";
  }
  let words = transliterated.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  if (hadArticle) {
    const first = words[0] ?? "";
    if (first) words[0] = first.charAt(0).toUpperCase() + first.slice(1);
    words = ["Al", ...words];
  }
  const base = words.join(" ");
  const out: string[] = [];
  const push = (candidate: string) => {
    const trimmed = candidate.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  push(base);
  push(base.replace(/ /g, ""));
  push(base.replace(/ /g, "-"));
  if (base.startsWith("Al ")) push(`El ${base.slice(3)}`);
  else if (base.startsWith("El ")) push(`Al ${base.slice(3)}`);
  push(base.replace(/ee/g, "i"));
  push(base.replace(/j/g, "g"));
  push(base.replace(/q/g, "k"));
  push(base.replace(/kh/g, "k").replace(/gh/g, "g"));
  push(base.replace(/w/g, "wa"));
  return out.slice(0, MAX_VARIANTS);
}

function foldChar(char: string): string | undefined {
  const lower = char.toLowerCase().charAt(0);
  const code = lower.codePointAt(0) ?? 0;
  if (code >= 0x00e0 && code <= 0x00e5) return "a";
  if (lower === "ā" || lower === "ă" || lower === "ą" || lower === "ǎ") return "a";
  if (lower === "æ") return "ae";
  if (lower === "ç" || lower === "ć" || lower === "ĉ" || lower === "ċ" || lower === "č") return "c";
  if (lower === "ď" || lower === "đ" || lower === "ð") return "d";
  if (
    (code >= 0x00e8 && code <= 0x00eb) ||
    lower === "ē" ||
    lower === "ĕ" ||
    lower === "ė" ||
    lower === "ę" ||
    lower === "ě"
  ) {
    return "e";
  }
  if (lower === "ĝ" || lower === "ğ" || lower === "ġ" || lower === "ģ") return "g";
  if (lower === "ĥ" || lower === "ħ") return "h";
  if (
    (code >= 0x00ec && code <= 0x00ef) ||
    lower === "ĩ" ||
    lower === "ī" ||
    lower === "ĭ" ||
    lower === "į" ||
    lower === "ı"
  ) {
    return "i";
  }
  if (lower === "ĵ") return "j";
  if (lower === "ķ") return "k";
  if (lower === "ĺ" || lower === "ļ" || lower === "ľ" || lower === "ŀ" || lower === "ł") return "l";
  if (lower === "ñ" || lower === "ń" || lower === "ņ" || lower === "ň" || lower === "ŋ") return "n";
  if (
    (code >= 0x00f2 && code <= 0x00f6) ||
    lower === "ø" ||
    lower === "ō" ||
    lower === "ŏ" ||
    lower === "ő" ||
    lower === "ơ"
  ) {
    return "o";
  }
  if (lower === "œ") return "oe";
  if (lower === "ŕ" || lower === "ř") return "r";
  if (lower === "ś" || lower === "ŝ" || lower === "ş" || lower === "š") return "s";
  if (lower === "ß") return "ss";
  if (lower === "ť" || lower === "ț") return "t";
  if (lower === "þ") return "th";
  if (
    (code >= 0x00f9 && code <= 0x00fc) ||
    lower === "ũ" ||
    lower === "ū" ||
    lower === "ŭ" ||
    lower === "ů" ||
    lower === "ű" ||
    lower === "ų"
  ) {
    return "u";
  }
  if (lower === "ý" || lower === "ÿ" || lower === "ŷ") return "y";
  if (lower === "ź" || lower === "ż" || lower === "ž") return "z";
  return undefined;
}

/** Lowercase Latin folding without diacritics (`Amélie` → `amelie`, `Kış` → `kis`). */
export function latinFolded(value: string): string {
  let out = "";
  for (const char of value) {
    const folded = foldChar(char);
    out += folded ?? char.toLowerCase();
  }
  return out.split(/\s+/).filter(Boolean).join(" ");
}

/** Every spelling worth asking an indexer for, the title itself first, deduplicated. */
export function variants(title: string): string[] {
  const trimmed = title.trim();
  if (!trimmed) return [];
  const out: string[] = [trimmed];
  const push = (candidate: string) => {
    const value = candidate.trim();
    if (value && !out.includes(value)) out.push(value);
  };
  if (containsArabic(trimmed)) {
    push(arabicNormalized(trimmed));
    for (const franco of francoVariants(trimmed)) push(franco);
  }
  const folded = latinFolded(trimmed);
  if (!containsArabic(trimmed) && folded !== trimmed.toLowerCase()) push(folded);
  return out.slice(0, MAX_VARIANTS);
}

/**
 * Extra search spellings of an original-language title with an appended translated subtitle
 * (`Kuma - The Other Wife` → also `Kuma`, `Leyla: Hayat...` → also `Leyla`).
 */
export function originalTitleForms(original: string): string[] {
  const trimmed = original.trim();
  if (!trimmed) return [];
  const out = [trimmed];
  for (const separator of [" - ", " – ", ": ", ":"]) {
    const index = trimmed.indexOf(separator);
    if (index <= 0) continue;
    const head = trimmed.slice(0, index).trim();
    if (head && !out.includes(head)) out.push(head);
  }
  return out;
}

/** Letters-and-digits-only lowercase form of a title, for exact comparisons. */
export function plainTitle(value: string): string {
  let out = "";
  for (const char of value) {
    if (/[a-z0-9]/i.test(char)) out += char.toLowerCase();
  }
  return out;
}

/** Consonant skeleton tokens: articles/stopwords dropped, phonetic folds applied, vowels removed. */
export function skeletonTokens(value: string): string[] {
  const STOP = new Set(["the", "a", "an", "of", "and", "les", "de", "la", "al", "el"]);
  const replacements: Array<[RegExp, string]> = [
    [/ph/g, "f"],
    [/kh/g, "k"],
    [/gh/g, "g"],
    [/sh/g, "s"],
    [/ch/g, "s"],
    [/th/g, "t"],
    [/dh/g, "d"],
    [/ou/g, "o"],
    [/oo/g, "o"],
    [/ow/g, "o"],
    [/ee/g, "i"],
    [/ei/g, "i"],
    [/ie/g, "i"],
    [/ey/g, "i"],
    [/ah/g, "a"],
    [/aa/g, "a"],
  ];
  const tokens: string[] = [];
  for (const raw of arabicNormalized(value).split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    let token = latinFolded(raw);
    for (const [pattern, replacement] of replacements) token = token.replace(pattern, replacement);
    token = token.replace(/[qcjuy]/g, (char) => {
      if (char === "q" || char === "c") return "k";
      if (char === "j") return "g";
      if (char === "u") return "o";
      return "i";
    });
    if (token.length > 4) {
      if (token.startsWith("al")) token = token.slice(2);
      else if (token.startsWith("el")) token = token.slice(2);
    }
    if (STOP.has(token)) continue;
    let skeleton = "";
    let previous: string | undefined;
    for (const char of token) {
      if ("aeiou".includes(char)) continue;
      if (char !== previous) skeleton += char;
      previous = char;
    }
    if (skeleton) tokens.push(skeleton);
  }
  return tokens;
}

function editDistance(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 0; i < left.length; i++) {
    const current = [i + 1];
    for (let j = 0; j < right.length; j++) {
      const insertion = (previous[j + 1] ?? 0) + 1;
      const deletion = (current[j] ?? 0) + 1;
      const substitution = (previous[j] ?? 0) + (left[i] === right[j] ? 0 : 1);
      current.push(Math.min(insertion, deletion, substitution));
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

function fuzzyToken(a: string, b: string): boolean {
  if (a === b) return true;
  const longest = Math.max([...a].length, [...b].length);
  const allowed = longest >= 6 ? 2 : longest >= 4 ? 1 : 0;
  return allowed > 0 && editDistance(a, b) <= allowed;
}

function orderedPrefix(short: string[], long: string[]): boolean {
  return (
    short.length > 0 &&
    short.length <= long.length &&
    short.every((token, index) => fuzzyToken(token, long[index] ?? ""))
  );
}

/** Whether wanted and release skeleton tokens cover each other from the start. */
export function skeletonCovers(wanted: string[], release: string[]): boolean {
  if (!wanted.length || !release.length) return false;
  return orderedPrefix(wanted, release) || orderedPrefix(release, wanted);
}

const TECHNICAL_TOKENS = new Set([
  "web",
  "webdl",
  "webrip",
  "web-dl",
  "bluray",
  "blu",
  "ray",
  "brrip",
  "hdtv",
  "hdrip",
  "dvdrip",
  "hevc",
  "avc",
  "xvid",
  "aac",
  "ddp",
  "dd",
  "complete",
  "season",
  "episode",
  "series",
  "mkv",
  "mp4",
]);

function isTechnicalToken(token: string): boolean {
  return /[0-9]/.test(token) || TECHNICAL_TOKENS.has(token);
}

function titleWordTokens(value: string): string[] {
  return value
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
}

const AUDIO_QUALIFIERS = new Set([
  "arabic",
  "turkish",
  "english",
  "french",
  "spanish",
  "german",
  "italian",
  "hindi",
  "urdu",
  "persian",
  "farsi",
  "korean",
  "japanese",
  "chinese",
  "russian",
  "portuguese",
  "latin",
  "dual",
  "multi",
  "dub",
  "dubbed",
  "sub",
  "subs",
  "subbed",
  "subtitle",
  "subtitles",
  "audio",
  // Arabic language/dub/subtitle qualifiers (stored normalised: ة→ه، ى→ي، أ→ا).
  "عربي",
  "عربيه",
  "بالعربيه",
  "مدبلج",
  "مدبلجه",
  "دبلجه",
  "مترجم",
  "مترجمه",
  "ترجمه",
  "كامل",
  "كامله",
  "اونلاين",
]);

const RELEASE_PREFIX_WORDS = new Set(["فيلم", "افلام", "مسلسل", "مسلسلات", "مسرحيه", "برنامج", "وثائقي"]);
const RELEASE_EPISODE_WORDS = new Set(["الحلقه", "حلقه", "الموسم", "موسم"]);

const UNBRACKETED_PREFIX_RE =
  /^\s*(?:arabp2p|cimaclub|egybest|mycima|wecima|shahid|watchit|akwam|faselhd|cimanow|laroza)[\s._-]+/iu;

function releaseTitleTokens(value: string): string[] {
  const out: string[] = [];
  // Tracker/addon tags at the front (`[ArabP2P].Tale.Nazel...`, `[SubsPlease] Show...`,
  // `ArabP2P.Tale.Nazel...`) are not part of the work's title.
  const withoutTag = arabicNormalized(value)
    .replace(/^\s*(?:\[[^\]]*\]|\([^)]*\))[\s._-]*/u, "")
    .replace(UNBRACKETED_PREFIX_RE, "");
  for (const token of titleWordTokens(withoutTag)) {
    // Arabic episode/season markers follow the title (`طالع نازل الحلقة 1`) and must not become
    // part of the title tokens, or short titles would fail to align with their episode releases.
    // `AKA` introduces an alternate release title (`Show.AKA.Other.Name.S01E01`); stop there.
    if (isTechnicalToken(token) || RELEASE_EPISODE_WORDS.has(token) || token === "aka") break;
    if (!out.length && RELEASE_PREFIX_WORDS.has(token)) continue;
    out.push(token);
  }
  while (out.length && AUDIO_QUALIFIERS.has(out[out.length - 1] ?? "")) out.pop();
  return out;
}

/** Drops the Arabic definite article (`ال`) when at least two letters remain. */
function stripArabicArticle(token: string): string {
  return /^ال(?=.{2,})/u.test(token) ? token.slice(2) : token;
}

function arabicContentTokens(value: string): string[] {
  const tokens = titleWordTokens(arabicNormalized(value)).map(stripArabicArticle).filter(Boolean);
  if (tokens.length && RELEASE_PREFIX_WORDS.has(tokens[0]!)) tokens.shift();
  return tokens;
}

/** Every token in `needed` has a distinct match in `pool` (order does not matter). */
function arabicTokenCovers(needed: readonly string[], pool: readonly string[]): boolean {
  if (!needed.length || pool.length < needed.length) return false;
  const remaining = [...pool];
  for (const token of needed) {
    const index = remaining.findIndex((candidate) => fuzzyToken(token, candidate));
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return true;
}

/**
 * Fallback for Arabic-script release names: all title words present in any order, ignoring the
 * definite article. A shorter release title (main title without the tail) still matches when it
 * has at least two words; a one-word title must be the whole release title to avoid short-title
 * false positives.
 */
function arabicWordCovers(base: string, releaseTitle: string): boolean {
  if (!containsArabic(base)) return false;
  const wanted = arabicContentTokens(base);
  if (!wanted.length) return false;
  const releaseTokens = releaseTitleTokens(releaseTitle);
  if (!containsArabic(releaseTokens.join(" "))) return false;
  const release = releaseTokens.map(stripArabicArticle).filter(Boolean);
  if (!release.length) return false;
  if (wanted.length === 1) return release.length === 1 && wanted[0] === release[0];
  if (arabicTokenCovers(wanted, release)) return true;
  return release.length >= 2 && release.length < wanted.length && arabicTokenCovers(release, wanted);
}

/**
 * Whether a release name can be the searched title: exact plain match with any spelling, a
 * consonant-skeleton match aligned from the start (Franco vs voweled names, packs without the
 * title's tail), or — for Arabic script — all title words in any order.
 */
export function titleMatches(bases: readonly string[], releaseTitle: string): boolean {
  const expanded: string[] = [];
  for (const base of bases) {
    for (const variant of variants(base)) {
      if (!expanded.includes(variant)) expanded.push(variant);
    }
  }
  const plainRelease = plainTitle(releaseTitle);
  if (
    expanded.some((base) => {
      const plain = plainTitle(base);
      return Boolean(plain) && plain === plainRelease;
    })
  ) {
    return true;
  }
  const leadingTokens = releaseTitleTokens(releaseTitle);
  const leading = skeletonTokens(leadingTokens.join(" "));
  if (!leading.length) return false;
  const skeletonMatched = expanded.some((base) => {
    const wanted = skeletonTokens(base);
    const rawWanted = titleWordTokens(base);
    if (!wanted.length || !rawWanted.length) return false;
    if (wanted.length === 1) {
      if (leading[0] !== wanted[0]) return false;
      if (rawWanted.length > 1) {
        if (leading.length !== 1) return false;
        // Two-letter consonant skeletons are too common ("The Game" -> gm collides with "Gummo");
        // require the actual leading words to align when the skeleton has no spare letters.
        if ([...wanted[0]!].length < 3 && !orderedPrefix(rawWanted, leadingTokens)) return false;
      } else if (leadingTokens.length !== 1) {
        // A one-word title ("Up", "Cairo") must not match a longer foreign title starting with it.
        return false;
      }
      return leading.filter((token) => token === wanted[0]).length === 1;
    }
    if (rawWanted.length > 1 && leading.length > wanted.length) return false;
    return skeletonCovers(wanted, leading);
  });
  if (skeletonMatched) return true;
  return expanded.some((base) => containsArabic(base) && arabicWordCovers(base, releaseTitle));
}

export interface ReleaseTiming {
  season?: number;
  episode?: number;
  year?: number;
}

const ARABIC_ORDINAL_EPISODES: Record<string, number> = {
  الاول: 1,
  الاولي: 1,
  الثاني: 2,
  الثانيه: 2,
  الثالث: 3,
  الثالثه: 3,
  الرابع: 4,
  الرابعه: 4,
  الخامس: 5,
  الخامسه: 5,
  السادس: 6,
  السادسه: 6,
  السابع: 7,
  السابعه: 7,
  الثامن: 8,
  الثامنه: 8,
  التاسع: 9,
  التاسعه: 9,
  العاشر: 10,
  العاشره: 10,
};

/** Season/episode/year parsed from a release or portal name (`S02E01`, `S02`, `الحلقة 1`, a year). */
export function parseReleaseTiming(text: string): ReleaseTiming {
  const timing: ReleaseTiming = {};
  const normalized = arabicNormalized(normalizeDigits(text));
  const episode = normalized.match(/[Ss](\d{1,2})[\s._-]*[Ee](\d{1,3})/);
  if (episode?.[1] && episode[2]) {
    timing.season = Number(episode[1]);
    timing.episode = Number(episode[2]);
  } else {
    const arabicEpisode = normalized.match(/الحلقه[\s._:-]*(\d{1,3}|[^\s._:-]+)/u)?.[1];
    if (arabicEpisode) {
      const number = /^\d+$/.test(arabicEpisode) ? Number(arabicEpisode) : ARABIC_ORDINAL_EPISODES[arabicEpisode];
      if (number !== undefined) timing.episode = number;
    }
    if (timing.episode === undefined) {
      const bareEpisode = normalized.match(/(?:^|[^A-Za-z0-9])(?:Episode|EP?)[\s._-]?(\d{1,3})(?=$|[^0-9])/i);
      if (bareEpisode?.[1]) timing.episode = Number(bareEpisode[1]);
    }
    const season =
      normalized.match(/(?:^|[^A-Za-z0-9])[Ss](\d{1,2})(?=$|[^Ee0-9])/) ??
      normalized.match(/الموسم[\s._:-]*(\d{1,2})/u);
    if (season?.[1]) timing.season = Number(season[1]);
  }
  const year = normalized.match(/(?:^|[^0-9])((?:19|20)\d{2})(?:[^0-9]|$)/);
  if (year?.[1]) timing.year = Number(year[1]);
  return timing;
}

/**
 * Whether a release's timing can be the requested episode: a season pack counts for its season,
 * and a release with no timing markers is never rejected on timing alone.
 */
export function timingMatches(timing: ReleaseTiming, season?: number, episode?: number, year?: number): boolean {
  if (season !== undefined && timing.season !== undefined && timing.season !== season) return false;
  if (episode !== undefined && timing.episode !== undefined && timing.episode !== episode) return false;
  if (year !== undefined && timing.year !== undefined && Math.abs(timing.year - year) > 1) return false;
  return true;
}

// ---------------------------------------------------------------- catalog matcher

function catalogNoise(token: string): boolean {
  return new Set([
    "movie",
    "movies",
    "film",
    "films",
    "series",
    "serie",
    "tv",
    "show",
    "shows",
    "iptv",
    "vod",
    "dubbed",
    "dub",
    "dubbing",
    "subbed",
    "sub",
    "subs",
    "subtitled",
    "subtitles",
    "translated",
    "arabic",
    "french",
    "english",
    "turkish",
    "korean",
    "hindi",
    "indian",
    "egyptian",
    "lebanese",
    "syrian",
    "gulf",
    "hd",
    "fhd",
    "uhd",
    "sd",
    "4k",
    "1080p",
    "720p",
    "480p",
    "2160p",
    "1080",
    "720",
    "480",
    "2160",
    "bluray",
    "blu",
    "ray",
    "web",
    "webdl",
    "webrip",
    "dl",
    "x264",
    "x265",
    "h264",
    "h265",
    "hevc",
    "avc",
    "xvid",
    "divx",
    "aac",
    "ac3",
    "eac3",
    "ddp",
    "dts",
    "atmos",
    "hdr",
    "hdr10",
    "remux",
    "vostfr",
    "truefrench",
    "vf",
    "vff",
    "vfi",
    "hdcam",
    "hdts",
    "cam",
    "ts",
    "tc",
    "dvdscr",
    "screener",
    "multi",
    "dual",
    "audio",
    "dublado",
    "legendado",
    "castellano",
    "latino",
    "spanish",
    "italian",
    "german",
    "deutsch",
    "portuguese",
    "portugues",
    "tamil",
    "telugu",
    "nigerian",
    "فيلم",
    "افلام",
    "مسلسل",
    "مسلسلات",
    "مسرحيه",
    "برنامج",
    "حلقه",
    "وثائقي",
    "مدبلج",
    "مدبلجه",
    "دبلجه",
    "دبلاج",
    "مترجم",
    "مترجمه",
    "ترجمه",
    "عربي",
    "عربيه",
    "فرنسي",
    "فرنسيه",
    "انجليزي",
    "انجليزيه",
    "تركي",
    "تركيه",
    "بالعربيه",
    "بالفرنسيه",
    "بالانجليزيه",
  ]).has(token);
}

function cleanCatalogToken(raw: string): string | undefined {
  let token = normalizeDigits(raw);
  if (!token || catalogNoise(token)) return undefined;
  if (token.length > 2 && token.startsWith("ال") && containsArabic(token)) token = token.slice(2);
  if (!token || catalogNoise(token)) return undefined;
  return token;
}

function catalogTokens(value: string): string[] {
  const normalized = latinFolded(arabicNormalized(value)).toLowerCase();
  const out: string[] = [];
  for (const raw of normalized.split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    const token = normalizeDigits(raw);
    if (catalogNoise(token)) continue;
    if (/^[0-9]+$/.test(token)) {
      const cleaned = cleanCatalogToken(token);
      if (cleaned) out.push(cleaned);
      continue;
    }
    let part = "";
    let partDigits = false;
    for (const char of token) {
      const isDigit = /[0-9]/.test(char);
      if (part && isDigit !== partDigits) {
        const cleaned = cleanCatalogToken(part);
        if (cleaned) out.push(cleaned);
        part = "";
      }
      partDigits = isDigit;
      part += char;
    }
    if (part) {
      const cleaned = cleanCatalogToken(part);
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

function stripArticles(tokens: readonly string[]): string[] {
  const articles = new Set([
    "the",
    "a",
    "an",
    "le",
    "la",
    "les",
    "un",
    "une",
    "des",
    "du",
    "de",
    "el",
    "al",
    "l",
    "d",
    "qu",
  ]);
  return tokens.filter((token) => !articles.has(token));
}

function stripCatalogLanguageTags(value: string): string {
  const chars = [...value];
  let out = "";
  let index = 0;
  while (index < chars.length) {
    if (chars[index] === "|") {
      let start = index;
      while (start > 0 && /[a-z]/i.test(chars[start - 1] ?? "")) start -= 1;
      const length = index - start;
      const beforeOk = start === 0 || !/[\p{L}\p{N}]/u.test(chars[start - 1] ?? "");
      const afterOk = index + 1 >= chars.length || /\s/.test(chars[index + 1] ?? "");
      const run = chars.slice(start, index).join("");
      const looksCode = (/^[A-Z]+$/.test(run) && length >= 2 && length <= 5) || length <= 3;
      if (length >= 2 && beforeOk && afterOk && looksCode) {
        out = out.slice(0, Math.max(0, out.length - length));
        index += 1;
        continue;
      }
    }
    out += chars[index];
    index += 1;
  }
  return out;
}

function stripCatalogBrackets(value: string): string {
  let out = "";
  let depth = 0;
  for (const char of value) {
    if (char === "[") depth += 1;
    else if (char === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += char;
  }
  return out;
}

function stripCatalogMarkedYear(value: string): { text: string; year?: number } {
  const trimmed = value.trimEnd();
  if (trimmed.endsWith(")")) {
    const open = trimmed.lastIndexOf("(");
    if (open >= 0) {
      const inner = trimmed.slice(open + 1, -1).trim();
      if (/^\d{4}$/.test(inner)) {
        const year = Number(inner);
        if (year >= 1900 && year <= 2099) return { text: trimmed.slice(0, open).trimEnd(), year };
      }
    }
  }
  if (trimmed.length >= 4 && /^\d{4}$/.test(trimmed.slice(-4))) {
    const year = Number(trimmed.slice(-4));
    if (year >= 1900 && year <= 2099) {
      const before = trimmed.slice(0, -4).trimEnd();
      if (/[-–—]$/.test(before)) return { text: before.slice(0, -1).trimEnd(), year };
    }
  }
  return { text: trimmed };
}

interface CatalogForm {
  tokens: string[];
  concat: string;
  digits: string[];
  textCount: number;
  skeleton: string[];
  skeletonConcat: string;
}

function catalogForm(tokens: string[]): CatalogForm {
  const digits = tokens.filter((token) => /^[0-9]+$/.test(token));
  const textTokens = tokens.filter((token) => !/^[0-9]+$/.test(token));
  const skeleton = skeletonTokens(textTokens.join(" "));
  return {
    tokens,
    concat: tokens.join(""),
    digits,
    textCount: textTokens.length,
    skeleton,
    skeletonConcat: skeleton.join(""),
  };
}

/** Precomputed spellings of one wanted work, reused across every catalog entry of a portal. */
export class CatalogMatcher {
  private readonly aliases: CatalogForm[] = [];
  private readonly year?: number;

  constructor(aliases: readonly string[], year?: number) {
    this.year = year;
    for (const alias of aliases) {
      const tokens = catalogTokens(alias);
      if (!tokens.length) continue;
      for (const variant of [tokens, stripArticles(tokens)]) {
        if (!variant.length) continue;
        const form = catalogForm(variant);
        if (!this.aliases.some((existing) => existing.tokens.join(" ") === form.tokens.join(" "))) {
          this.aliases.push(form);
        }
      }
    }
  }

  private scoreForm(candidate: CatalogForm): number | undefined {
    let best: number | undefined;
    for (const alias of this.aliases) {
      let score: number | undefined;
      if (alias.tokens.join(" ") === candidate.tokens.join(" ")) score = 4;
      else if (alias.concat && alias.concat === candidate.concat) score = 3;
      else if (
        alias.digits.join(",") === candidate.digits.join(",") &&
        alias.textCount === candidate.textCount &&
        alias.skeleton.length > 0 &&
        candidate.skeleton.length > 0 &&
        (alias.skeleton.join(" ") === candidate.skeleton.join(" ") || alias.skeletonConcat === candidate.skeletonConcat)
      ) {
        score = 2;
      }
      if (score === undefined) continue;
      best = best === undefined ? score : Math.max(best, score);
      if (best === 4) break;
    }
    return best;
  }

  private scoreTokens(tokens: string[]): number | undefined {
    const form = catalogForm(tokens);
    const raw = this.scoreForm(form);
    const strippedTokens = stripArticles(form.tokens);
    const stripped =
      strippedTokens.length === form.tokens.length ? undefined : this.scoreForm(catalogForm(strippedTokens));
    if (raw !== undefined && stripped !== undefined) return Math.max(raw, stripped);
    return raw ?? stripped;
  }

  /** 4 = exact tokens, 3 = joined/transliterated or main title before a subtitle, 2 = skeleton. */
  score(candidate: string): number | undefined {
    const tagged = stripCatalogLanguageTags(candidate);
    const withoutBrackets = stripCatalogBrackets(tagged);
    const marked = stripCatalogMarkedYear(withoutBrackets);
    const cleaned = marked.text.trim();
    if (this.year !== undefined && marked.year !== undefined && Math.abs(marked.year - this.year) > 1) {
      return undefined;
    }
    const tokens = catalogTokens(cleaned);
    if (!tokens.length) return undefined;
    let best = this.scoreTokens(tokens);
    const last = tokens[tokens.length - 1];
    if (last && /^\d{4}$/.test(last)) {
      const value = Number(last);
      if (value >= 1900 && value <= 2099 && this.year !== undefined && Math.abs(value - this.year) <= 1) {
        const trimmed = tokens.slice(0, -1);
        if (trimmed.length) {
          const score = this.scoreTokens(trimmed);
          if (score !== undefined) best = best === undefined ? score : Math.max(best, score);
        }
      }
    }
    for (const separator of [" - ", " – "]) {
      const index = cleaned.indexOf(separator);
      if (index <= 0) continue;
      const head = cleaned.slice(0, index).trim();
      if (head.length < cleaned.length) {
        const headTokens = catalogTokens(head);
        if (headTokens.length) {
          const score = this.scoreTokens(headTokens);
          if (score !== undefined) best = best === undefined ? score : Math.max(best, score);
        }
      }
    }
    const colon = cleaned.indexOf(":");
    if (colon > 0) {
      const head = cleaned.slice(0, colon).trim();
      if (head.length < cleaned.length) {
        const headTokens = catalogTokens(head);
        if (headTokens.length) {
          const score = this.scoreTokens(headTokens);
          if (score !== undefined) {
            const adjusted = Math.max(1, score - 1);
            best = best === undefined ? adjusted : Math.max(best, adjusted);
          }
        }
      }
    }
    return best;
  }
}

/** Convenience wrapper around {@link CatalogMatcher} for one-off checks. */
export function catalogMatchScore(aliases: readonly string[], candidate: string, year?: number): number | undefined {
  return new CatalogMatcher(aliases, year).score(candidate);
}
