// AIOStreams-style stream text formatter. Supports the stream-expression template syntax used
// by AIOStreams custom formatters (variables, ::modifiers, conditionals [true||false], optional
// groups {? ... ?}) applied to the fields Quantum receives from its own search pipeline.

import type { Candidate, Config, MediaType, SearchQuery } from "../core/types.js";
import { configuredDebrids, resolveFilters } from "../core/config.js";
import { languageName } from "../core/languages.js";
import { detectPlatform } from "../core/title.js";
import { providerBadge } from "../debrid/types.js";
import { hosterHasLogin, hosterLabel, hosterNeedsDebrid, hosterUnlockers } from "../sources/hosters/index.js";

const REMOVE_LINE = "\u0000REMOVE_LINE\u0000";

type Track = {
  lang?: string;
  title?: string;
  codec?: string;
  tags?: string[];
  tag?: string;
  channels?: string;
  bitrate?: number;
  sampleRate?: number;
  default?: boolean;
  forced?: boolean;
  hearingImpaired?: boolean;
  commentary?: boolean;
  dub?: boolean;
  original?: boolean;
  visualImpaired?: boolean;
};

type Context = Record<string, unknown>;

type Value = string | number | boolean | undefined | null | Value[] | Record<string, unknown>;

type Node = { type: "text"; text: string } | { type: "expr"; raw: string } | { type: "group"; children: Node[] };

export interface FormattedStream {
  name: string;
  description: string | undefined;
}

// Built-in English template (AIOStreams custom formatter syntax). Kept here so the web UI can
// still render nicely before the profile settings load, and as the default when no custom
// template is saved.
export const DEFAULT_STREAM_NAME_TEMPLATE =
  "{stream.resolution::exists[\"{stream.resolution::replace('2160p','🌟 4K')::replace('1440p','✨ QHD')::replace('1080p','🚀 FHD')::replace('720p','🎬 HD')::replace('576p','📺 SD')::replace('480p','📺 SD')::replace('360p','📺 SD')}\"||\"🎬 Stream\"]} " +
  '{service.cached::isfalse["❌ Not ready"||"⚡ Ready"]} 🧩 {addon.name}{? | 🛰 {service.shortName} ?}';

export const DEFAULT_STREAM_DESCRIPTION_TEMPLATE =
  '{stream.quality::exists["🎞 Quality: {stream.quality}"]}{stream.encode::exists["{stream.quality::exists[" | "]}📼 Codec: {stream.encode}"]}\n' +
  '{stream.audioTags::exists["🔊 Audio: {stream.audioTags::lsort::join(\' · \')}"]}{stream.audioChannels::exists["{stream.audioTags::exists[" | "]}🎚 Channels: {stream.audioChannels::rsort::join(\' · \')}"]}\n' +
  '{stream.size::>0["💾 Size: {stream.size::sbytes} | "]}{stream.bitrate::>0["📶 {stream.bitrate::sbitrate} | "]}📁 Source: {addon.name}{stream.releaseGroup::exists[" | {stream.releaseGroup}"]}{stream.indexer::exists[" | {stream.indexer}"]}{stream.duration::>0[" | 🕒 {stream.duration::time(\'%-Hh:%Mm:%Ss\')}"]}\n' +
  '{stream.languageEmojis::exists["🌐 Languages: {stream.languageEmojis::join(\' \')}"]}{stream.subbed["{stream.languageEmojis::exists[" | "]}✎ Subtitles: Sub"]}\n' +
  '{stream.visualTags::exists["🎞 Video: {stream.visualTags::sort::join(\' · \')}"]}{stream.container::exists["{stream.visualTags::exists[" | "]}📦 {stream.container}"]}';

const SMALLCAPS: Record<string, string> = {
  a: "ᴀ",
  b: "ʙ",
  c: "ᴄ",
  d: "ᴅ",
  e: "ᴇ",
  f: "ꜰ",
  g: "ɢ",
  h: "ʜ",
  i: "ɪ",
  j: "ᴊ",
  k: "ᴋ",
  l: "ʟ",
  m: "ᴍ",
  n: "ɴ",
  o: "ᴏ",
  p: "ᴘ",
  q: "ǫ",
  r: "ʀ",
  s: "ꜱ",
  t: "ᴛ",
  u: "ᴜ",
  v: "ᴠ",
  w: "ᴡ",
  x: "x",
  y: "ʏ",
  z: "ᴢ",
};

const SUBSCRIPT: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
};

const LANGUAGE_CODES: Record<string, string> = {
  arabic: "ar",
  english: "en",
  french: "fr",
  german: "de",
  spanish: "es",
  italian: "it",
  turkish: "tr",
  hindi: "hi",
  urdu: "ur",
  persian: "fa",
  farsi: "fa",
  russian: "ru",
  japanese: "ja",
  korean: "ko",
  chinese: "zh",
  portuguese: "pt",
  dutch: "nl",
  swedish: "sv",
  norwegian: "no",
  danish: "da",
  finnish: "fi",
  polish: "pl",
  greek: "el",
  hebrew: "he",
  indonesian: "id",
  malay: "ms",
  thai: "th",
  vietnamese: "vi",
  filipino: "tl",
  tagalog: "tl",
  multi: "multi",
  dual: "dual",
};

const LANGUAGE_FLAGS: Record<string, string> = {
  ar: "🇸🇦",
  en: "🇬🇧",
  fr: "🇫🇷",
  de: "🇩🇪",
  es: "🇪🇸",
  it: "🇮🇹",
  tr: "🇹🇷",
  hi: "🇮🇳",
  ur: "🇵🇰",
  fa: "🇮🇷",
  ru: "🇷🇺",
  ja: "🇯🇵",
  ko: "🇰🇷",
  zh: "🇨🇳",
  pt: "🇵🇹",
  nl: "🇳🇱",
  sv: "🇸🇪",
  no: "🇳🇴",
  da: "🇩🇰",
  fi: "🇫🇮",
  pl: "🇵🇱",
  el: "🇬🇷",
  he: "🇮🇱",
  id: "🇮🇩",
  ms: "🇲🇾",
  th: "🇹🇭",
  vi: "🇻🇳",
  tl: "🇵🇭",
};

