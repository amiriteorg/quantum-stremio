import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { handleCatalog } from "../addon/catalog.js";
import type { PlayToken } from "../addon/stream.js";
import {
  ConfigError,
  adultEnabled,
  animeEnabled,
  configuredDebrids,
  decodeConfig,
  effectiveConfig,
  removeServerCredentials,
  resolveFilters,
  resolvePlayback,
  serializeConfig,
} from "../core/config.js";
import type { HttpClient } from "../core/http.js";
import { imageProxyUrl, previewProxyUrl } from "../core/images.js";
import { adultPosterRoute } from "./adult-art.js";
import { LANGUAGES, isLanguageCode, languageBadge } from "../core/languages.js";
import { detectAdultRelease, titleHasPhrase } from "../core/adult-detect.js";
import { seal, shortHash } from "../core/tokens.js";
import { parseReleaseName } from "../core/title.js";
import type {
  AddonMeta,
  Candidate,
  Config,
  DebridId,
  FiltersConfig,
  Logger,
  MediaType,
  ParsedRelease,
  Protocol,
  SearchQuery,
} from "../core/types.js";
import { buildMagnet, truncate, uniqueBy } from "../core/util.js";
import { createCache } from "../core/cache.js";
import { checkCachedForCandidates, createDebridProviders } from "../debrid/index.js";
import { providerBadge, providerLabel } from "../debrid/types.js";
import { scheduleWarmCache } from "../debrid/warm.js";
import { collectCandidates, type SearchContext } from "../pipeline/search.js";
import { hasHostPreview } from "../sources/hosters/previews.js";
import { hosterHasLogin, hosterLabel, hosterNeedsDebrid, hosterUnlockers } from "../sources/hosters/index.js";
import {
  entriesForMode,
  isAdultText,
  isSafeCandidate,
  isSafeIndexEntry,
  looksMainstream,
  modeFromCookie,
  type ContentMode,
} from "../sources/files/safety.js";
import { indexEntryTitle, isArchive, recentTitleKey, searchEntryTitle } from "../sources/files/index.js";
import {
  fileIndexOverview,
  filterFileIndex,
  normalizeFileUrl,
  searchFileIndex,
  type FileIndexEntry,
  type FileIndexState,
} from "../sources/files/index-store.js";
import { rankCandidates } from "../core/scoring.js";
import { posterQueryFor } from "./posters.js";
import { VERSION } from "../version.js";
import { isSealedSegment } from "../core/sealed-config.js";
import { isProfileSegment } from "../core/profiles.js";

export interface CompanionRefreshInfo {
  at: number;
  durationMs: number;
  added: number;
  sources: Array<{ name: string; found: number; errors: number; adult: boolean; error?: string }>;
}

export interface CompanionDeps {
  http: HttpClient;
  logger: Logger;
  envConfig: Config;
  publicConfig: Config;
  shareKeys: boolean;
  getIndex: () => Promise<FileIndexState>;
  lastRefresh?: () => CompanionRefreshInfo | undefined;
}

export interface CompanionItemPlayback {
  play?: string;
  download?: string;
  cloud?: string;
  cloudProvider?: string;
  cloudProviderLabel?: string;
  magnet?: string;
  pageUrl?: string;
  retryQuery?: string;
}

export interface CompanionSearchItem {
  id: string;
  title: string;
  protocol: Protocol;
  indexed: boolean;
  adult: boolean;
  source: string;
  sourceId: string;
  hoster: string | null;
  hosterLabel: string | null;
  site: string | null;
  extractor: string | null;
  tags: string[];
  performers: string[];
  quality: string | null;
  releaseSource: string | null;
  codec: string | null;
  audio: string | null;
  hdr: string | null;
  languages: string[];
  multi: boolean;
  langBadge: string | null;
  year: number | null;
  season: number | null;
  episode: number | null;
  size: number | null;
  seeders: number | null;
  peers: number | null;
  pubDate: string | null;
  addedAt: number | null;
  description: string | null;
  poster: string | null;
  cachedBy: DebridId[];
  warming: boolean;
  playable: boolean;
  locked: boolean;
  requiresAccount: boolean;
  reason: string | null;
  unlockers: string[];
  hostLogin: boolean;
  hostLoginLabel: string | null;
  playback: CompanionItemPlayback;
}

export interface CompanionFacet {
  value: string;
  label?: string;
  count: number;
}

export interface CompanionSearchResponse {
  query: {
    q: string;
    title: string;
    type: "all" | "movie" | "series";
    adult: boolean;
    season?: number;
    episode?: number;
    year?: number;
  };
  mode: ContentMode;
  sort: string;
  browse: boolean;
  indexOnly: boolean;
  offset: number;
  limit: number;
  count: number;
  total: number;
  hasMore: boolean;
  results: CompanionSearchItem[];
  facets: {
    protocols: CompanionFacet[];
    qualities: CompanionFacet[];
    languages: CompanionFacet[];
    codecs: CompanionFacet[];
    audio: CompanionFacet[];
    hdr: CompanionFacet[];
    hosters: CompanionFacet[];
    sites: CompanionFacet[];
    tags: CompanionFacet[];
    performers: CompanionFacet[];
    providers: CompanionFacet[];
  };
  index: { entries: number; updatedAt: number };
  tookMs: number;
}

interface InternalItem {
  candidate: Candidate;
  entry?: FileIndexEntry;
  indexed: boolean;
  isAdult: boolean;
  tags: string[];
  performers: string[];
  site?: string;
  displayTitle: string;
  parsed: ParsedRelease;
  timestamp: number;
}

interface CompanionSearchParams {
  q: string;
  title: string;
  type: "all" | "movie" | "series";
  season?: number;
  episode?: number;
  year?: number;
  adultMode: boolean;
  indexOnly: boolean;
  protocols: string[];
  qualities: string[];
  hdr?: "any" | "exclude" | "only";
  codecs: string[];
  audio: string[];
  lang?: string;
  hoster?: string;
  site?: string;
  tag?: string;
  performer?: string;
  cachedOnly: boolean;
  provider?: string;
  minSeeders?: number;
  minSizeMB?: number;
  maxSizeGB?: number;
  sort: "relevance" | "seeders" | "size" | "quality" | "newest";
  limit: number;
  offset: number;
}

