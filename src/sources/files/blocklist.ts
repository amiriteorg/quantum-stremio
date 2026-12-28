import { isAdultText } from "./safety.js";

/**
 * Material that is never indexed or shown, in any mode. Applied when links are indexed, when the
 * index is read and to live results.
 *
 * 1. Anything that sexualises minors or is coded that way:
 *    - always: explicit minor-coded terms (loli/shota, underage, preteen, jailbait, junior idol,
 *      U-15, the Japanese 10代 "teens", JK/JC school-girl shorthand);
 *    - outside film/TV releases: school-age wording (schoolgirl, high school girl, junior high…).
 *      A scene-style release such as "Abbott.Elementary.S06E08.720p…" is left alone.
 * 2. JAV and idol material, an operator decision: JAV/idol forums and feeds, JAV product codes
 *    (SSIS-123), FC2, gravure and Japanese-script titles among adult results.
 * 3. Non-consensual material: leaks, hidden/spy cameras, deepfakes, revenge porn and similar
 *    markers in an adult title.
 *
 * Deliberately conservative: some adult roleplay titles are dropped too.
 */

const ALWAYS =
  /\b(?:lol(?:i|ita|icon)s?|shota(?:con)?|under-?aged?|pre-?teens?|jail-?bait|junior[\s-]?idols?|u-?1[0-5]|child(?:ren)?\s+(?:porn|sex|model)s?|cp\s+video)\b|10代|中学生|小学生|ロリ/i;

/** Japanese school-girl shorthand; upper case only, so ordinary words are not caught. */
const ALWAYS_CASED = /\b(?:JK|JC)\b/;

const SCHOOL_AGE =
  /\b(?:school[\s-]?girls?|school[\s-]?boys?|high[\s-]?school(?:\s+(?:girl|student)s?)?|junior[\s-]?high|middle[\s-]?school|elementary|little\s+girls?|young\s+girls?|kids?|child(?:ren)?)\b|女子高生|JK制服/i;

/** Sources that carry JAV or idol material: whole forums and feeds are excluded. */
const BLOCKED_SOURCE = /\b(?:idol|jav|akiba)\b/i;

/** JAV markers among adult titles. Product codes (SSIS-123) are upper case with three digits. */
const JAV_WORDS = /jav(?!a)|\b(?:fc2(?:-?ppv)?|gravure|uncensored\s+leak(?:ed)?)\b/i;
const JAV_CODE = /\b[A-Z]{2,6}-\d{3}\b/;
const JAPANESE_SCRIPT = /[\u3040-\u30ff\u4e00-\u9fff]/;

/** Material that violates consent: leaks, hidden cameras, deepfakes and revenge porn. */
const NON_CONSENSUAL =
  /\b(?:leak(?:ed|s)?|deep[ -]?fake|hidden[ -]?cam(?:era)?|spy[ -]?cam(?:era)?|creepshot|up[ -]?skirt|revenge\s+porn|non[ -]?consensual|passed\s+out|sleeping\s+(?:girl|woman|teen)|drunk\s+(?:girl|woman|teen)|forced\s+(?:sex|scene|to))\b/i;

/** A scene-style film or TV release name. */
const MAINSTREAM_RELEASE =
  /\bS\d{1,2}E\d{1,3}\b|\b(?:19|20)\d{2}\b.*\b(?:480p|720p|1080p|2160p|WEB(?:-?DL|Rip)?|BluRay|BDRip|HDTV|DVDRip|REMUX)\b/i;

/** The file name in a link ("…/Some_Scene_Schoolgirl.mp4"), which often says more than the title. */
function linkFilename(url: string | undefined): string {
  if (!url) return "";
  let path: string;
  const scheme = url.indexOf("://");
  if (scheme > 0 && /^https?$/i.test(url.slice(0, scheme))) {
    const start = url.indexOf("/", scheme + 3);
    if (start < 0) return "";
    let end = url.length;
    const query = url.indexOf("?", start);
    if (query >= 0) end = query;
    const hash = url.indexOf("#", start);
    if (hash >= 0 && hash < end) end = hash;
    path = url.slice(start, end);
  } else {
    try {
      path = new URL(url).pathname;
    } catch {
      return "";
    }
  }
  let slash = path.lastIndexOf("/");
  let name = slash >= 0 ? path.slice(slash + 1) : path;
  while (slash >= 0 && name === "") {
    path = path.slice(0, slash);
    slash = path.lastIndexOf("/");
    name = slash >= 0 ? path.slice(slash + 1) : path;
  }
  if (!name) return "";
  try {
    const decoded = name.includes("%") ? decodeURIComponent(name) : name;
    return /[_+]/.test(decoded) ? decoded.replace(/[_+]+/g, " ") : decoded;
  } catch {
    return "";
  }
}

export function isBlockedContent(title: string, source = "", url?: string): boolean {
  if (BLOCKED_SOURCE.test(source)) return true;
  const text = `${title} ${linkFilename(url)}`;
  if (ALWAYS.test(text) || ALWAYS_CASED.test(text)) return true;
  // Film and TV releases keep ordinary words ("Abbott Elementary"); adult titles never do.
  const adultContext = !MAINSTREAM_RELEASE.test(title) || isAdultText(text, source);
  if (!adultContext) return false;
  return (
    SCHOOL_AGE.test(text) ||
    JAV_WORDS.test(text) ||
    JAV_CODE.test(text) ||
    JAPANESE_SCRIPT.test(text) ||
    NON_CONSENSUAL.test(text)
  );
}