function parseNodes(src: string, start = 0, stopAtGroup = false): { nodes: Node[]; index: number } {
  const nodes: Node[] = [];
  let text = "";
  let i = start;
  const flush = () => {
    if (text) {
      nodes.push({ type: "text", text });
      text = "";
    }
  };
  while (i < src.length) {
    if (stopAtGroup && src[i] === "?" && src[i + 1] === "}") {
      flush();
      return { nodes, index: i + 2 };
    }
    if (src[i] === "{") {
      if (src[i + 1] === "?") {
        flush();
        const child = parseNodes(src, i + 2, true);
        nodes.push({ type: "group", children: child.nodes });
        i = child.index;
        continue;
      }
      flush();
      const end = matchingBrace(src, i);
      if (end < 0) {
        text += src.slice(i);
        break;
      }
      nodes.push({ type: "expr", raw: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    text += src[i++];
  }
  flush();
  return { nodes, index: i };
}

function matchingBrace(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitModifiers(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let paren = 0;
  let brace = 0;
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote) {
      current += c;
      if (c === "\\" && i + 1 < raw.length) {
        current += raw[++i]!;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
      continue;
    }
    if (c === "(") paren++;
    else if (c === ")") paren = Math.max(0, paren - 1);
    else if (c === "{") brace++;
    else if (c === "}") brace = Math.max(0, brace - 1);
    if (c === ":" && raw[i + 1] === ":" && paren === 0 && brace === 0) {
      parts.push(current);
      current = "";
      i++;
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function splitArgs(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let paren = 0;
  let brace = 0;
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote) {
      current += c;
      if (c === "\\" && i + 1 < raw.length) current += raw[++i]!;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
      continue;
    }
    if (c === "(") paren++;
    else if (c === ")") paren = Math.max(0, paren - 1);
    else if (c === "{") brace++;
    else if (c === "}") brace = Math.max(0, brace - 1);
    if (c === "," && paren === 0 && brace === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += c;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length < 2) return value;
  const first = value[0];
  const last = value[value.length - 1];
  if ((first !== "'" && first !== '"') || last !== first) return value;
  let out = "";
  for (let i = 1; i < value.length - 1; i++) {
    if (value[i] === "\\" && i + 1 < value.length - 1) {
      out += value[++i];
    } else {
      out += value[i];
    }
  }
  return out;
}

function getPath(root: Context, path: string): Value {
  const parts = path.trim().split(".");
  let current: unknown = root;
  for (const part of parts) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    const obj = current as Record<string, unknown>;
    const key = Object.keys(obj).find((candidate) => candidate.toLowerCase() === part.toLowerCase());
    if (!key) return undefined;
    current = obj[key];
  }
  return current as Value;
}

function fieldPathExists(path: string, ctx: Context): boolean {
  const clean = path.trim().replace(/^\{|\}$/g, "");
  if (!clean?.includes(".")) return false;
  return hasValue(getPath(ctx, clean));
}

function hasValue(value: Value): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function findBranchStart(raw: string): number {
  let paren = 0;
  let brace = 0;
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote) {
      if (c === "\\" && i + 1 < raw.length) i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "(") paren++;
    else if (c === ")") paren = Math.max(0, paren - 1);
    else if (c === "{") brace++;
    else if (c === "}") brace = Math.max(0, brace - 1);
    if (c === "[" && paren === 0 && brace === 0) return i;
  }
  return -1;
}

function parseConditional(raw: string): { chain: string; branches?: string[] } {
  const start = findBranchStart(raw);
  if (start < 0) return { chain: raw.trim() };
  const chain = raw.slice(0, start).trim();
  const branches: string[] = [];
  let i = start + 1;
  const content = raw;
  while (i < content.length) {
    while (i < content.length && /[\s\u200b\u200c\u200d]/.test(content[i]!)) i++;
    if (content[i] === "]") {
      i++;
      break;
    }
    if (content[i] === '"') {
      i++;
      let out = "";
      while (i < content.length) {
        const c = content[i]!;
        if (c === "\\" && content[i + 1] === '"') {
          out += '"';
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          break;
        }
        if (c === "{") {
          const end = matchingBrace(content, i);
          if (end < 0) {
            out += content.slice(i);
            i = content.length;
            break;
          }
          out += content.slice(i, end + 1);
          i = end + 1;
          continue;
        }
        out += c;
        i++;
      }
      branches.push(out);
      while (i < content.length && /[\s\u200b\u200c\u200d]/.test(content[i]!)) i++;
      if (content[i] === "|" && content[i + 1] === "|") {
        i += 2;
        continue;
      }
      if (content[i] === "]") {
        i++;
        break;
      }
      // Unexpected text: keep scanning until the closing bracket.
      continue;
    }
    // Unquoted branch fallback.
    let out = "";
    while (i < content.length && content[i] !== "]" && !(content[i] === "|" && content[i + 1] === "|")) {
      if (content[i] === "{") {
        const end = matchingBrace(content, i);
        if (end < 0) {
          out += content.slice(i);
          i = content.length;
          break;
        }
        out += content.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      out += content[i++];
    }
    branches.push(out.trim());
    if (content[i] === "|" && content[i + 1] === "|") {
      i += 2;
      continue;
    }
    if (content[i] === "]") i++;
    break;
  }
  return { chain, branches };
}

function initialField(raw: string): string | undefined {
  const chain = parseConditional(raw).chain;
  const first = splitModifiers(chain)[0];
  if (!first || first.startsWith("'") || first.startsWith('"')) return undefined;
  return /^[a-zA-Z][\w.]*$/.test(first) ? first : undefined;
}

function groupAvailable(nodes: Node[], ctx: Context): boolean {
  for (const node of nodes) {
    if (node.type === "group") {
      if (!groupAvailable(node.children, ctx)) return false;
      continue;
    }
    if (node.type !== "expr") continue;
    if (findBranchStart(node.raw) >= 0) continue;
    const field = initialField(node.raw);
    if (field && !fieldPathExists(field, ctx)) return false;
  }
  return true;
}

function valueString(value: Value): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((item) => valueString(item)).join(", ");
  return JSON.stringify(value);
}

function toNumber(value: Value): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function parseArg(raw: string, ctx: Context): Value {
  const value = raw.trim();
  if (!value) return "";
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    return unquote(value);
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    return getPath(ctx, value.slice(1, -1));
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

function argValues(raw: string | undefined, ctx: Context): Value[] {
  if (!raw) return [];
  const out: Value[] = [];
  for (const token of splitArgs(raw)) {
    const value = parseArg(token, ctx);
    if (Array.isArray(value)) out.push(...value);
    else out.push(value);
  }
  return out;
}

function splitModifierToken(token: string): { name: string; args?: string } {
  const open = token.indexOf("(");
  if (open < 0) return { name: token.trim() };
  const close = token.lastIndexOf(")");
  if (close <= open) return { name: token.trim() };
  return {
    name: token.slice(0, open).trim(),
    args: token.slice(open + 1, close),
  };
}

function parseDateValue(value: Value): Date | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return undefined;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function formatDate(date: Date, pattern: string): string {
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const ordinal = (n: number) => {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    if (n % 10 === 1) return `${n}st`;
    if (n % 10 === 2) return `${n}nd`;
    if (n % 10 === 3) return `${n}rd`;
    return `${n}th`;
  };
  return pattern.replace(/%(-?)([YymdBbdoAa])/g, (_all, dash: string, token: string) => {
    const day = date.getUTCDate();
    const month = date.getUTCMonth();
    const year = date.getUTCFullYear();
    const weekday = date.getUTCDay();
    switch (token) {
      case "Y":
        return String(year);
      case "y":
        return pad(year % 100);
      case "m":
        return dash ? String(month + 1) : pad(month + 1);
      case "B":
        return months[month]!;
      case "b":
        return months[month]!.slice(0, 3);
      case "d":
        return dash ? String(day) : pad(day);
      case "o":
        return ordinal(day);
      case "A":
        return weekdays[weekday]!;
      case "a":
        return weekdays[weekday]!.slice(0, 3);
      default:
        return _all;
    }
  });
}

function formatDuration(seconds: number, pattern: string): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return pattern.replace(/%(-?)([HMS])/g, (_all, dash: string, token: string) => {
    const value = token === "H" ? hours : token === "M" ? minutes : secs;
    return dash ? String(value) : pad(value);
  });
}

function humanBytes(bytes: number, base = 1000): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= base && unit < units.length - 1) {
    value /= base;
    unit++;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  const formatted = value
    .toFixed(digits)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1");
  return `${formatted} ${units[unit]}`;
}

function humanBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1_000_000) {
    const value = bps / 1_000_000;
    return `${value.toFixed(value >= 10 ? 1 : 2).replace(/\.0+$/, "")} Mbps`;
  }
  return `${(bps / 1000).toFixed(1).replace(/\.0$/, "")} Kbps`;
}