const DISALLOWED_CFG = /[^A-Za-z0-9_.-]/;
const MAX_CFG_LENGTH = 16_000;
const QUALITY_ALIASES: Record<string, string> = {
  "4k": "2160p",
  uhd: "2160p",
  "2160": "2160p",
  "2160p": "2160p",
  "1080": "1080p",
  "1080p": "1080p",
  "720": "720p",
  "720p": "720p",
  "480": "480p",
  "480p": "480p",
  sd: "sd",
};
const USENET_PROVIDERS = new Set<DebridId>(["torbox", "offcloud"]);
const CLOUD_PROVIDERS = new Set<DebridId>(["torbox", "offcloud"]);
const MAX_BROWSE_SCAN = 5000;

function requestBaseUrl(config: Config, req: FastifyRequest): string {
  if (config.publicUrl) return config.publicUrl.replace(/\/+$/, "");
  const forwardedProto = req.headers["x-forwarded-proto"];
  const forwardedHost = req.headers["x-forwarded-host"];
  const proto =
    (typeof forwardedProto === "string" ? forwardedProto.split(",")[0]?.trim() : undefined) ?? (req.protocol || "http");
  const host =
    (typeof forwardedHost === "string" ? forwardedHost.split(",")[0]?.trim() : undefined) ??
    req.headers.host ??
    "localhost";
  return `${proto}://${host}`;
}

function rawQuery(value: unknown): string {
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === "string" ? first : "";
  }
  return typeof value === "string" ? value : "";
}

function queryString(value: unknown): string {
  return rawQuery(value).trim();
}

