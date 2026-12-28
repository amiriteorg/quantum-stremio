import {
  DEBRID_IDS,
  type AdultConfig,
  type Config,
  type DebridId,
  type DebridKeys,
  type FileHosterConfig,
  type FileIndexConfig,
  type FileIndexPage,
  type FiltersConfig,
  type FilesConfig,
  type NewznabIndexerConfig,
  type PlaybackConfig,
  type EasynewsConfig,
  type ArabP2PConfig,
  type ListCatalogConfig,
  type ListKeys,
  type ProwlarrConfig,
  type RssFeedConfig,
  type TorrentSourcesConfig,
  type TorznabIndexerConfig,
  type TmdbConfig,
  type TvdbConfig,
  type WebAdultConfig,
  type WebdavConfig,
} from "./types.js";
import { isLanguageCode } from "./languages.js";
import { parseListRef } from "../meta/lists.js";
import { isSealedSegment, openSealedConfig } from "./sealed-config.js";
import { isProfileSegment, profileSealed } from "./profiles.js";

export const CONFIG_VERSION = 1;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const DEFAULT_DEBRID_ORDER: DebridId[] = [
  "realdebrid",
  "torbox",
  "alldebrid",
  "debridlink",
  "premiumize",
  "offcloud",
];

export const DEFAULT_TORRENT_SOURCES: Required<TorrentSourcesConfig> = {
  apibay: true,
  knaben: true,
  torrentscsv: true,
  bitsearch: true,
  yts: true,
  eztv: true,
  nyaa: true,
  archive: true,
};

export const DEFAULT_FILTERS: Required<FiltersConfig> = {
  maxResults: 50,
  maxPerSource: 40,
  minSeeders: 1,
  minSizeMB: 40,
  maxSizeGB: 200,
  qualities: ["2160p", "1080p", "720p", "480p"],
  excludeCam: true,
  exclude3d: true,
  excludeHdr: false,
  maxPerResolution: 0,
  languages: [],
  languagesOnly: false,
  requireCached: false,
  cacheCheckTimeoutMs: 1500,
};

/** Per-source candidate ceiling used when the visitor asks for unbounded results (0). */
export const UNBOUNDED_SOURCE_LIMIT = 500;

export const DEFAULT_PLAYBACK: Required<PlaybackConfig> = {
  downloads: true,
  proxy: "auto",
  resolveTimeoutMs: 75000,
  p2pFallback: false,
  prefetchNext: false,
  autoCache: false,
  autoCacheLimit: 4,
};

export const ADULT_SITES = [
  "pornhub",
  "xvideos",
  "xhamster",
  "spankbang",
  "xnxx",
  "hqporner",
  "motherless",
  "redtube",
  "youporn",
  "txxx",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown, max = 4096): string | undefined {
  if (typeof value !== "string") return undefined;
  const out = value.trim();
  if (!out) return undefined;
  return out.slice(0, max);
}

function cleanKey(value: unknown): string | undefined {
  const out = cleanString(value, 512);
  if (!out) return undefined;
  // Keys are opaque but must not contain whitespace-only nonsense.
  return out.replace(/\s+/g, "");
}