function languageCode(value: Value): Value {
  if (Array.isArray(value)) return value.map((item) => languageCode(item));
  if (typeof value !== "string") return value;
  const key = value.trim().toLowerCase();
  return LANGUAGE_CODES[key]?.toUpperCase() ?? (key.length <= 3 ? key.toUpperCase() : value);
}

function languageEmoji(value: Value): Value {
  if (Array.isArray(value)) return value.map((item) => languageEmoji(item));
  if (typeof value !== "string") return value;
  const code = languageCode(value);
  if (typeof code !== "string") return "";
  return LANGUAGE_FLAGS[code.toLowerCase()] ?? "";
}

function conditionCompare(cur: Value, token: string): boolean | undefined {
  const check = token.slice(1);
  if (token.startsWith("~")) {
    const needle = check.toLowerCase();
    if (Array.isArray(cur)) {
      return cur.some((item) => valueString(item).toLowerCase().includes(needle));
    }
    return valueString(cur).toLowerCase().includes(needle);
  }
  if (token.startsWith("$")) {
    const prefix = check.toLowerCase();
    if (Array.isArray(cur))
      return valueString(cur[0] ?? "")
        .toLowerCase()
        .startsWith(prefix);
    return valueString(cur).toLowerCase().startsWith(prefix);
  }
  if (token.startsWith("^")) {
    const suffix = check.toLowerCase();
    if (Array.isArray(cur))
      return valueString(cur[cur.length - 1] ?? "")
        .toLowerCase()
        .endsWith(suffix);
    return valueString(cur).toLowerCase().endsWith(suffix);
  }
  if (token.startsWith("=")) {
    const target = check.toLowerCase();
    if (Array.isArray(cur)) return cur.some((item) => valueString(item).toLowerCase() === target);
    return valueString(cur).toLowerCase() === target;
  }
  if (token.startsWith(">=") || token.startsWith("<=") || token.startsWith(">") || token.startsWith("<")) {
    const num = toNumber(cur);
    const op = token.startsWith(">=") ? ">=" : token.startsWith("<=") ? "<=" : token.startsWith(">") ? ">" : "<";
    const rhs = Number(op.length === 2 ? token.slice(2) : token.slice(1));
    if (num === undefined || !Number.isFinite(rhs)) return false;
    if (op === ">=") return num >= rhs;
    if (op === "<=") return num <= rhs;
    if (op === ">") return num > rhs;
    return num < rhs;
  }
  return undefined;
}

function matchesCondition(condition: string, item: Record<string, unknown>, ctx: Context): boolean {
  let text = condition.trim();
  let negate = false;
  if (text.startsWith("!")) {
    negate = true;
    text = text.slice(1).trim();
  }
  let result: boolean;
  const opIndex = text.search(/[=~]/);
  if (opIndex < 0) {
    const value = resolveObjectField(item, text.trim());
    result = Array.isArray(value) ? value.length > 0 : Boolean(value);
  } else {
    const field = text.slice(0, opIndex).trim();
    const op = text[opIndex]!;
    const rhs = text.slice(opIndex + 1).trim();
    const targets: string[] = [];
    const pushTarget = (value: unknown) => {
      if (Array.isArray(value)) for (const entry of value) pushTarget(entry);
      else if (value !== undefined && value !== null) targets.push(String(value).toLowerCase());
    };
    const ref = rhs.match(/^\{([^}]+)\}$/);
    if (ref) pushTarget(getPath(ctx, ref[1]!));
    else {
      const substituted = rhs.replace(/\{([^}]+)\}/g, (_all, path: string) => {
        const value = getPath(ctx, path);
        return Array.isArray(value) ? value.map(String).join("|") : valueString(value);
      });
      for (const part of substituted.split("|")) {
        if (part.trim()) pushTarget(part.trim());
      }
    }
    const raw = resolveObjectField(item, field);
    const values = Array.isArray(raw) ? raw : [raw];
    if (op === "=") {
      result = values.some((value) => targets.includes(String(value).toLowerCase()));
    } else {
      result = values.some((value) => {
        const lower = String(value).toLowerCase();
        return targets.some((target) => lower.includes(target));
      });
    }
  }
  return negate ? !result : result;
}

function resolveObjectField(item: Record<string, unknown>, field: string): unknown {
  const key = Object.keys(item).find((candidate) => candidate.toLowerCase() === field.toLowerCase());
  return key ? item[key] : undefined;
}

