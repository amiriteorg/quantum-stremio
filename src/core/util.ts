import type { CachedFile, Candidate, SearchQuery } from "./types.js";

const VIDEO_EXTENSIONS = new Set([
  "mkv",
  "mp4",
  "m4v",
  "avi",
  "mov",
  "wmv",
  "flv",
  "webm",
  "mpg",
  "mpeg",
  "ts",
  "m2ts",
  "iso",
  "vob",
  "ogv",
  "divx",
]);

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await fn(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return out;
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function parseSize(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(/^([\d.,]+)\s*(b|kb|kib|mb|mib|gb|gib|tb|tib)?$/i);
  if (!match) return undefined;
  const n = Number((match[1] ?? "").replace(/,/g, ""));
  if (!Number.isFinite(n)) return undefined;
  const unit = (match[2] ?? "b").toLowerCase();
  const scale: Record<string, number> = {
    b: 1,
    kb: 1000,
    kib: 1024,
    mb: 1000 ** 2,
    mib: 1024 ** 2,
    gb: 1000 ** 3,
    gib: 1024 ** 3,
    tb: 1000 ** 4,
    tib: 1024 ** 4,
  };
  return Math.round(n * (scale[unit] ?? 1));
}

export function parseDate(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value !== "string" || !value.trim()) return undefined;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 1e9) {
    return asNumber > 1e12 ? asNumber : asNumber * 1000;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function extensionOf(name: string): string {
  const clean = name.split(/[?#]/)[0] ?? name;
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : "";
}

export function isVideoFile(name: string): boolean {
  return VIDEO_EXTENSIONS.has(extensionOf(name));
}

/** These hosts expose folders and still images alongside individual videos. */
export function nonVideoLink(hoster: string | undefined, url: string, title: string): boolean {
  if (hoster === "bunkr" && /^https?:\/\/[^/]+\/(?:a|i)\//i.test(url)) return true;
  if (hoster === "mega" && /^https?:\/\/[^/]+\/folder\//i.test(url)) return true;
  const still = /\.(?:jpe?g|png|gif|webp|avif|pdf|srt|vtt|nfo|txt)(?:\.html?)?(?:[?#]|$)/i;
  return still.test(title) || still.test(url);
}

export function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, "");
}

export function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32ToHex(input: string): string | undefined {
  const clean = input.toUpperCase().replace(/=+$/, "");
  if (clean.length !== 32) return undefined;
  let bits = "";
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) return undefined;
    bits += index.toString(2).padStart(5, "0");
  }
  let hex = "";
  for (let i = 0; i + 4 <= bits.length; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex.slice(0, 40);
}

/** Accepts hex or base32 info hashes, returns lowercase 40-char hex. */
export function normalizeHash(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^[a-f0-9]{40}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^[A-Z2-7]{32}$/i.test(trimmed)) return base32ToHex(trimmed);
  const fromMagnet = extractHashFromMagnet(trimmed);
  return fromMagnet;
}

export function extractHashFromMagnet(magnet: string): string | undefined {
  const match = magnet.match(/urn:btih:([a-zA-Z0-9]+)/);
  return match?.[1] ? normalizeHash(match[1]) : undefined;
}

export function buildMagnet(hash: string, name?: string, trackers: string[] = []): string {
  const params = new URLSearchParams();
  if (name) params.set("dn", name);
  const defaults = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
  ];
  for (const tracker of [...trackers, ...defaults].slice(0, 12)) {
    params.append("tr", tracker);
  }
  return `magnet:?xt=urn:btih:${hash}&${params.toString()}`;
}

export function trackersFromMagnet(magnet: string | undefined): string[] {
  if (!magnet) return [];
  const queryStart = magnet.indexOf("?");
  if (queryStart < 0) return [];
  const params = new URLSearchParams(magnet.slice(queryStart + 1));
  return params.getAll("tr");
}

export function uniqueBy<T>(items: T[], key: (item: T) => string | undefined): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/** Decode the HTML entities that upstream titles and thumbnails frequently carry. */
export function decodeHtmlEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value
    .replace(/&#(\d+);/g, (_match, code: string) => {
      const point = Number(code);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : _match;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => {
      const point = Number.parseInt(code, 16);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : _match;
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export interface PickedFile {
  file: CachedFile;
  index: number;
}

/**
 * Choose the video file a user meant. Handles season packs, episode packs and
 * multi-file adult scenes. Falls back to the largest video.
 */
export function pickVideoFile(
  files: CachedFile[],
  query?: Pick<SearchQuery, "season" | "episode" | "title">,
): PickedFile | undefined {
  if (!files.length) return undefined;
  const indexed = files.map((file, index) => ({ file, index }));
  const videos = indexed.filter(({ file }) => isVideoFile(file.name) || isVideoFile(file.id ? String(file.id) : ""));
  const pool = videos.length ? videos : indexed;
  if (!query || (query.season === undefined && query.episode === undefined)) {
    return [...pool].sort((a, b) => (b.file.size ?? 0) - (a.file.size ?? 0))[0];
  }
  const wantSeason = query.season;
  const wantEpisode = query.episode;
  const scored = pool.map((entry) => {
    const name = entry.file.name.toLowerCase();
    let score = 0;
    if (wantSeason !== undefined) {
      const seasonPatterns = [
        new RegExp(`s0*${wantSeason}(?:e|\\b)`, "i"),
        new RegExp(`season[ ._-]*0*${wantSeason}\\b`, "i"),
        new RegExp(`\\b0*${wantSeason}x\\d`, "i"),
      ];
      if (seasonPatterns.some((re) => re.test(name))) score += 25;
    }
    if (wantSeason !== undefined && wantEpisode !== undefined) {
      const episodePatterns = [
        new RegExp(`s0*${wantSeason}e0*${wantEpisode}\\b`, "i"),
        new RegExp(`\\b0*${wantSeason}x0*${wantEpisode}\\b`, "i"),
        new RegExp(`episode[ ._-]*0*${wantEpisode}\\b`, "i"),
      ];
      if (episodePatterns.some((re) => re.test(name))) score += 60;
      const anyEpisode = name.match(/(?:s\d{1,2}e|(\d{1,2})x)(\d{1,3})/i);
      if (anyEpisode) {
        const found = Number(anyEpisode[2]);
        if (found === wantEpisode) score += 30;
        else score -= 20;
      }
    }
    if (/sample/i.test(name)) score -= 35;
    if (/\.(nfo|srt|sub|idx|txt|jpg|png)$/i.test(name)) score -= 20;
    score += Math.min(10, Math.log10(Math.max(1, entry.file.size ?? 1)) * 1.5);
    return { ...entry, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0];
}

export function displayFilename(candidate: Candidate): string {
  if (candidate.protocol === "torrent" && candidate.infoHash) {
    return candidate.title;
  }
  return candidate.title;
}

export function streamKey(candidate: Candidate): string {
  return (
    candidate.infoHash ??
    candidate.nzbUrl ??
    candidate.webUrl ??
    `${candidate.sourceId}:${candidate.title}:${candidate.size ?? 0}`
  );
}

export function sortByQuality<T extends { parsed: { quality?: string } }>(items: T[], order: string[]): T[] {
  const rank = new Map(order.map((q, i) => [q, i]));
  return [...items].sort((a, b) => {
    const aRank = rank.get(a.parsed.quality ?? "") ?? order.length + 1;
    const bRank = rank.get(b.parsed.quality ?? "") ?? order.length + 1;
    return aRank - bRank;
  });
}