function cleanUrl(value: unknown, name: string): string | undefined {
  const raw = cleanString(value, 2048);
  if (!raw) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError(`${name} must be a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError(`${name} must use http or https`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

function cleanBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function cleanNumber(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function cleanStringArray(value: unknown, maxItems = 20, maxLen = 64): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .map((v) => cleanString(v, maxLen))
    .filter((v): v is string => Boolean(v))
    .slice(0, maxItems);
  return out.length ? out : undefined;
}

function cleanQualities(value: unknown): string[] | undefined {
  const list = cleanStringArray(value, 8, 12);
  if (!list) return undefined;
  return list
    .map((q) =>
      q
        .toLowerCase()
        .replace(/p$/, "")
        .replace(/[^a-z0-9]/g, ""),
    )
    .map((q) => (q === "4k" ? "2160p" : /^\d+$/.test(q) ? `${q}p` : `${q}p`))
    .filter((q, i, all) => all.indexOf(q) === i);
}

function normalizeDebrid(raw: unknown): DebridKeys {
  if (!isRecord(raw)) return {};
  const out: DebridKeys = {};
  for (const id of DEBRID_IDS) {
    const key = cleanKey(raw[id]);
    if (key) out[id] = key;
  }
  return out;
}

function normalizeOrder(raw: unknown, configured: DebridId[]): DebridId[] {
  const requested = Array.isArray(raw)
    ? raw.filter((id): id is DebridId => typeof id === "string" && (DEBRID_IDS as readonly string[]).includes(id))
    : [];
  const order = [...new Set([...requested, ...DEFAULT_DEBRID_ORDER])];
  const configuredSet = new Set(configured);
  return order.filter((id) => configuredSet.has(id));
}

function normalizeTorrent(raw: unknown): TorrentSourcesConfig {
  if (!isRecord(raw)) return {};
  const out: TorrentSourcesConfig = {};
  for (const id of Object.keys(DEFAULT_TORRENT_SOURCES) as Array<keyof TorrentSourcesConfig>) {
    const value = cleanBool(raw[id]);
    if (value !== undefined && value !== DEFAULT_TORRENT_SOURCES[id]) out[id] = value;
  }
  return out;
}

function normalizeNewznab(raw: unknown): NewznabIndexerConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NewznabIndexerConfig[] = [];
  for (const entry of raw.slice(0, 25)) {
    if (!isRecord(entry)) continue;
    const name = cleanString(entry.name, 64);
    const url = cleanUrl(entry.url, "Indexer URL");
    const key = cleanKey(entry.key);
    if (!url || !key) continue;
    const categories = Array.isArray(entry.categories)
      ? entry.categories
          .map((c) => cleanNumber(c, 1, 999_999))
          .filter((c): c is number => c !== undefined)
          .slice(0, 20)
      : undefined;
    out.push({
      name: name || new URL(url).hostname,
      url,
      key,
      ...(categories?.length ? { categories } : {}),
    });
  }
  return out.length ? out : undefined;
}

function normalizeTorznab(raw: unknown): TorznabIndexerConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TorznabIndexerConfig[] = [];
  for (const entry of raw.slice(0, 25)) {
    if (!isRecord(entry)) continue;
    const name = cleanString(entry.name, 64);
    const url = cleanUrl(entry.url, "Torznab URL");
    const key = cleanKey(entry.key);
    if (!url || !key) continue;
    const categories = Array.isArray(entry.categories)
      ? entry.categories
          .map((c) => cleanNumber(c, 1, 999_999))
          .filter((c): c is number => c !== undefined)
          .slice(0, 20)
      : undefined;
    out.push({
      name: name || new URL(url).hostname,
      url,
      key,
      ...(categories?.length ? { categories } : {}),
    });
  }
  return out.length ? out : undefined;
}

function normalizeAnime(raw: unknown): Config["anime"] {
  if (!isRecord(raw)) return undefined;
  const enabled = cleanBool(raw.enabled);
  const showInMain = cleanBool(raw.showInMain);
  if (enabled === undefined && showInMain === undefined) return undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(showInMain !== undefined ? { showInMain } : {}),
  };
}

function normalizeLists(raw: unknown): ListCatalogConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ListCatalogConfig[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!isRecord(item)) continue;
    const source = item.source === "trakt" || item.source === "mdblist" ? item.source : undefined;
    const ref = source ? parseListRef(source, cleanString(item.id, 300) ?? "") : undefined;
    if (!source || !ref) continue;
    const name = cleanString(item.name, 60);
    if (!out.some((existing) => existing.source === source && existing.id === ref))
      out.push({ source, id: ref, ...(name ? { name } : {}) });
  }
  return out.length ? out : undefined;
}

function normalizeListKeys(raw: unknown): ListKeys | undefined {
  if (!isRecord(raw)) return undefined;
  const trakt = cleanKey(raw.trakt);
  const mdblist = cleanKey(raw.mdblist);
  return trakt || mdblist ? { ...(trakt ? { trakt } : {}), ...(mdblist ? { mdblist } : {}) } : undefined;
}

function normalizeEasynews(raw: unknown): EasynewsConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const username = cleanString(raw.username, 128);
  const password = cleanString(raw.password, 256);
  return username && password ? { username, password } : undefined;
}

function normalizeArabP2P(raw: unknown): ArabP2PConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const username = cleanString(raw.username, 128);
  const password = cleanString(raw.password, 256);
  return username && password ? { username, password } : undefined;
}

function normalizeTmdb(raw: unknown): TmdbConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const apiKey = cleanKey(raw.apiKey);
  return apiKey ? { apiKey } : undefined;
}

function normalizeTvdb(raw: unknown): TvdbConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const apiKey = cleanKey(raw.apiKey);
  const pin = cleanKey(raw.pin);
  return apiKey ? { apiKey, ...(pin ? { pin } : {}) } : undefined;
}

function normalizeProwlarr(raw: unknown): ProwlarrConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const url = cleanUrl(raw.url, "Prowlarr URL");
  const key = cleanKey(raw.key);
  if (!url || !key) return undefined;
  const indexerIds = Array.isArray(raw.indexerIds)
    ? raw.indexerIds
        .map((v) => cleanNumber(v, 1, 999_999))
        .filter((v): v is number => v !== undefined)
        .slice(0, 50)
    : undefined;
  return { url, key, ...(indexerIds?.length ? { indexerIds } : {}) };
}

function normalizeWeb(raw: unknown): WebAdultConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const enabled = cleanBool(raw.enabled);
  // An explicit array is the visitor's site selection; [] means no tube sites at all.
  const sites = Array.isArray(raw.sites)
    ? [
        ...new Set(
          (cleanStringArray(raw.sites, 20, 32) ?? [])
            .map((s) => s.toLowerCase())
            .filter((s) => ADULT_SITES.includes(s)),
        ),
      ]
    : undefined;
  const maxPerSite = cleanNumber(raw.maxPerSite, 1, 30);
  if (enabled === undefined && sites === undefined && maxPerSite === undefined) return undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(sites !== undefined ? { sites } : {}),
    ...(maxPerSite !== undefined ? { maxPerSite } : {}),
  };
}

function normalizeAdult(raw: unknown): AdultConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const enabled = cleanBool(raw.enabled);
  const tpdb = cleanKey(raw.tpdb);
  const fansdb = cleanKey(raw.fansdb);
  const discreet = cleanBool(raw.discreet);
  const showInMain = cleanBool(raw.showInMain);
  let stashdb: AdultConfig["stashdb"];
  if (isRecord(raw.stashdb)) {
    const url = cleanUrl(raw.stashdb.url, "StashDB URL");
    const key = cleanKey(raw.stashdb.key);
    if (url || key) stashdb = { ...(url ? { url } : {}), ...(key ? { key } : {}) };
  }
  const web = normalizeWeb(raw.web);
  if (
    !tpdb &&
    !fansdb &&
    !stashdb &&
    !web &&
    discreet === undefined &&
    showInMain === undefined &&
    enabled === undefined
  )
    return undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(tpdb ? { tpdb } : {}),
    ...(fansdb ? { fansdb } : {}),
    ...(stashdb ? { stashdb } : {}),
    ...(web ? { web } : {}),
    ...(discreet !== undefined ? { discreet } : {}),
    ...(showInMain !== undefined ? { showInMain } : {}),
  };
}

function normalizeFiles(raw: unknown): FilesConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const enabled = cleanBool(raw.enabled);
  const catalogs = cleanBool(raw.catalogs);
  const porndd = cleanBool(raw.porndd);
  const smg = cleanBool(raw.smg);
  const streams = cleanBool(raw.streams);
  const smgCookie = cleanString(raw.smgCookie, 4096);
  const smgForums = Array.isArray(raw.smgForums)
    ? raw.smgForums
        .map((id) => cleanNumber(id, 1, 999_999))
        .filter((id): id is number => id !== undefined)
        .slice(0, 25)
    : undefined;
  const maxLinks = cleanNumber(raw.maxLinks, 1, 20);

  let feeds: RssFeedConfig[] | undefined;
  if (Array.isArray(raw.feeds)) {
    const out: RssFeedConfig[] = [];
    for (const entry of raw.feeds.slice(0, 25)) {
      if (!isRecord(entry)) continue;
      const url = cleanUrl(entry.url, "RSS feed URL");
      if (!url) continue;
      const adult = cleanBool(entry.adult);
      const type = entry.type === "series" || entry.type === "movie" ? entry.type : undefined;
      out.push({
        name: cleanString(entry.name, 48) ?? new URL(url).hostname,
        url,
        ...(adult !== undefined ? { adult } : {}),
        ...(type ? { type } : {}),
      });
    }
    if (out.length) feeds = out;
  }

  let hosters: FileHosterConfig | undefined;
  if (isRecord(raw.hosters)) {
    const h = raw.hosters;
    const filejoker = isRecord(h.filejoker)
      ? {
          ...(cleanKey(h.filejoker.apiKey) ? { apiKey: cleanKey(h.filejoker.apiKey) } : {}),
          ...(cleanString(h.filejoker.user, 200) ? { user: cleanString(h.filejoker.user, 200) } : {}),
          ...(cleanString(h.filejoker.password, 200) ? { password: cleanString(h.filejoker.password, 200) } : {}),
          ...(cleanString(h.filejoker.cookie, 4096) ? { cookie: cleanString(h.filejoker.cookie, 4096) } : {}),
        }
      : undefined;
    const k2s = isRecord(h.keep2share)
      ? {
          ...(cleanString(h.keep2share.user, 200) ? { user: cleanString(h.keep2share.user, 200) } : {}),
          ...(cleanString(h.keep2share.password, 200) ? { password: cleanString(h.keep2share.password, 200) } : {}),
        }
      : undefined;
    const tez = isRecord(h.tezfiles)
      ? {
          ...(cleanString(h.tezfiles.user, 200) ? { user: cleanString(h.tezfiles.user, 200) } : {}),
          ...(cleanString(h.tezfiles.password, 200) ? { password: cleanString(h.tezfiles.password, 200) } : {}),
        }
      : undefined;
    const gofileToken = isRecord(h.gofile) ? cleanKey(h.gofile.token) : undefined;
    if ((filejoker && Object.keys(filejoker).length) || k2s || tez || gofileToken) {
      hosters = {
        ...(filejoker && Object.keys(filejoker).length ? { filejoker } : {}),
        ...(k2s && Object.keys(k2s).length ? { keep2share: k2s } : {}),
        ...(tez && Object.keys(tez).length ? { tezfiles: tez } : {}),
        ...(gofileToken ? { gofile: { token: gofileToken } } : {}),
      };
    }
  }

  let index: FileIndexConfig | undefined;
  if (isRecord(raw.index)) {
    const idxEnabled = cleanBool(raw.index.enabled);
    const refreshHours = cleanNumber(raw.index.refreshHours, 0, 168);
    let pages: FileIndexPage[] | undefined;
    if (Array.isArray(raw.index.pages)) {
      const out: FileIndexPage[] = [];
      for (const entry of raw.index.pages.slice(0, 20)) {
        if (!isRecord(entry)) continue;
        const url = cleanUrl(entry.url, "Index page URL");
        if (!url) continue;
        const count = cleanNumber(entry.pages, 1, 50);
        const follow = cleanBool(entry.follow);
        const step = cleanNumber(entry.step, 1, 500);
        out.push({
          name: cleanString(entry.name, 48) ?? new URL(url).hostname,
          // URL parsing percent-encodes braces in paths; keep the {page}/{offset} templates usable.
          url: url.replace(/%7B(page|offset)%7D/gi, "{$1}"),
          ...(count && count > 1 ? { pages: count } : {}),
          ...(step ? { step } : {}),
          ...(follow !== undefined ? { follow } : {}),
        });
      }
      if (out.length) pages = out;
    }
    const dorks = Array.isArray(raw.index.dorks)
      ? raw.index.dorks
          .map((dork) => cleanString(dork, 200))
          .filter((dork): dork is string => Boolean(dork))
          .slice(0, 40)
      : undefined;
    const search =
      raw.index.search === "google" ||
      raw.index.search === "brave" ||
      raw.index.search === "brave_api" ||
      raw.index.search === "searx"
        ? raw.index.search
        : undefined;
    const maxResultsPerDork = cleanNumber(raw.index.maxResultsPerDork, 1, 50);
    if (
      idxEnabled !== undefined ||
      refreshHours !== undefined ||
      pages ||
      dorks?.length ||
      search !== undefined ||
      maxResultsPerDork !== undefined
    ) {
      index = {
        ...(idxEnabled !== undefined ? { enabled: idxEnabled } : {}),
        ...(refreshHours !== undefined ? { refreshHours } : {}),
        ...(pages ? { pages } : {}),
        ...(dorks?.length ? { dorks } : {}),
        ...(search !== undefined ? { search } : {}),
        ...(maxResultsPerDork !== undefined ? { maxResultsPerDork } : {}),
      };
    }
  }

  let webdav: WebdavConfig | undefined;
  if (isRecord(raw.webdav)) {
    const url = cleanUrl(raw.webdav.url, "WebDAV folder URL");
    const user = cleanString(raw.webdav.user, 200);
    const password = cleanString(raw.webdav.password, 200);
    const name = cleanString(raw.webdav.name, 32);
    if (url && user && password) {
      webdav = { url: url.replace(/\/+$/, ""), user, password, ...(name ? { name } : {}) };
    }
  }

  if (
    enabled === undefined &&
    catalogs === undefined &&
    porndd === undefined &&
    streams === undefined &&
    smg === undefined &&
    !smgCookie &&
    !smgForums?.length &&
    !feeds &&
    !hosters &&
    !index &&
    !webdav &&
    maxLinks === undefined
  ) {
    return undefined;
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(catalogs !== undefined ? { catalogs } : {}),
    ...(porndd !== undefined ? { porndd } : {}),
    ...(streams !== undefined ? { streams } : {}),
    ...(smg !== undefined ? { smg } : {}),
    ...(smgCookie ? { smgCookie } : {}),
    ...(smgForums?.length ? { smgForums } : {}),
    ...(feeds ? { feeds } : {}),
    ...(hosters ? { hosters } : {}),
    ...(index ? { index } : {}),
    ...(webdav ? { webdav } : {}),
    ...(maxLinks !== undefined ? { maxLinks } : {}),
  };
}

function normalizeFilters(raw: unknown): FiltersConfig {
  if (!isRecord(raw)) return {};
  const out: FiltersConfig = {};
  const maxResults = cleanNumber(raw.maxResults, 0, 1000);
  const maxPerSource = cleanNumber(raw.maxPerSource, 0, 1000);
  const minSeeders = cleanNumber(raw.minSeeders, 0, 100_000);
  const minSizeMB = cleanNumber(raw.minSizeMB, 0, 100_000);
  const maxSizeGB = cleanNumber(raw.maxSizeGB, 1, 2000);
  const qualities = cleanQualities(raw.qualities);
  const excludeCam = cleanBool(raw.excludeCam);
  const exclude3d = cleanBool(raw.exclude3d);
  const excludeHdr = cleanBool(raw.excludeHdr);
  const maxPerResolution = cleanNumber(raw.maxPerResolution, 0, 50);
  const languages = cleanStringArray(raw.languages, 4, 8)
    ?.map((code) => code.toLowerCase())
    .filter((code, i, all) => isLanguageCode(code) && all.indexOf(code) === i);
  const languagesOnly = cleanBool(raw.languagesOnly);
  const requireCached = cleanBool(raw.requireCached);
  const cacheCheckTimeoutMs = cleanNumber(raw.cacheCheckTimeoutMs, 250, 15_000);
  if (maxResults !== undefined) out.maxResults = maxResults;
  if (maxPerSource !== undefined) out.maxPerSource = maxPerSource;
  if (minSeeders !== undefined) out.minSeeders = minSeeders;
  if (minSizeMB !== undefined) out.minSizeMB = minSizeMB;
  if (maxSizeGB !== undefined) out.maxSizeGB = maxSizeGB;
  if (qualities) out.qualities = qualities;
  if (excludeCam !== undefined) out.excludeCam = excludeCam;
  if (exclude3d !== undefined) out.exclude3d = exclude3d;
  if (excludeHdr !== undefined) out.excludeHdr = excludeHdr;
  if (maxPerResolution !== undefined) out.maxPerResolution = maxPerResolution;
  if (languages?.length) out.languages = languages;
  if (languagesOnly !== undefined) out.languagesOnly = languagesOnly;
  if (requireCached !== undefined) out.requireCached = requireCached;
  if (cacheCheckTimeoutMs !== undefined) out.cacheCheckTimeoutMs = cacheCheckTimeoutMs;
  return out;
}

function normalizePlayback(raw: unknown): PlaybackConfig {
  if (!isRecord(raw)) return {};
  const downloads = cleanBool(raw.downloads);
  const proxy = raw.proxy === "auto" || raw.proxy === "always" || raw.proxy === "never" ? raw.proxy : undefined;
  const resolveTimeoutMs = cleanNumber(raw.resolveTimeoutMs, 5_000, 300_000);
  const p2pFallback = cleanBool(raw.p2pFallback);
  const prefetchNext = cleanBool(raw.prefetchNext);
  const autoCache = cleanBool(raw.autoCache);
  const autoCacheLimit = cleanNumber(raw.autoCacheLimit, 0, 20);
  return {
    ...(downloads !== undefined ? { downloads } : {}),
    ...(proxy ? { proxy } : {}),
    ...(resolveTimeoutMs !== undefined ? { resolveTimeoutMs } : {}),
    ...(p2pFallback !== undefined ? { p2pFallback } : {}),
    ...(prefetchNext !== undefined ? { prefetchNext } : {}),
    ...(autoCache !== undefined ? { autoCache } : {}),
    ...(autoCacheLimit !== undefined ? { autoCacheLimit } : {}),
  };
}

export function normalizeConfig(raw: unknown): Config {
  if (raw !== undefined && raw !== null && !isRecord(raw)) {
    throw new ConfigError("Configuration must be a JSON object");
  }
  const input = isRecord(raw) ? raw : {};
  const debrid = normalizeDebrid(input.debrid);
  const configured = DEBRID_IDS.filter((id) => Boolean(debrid[id]));
  const config: Config = {
    v: CONFIG_VERSION,
    debrid,
    debridOrder: normalizeOrder(input.debridOrder, configured),
    torrent: normalizeTorrent(input.torrent),
    filters: normalizeFilters(input.filters),
    playback: normalizePlayback(input.playback),
  };
  const name = cleanString(input.name, 64);
  if (name) config.name = name;
  const useServerKeys = cleanBool(input.useServerKeys);
  if (useServerKeys !== undefined) config.useServerKeys = useServerKeys;
  const publicUrl = cleanUrl(input.publicUrl, "Public URL");
  if (publicUrl) config.publicUrl = publicUrl;
  const newznab = normalizeNewznab(input.newznab);
  if (newznab) config.newznab = newznab;
  const torznab = normalizeTorznab(input.torznab);
  if (torznab) config.torznab = torznab;
  const prowlarr = normalizeProwlarr(input.prowlarr);
  if (prowlarr) config.prowlarr = prowlarr;
  const easynews = normalizeEasynews(input.easynews);
  if (easynews) config.easynews = easynews;
  const arabp2p = normalizeArabP2P(input.arabp2p);
  if (arabp2p) config.arabp2p = arabp2p;
  const tmdb = normalizeTmdb(input.tmdb);
  if (tmdb) config.tmdb = tmdb;
  const tvdb = normalizeTvdb(input.tvdb);
  if (tvdb) config.tvdb = tvdb;
  const lists = normalizeLists(input.lists);
  if (lists) config.lists = lists;
  const library = cleanBool(input.library);
  if (library) config.library = true;
  const listKeys = normalizeListKeys(input.listKeys);
  if (listKeys) config.listKeys = listKeys;
  const anime = normalizeAnime(input.anime);
  if (anime) config.anime = anime;
  const adult = normalizeAdult(input.adult);
  if (adult) config.adult = adult;
  const files = normalizeFiles(input.files);
  if (files) config.files = files;
  const subtitles = cleanBool(input.subtitles);
  if (subtitles !== undefined) config.subtitles = subtitles;
  const streamNameTemplate = cleanString(input.streamNameTemplate, 12_000);
  if (streamNameTemplate) config.streamNameTemplate = streamNameTemplate;
  const streamDescriptionTemplate = cleanString(input.streamDescriptionTemplate, 20_000);
  if (streamDescriptionTemplate) config.streamDescriptionTemplate = streamDescriptionTemplate;
  return config;
}

/** Compact, normalized representation safe to put in a URL. */
export function serializeConfig(config: Config): string {
  return JSON.stringify(compact(config));
}

function compact(value: unknown): unknown {
  if (Array.isArray(value)) {
    const arr = value.map(compact).filter((v) => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const c = compact(v);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (value === undefined) return undefined;
  return value;
}

export function encodeConfig(config: Config): string {
  const json = serializeConfig(config);
  return Buffer.from(json, "utf8").toString("base64url");
}

export function decodeConfig(encoded: string): Config {
  if (!encoded || encoded === "default") return normalizeConfig({});
  if (encoded.length > 65_536) throw new ConfigError("Configuration is too large");
  if (isProfileSegment(encoded)) {
    const sealed = profileSealed(encoded);
    if (!sealed) throw new ConfigError("This saved profile does not exist on this server");
    try {
      return normalizeConfig(openSealedConfig(sealed));
    } catch {
      throw new ConfigError("This saved profile is damaged");
    }
  }
  if (isSealedSegment(encoded)) {
    try {
      return normalizeConfig(openSealedConfig(encoded));
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigError("This encrypted link was made by a different Quantum server, or it is damaged");
    }
  }
  let json: string;
  try {
    json = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    throw new ConfigError("Invalid configuration encoding");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError("Invalid configuration JSON");
  }
  return normalizeConfig(raw);
}

/** Config values that differ from stock defaults, used by the UI summary. */
export function diffFromDefaults(config: Config): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (Object.keys(config.debrid).length) out.debrid = Object.keys(config.debrid);
  if (config.newznab?.length) out.newznab = config.newznab.map((n) => n.name);
  if (config.torznab?.length) out.torznab = config.torznab.map((n) => n.name);
  if (config.prowlarr) out.prowlarr = true;
  if (config.easynews) out.easynews = true;
  if (config.arabp2p) out.arabp2p = true;
  if (config.tmdb?.apiKey) out.tmdb = true;
  if (config.tvdb?.apiKey) out.tvdb = true;
  if (config.anime?.enabled === false) out.anime = false;
  if (config.adult?.tpdb) out.tpdb = true;
  if (config.adult?.fansdb) out.fansdb = true;
  if (config.adult?.stashdb) out.stashdb = true;
  if (config.adult?.web) out.webAdult = true;
  if (config.adult?.discreet) out.discreet = true;
  if (config.files?.porndd === false) out.porndd = false;
  if (config.files?.smg === false) out.smg = false;
  if (config.files?.feeds?.length) out.feeds = config.files.feeds.map((feed) => feed.name);
  if (config.files?.hosters) out.hosters = Object.keys(config.files.hosters);
  if (config.files?.webdav) out.webdav = true;
  if (config.subtitles === false) out.subtitles = false;
  return out;
}

export interface ServerEnv {
  RD_KEY?: string;
  SHARE_SERVER_KEYS?: string;
  TB_KEY?: string;
  AD_KEY?: string;
  OC_KEY?: string;
  PM_KEY?: string;
  DL_KEY?: string;
  TPDB_KEY?: string;
  STASHDB_KEY?: string;
  STASHDB_URL?: string;
  FANSDB_KEY?: string;
  PROWLARR_URL?: string;
  PROWLARR_KEY?: string;
  EASYNEWS_USERNAME?: string;
  EASYNEWS_PASSWORD?: string;
  TMDB_API_KEY?: string;
  TVDB_API_KEY?: string;
  TVDB_PIN?: string;
  TRAKT_CLIENT_ID?: string;
  MDBLIST_KEY?: string;
  NZB_INDEXERS?: string;
  TORZNAB_INDEXERS?: string;
  PUBLIC_URL?: string;
  /** JSON array of { name, url, adult, type } RSS feeds. */
  RSS_FEEDS?: string;
  FILEJOKER_API_KEY?: string;
  /** FileJoker premium account login; the normal way in (no API key exists in the account page). */
  FILEJOKER_USER?: string;
  FILEJOKER_PASS?: string;
  K2S_USER?: string;
  K2S_PASS?: string;
  TEZFILES_USER?: string;
  TEZFILES_PASS?: string;
  GOFILE_TOKEN?: string;
  SMG_COOKIE?: string;
  /** "false" disables the local file index. */
  FILE_INDEX_ENABLED?: string;
  /** Refresh interval in hours (0 disables the timer). */
  FILE_INDEX_REFRESH_HOURS?: string;
  /** JSON array of { name, url, pages? } listing pages to crawl. */
  FILE_INDEX_PAGES?: string;
  /** Dorks as a JSON array or newline-separated list. */
  FILE_INDEX_DORKS?: string;
  /** google | brave | searx */
  FILE_INDEX_SEARCH?: string;
  /** Results read per dork (default 10). */
  FILE_INDEX_DORK_RESULTS?: string;
  /** Comma list of built-in presets, or "all". */
  FILE_INDEX_PRESETS?: string;
  GOOGLE_CSE_KEY?: string;
  GOOGLE_CSE_CX?: string;
  SEARX_URL?: string;
  BRAVE_SEARCH_KEY?: string;
}

/** Keys and indexers the operator configured once, server-side. */
export function configFromEnv(env: ServerEnv = process.env as ServerEnv): Config {
  const debrid: DebridKeys = {};
  if (cleanKey(env.RD_KEY)) debrid.realdebrid = cleanKey(env.RD_KEY);
  if (cleanKey(env.TB_KEY)) debrid.torbox = cleanKey(env.TB_KEY);
  if (cleanKey(env.AD_KEY)) debrid.alldebrid = cleanKey(env.AD_KEY);
  if (cleanKey(env.OC_KEY)) debrid.offcloud = cleanKey(env.OC_KEY);
  if (cleanKey(env.DL_KEY)) debrid.debridlink = cleanKey(env.DL_KEY);
  if (cleanKey(env.PM_KEY)) debrid.premiumize = cleanKey(env.PM_KEY);

  const raw: Record<string, unknown> = {
    useServerKeys: true,
    debrid,
  };
  if (env.PUBLIC_URL) raw.publicUrl = env.PUBLIC_URL;
  if (env.PROWLARR_URL && env.PROWLARR_KEY) {
    raw.prowlarr = { url: env.PROWLARR_URL, key: env.PROWLARR_KEY };
  }
  if (env.TRAKT_CLIENT_ID || env.MDBLIST_KEY) {
    raw.listKeys = { trakt: env.TRAKT_CLIENT_ID, mdblist: env.MDBLIST_KEY };
  }
  if (env.EASYNEWS_USERNAME && env.EASYNEWS_PASSWORD) {
    raw.easynews = { username: env.EASYNEWS_USERNAME, password: env.EASYNEWS_PASSWORD };
  }
  if (env.TMDB_API_KEY) raw.tmdb = { apiKey: env.TMDB_API_KEY };
  if (env.TVDB_API_KEY) {
    raw.tvdb = { apiKey: env.TVDB_API_KEY, ...(env.TVDB_PIN ? { pin: env.TVDB_PIN } : {}) };
  }
  if (env.NZB_INDEXERS) {
    try {
      const parsed = JSON.parse(env.NZB_INDEXERS);
      if (Array.isArray(parsed)) raw.newznab = parsed;
    } catch {
      // Ignore malformed optional env JSON; surfacing it happens at startup.
    }
  }
  if (env.TORZNAB_INDEXERS) {
    try {
      const parsed = JSON.parse(env.TORZNAB_INDEXERS);
      if (Array.isArray(parsed)) raw.torznab = parsed;
    } catch {
      // Ignore malformed optional env JSON; surfacing it happens at startup.
    }
  }
  const adult: Record<string, unknown> = {};
  if (env.TPDB_KEY) adult.tpdb = env.TPDB_KEY;
  if (env.FANSDB_KEY) adult.fansdb = env.FANSDB_KEY;
  if (env.STASHDB_KEY || env.STASHDB_URL) {
    adult.stashdb = {
      ...(env.STASHDB_URL ? { url: env.STASHDB_URL } : {}),
      ...(env.STASHDB_KEY ? { key: env.STASHDB_KEY } : {}),
    };
  }
  if (Object.keys(adult).length) raw.adult = adult;
  const files: Record<string, unknown> = {};
  if (env.SMG_COOKIE) files.smgCookie = env.SMG_COOKIE;
  if (env.RSS_FEEDS) {
    try {
      const parsed = JSON.parse(env.RSS_FEEDS);
      if (Array.isArray(parsed)) files.feeds = parsed;
    } catch {
      // Ignore malformed optional env JSON; surfacing it happens at startup.
    }
  }
  const hosters: Record<string, unknown> = {};
  if (env.FILEJOKER_API_KEY) hosters.filejoker = { apiKey: env.FILEJOKER_API_KEY };
  if (env.FILEJOKER_USER && env.FILEJOKER_PASS) {
    hosters.filejoker = {
      ...(isRecord(hosters.filejoker) ? hosters.filejoker : {}),
      user: env.FILEJOKER_USER,
      password: env.FILEJOKER_PASS,
    };
  }
  if (env.K2S_USER && env.K2S_PASS) hosters.keep2share = { user: env.K2S_USER, password: env.K2S_PASS };
  if (env.TEZFILES_USER && env.TEZFILES_PASS)
    hosters.tezfiles = { user: env.TEZFILES_USER, password: env.TEZFILES_PASS };
  if (env.GOFILE_TOKEN) hosters.gofile = { token: env.GOFILE_TOKEN };
  if (Object.keys(hosters).length) files.hosters = hosters;
  const index: Record<string, unknown> = {};
  if (env.FILE_INDEX_ENABLED) index.enabled = !/^(?:0|false|no|off)$/i.test(env.FILE_INDEX_ENABLED);
  if (env.FILE_INDEX_REFRESH_HOURS) index.refreshHours = Number(env.FILE_INDEX_REFRESH_HOURS);
  if (env.FILE_INDEX_SEARCH) index.search = env.FILE_INDEX_SEARCH;
  if (env.FILE_INDEX_DORK_RESULTS) index.maxResultsPerDork = Number(env.FILE_INDEX_DORK_RESULTS);
  if (env.FILE_INDEX_DORKS) {
    const rawDorks = env.FILE_INDEX_DORKS.trim();
    if (rawDorks.startsWith("[")) {
      try {
        const parsed = JSON.parse(rawDorks);
        if (Array.isArray(parsed)) index.dorks = parsed;
      } catch {
        // Ignore malformed optional env JSON; surfacing it happens at startup.
      }
    } else {
      index.dorks = rawDorks
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  if (env.FILE_INDEX_PRESETS) process.env.FILE_INDEX_PRESETS = env.FILE_INDEX_PRESETS;
  if (env.FILE_INDEX_PAGES) {
    try {
      const parsed = JSON.parse(env.FILE_INDEX_PAGES);
      if (Array.isArray(parsed)) index.pages = parsed;
    } catch {
      // Ignore malformed optional env JSON; surfacing it happens at startup.
    }
  }
  if (Object.keys(index).length) files.index = index;
  if (Object.keys(files).length) raw.files = files;
  try {
    return normalizeConfig(raw);
  } catch {
    return normalizeConfig({ useServerKeys: true, debrid });
  }
}

/**
 * Strip every secret from the server config. That means the debrid tokens, all indexer entries
 * (each embeds a token), adult-metadata tokens, hoster logins and the forum cookie.
 * What remains (public URL, public feeds, index settings) is safe to apply to anyone's request.
 */
export function withoutCredentials(config: Config): Config {
  const out: Config = { ...config, debrid: {} };
  delete out.debridOrder;
  delete out.newznab;
  delete out.torznab;
  delete out.prowlarr;
  delete out.easynews;
  delete out.arabp2p;
  delete out.tmdb;
  delete out.tvdb;
  delete out.listKeys;
  if (config.adult) {
    const adult = { ...config.adult };
    delete adult.tpdb;
    delete adult.fansdb;
    delete adult.stashdb;
    if (Object.keys(adult).length) out.adult = adult;
    else delete out.adult;
  }
  if (config.files) {
    const files = { ...config.files };
    delete files.smgCookie;
    delete files.hosters;
    out.files = files;
  }
  return out;
}

/**
 * Remove any credential in `config` that equals one of the server's own. Play tokens minted while
 * server keys were shared carry those keys inside the sealed config; this revokes them.
 */
export function removeServerCredentials(config: Config, server: Config): Config {
  const serverKeys = new Set<string>(
    [
      ...Object.values(server.debrid),
      ...(server.newznab ?? []).map((i) => i.key),
      ...(server.torznab ?? []).map((i) => i.key),
      server.prowlarr?.key,
      server.easynews?.password,
      server.tmdb?.apiKey,
      server.tvdb?.apiKey,
      server.tvdb?.pin,
      server.listKeys?.trakt,
      server.listKeys?.mdblist,
      server.adult?.tpdb,
      server.adult?.fansdb,
      server.adult?.stashdb?.key,
      server.files?.smgCookie,
      server.files?.hosters?.filejoker?.apiKey,
      server.files?.hosters?.filejoker?.password,
      server.files?.hosters?.filejoker?.cookie,
      server.files?.hosters?.gofile?.token,
      server.files?.hosters?.keep2share?.password,
      server.files?.hosters?.tezfiles?.password,
    ].filter((v): v is string => typeof v === "string" && v.length > 0),
  );
  if (!serverKeys.size) return config;
  const out: Config = { ...config, debrid: {} };
  for (const id of DEBRID_IDS) {
    const key = config.debrid[id];
    if (key && !serverKeys.has(key)) out.debrid[id] = key;
  }
  if (config.newznab) out.newznab = config.newznab.filter((i) => !serverKeys.has(i.key));
  if (config.torznab) out.torznab = config.torznab.filter((i) => !serverKeys.has(i.key));
  if (config.prowlarr && serverKeys.has(config.prowlarr.key)) delete out.prowlarr;
  if (config.easynews && serverKeys.has(config.easynews.password)) delete out.easynews;
  if (config.tmdb?.apiKey && serverKeys.has(config.tmdb.apiKey)) delete out.tmdb;
  if (config.tvdb?.apiKey && serverKeys.has(config.tvdb.apiKey)) delete out.tvdb;
  else if (config.tvdb?.pin && serverKeys.has(config.tvdb.pin)) delete out.tvdb;
  if (config.listKeys) {
    const keys = { ...config.listKeys };
    if (keys.trakt && serverKeys.has(keys.trakt)) delete keys.trakt;
    if (keys.mdblist && serverKeys.has(keys.mdblist)) delete keys.mdblist;
    if (Object.keys(keys).length) out.listKeys = keys;
    else delete out.listKeys;
  }
  if (config.adult) {
    const adult = { ...config.adult };
    if (adult.tpdb && serverKeys.has(adult.tpdb)) delete adult.tpdb;
    if (adult.fansdb && serverKeys.has(adult.fansdb)) delete adult.fansdb;
    if (adult.stashdb?.key && serverKeys.has(adult.stashdb.key)) delete adult.stashdb;
    out.adult = adult;
  }
  if (config.files) {
    const files = { ...config.files };
    if (files.smgCookie && serverKeys.has(files.smgCookie)) delete files.smgCookie;
    if (files.hosters) {
      const h = { ...files.hosters };
      if (h.filejoker) {
        const fj = { ...h.filejoker };
        if (fj.apiKey && serverKeys.has(fj.apiKey)) delete fj.apiKey;
        if (fj.password && serverKeys.has(fj.password)) {
          delete fj.password;
          // The email is only meaningful with the operator's password, so it goes too.
          delete fj.user;
        }
        if (fj.cookie && serverKeys.has(fj.cookie)) delete fj.cookie;
        if (Object.keys(fj).length) h.filejoker = fj;
        else delete h.filejoker;
      }
      if (h.gofile?.token && serverKeys.has(h.gofile.token)) delete h.gofile;
      if (h.keep2share?.password && serverKeys.has(h.keep2share.password)) delete h.keep2share;
      if (h.tezfiles?.password && serverKeys.has(h.tezfiles.password)) delete h.tezfiles;
      files.hosters = h;
    }
    out.files = files;
  }
  return out;
}

/** `SHARE_SERVER_KEYS=true` lets every user of this instance use the operator's credentials. */
export function shareServerKeysFromEnv(env: ServerEnv = process.env as ServerEnv): boolean {
  return /^(?:1|true|yes|on)$/i.test(String(env.SHARE_SERVER_KEYS ?? "").trim());
}

/**
 * Merge a user's config with the server env. Server keys fill gaps unless the
 * user explicitly disabled that. This is what makes a bare /manifest.json
 * usable on an operator-configured deployment.
 */
export function effectiveConfig(config: Config, envConfig: Config): Config {
  if (config.useServerKeys === false) return config;
  const merged: Config = {
    ...config,
    debrid: {
      ...envConfig.debrid,
      ...config.debrid,
    },
  };
  const configured = DEBRID_IDS.filter((id) => Boolean(merged.debrid[id]));
  merged.debridOrder = normalizeOrder([...(config.debridOrder ?? []), ...(envConfig.debridOrder ?? [])], configured);
  if (!merged.newznab?.length && envConfig.newznab?.length) merged.newznab = envConfig.newznab;
  if (!merged.torznab?.length && envConfig.torznab?.length) merged.torznab = envConfig.torznab;
  if (!merged.prowlarr && envConfig.prowlarr) merged.prowlarr = envConfig.prowlarr;
  if (!merged.easynews && envConfig.easynews) merged.easynews = envConfig.easynews;
  if (!merged.tmdb && envConfig.tmdb) merged.tmdb = envConfig.tmdb;
  if (!merged.tvdb && envConfig.tvdb) merged.tvdb = envConfig.tvdb;
  if (envConfig.listKeys) merged.listKeys = { ...envConfig.listKeys, ...(merged.listKeys ?? {}) };
  if (!merged.anime && envConfig.anime) merged.anime = envConfig.anime;
  if (!merged.files && envConfig.files) merged.files = envConfig.files;
  else if (envConfig.files && config.files) {
    merged.files = {
      ...envConfig.files,
      ...config.files,
      hosters: { ...envConfig.files.hosters, ...config.files.hosters },
      feeds: config.files.feeds?.length ? config.files.feeds : envConfig.files.feeds,
    };
  }
  if (!merged.publicUrl && envConfig.publicUrl) merged.publicUrl = envConfig.publicUrl;
  if (envConfig.adult) {
    merged.adult = {
      ...envConfig.adult,
      ...(config.adult ?? {}),
      stashdb: config.adult?.stashdb ?? envConfig.adult.stashdb,
      fansdb: config.adult?.fansdb ?? envConfig.adult.fansdb,
      web: config.adult?.web ?? envConfig.adult.web,
    };
  }
  return merged;
}

export function resolveFilters(config: Config): Required<FiltersConfig> {
  return { ...DEFAULT_FILTERS, ...(config.filters ?? {}) };
}

export function resolvePlayback(config: Config): Required<PlaybackConfig> {
  return { ...DEFAULT_PLAYBACK, ...(config.playback ?? {}) };
}

export function resolveTorrentSources(config: Config): Required<TorrentSourcesConfig> {
  return { ...DEFAULT_TORRENT_SOURCES, ...(config.torrent ?? {}) };
}

export function configuredDebrids(config: Config): DebridId[] {
  const order = normalizeOrder(
    config.debridOrder,
    DEBRID_IDS.filter((id) => Boolean(config.debrid[id])),
  );
  return order.length ? order : DEBRID_IDS.filter((id) => Boolean(config.debrid[id]));
}

export function adultSites(config: Config): string[] {
  const sites = config.adult?.web?.sites;
  // An explicit list (even empty) is the visitor's filter; no list means every built-in site.
  return Array.isArray(sites) ? sites : ADULT_SITES;
}

export function animeEnabled(config: Config): boolean {
  return config.anime?.enabled !== false;
}

/**
 * Adult catalogues are opt-in: a bare config must never advertise them.
 * Supplying a TPDB/StashDB key or explicitly turning adult on counts as consent.
 */
export function adultEnabled(config: Config): boolean {
  if (config.adult?.enabled === false) return false;
  return (
    config.adult?.enabled === true ||
    config.adult?.showInMain === true ||
    config.adult?.web?.enabled === true ||
    Boolean(config.adult?.tpdb) ||
    Boolean(config.adult?.fansdb) ||
    Boolean(config.adult?.stashdb?.key)
  );
}

/** File-host catalogues are advertised only when the user opted in. */
export function fileCatalogsEnabled(config: Config): boolean {
  if (config.files?.enabled === false) return false;
  if (config.files?.catalogs !== undefined) return config.files.catalogs;
  return config.files?.enabled === true;
}