function applyModifier(nameRaw: string, argsRaw: string | undefined, cur: Value, ctx: Context, depth: number): Value {
  const name = nameRaw.trim();
  const lower = name.toLowerCase();
  const condition = conditionCompare(cur, name);
  if (condition !== undefined) return condition;
  switch (lower) {
    case "istrue":
      return cur === true;
    case "isfalse":
      return cur === false;
    case "exists":
      return hasValue(cur);
    case "in": {
      const list = argValues(argsRaw, ctx).map((value) => String(value).toLowerCase());
      if (Array.isArray(cur)) {
        return cur.some((item) => {
          if (Array.isArray(item)) return item.some((sub) => list.includes(String(sub).toLowerCase()));
          return list.includes(String(item).toLowerCase());
        });
      }
      return list.includes(String(cur ?? "").toLowerCase());
    }
    case "default": {
      if (cur === undefined || cur === null || cur === "") {
        return argValues(argsRaw, ctx)[0] ?? "";
      }
      return cur;
    }
    case "string":
      return valueString(cur);
    case "upper":
      return valueString(cur).toUpperCase();
    case "lower":
      return valueString(cur).toLowerCase();
    case "trim": {
      const chars = argValues(argsRaw, ctx)[0];
      const text = valueString(cur);
      if (typeof chars === "string" && chars.length > 0) {
        let start = 0;
        let end = text.length;
        while (start < end && chars.includes(text[start]!)) start++;
        while (end > start && chars.includes(text[end - 1]!)) end--;
        return text.slice(start, end);
      }
      return text.trim();
    }
    case "smallcaps":
      return valueString(cur).replace(/[a-z]/g, (char) => SMALLCAPS[char] ?? char);
    case "subscript":
      return valueString(cur).replace(/[0-9]/g, (char) => SUBSCRIPT[char] ?? char);
    case "superscript":
      return valueString(cur).replace(/[0-9]/g, (char) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(char)] ?? char);
    case "translate": {
      const args = argValues(argsRaw, ctx);
      const from = typeof args[0] === "string" ? args[0] : "";
      const to = typeof args[1] === "string" ? args[1] : "";
      return [...valueString(cur)]
        .map((char) => {
          const index = from.indexOf(char);
          return index >= 0 && index < to.length ? to[index]! : char;
        })
        .join("");
    }
    case "title":
      return valueString(cur)
        .toLowerCase()
        .replace(/(^|[\s(])([\p{L}\p{N}])/gu, (_all, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`);
    case "reverse":
      if (Array.isArray(cur)) return [...cur].reverse();
      return [...valueString(cur)].reverse().join("");
    case "replace": {
      const args = argValues(argsRaw, ctx);
      const find = typeof args[0] === "string" ? args[0] : valueString(args[0]);
      const repl = typeof args[1] === "string" ? args[1] : valueString(args[1]);
      if (Array.isArray(cur)) {
        return cur.map((item) => (valueString(item).toLowerCase() === find.toLowerCase() ? repl : item));
      }
      return valueString(cur).split(find).join(repl);
    }
    case "remove": {
      const args = argValues(argsRaw, ctx);
      if (Array.isArray(cur)) {
        const drop = new Set(args.map((value) => String(value).toLowerCase()));
        return cur.filter((item) => !drop.has(valueString(item).toLowerCase()));
      }
      let text = valueString(cur);
      for (const arg of args) {
        const needle = valueString(arg);
        if (needle) text = text.split(needle).join("");
      }
      return text;
    }
    case "truncate": {
      const max = Number(argValues(argsRaw, ctx)[0] ?? 0);
      const text = valueString(cur);
      if (!Number.isFinite(max) || max <= 0 || text.length <= max) return text;
      return `${text.slice(0, max)}…`;
    }
    case "time": {
      const seconds = toNumber(cur);
      if (seconds === undefined) return "";
      const pattern = valueString(argValues(argsRaw, ctx)[0] ?? "%H:%M:%S");
      return formatDuration(seconds, pattern);
    }
    case "date": {
      const date = parseDateValue(cur);
      const pattern = typeof argValues(argsRaw, ctx)[0] === "string" ? String(argValues(argsRaw, ctx)[0]) : "%Y-%m-%d";
      return date ? formatDate(date, pattern) : valueString(cur);
    }
    case "length":
      if (Array.isArray(cur)) return cur.length;
      if (typeof cur === "string") return cur.length;
      if (cur === undefined || cur === null) return undefined;
      return valueString(cur).length;
    case "join": {
      const separator = valueString(argValues(argsRaw, ctx)[0] ?? "");
      if (!Array.isArray(cur)) return valueString(cur);
      return cur
        .map((item) => valueString(item))
        .filter((item) => item.length > 0)
        .join(separator);
    }
    case "unique": {
      if (!Array.isArray(cur)) return cur;
      const seen = new Set<string>();
      const out: Value[] = [];
      for (const item of cur) {
        const key = valueString(item).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
      return out;
    }
    case "sort":
    case "lsort":
    case "rsort": {
      if (!Array.isArray(cur)) return cur;
      const copy = [...cur];
      const compare = (a: Value, b: Value) => {
        if (typeof a === "number" && typeof b === "number") return a - b;
        const left = valueString(a);
        const right = valueString(b);
        if (lower === "lsort") return left < right ? -1 : left > right ? 1 : 0;
        const l = left.toLowerCase();
        const r = right.toLowerCase();
        return l < r ? -1 : l > r ? 1 : 0;
      };
      copy.sort(lower === "rsort" ? (a, b) => compare(b, a) : compare);
      return copy;
    }
    case "keep": {
      if (!Array.isArray(cur)) return cur;
      const keep = new Set(argValues(argsRaw, ctx).map((value) => String(value).toLowerCase()));
      return cur.filter((item) => keep.has(valueString(item).toLowerCase()));
    }
    case "slice": {
      if (!Array.isArray(cur)) return cur;
      const args = argValues(argsRaw, ctx).map(Number);
      return cur.slice(args[0] ?? 0, args[1]);
    }
    case "first":
      return Array.isArray(cur) ? cur[0] : cur;
    case "last":
      return Array.isArray(cur) ? cur[cur.length - 1] : cur;
    case "bytes":
    case "bytes10":
    case "sbytes":
    case "sbytes10": {
      const bytes = toNumber(cur);
      return bytes === undefined ? "" : humanBytes(bytes, 1000);
    }
    case "bytes2":
    case "sbytes2": {
      const bytes = toNumber(cur);
      return bytes === undefined ? "" : humanBytes(bytes, 1024);
    }
    case "rbytes":
    case "rbytes10":
    case "rbytes2": {
      const bytes = toNumber(cur);
      return bytes === undefined ? "" : humanBytes(bytes, lower.includes("2") ? 1024 : 1000);
    }
    case "bitrate":
    case "sbitrate": {
      const bps = toNumber(cur);
      return bps === undefined ? "" : humanBitrate(bps);
    }
    case "star":
    case "pstar": {
      const score = toNumber(cur);
      if (score === undefined) return "";
      const stars = Math.max(0, Math.min(5, Math.round((score / 100) * 10) / 2));
      let out = "";
      for (let i = 0; i < 5; i++) out += stars >= i + 1 ? "★" : stars >= i + 0.5 ? "⯪" : "☆";
      return out;
    }
    case "languagecode":
      return languageCode(cur);
    case "languageemoji":
      return languageEmoji(cur);
    case "where": {
      if (!Array.isArray(cur)) return cur;
      const conditions = argsRaw ? splitArgs(argsRaw).map((arg) => unquote(arg)) : [];
      return cur.filter((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const track = item as Record<string, unknown>;
        return conditions.every((condition) => matchesCondition(condition, track, ctx));
      });
    }
    case "pluck": {
      if (!Array.isArray(cur)) return [];
      const field = valueString(argValues(argsRaw, ctx)[0] ?? "");
      const out: Value[] = [];
      const seen = new Set<string>();
      for (const item of cur) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const value = resolveObjectField(item as Record<string, unknown>, field);
        const values = Array.isArray(value) ? value : [value];
        for (const entry of values) {
          if (entry === undefined || entry === null) continue;
          const key = String(entry).toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(entry as Value);
        }
      }
      return out;
    }
    case "each": {
      if (!Array.isArray(cur)) return [];
      const template = argsRaw ? unquote(argsRaw.trim()) : "";
      if (!template) return [];
      const out: Value[] = [];
      for (const item of cur.slice(0, 256)) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const trackCtx: Context = { ...ctx, track: item as Track };
        const rendered = renderNodes(parseNodes(template).nodes, trackCtx, depth + 1).trim();
        if (rendered) out.push(rendered);
      }
      return out;
    }
    default:
      return cur;
  }
}

function evalOperand(token: string, ctx: Context): Value {
  const value = token.trim();
  if (!value) return undefined;
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    return unquote(value);
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value === "true") return true;
  if (value === "false") return false;
  if (value.startsWith("{") && value.endsWith("}")) {
    return getPath(ctx, value.slice(1, -1));
  }
  return getPath(ctx, value);
}

function toLogic(value: Value): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

function applyLogic(left: boolean, op: string, right: boolean): boolean {
  if (op === "and") return left && right;
  if (op === "or") return left || right;
  return left !== right;
}

function evaluateChain(chain: string, ctx: Context, depth: number): Value {
  const tokens = splitModifiers(chain);
  if (!tokens.length) return "";
  let cur: Value = evalOperand(tokens[0]!, ctx);
  let acc: boolean | undefined;
  let pending: string | undefined;
  let expectOperand = false;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "and" || token === "or" || token === "xor") {
      const b = toLogic(cur);
      if (acc === undefined) acc = b;
      else if (pending) acc = applyLogic(acc, pending, b);
      pending = token;
      expectOperand = true;
      continue;
    }
    if (expectOperand) {
      cur = evalOperand(token, ctx);
      expectOperand = false;
      continue;
    }
    const { name, args } = splitModifierToken(token);
    cur = applyModifier(name, args, cur, ctx, depth);
  }
  if (acc !== undefined) {
    if (pending) acc = applyLogic(acc, pending, toLogic(cur));
    return acc;
  }
  return cur;
}

function renderNodes(nodes: Node[], ctx: Context, depth = 0): string {
  if (depth > 16) return "";
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += node.text;
      continue;
    }
    if (node.type === "group") {
      if (groupAvailable(node.children, ctx)) out += renderNodes(node.children, ctx, depth + 1);
      continue;
    }
    const { chain, branches } = parseConditional(node.raw);
    const value = evaluateChain(chain, ctx, depth + 1);
    if (!branches) {
      out += valueString(value);
      continue;
    }
    let branch: string | undefined;
    if (typeof value === "boolean") {
      branch = value ? branches[0] : (branches[1] ?? "");
    } else if (value === undefined || value === null) {
      branch = branches.length >= 3 ? branches[2] : "";
    } else {
      branch = toLogic(value) ? branches[0] : (branches[1] ?? "");
    }
    if (branch) out += renderNodes(parseNodes(branch).nodes, ctx, depth + 1);
  }
  return out;
}

function parseReleaseTitle(text: string): string | undefined {
  const withoutExt = text.replace(/\.[a-z0-9]{2,4}$/i, "");
  const bracketless = withoutExt
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[._]+/g, " ");
  const cut = bracketless.search(
    /\b(?:19|20)\d{2}\b|\bS\d{1,2}(?:E\d{1,3})?\b|\b(?:2160p|1440p|1080p|720p|480p|4K|UHD|Blu-?Ray|WEB-?DL|WEBRip|HDRip|HDTV|DVDRip|REMUX|HEVC|AVC|x264|x265|H\.?264|H\.?265)\b/i,
  );
  const title = (cut >= 0 ? bracketless.slice(0, cut) : bracketless).replace(/\s+/g, " ").trim();
  return title.length >= 2 ? title : undefined;
}

function detectResolution(text: string): string | undefined {
  if (/\b(?:2160p|4k|uhd)\b/i.test(text)) return "2160p";
  if (/\b1440p\b/i.test(text)) return "1440p";
  if (/\b1080p\b/i.test(text)) return "1080p";
  if (/\b720p\b/i.test(text)) return "720p";
  if (/\b(?:480p|576p|sd)\b/i.test(text)) return "480p";
  if (/\b360p\b/i.test(text)) return "360p";
  return undefined;
}

function detectQuality(text: string): string | undefined {
  const hasRemux = /\bremux\b/i.test(text);
  const hasBluray = /\bblu-?ray\b/i.test(text);
  if (hasRemux && hasBluray) return "Bluray Remux";
  if (hasRemux) return "Remux";
  if (hasBluray) return "Bluray";
  if (/\bweb[ ._-]?dl\b/i.test(text)) return "Web-dl";
  if (/\bweb[ ._-]?rip\b/i.test(text)) return "WebRip";
  if (/\bhc[ ._-]?hd[ ._-]?rip\b/i.test(text)) return "Hc Hd-rip";
  if (/\bhd[ ._-]?rip\b/i.test(text)) return "Hdrip";
  if (/\bdvd[ ._-]?rip\b/i.test(text)) return "DVDRip";
  if (/\bhdtv\b/i.test(text)) return "HDTV";
  return undefined;
}

function mapSource(source: string | undefined): string | undefined {
  if (!source) return undefined;
  const map: Record<string, string> = {
    REMUX: "Remux",
    BluRay: "Bluray",
    "WEB-DL": "Web-dl",
    WEBRip: "WebRip",
    WEB: "Web",
    HDTV: "HDTV",
    DVDRip: "DVDRip",
    BRRip: "BRRip",
    HDRip: "Hdrip",
    HDCAM: "CAM",
    CAM: "CAM",
    TS: "TS",
    TC: "TC",
    PDVD: "PDVD",
    R5: "R5",
  };
  return map[source] ?? source;
}

function detectEncode(text: string): string | undefined {
  if (/\b(?:hevc|h[ ._-]?265|x265)\b/i.test(text)) return "HEVC";
  if (/\b(?:avc|h[ ._-]?264|x264)\b/i.test(text)) return "AVC";
  if (/\bav1\b/i.test(text)) return "AV1";
  if (/\bvp9\b/i.test(text)) return "VP9";
  return undefined;
}

function mapCodec(codec: string | undefined): string | undefined {
  if (!codec) return undefined;
  const lower = codec.toLowerCase();
  if (lower.includes("265")) return "HEVC";
  if (lower.includes("264")) return "AVC";
  return codec.toUpperCase();
}

function detectVisualTags(text: string): string[] {
  const tags: string[] = [];
  const push = (value: string) => {
    if (!tags.includes(value)) tags.push(value);
  };
  if (/\b(?:dolby[ ._-]?vision|dovi|dv)\b/i.test(text)) push("DV");
  if (/\bhdr10\+/i.test(text)) push("HDR10+");
  if (/\bhdr10\b/i.test(text)) push("HDR10");
  if (/\bhdr\b/i.test(text) || /\bhdr10\+?/i.test(text)) push("HDR");
  if (/\bhlg\b/i.test(text)) push("HLG");
  if (/\b10\s*-?bit\b/i.test(text)) push("10-bit");
  if (/\b3d\b|\bhsbs\b|\bsbs\b/i.test(text)) push("3D");
  return tags;
}

function detectAudioTags(text: string): string[] {
  const tags: string[] = [];
  const push = (value: string) => {
    if (!tags.includes(value)) tags.push(value);
  };
  if (/\btrue-?hd\b/i.test(text)) push("TrueHD");
  if (/\batmos\b/i.test(text)) push("Atmos");
  if (/\bdts[ ._-]?hd[ ._-]?ma\b/i.test(text)) push("DTS-HD MA");
  else if (/\bdts[ ._-]?hd\b/i.test(text)) push("DTS-HD");
  if (/\bdts[ ._-]?x\b/i.test(text)) push("DTS X");
  else if (/\bdts\b/i.test(text)) push("DTS");
  if (/\b(?:dd\+|ddp|eac3)\b/i.test(text)) push("DD+");
  else if (/\b(?:dd|ac3)\b/i.test(text)) push("DD");
  if (/\baac\b/i.test(text)) push("AAC");
  if (/\bflac\b/i.test(text)) push("FLAC");
  if (/\bopus\b/i.test(text)) push("Opus");
  return tags;
}

function detectChannels(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/\b([1-8]\.[01])\b/g)) {
    if (!out.includes(match[1]!)) out.push(match[1]!);
  }
  return out;
}

function detectLanguages(text: string): string[] {
  const out: string[] = [];
  const map: Array<[RegExp, string]> = [
    [/\bmulti\b/i, "Multi"],
    [/\barabic\b|عربي|عربى/i, "Arabic"],
    [/\benglish\b|\beng\b/i, "English"],
    [/\bfrench\b|\bfre\b/i, "French"],
    [/\bturkish\b|\btur\b/i, "Turkish"],
    [/\bhindi\b|\bhin\b/i, "Hindi"],
    [/\bspanish\b|\bspa\b/i, "Spanish"],
  ];
  for (const [pattern, name] of map) {
    if (pattern.test(text) && !out.includes(name)) out.push(name);
  }
  return out;
}

function detectSize(text: string): number | undefined {
  const match = text.match(/(\d+(?:[.,]\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB)\b/i);
  if (!match) return undefined;
  const value = Number(match[1]!.replace(",", "."));
  if (!Number.isFinite(value)) return undefined;
  const unit = match[2]!.toLowerCase();
  const mult = unit.startsWith("t") ? 1024 ** 4 : unit.startsWith("g") ? 1024 ** 3 : 1024 ** 2;
  return Math.round(value * mult);
}

function detectBitrate(text: string): number | undefined {
  const match = text.match(/(\d+(?:[.,]\d+)?)\s*(Mbps|Mb\/s|Kbps|Kb\/s)\b/i);
  if (!match) return undefined;
  const value = Number(match[1]!.replace(",", "."));
  if (!Number.isFinite(value)) return undefined;
  return /^m/i.test(match[2]!) ? Math.round(value * 1_000_000) : Math.round(value * 1000);
}

function detectReleaseGroup(filename: string | null | undefined): string | undefined {
  if (!filename) return undefined;
  const match = filename.match(/-([A-Za-z0-9@_]{2,24})(?:\.[a-z0-9]{2,4})?$/i);
  if (!match?.[1]) return undefined;
  const group = match[1]!.replace(/\.$/, "");
  if (/^(?:mkv|mp4|avi|web|dl|rip)$/i.test(group)) return undefined;
  return group;
}

function detectSeasonEpisode(text: string): { season?: string; episode?: string; pack: boolean } {
  const match = text.match(/\bS(\d{1,2})(?:[ ._-]?E(\d{1,3}))?\b/i) ?? text.match(/\bSeason[ ._-]?(\d{1,2})\b/i);
  if (!match) return { pack: false };
  const season = `S${String(Number(match[1])).padStart(2, "0")}`;
  const episode = match[2] ? `E${String(Number(match[2])).padStart(2, "0")}` : undefined;
  return { season, episode, pack: !episode };
}

function detectAge(pubDate: string | undefined): { age?: string; ageHours?: number } {
  if (!pubDate) return {};
  const then = Date.parse(pubDate);
  if (!Number.isFinite(then)) return {};
  const hours = Math.max(0, (Date.now() - then) / 3_600_000);
  if (hours < 1) return { age: `${Math.max(1, Math.round(hours * 60))}m`, ageHours: hours };
  if (hours < 48) return { age: `${Math.round(hours)}h`, ageHours: hours };
  return { age: `${Math.round(hours / 24)}d`, ageHours: hours };
}

function extensionOf(filename: string): { container?: string; extension?: string } {
  const match = filename.match(/\.([a-z0-9]{2,4})$/i);
  if (!match?.[1]) return {};
  const ext = match[1].toLowerCase();
  if (!["mkv", "mp4", "avi", "mov", "wmv", "m4v", "ts", "webm", "iso"].includes(ext)) return {};
  return { container: ext, extension: `.${ext}` };
}

const TEMPLATE_CACHE = new Map<string, Node[]>();

function templateNodes(template: string): Node[] {
  const cached = TEMPLATE_CACHE.get(template);
  if (cached) return cached;
  const nodes = parseNodes(template).nodes;
  if (TEMPLATE_CACHE.size > 50) TEMPLATE_CACHE.clear();
  TEMPLATE_CACHE.set(template, nodes);
  return nodes;
}

function cleanRendered(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !line.includes(REMOVE_LINE))
    .map((line) => line.replace(/[\u200b-\u200f]/g, "").replace(/[ \t]+$/g, ""))
    .filter((line) => line.trim().length > 0);
  return lines.join("\n").trim();
}

function buildQuantumContext(
  config: Config,
  query: SearchQuery,
  contentType: MediaType,
  candidate: Candidate,
  options: { p2p?: boolean; durationSeconds?: number },
): Context {
  const text = [candidate.title, candidate.parsed.cleanTitle, candidate.description].filter(Boolean).join(" ");
  const parsed = candidate.parsed;
  const debrids = configuredDebrids(config);
  const hoster = candidate.hoster && candidate.hoster !== "generic" ? candidate.hoster : undefined;
  const hosterName = hoster ? hosterLabel(hoster) : undefined;
  const unlockers = hoster && hosterNeedsDebrid(hoster) ? hosterUnlockers(hoster, debrids) : [];
  const isUsenet = candidate.protocol === "nzb";
  // When the visitor has an Easynews account, NZB Atlas / Newznab releases are resolved through
  // Easynews first (even on TorBox plans without Usenet downloads), so label the backend truthfully.
  const usenetBackend = isUsenet ? (config.easynews ? "Easynews" : "Usenet") : undefined;
  const usenetId = isUsenet ? (config.easynews ? "easynews" : "usenet") : undefined;
  let provider = isUsenet ? undefined : candidate.cachedBy?.[0];
  if (!isUsenet) {
    if (!provider && (candidate.warming || candidate.protocol === "torrent") && debrids.length) provider = debrids[0];
    if (!provider && unlockers.length) provider = unlockers[0];
  }
  const cached = candidate.cachedBy?.length
    ? candidate.cachedBy.includes(provider as (typeof debrids)[number])
    : unlockers.length > 0;
  const hosterStatus =
    hoster && hosterNeedsDebrid(hoster)
      ? unlockers.length
        ? ""
        : hosterHasLogin(hoster, config)
          ? "login"
          : debrids.length
            ? "host login needed"
            : "needs debrid"
      : "";
  const message = hosterStatus || (candidate.warming ? "caching" : "");
  const usenetText = `${candidate.sourceId} ${candidate.sourceLabel} ${text}`;
  const streamType = options.p2p
    ? "p2p"
    : candidate.protocol === "nzb" || /\b(?:easynews|usenet|nzb)\b/i.test(usenetText)
      ? "usenet"
      : candidate.protocol === "torrent"
        ? provider
          ? "debrid"
          : "p2p"
        : hoster && provider
          ? "debrid"
          : "http";
  const resolution = parsed.quality ?? detectResolution(text);
  const quality = detectQuality(text) ?? mapSource(parsed.source);
  const encode = detectEncode(text) ?? mapCodec(parsed.codec);
  const visualTags = detectVisualTags(text);
  if (parsed.hdr && !visualTags.includes(parsed.hdr)) visualTags.push(parsed.hdr);
  const audioTags = detectAudioTags(text);
  if (parsed.audio) {
    const mapped = parsed.audio === "DD" && /\b(?:ddp|dd\+|eac3)\b/i.test(text) ? "DD+" : parsed.audio;
    if (mapped && !audioTags.includes(mapped) && !audioTags.some((tag) => tag.startsWith(mapped))) {
      audioTags.push(mapped);
    }
  }
  const audioChannels = detectChannels(text);
  const parsedLanguages = (parsed.languages ?? []).map((code) => languageName(code));
  if (parsed.multi && !parsedLanguages.includes("Multi")) parsedLanguages.push("Multi");
  for (const lang of detectLanguages(text)) {
    if (!parsedLanguages.includes(lang)) parsedLanguages.push(lang);
  }
  const size = candidate.size ?? detectSize(text);
  const durationSeconds =
    candidate.durationMinutes !== undefined ? candidate.durationMinutes * 60 : options.durationSeconds;
  const bitrate =
    detectBitrate(text) ?? (size && durationSeconds ? Math.round((size * 8) / durationSeconds) : undefined);
  const title = parsed.cleanTitle || parseReleaseTitle(candidate.title) || candidate.title;
  const year = parsed.year ?? candidate.year ?? query.year;
  const dateMatch = candidate.pubDate?.match(/^(\d{4}-\d{2}-\d{2})/);
  const releaseGroup = parsed.group ?? detectReleaseGroup(candidate.title);
  const ext = extensionOf(candidate.title);
  const seasonMatch = detectSeasonEpisode(candidate.title);
  const seasonNumber = query.season ?? parsed.season ?? seasonMatch.season;
  const episodeNumber = query.episode ?? parsed.episode ?? seasonMatch.episode;
  const formatSeason =
    typeof seasonNumber === "number" ? `S${String(seasonNumber).padStart(2, "0")}` : seasonMatch.season;
  const formatEpisode =
    typeof episodeNumber === "number" ? `E${String(episodeNumber).padStart(2, "0")}` : seasonMatch.episode;
  const seasonEpisode = formatSeason ? [formatSeason, ...(formatEpisode ? [formatEpisode] : [])] : [];
  const seasonPack = parsed.isPack === true || Boolean(formatSeason && !formatEpisode);
  const dubbed = parsed.multi === true || /\b(?:dubbed|dub|multi)\b/i.test(text);
  const subbed = parsed.multi === true || /\b(?:subbed|subs?|multi)\b/i.test(text);
  const platform = parsed.platform ?? detectPlatform(text);
  const filters = resolveFilters(config);
  const userLanguages = filters.languages.map((code) => languageName(code));
  const userSubtitles = [...userLanguages];
  const normalize = (list: string[]) => list.map((item) => item.toLowerCase());
  const uLanguages = parsedLanguages.filter((lang) =>
    normalize(userLanguages).some((pref) => lang.toLowerCase().includes(pref) || pref.includes(lang.toLowerCase())),
  );
  const uSubtitles = parsedLanguages.filter((lang) =>
    normalize(userSubtitles).some((pref) => lang.toLowerCase().includes(pref) || pref.includes(lang.toLowerCase())),
  );
  const smallCodes = (list: string[]) =>
    list.filter((lang) => lang.toLowerCase() !== "multi").map((lang) => lang.toLowerCase());
  const age = detectAge(candidate.pubDate);
  const addonName = config.name?.trim() || "Quantum";
  const indexer = hosterName ?? candidate.sourceLabel ?? detectIndexer(text) ?? undefined;
  const streamFields: Record<string, unknown> = {
    type: streamType,
    proxied: false,
    library: false,
    idMatched: false,
    preloading: candidate.warming === true,
    failovers: 0,
    indexer: indexer ?? undefined,
    message,
    infoHash: candidate.infoHash ?? undefined,
    filename: candidate.title,
    folderName: undefined,
    size: size ?? undefined,
    folderSize: undefined,
    bitrate: bitrate ?? undefined,
    duration: durationSeconds,
    container: ext.container ?? "",
    extension: ext.extension ?? undefined,
    quality: quality ?? undefined,
    resolution: resolution ?? undefined,
    visualTags,
    encode: encode ?? undefined,
    network: undefined,
    platform: platform ?? undefined,
    hasChapters: false,
    audioTags,
    audioChannels,
    audioTracks: [] as Track[],
    languages: parsedLanguages,
    languageEmojis: parsedLanguages.map((lang) => languageEmoji(lang)),
    languageCodes: parsedLanguages.map((lang) => languageCode(lang)),
    smallLanguageCodes: smallCodes(parsedLanguages),
    uLanguages,
    uLanguageEmojis: uLanguages.map((lang) => languageEmoji(lang)),
    uLanguageCodes: uLanguages.map((lang) => languageCode(lang)),
    uSmallLanguageCodes: smallCodes(uLanguages),
    dubbed,
    subtitles: [] as string[],
    subtitleEmojis: [] as string[],
    subtitleCodes: [] as string[],
    smallSubtitleCodes: [] as string[],
    uSubtitles,
    uSubtitleEmojis: uSubtitles.map((lang) => languageEmoji(lang)),
    uSubtitleCodes: uSubtitles.map((lang) => languageCode(lang)),
    uSmallSubtitleCodes: smallCodes(uSubtitles),
    subtitleTracks: [] as Track[],
    subbed,
    mediaInfoQuality: undefined,
    mediaInfoSource: undefined,
    title,
    year: year ?? undefined,
    country: undefined,
    date: dateMatch?.[1],
    releaseGroup: releaseGroup ?? undefined,
    site: undefined,
    editions: [] as string[],
    repack: false,
    proper: false,
    regraded: false,
    uncensored: /\buncensored\b/i.test(text),
    unrated: /\bunrated\b/i.test(text),
    upscaled: false,
    seasonPack,
    seasons: typeof seasonNumber === "number" ? [seasonNumber] : [],
    formattedSeasons: formatSeason,
    episodes: typeof episodeNumber === "number" ? [episodeNumber] : [],
    formattedEpisodes: formatEpisode,
    seasonEpisode,
    episodeTitle: undefined,
    seeders: candidate.seeders ?? detectSeeders(text),
    private: false,
    freeleech: false,
    age: age.age,
    ageHours: age.ageHours,
    seadex: false,
    seadexBest: false,
    regexMatched: undefined,
    rankedRegexMatched: [] as string[],
    regexScore: 0,
    nRegexScore: 0,
    seScore: 0,
    nSeScore: undefined,
    seMatched: undefined,
    rseMatched: [] as string[],
  };
  return {
    config: { addonName },
    stream: streamFields,
    service: {
      id: provider ?? usenetId,
      // Usenet releases are not cache-checked through a debrid provider; label their source
      // with the Easynews/Usenet badge instead of a misleading TorBox/Offcloud/RD badge.
      shortName: usenetBackend ?? (provider ? providerBadge(provider) : undefined),
      name: usenetBackend ?? provider ?? undefined,
      cached: provider ? cached : undefined,
    },
    addon: { name: addonName },
    metadata: {
      queryType: query.anime ? `anime.${contentType}` : contentType,
      type: contentType,
      isAnime: query.anime === true,
      title: query.title,
      year: query.year,
      season: query.season,
      episode: query.episode,
      episodeTitle: undefined,
      genres: [] as string[],
    },
    user: {
      languages: userLanguages,
      subtitles: userSubtitles,
      resolutions: [],
      qualities: [],
      visualTags: [],
      audioTags: [],
      audioChannels: [],
      encodes: [],
      streamTypes: [],
      releaseGroups: [],
      keywords: [],
    },
    tools: {
      newLine: "\n",
      removeLine: REMOVE_LINE,
    },
    debug: {
      json: JSON.stringify(candidate),
      jsonf: JSON.stringify(candidate, null, 2),
    },
  };
}

function detectIndexer(text: string): string | undefined {
  const known = [
    "Easynews",
    "Usenet",
    "NZB",
    "TorrentGalaxy",
    "Knaben",
    "TPB",
    "YTS",
    "EZTV",
    "Nyaa",
    "Torrentio",
    "Comet",
    "PirateBay",
    "1337x",
    "RARBG",
    "BitSearch",
    "Archive",
  ];
  const lower = text.toLowerCase();
  return known.find((name) => lower.includes(name.toLowerCase()));
}

function detectSeeders(text: string): number | undefined {
  const match = text.match(/(?:seeders?|seeds?|👤|👥)\s*[:·]?\s*(\d+)/i);
  return match?.[1] ? Number(match[1]) : undefined;
}

export interface FormattedStreamText {
  name: string;
  title: string;
}

/**
 * Renders the configured (or built-in English) AIOStreams-style templates for one candidate.
 * Falls back to the original texts when a template renders empty.
 */
export function formatStreamText(
  config: Config,
  query: SearchQuery,
  contentType: MediaType,
  candidate: Candidate,
  originalName: string,
  originalTitle: string,
  options: { p2p?: boolean; durationSeconds?: number } = {},
): FormattedStreamText {
  const nameTemplate = config.streamNameTemplate?.trim() || DEFAULT_STREAM_NAME_TEMPLATE;
  const descriptionTemplate = config.streamDescriptionTemplate?.trim() || DEFAULT_STREAM_DESCRIPTION_TEMPLATE;
  const ctx = buildQuantumContext(config, query, contentType, candidate, options);
  const renderedName = cleanRendered(renderNodes(templateNodes(nameTemplate), ctx));
  const renderedTitle = cleanRendered(renderNodes(templateNodes(descriptionTemplate), ctx));
  return {
    name: renderedName || originalName,
    title: renderedTitle || originalTitle,
  };
}