function queryCsv(value: unknown, max = 12): string[] {
  return [
    ...new Set(
      rawQuery(value)
        .split(",")
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].slice(0, max);
}

function queryNumber(value: unknown): number | undefined {
  const raw = queryString(value);
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function queryInt(value: unknown, min: number, max: number): number | undefined {
  const n = queryNumber(value);
  if (n === undefined) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function queryBool(value: unknown): boolean {
  const raw = queryString(value).toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function explicitMode(value: unknown): ContentMode | undefined {
  const raw = queryString(value).toLowerCase();
  if (raw === "1" || raw === "true") return "adult";
  if (raw === "0" || raw === "false") return "safe";
  return undefined;
}

function parseCfg(value: unknown): string {
  const raw = queryString(value);
  if (!raw || raw === "default") return "";
  if (raw.length > MAX_CFG_LENGTH || DISALLOWED_CFG.test(raw)) {
    throw new ConfigError("Invalid configuration segment");
  }
  return raw;
}

function resolveViewConfig(cfg: string, publicConfig: Config): Config {
  if (!cfg) return publicConfig;
  return effectiveConfig(decodeConfig(cfg), publicConfig);
}

function configFingerprint(config: Config): string {
  return createHash("sha256").update(serializeConfig(config)).digest("hex").slice(0, 24);
}

function normalizeQuality(value: string): string | undefined {
  return QUALITY_ALIASES[value.toLowerCase()];
}

function itemQualityKey(quality: string | undefined): string {
  if (quality === "2160p" || quality === "1080p" || quality === "720p") return quality;
  return "sd";
}

function languageMatches(parsed: Pick<ParsedRelease, "languages" | "multi">, wanted: string): boolean {
  if (wanted === "multi") return parsed.multi === true;
  const tags = parsed.languages ?? [];
  if (wanted === "en") return tags.includes("en") || (!tags.length && parsed.multi !== true);
  return tags.includes(wanted);
}

function filenameTitleFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    if (!/\.[a-z0-9]{2,4}$/i.test(name)) return undefined;
    const title = name
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      .replace(/[._+]+/g, " ")
      .replace(/-+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return title.length >= 3 ? title : undefined;
  } catch {
    return undefined;
  }
}

function posterRoute(base: string, releaseTitle: string): string | undefined {
  const q = posterQueryFor(releaseTitle);
  if (!q) return undefined;
  const params = new URLSearchParams({
    t: q.title,
    k: q.type,
    ...(q.year ? { y: String(q.year) } : {}),
  });
  return `${base}/files/poster?${params.toString()}`;
}

function parseSearchParams(req: FastifyRequest): CompanionSearchParams {
  const query = (req.query ?? {}) as Record<string, unknown>;
  const q = queryString(query.q).slice(0, 200);
  const mode = explicitMode(query.nsfw ?? query.adult) ?? modeFromCookie(req.headers.cookie);
  const adultMode = mode === "adult";
  const indexOnly = queryBool(query.indexOnly ?? query.index);
  let season = queryInt(query.season, 0, 99);
  let episode = queryInt(query.episode, 0, 999);
  const year = queryInt(query.year, 1888, 2100);
  let rawType = queryString(query.type).toLowerCase();
  let title = q;
  const sxe = q.match(/^(.*?)\bS(\d{1,2})[ ._-]?E(\d{1,3})\b(.*)$/i);
  if (sxe?.[1]?.trim()) {
    const head = sxe[1].trim();
    const tail = (sxe[4] ?? "")
      .replace(
        /\b(?:2160p?|4k|uhd|1080p?|720p?|480p?|hdr10\+?|hdr|dv|dolby[ .]?vision|remux|blu-?ray|web-?dl|webrip|x264|x265|h\.?264|h\.?265|hevc|av1|aac|ddp?\d*(?:[._]\d)?|atmos|proper|repack|extended|uncut)\b/gi,
        " ",
      )
      .trim();
    title = `${head}${tail ? ` ${tail}` : ""}`.trim();
    if (season === undefined) season = Number(sxe[2]);
    if (episode === undefined) episode = Number(sxe[3]);
    if (rawType !== "movie") rawType = "series";
  }
  const type: "all" | "movie" | "series" =
    season !== undefined || episode !== undefined
      ? "series"
      : rawType === "series"
        ? "series"
        : rawType === "movie"
          ? "movie"
          : "all";
  const rawHdr = queryString(query.hdr).toLowerCase();
  const hdr = rawHdr === "any" || rawHdr === "exclude" || rawHdr === "only" ? rawHdr : undefined;
  const rawSort = queryString(query.sort).toLowerCase();
  const sort: CompanionSearchParams["sort"] =
    rawSort === "seeders" || rawSort === "size" || rawSort === "quality" || rawSort === "newest"
      ? rawSort
      : "relevance";
  const rawLang = queryString(query.lang).toLowerCase();
  const lang = rawLang && (isLanguageCode(rawLang) || rawLang === "multi") ? rawLang : undefined;
  const qualities = queryCsv(query.quality)
    .map(normalizeQuality)
    .filter((quality): quality is string => Boolean(quality));
  return {
    q,
    title: title.slice(0, 200),
    type,
    ...(season !== undefined ? { season } : {}),
    ...(episode !== undefined ? { episode } : {}),
    ...(year !== undefined ? { year } : {}),
    adultMode,
    indexOnly,
    protocols: queryCsv(query.protocol),
    qualities: [...new Set(qualities)],
    ...(hdr ? { hdr } : {}),
    codecs: queryCsv(query.codec),
    audio: queryCsv(query.audio),
    ...(lang ? { lang } : {}),
    ...(queryString(query.hoster) ? { hoster: queryString(query.hoster).toLowerCase().slice(0, 64) } : {}),
    ...(queryString(query.site) ? { site: queryString(query.site).toLowerCase().slice(0, 80) } : {}),
    ...(queryString(query.tag) ? { tag: queryString(query.tag).toLowerCase().slice(0, 80) } : {}),
    ...(queryString(query.performer) ? { performer: queryString(query.performer).toLowerCase().slice(0, 80) } : {}),
    cachedOnly: queryBool(query.cached ?? query.cachedOnly),
    ...(queryString(query.provider) ? { provider: queryString(query.provider).toLowerCase() } : {}),
    ...(() => {
      const minSeeders = queryInt(query.minSeeders, 0, 1_000_000);
      return minSeeders !== undefined ? { minSeeders } : {};
    })(),
    ...(() => {
      const minSize = queryNumber(query.minSizeMB);
      return minSize !== undefined ? { minSizeMB: Math.max(0, Math.min(10_000_000, minSize)) } : {};
    })(),
    ...(() => {
      const maxSize = queryNumber(query.maxSizeGB);
      return maxSize !== undefined ? { maxSizeGB: Math.max(0.001, Math.min(10_000, maxSize)) } : {};
    })(),
    sort,
    limit: queryInt(query.limit, 1, 100) ?? 40,
    offset: queryInt(query.offset, 0, 1000) ?? 0,
  };
}

function buildInternalItem(
  candidate: Candidate,
  entry: FileIndexEntry | undefined,
  indexed: boolean,
  adultMode: boolean,
): InternalItem {
  const parsed = candidate.parsed;
  const adultish = Boolean(
    candidate.adult ||
      parsed.adult ||
      (entry && !isSafeIndexEntry(entry)) ||
      candidate.hoster === "porndd" ||
      candidate.hoster === "bunkr",
  );
  const detected = adultish ? detectAdultRelease(candidate.title) : { tags: [] as string[] };
  const tags = [...new Set([...(candidate.tags ?? []), ...detected.tags])].slice(0, 12);
  const site = candidate.site ?? detected.studio;
  const timelineStamp = entry?.addedAt ?? (candidate.pubDate ? Date.parse(candidate.pubDate) || 0 : 0);
  const isAdult =
    adultish || isAdultText(candidate.title, candidate.sourceLabel) || (!adultMode && !isSafeCandidate(candidate));
  return {
    candidate,
    ...(entry ? { entry } : {}),
    indexed,
    isAdult,
    tags,
    performers: candidate.performers ?? [],
    ...(site ? { site } : {}),
    displayTitle: candidate.title,
    parsed,
    timestamp: timelineStamp,
  };
}

function entryToInternalItem(entry: FileIndexEntry, queryTitle: string | undefined, adultMode: boolean): InternalItem {
  const displayTitle = queryTitle ? searchEntryTitle(entry, queryTitle) : indexEntryTitle(entry) || entry.title;
  const parsed = parseReleaseName(displayTitle);
  const candidate: Candidate = {
    key: `web:${entry.url}`,
    title: displayTitle,
    parsed,
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: entry.url,
    hoster: entry.hoster,
    webExtractor: entry.hoster,
    ...(isSafeIndexEntry(entry) ? {} : { adult: true }),
  };
  return buildInternalItem(candidate, entry, true, adultMode);
}

function protocolMatches(item: InternalItem, tokens: readonly string[]): boolean {
  if (!tokens.length) return true;
  const c = item.candidate;
  for (const token of tokens) {
    if (token === "torrent" && c.protocol === "torrent") return true;
    if (token === "nzb" && c.protocol === "nzb") return true;
    if (token === "web" && c.protocol === "web") return true;
    if (token === "files" && (item.indexed || Boolean(c.hoster))) return true;
    if (token === "index" && item.indexed) return true;
    if (token === "live" && !item.indexed) return true;
    if (token === "tube" && c.protocol === "web" && !item.indexed && !c.hoster) return true;
    if (token === "direct" && c.direct === true) return true;
    if (token === "library" && c.sourceId === "library") return true;
  }
  return false;
}

function passesFilters(item: InternalItem, params: CompanionSearchParams): boolean {
  const c = item.candidate;
  const p = item.parsed;
  if (!protocolMatches(item, params.protocols)) return false;
  if (params.qualities.length && !params.qualities.includes(itemQualityKey(p.quality))) return false;
  if (params.hdr === "exclude" && p.hdr) return false;
  if (params.hdr === "only" && !p.hdr) return false;
  if (params.codecs.length) {
    const codec = (p.codec ?? "").toLowerCase();
    if (!codec || !params.codecs.includes(codec)) return false;
  }
  if (params.audio.length) {
    const audio = (p.audio ?? "").toLowerCase();
    if (
      !audio ||
      !params.audio.some(
        (wanted) => audio === wanted || audio.replace(/[^a-z0-9]/g, "") === wanted.replace(/[^a-z0-9]/g, ""),
      )
    )
      return false;
  }
  if (params.lang && !languageMatches(p, params.lang)) return false;
  if (params.hoster && (c.hoster ?? "").toLowerCase() !== params.hoster) return false;
  if (params.site && (item.site ?? "").toLowerCase() !== params.site) return false;
  if (params.tag) {
    const wanted = params.tag;
    const tagHit = item.tags.some((tag) => tag.toLowerCase() === wanted) || titleHasPhrase(item.displayTitle, wanted);
    if (!tagHit) return false;
  }
  if (params.performer) {
    const wanted = params.performer;
    const performerHit =
      item.performers.some((performer) => performer.toLowerCase() === wanted) ||
      titleHasPhrase(item.displayTitle, wanted);
    if (!performerHit) return false;
  }
  if (params.cachedOnly && c.protocol !== "web" && !c.cachedBy?.length) return false;
  if (params.provider && !(c.cachedBy ?? []).includes(params.provider as DebridId)) return false;
  if (params.minSeeders !== undefined && c.protocol === "torrent" && (c.seeders ?? 0) < params.minSeeders) return false;
  if (params.minSizeMB !== undefined && c.size !== undefined && c.size > 0 && c.size < params.minSizeMB * 1_000_000)
    return false;
  if (params.maxSizeGB !== undefined && c.size !== undefined && c.size > 0 && c.size > params.maxSizeGB * 1_000_000_000)
    return false;
  if (params.year !== undefined && p.year !== undefined && Math.abs(p.year - params.year) > 1) return false;
  if (params.season !== undefined || params.episode !== undefined) {
    if (params.season !== undefined && p.season !== params.season) return false;
    if (params.episode !== undefined && p.episode !== params.episode) return false;
  }
  return true;
}

function sortInternalItems(
  items: InternalItem[],
  sort: CompanionSearchParams["sort"],
  qualityOrder: string[],
): InternalItem[] {
  if (sort === "relevance") return items;
  const qualityRank = (quality: string | undefined): number => {
    if (!quality) return qualityOrder.length + 1;
    const index = qualityOrder.indexOf(quality);
    return index >= 0 ? index : qualityOrder.length;
  };
  const copy = [...items];
  copy.sort((a, b) => {
    if (sort === "seeders") {
      const diff = (b.candidate.seeders ?? -1) - (a.candidate.seeders ?? -1);
      if (diff !== 0) return diff;
      return (b.candidate.size ?? 0) - (a.candidate.size ?? 0);
    }
    if (sort === "size") {
      const diff = (b.candidate.size ?? -1) - (a.candidate.size ?? -1);
      if (diff !== 0) return diff;
      return (b.candidate.seeders ?? -1) - (a.candidate.seeders ?? -1);
    }
    if (sort === "quality") {
      const diff = qualityRank(a.parsed.quality) - qualityRank(b.parsed.quality);
      if (diff !== 0) return diff;
      return (b.candidate.seeders ?? -1) - (a.candidate.seeders ?? -1);
    }
    const diff = b.timestamp - a.timestamp;
    if (diff !== 0) return diff;
    return (b.candidate.size ?? 0) - (a.candidate.size ?? 0);
  });
  return copy;
}

function buildFacets(items: InternalItem[]): CompanionSearchResponse["facets"] {
  const buckets = new Map<string, Map<string, number>>();
  const inc = (group: string, value: string | undefined | null) => {
    if (!value) return;
    let map = buckets.get(group);
    if (!map) {
      map = new Map();
      buckets.set(group, map);
    }
    map.set(value, (map.get(value) ?? 0) + 1);
  };
  for (const item of items) {
    const p = item.parsed;
    inc("protocols", item.candidate.protocol);
    inc("qualities", itemQualityKey(p.quality));
    inc("codecs", p.codec);
    inc("audio", p.audio);
    inc("hdr", p.hdr);
    for (const language of p.languages ?? []) inc("languages", language);
    if (p.multi) inc("languages", "multi");
    if (item.candidate.hoster) inc("hosters", item.candidate.hoster);
    if (item.site) inc("sites", item.site);
    for (const tag of item.tags) inc("tags", tag);
    for (const performer of item.performers) inc("performers", performer);
    for (const provider of item.candidate.cachedBy ?? []) inc("providers", provider);
  }
  const top = (group: string, label?: (value: string) => string, max = 12): CompanionFacet[] => {
    const map = buckets.get(group);
    if (!map) return [];
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, max)
      .map(([value, count]) => ({
        value,
        ...(label ? { label: label(value) } : {}),
        count,
      }));
  };
  return {
    protocols: top("protocols"),
    qualities: top("qualities"),
    languages: top("languages", (code) => (code === "multi" ? "Multi" : code.toUpperCase())),
    codecs: top("codecs"),
    audio: top("audio"),
    hdr: top("hdr"),
    hosters: top("hosters", (id) => hosterLabel(id)),
    sites: top("sites"),
    tags: top("tags", undefined, 20),
    performers: top("performers", undefined, 16),
    providers: top("providers", (id) => providerLabel(id as DebridId)),
  };
}

function posterForInternalItem(base: string, item: InternalItem): string | undefined {
  const c = item.candidate;
  if (item.entry) {
    if (item.entry.image || hasHostPreview(item.entry.url)) {
      return previewProxyUrl(base, item.entry.url, item.entry.image, item.isAdult ? "adult" : undefined);
    }
    if (item.isAdult) return `${base}/assets/adult-cover.png`;
    if (looksMainstream(item.displayTitle)) return posterRoute(base, item.displayTitle);
    return undefined;
  }
  if (c.protocol === "web") {
    if (c.poster) {
      if (c.poster.startsWith(`${base}/`)) return c.poster;
      if (c.webUrl && (c.hoster || hasHostPreview(c.webUrl))) {
        return previewProxyUrl(base, c.webUrl, c.poster, item.isAdult ? "adult" : undefined);
      }
      const proxied = imageProxyUrl(base, c.poster);
      if (proxied) return proxied;
    }
    if (c.webUrl && c.hoster && hasHostPreview(c.webUrl)) {
      return previewProxyUrl(base, c.webUrl, undefined, item.isAdult ? "adult" : undefined);
    }
    if (item.isAdult) return `${base}/assets/adult-cover.png`;
    if (looksMainstream(item.displayTitle)) return posterRoute(base, item.displayTitle);
    return undefined;
  }
  if (c.poster) {
    const proxied = imageProxyUrl(base, c.poster);
    if (proxied) return proxied;
  }
  if (item.isAdult) return adultPosterRoute(base, item.displayTitle);
  if (looksMainstream(item.displayTitle)) return posterRoute(base, item.displayTitle);
  return undefined;
}

function serializeItem(
  item: InternalItem,
  viewConfig: Config,
  base: string,
  tokenQuery: SearchQuery,
  opts: {
    playbackDownloads: boolean;
    torrentProvider: boolean;
    usenetProvider: boolean;
    cloudProvider?: DebridId;
  },
): CompanionSearchItem {
  const c = item.candidate;
  const p = item.parsed;
  const configured = configuredDebrids(viewConfig);
  const unlockers = c.hoster ? hosterUnlockers(c.hoster, configured) : [];
  const needsDebrid = Boolean(c.hoster && hosterNeedsDebrid(c.hoster));
  const hostLogin = Boolean(c.hoster && hosterHasLogin(c.hoster, viewConfig));
  let playable = false;
  let locked = false;
  let requiresAccount = false;
  let reason: string | null = null;
  if (c.protocol === "torrent") {
    playable = opts.torrentProvider && Boolean(c.infoHash || c.magnet);
    if (!playable) {
      requiresAccount = !opts.torrentProvider;
      reason = opts.torrentProvider
        ? "This torrent has no usable info hash"
        : "Add a debrid account to play torrents in the companion app (or copy the magnet)";
    }
  } else if (c.protocol === "nzb") {
    playable = opts.usenetProvider;
    if (!playable) {
      requiresAccount = true;
      reason = "Usenet needs TorBox or Offcloud configured";
    }
  } else if (needsDebrid && unlockers.length === 0 && !hostLogin) {
    locked = true;
    requiresAccount = true;
    const label = hosterLabel(c.hoster);
    reason = configured.length
      ? `${label} is not included in your debrid accounts — open the host page or add a ${label} login`
      : `${label} needs a debrid account or host login`;
  } else {
    playable = true;
  }

  const playback: CompanionItemPlayback = {};
  if (playable) {
    playback.play = `${base}/p/${seal({ c: viewConfig, k: c, q: tokenQuery, m: "s" } satisfies PlayToken)}`;
    if (opts.playbackDownloads) {
      playback.download = `${base}/d/${seal({ c: viewConfig, k: c, q: tokenQuery, m: "d" } satisfies PlayToken)}`;
      if (
        opts.cloudProvider &&
        c.protocol === "web" &&
        c.webUrl &&
        (!c.hoster || c.hoster === "porndd") &&
        c.webdav !== true &&
        (Boolean(c.webExtractor) || c.direct === true)
      ) {
        playback.cloud = `${base}/c/${seal({ c: viewConfig, k: c, q: tokenQuery, m: "c" } satisfies PlayToken)}`;
        playback.cloudProvider = opts.cloudProvider;
        playback.cloudProviderLabel = providerLabel(opts.cloudProvider);
      }
    }
  }
  const magnet =
    c.protocol === "torrent" && (c.magnet || c.infoHash)
      ? (c.magnet ?? buildMagnet(c.infoHash as string, item.displayTitle))
      : undefined;
  if (magnet) playback.magnet = magnet;
  if (c.protocol === "web" && c.webUrl && c.webdav !== true && (c.hoster || c.webExtractor || c.direct)) {
    playback.pageUrl = c.webUrl;
  }
  if (locked && c.hoster && c.webUrl) {
    const fromFile = filenameTitleFromUrl(c.webUrl);
    if (fromFile && fromFile.toLowerCase() !== item.displayTitle.toLowerCase()) playback.retryQuery = fromFile;
  }

  return {
    id: shortHash(c.key, 12),
    title: item.displayTitle,
    protocol: c.protocol,
    indexed: item.indexed,
    adult: item.isAdult,
    source: c.sourceLabel,
    sourceId: c.sourceId,
    hoster: c.hoster ?? null,
    hosterLabel: c.hoster ? hosterLabel(c.hoster) : null,
    site: item.site ?? null,
    extractor: c.webExtractor ?? null,
    tags: item.tags,
    performers: item.performers,
    quality: p.quality ?? null,
    releaseSource: p.source ?? null,
    codec: p.codec ?? null,
    audio: p.audio ?? null,
    hdr: p.hdr ?? null,
    languages: p.languages ?? [],
    multi: p.multi === true,
    langBadge: languageBadge(p) || null,
    year: p.year ?? c.year ?? null,
    season: p.season ?? c.season ?? null,
    episode: p.episode ?? c.episode ?? null,
    size: c.size ?? null,
    seeders: c.seeders ?? null,
    peers: c.peers ?? null,
    pubDate: c.pubDate ?? null,
    addedAt: item.entry?.addedAt ?? null,
    description: c.description ? truncate(c.description, 300) : null,
    poster: posterForInternalItem(base, item) ?? null,
    cachedBy: c.cachedBy ?? [],
    warming: c.warming === true,
    playable,
    locked,
    requiresAccount,
    reason,
    unlockers: unlockers.map(providerBadge),
    hostLogin,
    hostLoginLabel: hostLogin && c.hoster ? hosterLabel(c.hoster) : null,
    playback,
  };
}

export interface CompanionHomeItem {
  id: string;
  name: string;
  type: MediaType;
  poster?: string;
  year?: string;
  releaseInfo?: string;
  adult?: boolean;
}

export interface CompanionHomeRow {
  id: string;
  title: string;
  subtitle?: string;
  items: CompanionHomeItem[];
}

function metaToHomeItem(meta: AddonMeta, adult = false): CompanionHomeItem {
  return {
    id: meta.id,
    name: meta.name,
    type: meta.type,
    ...(meta.poster ? { poster: meta.poster } : {}),
    ...(meta.year ? { year: meta.year } : {}),
    ...(meta.releaseInfo ? { releaseInfo: meta.releaseInfo } : {}),
    ...(adult || meta.behaviorHints?.adult === true ? { adult: true } : {}),
  };
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function entryHomeItem(base: string, entry: FileIndexEntry, adult: boolean): CompanionHomeItem | undefined {
  const name = (indexEntryTitle(entry) || entry.title).trim();
  if (!name) return undefined;
  const parsed = parseReleaseName(name);
  let poster: string | undefined;
  if (entry.image || hasHostPreview(entry.url)) {
    poster = previewProxyUrl(base, entry.url, entry.image, adult ? "adult" : undefined);
  } else if (adult) {
    poster = `${base}/assets/adult-cover.png`;
  } else if (looksMainstream(name)) {
    poster = posterRoute(base, name);
  }
  return {
    id: shortHash(entry.url, 12),
    name,
    type: parsed.season !== undefined || parsed.episode !== undefined ? "series" : "movie",
    ...(poster ? { poster } : {}),
    ...(parsed.year ? { year: String(parsed.year) } : {}),
    ...(parsed.quality ? { releaseInfo: parsed.quality } : {}),
    ...(adult ? { adult: true } : {}),
  };
}

function recentFileItems(base: string, entries: FileIndexEntry[], adult: boolean, limit = 18): CompanionHomeItem[] {
  const sorted = entries.slice().sort((a, b) => b.addedAt - a.addedAt || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  const seen = new Set<string>();
  const out: CompanionHomeItem[] = [];
  for (const entry of sorted) {
    if (isArchive(entry)) continue;
    const name = (indexEntryTitle(entry) || entry.title).trim();
    if (name.length < 2) continue;
    const key = recentTitleKey(name) || name.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const item = entryHomeItem(base, entry, adult);
    if (!item) continue;
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

export function registerCompanionApi(app: FastifyInstance, deps: CompanionDeps): void {
  const searchCache = createCache<CompanionSearchResponse>({ max: 160, ttlMs: 45_000 });
  const homeCache = createCache<{ rows: CompanionHomeRow[]; generatedAt: number }>({
    max: 60,
    ttlMs: 5 * 60_000,
  });

  const jsonHeaders = (reply: FastifyReply) => {
    reply
      .header("cache-control", "no-store")
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer")
      .header("x-robots-tag", "noindex, nofollow");
  };

  app.get("/api/app/bootstrap", async (req, reply) => {
    jsonHeaders(reply);
    const query = (req.query ?? {}) as Record<string, unknown>;
    let cfg: string;
    let viewConfig: Config;
    try {
      cfg = parseCfg(query.cfg);
      viewConfig = resolveViewConfig(cfg, deps.publicConfig);
    } catch (error) {
      reply.code(400);
      return reply.send({
        error: error instanceof ConfigError ? error.message : "These addon settings could not be read",
      });
    }
    const base = requestBaseUrl(viewConfig, req);
    const state = await deps.getIndex();
    const overview = fileIndexOverview(state.entries);
    const own = removeServerCredentials(viewConfig, deps.envConfig);
    const ownProviders = new Set(configuredDebrids({ ...viewConfig, debrid: own.debrid }));
    const providers = configuredDebrids(viewConfig).map((id) => ({
      id,
      label: providerLabel(id),
      badge: providerBadge(id),
      usenet: USENET_PROVIDERS.has(id),
      own: ownProviders.has(id),
    }));
    const hosterChips = Object.entries(overview.hosts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 60)
      .map(([id, count]) => ({ id, label: hosterLabel(id), count }));
    const addonBase = cfg ? `${base}/${cfg}` : base;
    const manifestUrl = `${addonBase}/manifest.json`;
    const installUrl = `stremio://${manifestUrl.replace(/^https?:\/\//, "")}`;
    const files = resolveFilters(viewConfig);
    const playback = resolvePlayback(viewConfig);
    const loginHosters = Object.keys(viewConfig.files?.hosters ?? {})
      .filter((id) => hosterHasLogin(id, viewConfig))
      .map((id) => ({ id, label: hosterLabel(id) }));
    const refresh = deps.lastRefresh?.();
    return reply.send({
      version: VERSION,
      baseUrl: base,
      shareServerKeys: deps.shareKeys,
      config: {
        valid: true,
        name: viewConfig.name ?? null,
        sealed: cfg ? isSealedSegment(cfg) : false,
        profile: cfg ? isProfileSegment(cfg) : false,
        hasCfg: Boolean(cfg),
        providers,
        indexers: {
          newznab: viewConfig.newznab?.length ?? 0,
          torznab: viewConfig.torznab?.length ?? 0,
          prowlarr: Boolean(viewConfig.prowlarr),
        },
        easynews: Boolean(viewConfig.easynews),
        library: viewConfig.library === true,
        adultEnabled: adultEnabled(viewConfig),
        animeEnabled: animeEnabled(viewConfig),
        files: {
          enabled: viewConfig.files?.enabled !== false,
          catalog: viewConfig.files?.catalogs === true,
          hosters: loginHosters,
          feeds: viewConfig.files?.feeds?.length ?? 0,
          webdav: Boolean(viewConfig.files?.webdav),
        },
        filters: files,
        playback,
      },
      index: {
        entries: state.entries.length,
        safe: entriesForMode(state.entries, "safe").length,
        updatedAt: state.updatedAt,
        hosts: hosterChips,
        hostCount: Object.keys(overview.hosts).length,
        sources: overview.sources,
        ...(refresh ? { lastRefresh: refresh } : {}),
      },
      links: {
        appUrl: cfg ? `${base}/app/${cfg}` : `${base}/app`,
        manifestUrl,
        installUrl,
        configureUrl: `${addonBase}/configure`,
        filesUrl: `${base}/files${cfg ? `?cfg=${encodeURIComponent(cfg)}` : ""}`,
        statusUrl: `${base}/status`,
        privacyUrl: `${base}/privacy`,
      },
      languages: [...LANGUAGES]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((language) => ({ code: language.code, name: language.name })),
    });
  });

  app.get("/api/app/home", async (req, reply) => {
    jsonHeaders(reply);
    const query = (req.query ?? {}) as Record<string, unknown>;
    let cfg: string;
    let viewConfig: Config;
    try {
      cfg = parseCfg(query.cfg);
      viewConfig = resolveViewConfig(cfg, deps.publicConfig);
    } catch (error) {
      reply.code(400);
      return reply.send({
        error: error instanceof ConfigError ? error.message : "These addon settings could not be read",
      });
    }
    const adult =
      explicitMode(query.nsfw ?? query.adult) === "adult" ||
      (queryString(query.nsfw) === "" && modeFromCookie(req.headers.cookie) === "adult");
    const base = requestBaseUrl(viewConfig, req);
    const cacheId = createHash("sha256")
      .update(`${configFingerprint(viewConfig)}|${base}|${adult ? "adult" : "safe"}`)
      .digest("hex");
    const cached = homeCache.get(cacheId);
    if (cached) {
      reply.header("x-quantum-cache", "hit");
      return reply.send(cached);
    }
    const ctx = {
      http: deps.http,
      logger: deps.logger.child({ route: "app-home" }),
      baseUrl: base,
      ...(req.ip ? { clientIp: req.ip } : {}),
    };
    const catalogRow = async (
      type: MediaType,
      id: string,
      title: string,
      subtitle: string | undefined,
      adultRow = false,
    ): Promise<CompanionHomeRow | undefined> => {
      try {
        const res = await withTimeout(handleCatalog(viewConfig, type, id, { skip: 0 }, ctx), 6_500, { metas: [] });
        const items = res.metas.slice(0, 18).map((meta) => metaToHomeItem(meta, adultRow));
        if (!items.length) return undefined;
        return { id, title, ...(subtitle ? { subtitle } : {}), items };
      } catch (error) {
        deps.logger.debug({ err: String(error), catalog: id }, "companion home row failed");
        return undefined;
      }
    };
    const state = await deps.getIndex();
    const own = removeServerCredentials(viewConfig, deps.envConfig);
    const hasOwnDebrid = configuredDebrids({ ...viewConfig, debrid: own.debrid }).length > 0;
    const jobs: Array<Promise<CompanionHomeRow | undefined>> = [
      catalogRow("movie", "quantum-movies-discover", "Trending movies", "Popular films right now"),
      catalogRow("series", "quantum-series-discover", "Trending series", "Popular shows right now"),
    ];
    if (animeEnabled(viewConfig)) {
      jobs.push(catalogRow("series", "quantum-anime-trending", "Trending anime", "AniList seasonal picks"));
    }
    if (viewConfig.library === true && hasOwnDebrid) {
      jobs.push(
        (async () => {
          try {
            const [movies, shows] = await Promise.all([
              withTimeout(handleCatalog(viewConfig, "movie", "quantum-library", { skip: 0 }, ctx), 6_500, {
                metas: [],
              }),
              withTimeout(handleCatalog(viewConfig, "series", "quantum-library", { skip: 0 }, ctx), 6_500, {
                metas: [],
              }),
            ]);
            const seen = new Set<string>();
            const items: CompanionHomeItem[] = [];
            for (const meta of [...movies.metas, ...shows.metas]) {
              if (seen.has(meta.id)) continue;
              if (!adult && (meta.behaviorHints?.adult === true || isAdultText(meta.name))) continue;
              seen.add(meta.id);
              items.push(metaToHomeItem(meta, adult && meta.behaviorHints?.adult === true));
              if (items.length >= 18) break;
            }
            return items.length
              ? { id: "library", title: "Your debrid library", subtitle: "Already in your account", items }
              : undefined;
          } catch (error) {
            deps.logger.debug({ err: String(error) }, "companion home library row failed");
            return undefined;
          }
        })(),
      );
    }
    const safeEntries = entriesForMode(state.entries, "safe");
    const safeFiles = recentFileItems(base, safeEntries, false);
    if (safeFiles.length) {
      jobs.push(
        Promise.resolve({
          id: "new-files",
          title: "New files",
          subtitle: "Fresh links in the hoster index",
          items: safeFiles,
        }),
      );
    }
    if (adult) {
      const adultOnly = entriesForMode(state.entries, "adult").filter((entry) => !isSafeIndexEntry(entry));
      const adultFiles = recentFileItems(base, adultOnly, true);
      if (adultFiles.length) {
        jobs.push(
          Promise.resolve({
            id: "new-adult-files",
            title: "New adult files",
            subtitle: "18+ hoster index",
            items: adultFiles,
          }),
        );
      }
    }
    const rows = (await Promise.all(jobs)).filter((row): row is CompanionHomeRow => Boolean(row));
    const payload = { rows, generatedAt: Date.now() };
    homeCache.set(cacheId, payload);
    return reply.send(payload);
  });

  app.get("/api/app/search", async (req, reply) => {
    jsonHeaders(reply);
    const started = performance.now();
    const raw = (req.query ?? {}) as Record<string, unknown>;
    let cfg: string;
    let viewConfig: Config;
    try {
      cfg = parseCfg(raw.cfg);
      viewConfig = resolveViewConfig(cfg, deps.publicConfig);
    } catch (error) {
      reply.code(400);
      return reply.send({
        error: error instanceof ConfigError ? error.message : "These addon settings could not be read",
      });
    }
    const params = parseSearchParams(req);
    const base = requestBaseUrl(viewConfig, req);
    const cacheId = createHash("sha256")
      .update(`${configFingerprint(viewConfig)}|${base}|${JSON.stringify(params)}`)
      .digest("hex");
    const cached = searchCache.get(cacheId);
    if (cached) {
      reply.header("x-quantum-cache", "hit");
      return reply.send(cached);
    }

    const mode: ContentMode = params.adultMode ? "adult" : "safe";
    const state = await deps.getIndex();
    const visible = entriesForMode(state.entries, mode).filter((entry) => !isArchive(entry));
    const baseFilters = resolveFilters(viewConfig);
    const searchFilters: Required<FiltersConfig> = {
      ...baseFilters,
      maxResults: 0,
      ...(params.minSizeMB !== undefined ? { minSizeMB: params.minSizeMB } : {}),
      ...(params.maxSizeGB !== undefined ? { maxSizeGB: params.maxSizeGB } : {}),
      ...(params.minSeeders !== undefined ? { minSeeders: params.minSeeders } : {}),
      ...(params.cachedOnly ? { requireCached: true } : {}),
      ...(params.hdr === "exclude"
        ? { excludeHdr: true }
        : params.hdr === "any" || params.hdr === "only"
          ? { excludeHdr: false }
          : {}),
    };
    const searchConfig: Config = {
      ...viewConfig,
      filters: searchFilters,
      files: { ...(viewConfig.files ?? {}), streams: false },
    };
    const browse = params.q.length === 0;
    const extraTerms = [
      ...(params.site ? [params.site] : []),
      ...(params.performer ? [params.performer] : []),
      ...(params.tag ? [params.tag] : []),
    ];
    const tokenQuery: SearchQuery = {
      type:
        params.type === "series" || params.season !== undefined || params.episode !== undefined ? "series" : "movie",
      title: params.title,
      ...(params.year !== undefined ? { year: params.year } : {}),
      ...(params.season !== undefined ? { season: params.season } : {}),
      ...(params.episode !== undefined ? { episode: params.episode } : {}),
    };

    let liveItems: InternalItem[] = [];
    if (!browse && !params.indexOnly && params.title) {
      const ctx: SearchContext = {
        http: deps.http,
        logger: deps.logger.child({ route: "app-search" }),
        baseUrl: base,
        ...(req.ip ? { clientIp: req.ip } : {}),
      };
      const mainQuery: SearchQuery = {
        ...tokenQuery,
        adult: false,
        ...(extraTerms.length ? { extraTerms } : {}),
      };
      const jobs: Array<Promise<Candidate[]>> = [
        collectCandidates(searchConfig, mainQuery, ctx, { allTypes: params.type === "all" }),
      ];
      if (params.adultMode) {
        jobs.push(
          collectCandidates(searchConfig, { ...mainQuery, adult: true }, ctx, {
            allTypes: params.type === "all",
          }),
        );
      }
      const settled = await Promise.allSettled(jobs);
      const collected: Candidate[] = [];
      for (const result of settled) {
        if (result.status === "fulfilled") collected.push(...result.value);
        else deps.logger.debug({ err: String(result.reason) }, "companion search source group failed");
      }
      const unique = uniqueBy(collected, (candidate) => candidate.key);
      const visibleCandidates = params.adultMode ? unique : unique.filter((candidate) => isSafeCandidate(candidate));
      const providers = createDebridProviders(searchConfig);
      if (providers.length && visibleCandidates.length) {
        await checkCachedForCandidates(
          visibleCandidates,
          providers,
          searchConfig,
          {
            http: deps.http,
            logger: deps.logger.child({ route: "app-cache" }),
            key: "",
            baseUrl: base,
            ...(req.ip ? { clientIp: req.ip } : {}),
          },
          searchFilters.cacheCheckTimeoutMs,
        );
      }
      const rankQuery: SearchQuery = {
        ...tokenQuery,
        adult: false,
        ...(extraTerms.length ? { extraTerms } : {}),
      };
      const ranked = rankCandidates(visibleCandidates, rankQuery, searchConfig, searchFilters);
      if (ranked.length && params.title) scheduleWarmCache(searchConfig, ranked, ctx);
      liveItems = ranked.map((candidate) => buildInternalItem(candidate, undefined, false, params.adultMode));
    }

    const seenUrls = new Set<string>();
    for (const item of liveItems) {
      const url = item.candidate.webUrl ? normalizeFileUrl(item.candidate.webUrl) : undefined;
      if (url) seenUrls.add(url);
    }
    const singleQuality = params.qualities.length === 1 ? params.qualities[0] : undefined;
    const storeQuality =
      singleQuality === "sd" ? "sd" : singleQuality && singleQuality !== "sd" ? singleQuality : undefined;
    const kindFilter =
      params.type === "movie" ? ("movie" as const) : params.type === "series" ? ("series" as const) : undefined;
    const indexItems: InternalItem[] = [];
    if (browse) {
      const hosterFiltered = params.hoster ? visible.filter((entry) => entry.hoster === params.hoster) : visible;
      const filtered = filterFileIndex(hosterFiltered, {
        ...(storeQuality ? { quality: storeQuality } : {}),
        ...(kindFilter ? { kind: kindFilter } : {}),
        ...(params.lang ? { lang: params.lang } : {}),
      });
      const sorted = filtered
        .slice()
        .sort((a, b) => b.addedAt - a.addedAt || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
      const need = params.offset + params.limit + 1;
      let scanned = 0;
      for (const entry of sorted) {
        if (scanned >= MAX_BROWSE_SCAN) break;
        scanned += 1;
        const item = entryToInternalItem(entry, undefined, params.adultMode);
        if (!passesFilters(item, params)) continue;
        indexItems.push(item);
        if (indexItems.length >= need) break;
      }
    } else if (params.title) {
      const limitIdx = Math.min(500, Math.max(offsetPlus(params) + 120, 160));
      const hits = searchFileIndex(visible, params.title, {
        limit: limitIdx,
        dedupe: true,
        ...(params.hoster ? { hoster: params.hoster } : {}),
        ...(storeQuality ? { quality: storeQuality } : {}),
        ...(kindFilter ? { kind: kindFilter } : {}),
        ...(params.lang ? { lang: params.lang } : {}),
      });
      for (const entry of hits) {
        const url = normalizeFileUrl(entry.url);
        if (url && seenUrls.has(url)) continue;
        indexItems.push(entryToInternalItem(entry, params.title, params.adultMode));
      }
    }

    let combined = [...liveItems, ...indexItems].filter((item) => passesFilters(item, params));
    combined = sortInternalItems(combined, params.sort, baseFilters.qualities);
    const total = combined.length;
    const pageItems = combined.slice(params.offset, params.offset + params.limit);
    const hasMore = total > params.offset + params.limit;

    const playback = resolvePlayback(viewConfig);
    const providerList = createDebridProviders(viewConfig);
    const torrentProvider = providerList.some((provider) => provider.supportsTorrent);
    const usenetProvider = providerList.some((provider) => provider.supportsUsenet);
    const cloudProvider = configuredDebrids(viewConfig).find((id) => CLOUD_PROVIDERS.has(id));
    const serialized = pageItems.map((item) =>
      serializeItem(
        item,
        viewConfig,
        base,
        {
          ...tokenQuery,
          ...(item.isAdult ? { adult: true } : {}),
        },
        {
          playbackDownloads: playback.downloads,
          torrentProvider,
          usenetProvider,
          ...(cloudProvider ? { cloudProvider } : {}),
        },
      ),
    );
    const response: CompanionSearchResponse = {
      query: {
        q: params.q,
        title: params.title,
        type: params.type,
        adult: params.adultMode,
        ...(params.season !== undefined ? { season: params.season } : {}),
        ...(params.episode !== undefined ? { episode: params.episode } : {}),
        ...(params.year !== undefined ? { year: params.year } : {}),
      },
      mode,
      sort: params.sort,
      browse,
      indexOnly: params.indexOnly,
      offset: params.offset,
      limit: params.limit,
      count: serialized.length,
      total,
      hasMore,
      results: serialized,
      facets: buildFacets(combined),
      index: { entries: state.entries.length, updatedAt: state.updatedAt },
      tookMs: Math.round(performance.now() - started),
    };
    searchCache.set(cacheId, response, params.adultMode ? 30_000 : 60_000);
    reply.header("x-quantum-cache", "miss");
    return reply.send(response);
  });
}

function offsetPlus(params: { offset: number; limit: number }): number {
  return params.offset + params.limit;
}
