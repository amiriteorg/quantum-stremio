import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isValidImageUrl } from "../../core/images.js";
import { createCache, cacheKey } from "../../core/cache.js";
import type { HttpClient } from "../../core/http.js";
import { parseReleaseName, queryMatches } from "../../core/title.js";
import { packId, unpackId } from "../../core/tokens.js";
import { decodeHtmlEntities, sleep } from "../../core/util.js";
import { canonicalAdultTag, detectAdultRelease } from "../../core/adult-detect.js";
import type { Config } from "../../core/types.js";
import type { AdultProvider, AdultScene, SourceContext } from "../types.js";
import { adultSites } from "../../core/config.js";

const execFileAsync = promisify(execFile);

const availableCache = createCache<boolean>({ max: 4, ttlMs: 5 * 60_000 });
const searchCache = createCache<AdultScene[]>({ max: 300, ttlMs: 8 * 60_000 });
const browseCache = createCache<AdultScene[]>({ max: 60, ttlMs: 10 * 60_000 });
const resolveCache = createCache<{ url: string; hls: boolean }>({ max: 1000, ttlMs: 20 * 60_000 });

const SITES: Record<
  string,
  { label: string; search: (q: string) => string; browse?: (page: number) => string; key: string }
> = {
  pornhub: {
    label: "PornHub",
    key: "pornhub",
    search: (q) => `https://www.pornhub.com/video/search?search=${encodeURIComponent(q)}`,
    // Trending listing, used by the browsable "Tube" catalog row (paged).
    browse: (page) => `https://www.pornhub.com/video?o=tr${page > 1 ? `&page=${page}` : ""}`,
  },
  xvideos: {
    label: "XVideos",
    key: "xvideos",
    search: (q) => `https://www.xvideos.com/?k=${encodeURIComponent(q)}`,
  },
  xhamster: {
    label: "xHamster",
    key: "xhamster",
    search: (q) => `https://xhamster.com/search/${encodeURIComponent(q)}`,
  },
  spankbang: {
    label: "SpankBang",
    key: "spankbang",
    search: (q) => `https://spankbang.com/s/${encodeURIComponent(q)}/`,
  },
  xnxx: {
    label: "XNXX",
    key: "xnxx",
    search: (q) => `https://www.xnxx.com/search/${encodeURIComponent(q)}`,
  },
  hqporner: {
    label: "HQPorner",
    key: "hqporner",
    search: (q) => `https://hqporner.com/?q=${encodeURIComponent(q)}`,
  },
  motherless: {
    label: "Motherless",
    key: "motherless",
    search: (q) => `https://motherless.com/search?q=${encodeURIComponent(q)}`,
  },
  redtube: {
    label: "RedTube",
    key: "redtube",
    search: (q) => `https://www.redtube.com/?search=${encodeURIComponent(q)}`,
  },
  youporn: {
    label: "YouPorn",
    key: "youporn",
    search: (q) => `https://www.youporn.com/search/?query=${encodeURIComponent(q)}`,
  },
  txxx: {
    label: "TXXX",
    key: "txxx",
    search: (q) => `https://txxx.com/search/?q=${encodeURIComponent(q)}`,
  },
};

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function binary(): string {
  return process.env.YTDLP_PATH?.trim() || "yt-dlp";
}

function commonArgs(): string[] {
  const args = ["--no-warnings", "--ignore-config", "--socket-timeout", "12"];
  const cookies = process.env.YTDLP_COOKIES?.trim();
  if (cookies) args.push("--cookies", cookies);
  const extra = process.env.YTDLP_ARGS?.trim();
  if (extra) args.push(...extra.split(/\s+/).filter(Boolean));
  return args;
}

export async function ytdlpAvailable(): Promise<boolean> {
  // Keyed by the binary path so tests (and YTDLP_PATH overrides) re-probe instead of inheriting
  // an answer for a different binary.
  return availableCache.getOrSet(`available:${binary()}`, 5 * 60_000, async () => {
    try {
      const { stdout } = await execFileAsync(binary(), ["--version"], { timeout: 4_000 });
      return /\d+\.\d+/.test(stdout);
    } catch {
      return false;
    }
  });
}

async function run(args: string[], timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(binary(), [...commonArgs(), ...args], {
    timeout: timeoutMs,
    maxBuffer: 24 * 1024 * 1024,
  });
  return stdout;
}

interface FlatEntry {
  id?: string;
  title?: string;
  url?: string;
  webpage_url?: string;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string }>;
  duration?: number;
  extractor?: string;
  extractor_key?: string;
  _type?: string;
  /** Site-provided tags (RedTube tags). */
  tags?: string[];
  /** 0-10 rating when the site provides one. */
  rating?: number;
}

interface FlatPlaylist {
  entries?: FlatEntry[];
  _type?: string;
}

function sceneFromEntry(entry: FlatEntry, siteKey: string): AdultScene | undefined {
  const pageUrl = entry.webpage_url ?? entry.url;
  const title = entry.title ? decodeHtmlEntities(entry.title).trim() : undefined;
  if (!pageUrl || !/^https?:/i.test(pageUrl) || !title) return undefined;
  const extractor = entry.extractor_key ?? entry.extractor ?? SITES[siteKey]?.label ?? siteKey;
  const siteLabel = SITES[siteKey]?.label ?? extractor;
  // Site keywords plus detection from the title give every scene its real tags.
  const detected = detectAdultRelease(title);
  const tags = [
    ...new Set(
      [...(entry.tags ?? []), ...detected.tags]
        .map((tag) => canonicalAdultTag(tag))
        .filter((tag): tag is string => Boolean(tag)),
    ),
  ].slice(0, 6);
  const rawRating =
    entry.rating !== undefined && Number.isFinite(entry.rating) && entry.rating > 0 ? entry.rating : undefined;
  const rating =
    rawRating !== undefined
      ? Math.round(Math.min(10, rawRating > 10 ? rawRating / 10 : rawRating) * 10) / 10
      : undefined;
  const thumbnail = [entry.thumbnail, ...(entry.thumbnails ?? []).map((t) => t.url).reverse()].find(isValidImageUrl);
  const sceneId = `quantum:w:${packId({
    u: pageUrl,
    t: title,
    ...(thumbnail ? { p: thumbnail } : {}),
    ...(entry.duration ? { d: Math.round(entry.duration / 60) } : {}),
    x: extractor,
    ...(tags.length ? { g: tags } : {}),
    ...(rating !== undefined ? { r: rating } : {}),
  })}`;
  const parsed = parseReleaseName(title);
  return {
    provider: "web",
    id: sceneId,
    title,
    ...(thumbnail ? { poster: thumbnail } : {}),
    ...(entry.duration ? { durationMinutes: Math.round(entry.duration / 60) } : {}),
    ...(parsed.year ? { year: parsed.year } : {}),
    performers: [],
    site: siteLabel,
    tags,
    ...(rating !== undefined ? { rating } : {}),
    webUrl: pageUrl,
    extractor,
    url: pageUrl,
    protocol: "web",
  };
}

/**
 * Sites with a public JSON search API. Finding scenes on these needs no yt-dlp — only playing
 * them does — so they answer even when the binary is missing, and their pages resolve through the
 * same yt-dlp extractors at play time.
 */
function durationToSeconds(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const parts = text.split(":").map((part) => Number(part));
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return undefined;
  return parts.reduce((seconds, part) => seconds * 60 + part, 0);
}

interface ApiSite {
  label: string;
  search: (http: HttpClient, query: string, limit: number) => Promise<FlatEntry[]>;
}

const API_SITES: Record<string, ApiSite> = {
  redtube: {
    label: "RedTube",
    async search(http, query, limit) {
      const data = await http.json<{
        videos?: Array<{
          video?: {
            title?: string;
            url?: string;
            thumb?: string;
            duration?: string;
            rating?: string | number;
            tags?: Array<{ tag_name?: string }>;
          };
        }>;
      }>(
        `https://api.redtube.com/?data=redtube.Videos.searchVideos&search=${encodeURIComponent(
          query,
        )}&output=json&per_page=${limit}`,
        { timeoutMs: 10_000, headers: { "user-agent": USER_AGENT } },
      );
      return (data?.videos ?? [])
        .map(({ video }) => video)
        .filter((video): video is NonNullable<typeof video> => Boolean(video))
        .map((video) => {
          const rating = Number(video.rating);
          return {
            title: video.title,
            url: video.url,
            webpage_url: video.url,
            thumbnail: video.thumb,
            duration: durationToSeconds(video.duration),
            extractor_key: "RedTube",
            tags: (video.tags ?? [])
              .map((tag) => canonicalAdultTag(tag?.tag_name ?? ""))
              .filter((tag): tag is string => Boolean(tag))
              .slice(0, 6),
            rating: Number.isFinite(rating) && rating > 0 ? rating / 10 : undefined,
          };
        });
    },
  },
};

async function apiSearch(siteKey: string, query: string, limit: number, ctx: SourceContext): Promise<AdultScene[]> {
  const site = API_SITES[siteKey];
  if (!site) return [];
  try {
    const entries = await site.search(ctx.http, query, limit);
    return entries.map((entry) => sceneFromEntry(entry, siteKey)).filter((s): s is AdultScene => Boolean(s));
  } catch (error) {
    ctx.logger.debug({ site: siteKey, err: String(error) }, "tube API search failed");
    return [];
  }
}

/** Flat extraction can omit every thumbnail. Read the listing once, keeping pictures
 * scoped to the same video anchor. Never treat an ad or a foreign link as a scene. */
export function parseTubeListing(html: string): AdultScene[] {
  const scenes: AdultScene[] = [];
  const seen = new Set<string>();
  const attr = (tag: string, name: string) => {
    const value = new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(tag)?.[1];
    return value ? decodeHtmlEntities(value).trim() : undefined;
  };
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const anchor = match[0];
    const href = attr(anchor, "href");
    if (!href?.includes("viewkey=")) continue;
    let url: URL;
    try {
      url = new URL(href, "https://www.pornhub.com/");
    } catch {
      continue;
    }
    if (url.origin !== "https://www.pornhub.com" || url.pathname !== "/view_video.php") continue;
    const key = url.searchParams.get("viewkey");
    if (!key || !/^[\w-]{1,80}$/.test(key) || seen.has(key)) continue;
    const block =
      html.slice(match.index + anchor.length, match.index + anchor.length + 8192).split(/<\/?a\b/i, 1)[0] ?? "";
    const img = block.match(/<img\b[^>]*>/i)?.[0] ?? "";
    const title = attr(anchor, "title") ?? attr(img, "alt") ?? attr(img, "title");
    const thumbnail = [
      attr(anchor, "data-poster"),
      attr(img, "data-image"),
      attr(img, "data-mediumthumb"),
      attr(img, "src"),
    ]
      .map((value) => (value?.startsWith("//") ? "https:" + value : value))
      .find(isValidImageUrl);
    if (!title || !thumbnail) continue;
    const scene = sceneFromEntry(
      { title, thumbnail, url: "https://www.pornhub.com/view_video.php?viewkey=" + key },
      "pornhub",
    );
    if (scene) {
      seen.add(key);
      scenes.push(scene);
    }
  }
  return scenes;
}

async function listingPage(ctx: SourceContext, page: number, query?: string): Promise<AdultScene[]> {
  const url = query ? SITES.pornhub?.search(query) : SITES.pornhub?.browse?.(page);
  if (!url) return [];
  const { body } = await ctx.http.text(url, { timeoutMs: 4000, retries: 0, publicOnly: true, signal: ctx.signal });
  return parseTubeListing(body);
}

/** A site's own trending/browse listing through yt-dlp (only sites with a flat browse URL). */
async function browseSite(siteKey: string, limit: number, page: number, signal?: AbortSignal): Promise<AdultScene[]> {
  const site = SITES[siteKey];
  if (!site?.browse || signal?.aborted) return [];
  const stdout = await run(
    ["--flat-playlist", "--dump-single-json", "--playlist-end", String(limit), "--no-progress", site.browse(page)],
    12_000,
  );
  let parsed: FlatPlaylist;
  try {
    parsed = JSON.parse(stdout) as FlatPlaylist;
  } catch {
    return [];
  }
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries.map((entry) => sceneFromEntry(entry, siteKey)).filter((s): s is AdultScene => Boolean(s));
}

/**
 * Browse scenes for the "Quantum · Tube" catalog row from the public listing with yt-dlp as a fallback.
 * Cached for ten minutes so scrolling and repeated opens stay instant; a missing binary leaves
 * the row empty rather than blocking it.
 */
export async function browseTubeScenes(
  config: Config,
  ctx: SourceContext,
  page = 1,
  limit = 60,
): Promise<AdultScene[]> {
  if (config.adult?.web?.enabled === false) return [];
  const sites = adultSites(config);
  const key = cacheKey(["browse", binary(), sites.join(","), page, limit]);
  return browseCache.getOrSet(key, 10 * 60_000, async () => {
    const results: AdultScene[] = [];
    if (sites.includes("pornhub") && (await ytdlpAvailable())) {
      // Each source page has about 40 cards. Keep source pages disjoint when
      // building the 60-item Stremio page, and retain flat extraction as a fallback.
      const pages = Math.ceil(limit / 40);
      const listings = await Promise.all(
        Array.from({ length: pages }, (_, i) => listingPage(ctx, (page - 1) * pages + i + 1).catch(() => [])),
      );
      results.push(...listings.flat());
      if (!results.length)
        try {
          const scenes = await Promise.race([
            browseSite("pornhub", limit, page, ctx.signal).catch((error) => {
              ctx.logger.debug({ err: String(error) }, "PornHub browse failed");
              return [] as AdultScene[];
            }),
            sleep(8_000).then(() => [] as AdultScene[]),
          ]);
          results.push(...scenes);
        } catch (error) {
          ctx.logger.debug({ err: String(error) }, "PornHub browse failed");
        }
    }
    const seen = new Set<string>();
    return results
      .filter((scene) => {
        if (!scene.webUrl || seen.has(scene.webUrl)) return false;
        seen.add(scene.webUrl);
        return true;
      })
      .slice(0, Math.max(1, limit));
  });
}

async function searchSite(siteKey: string, query: string, limit: number, signal?: AbortSignal): Promise<AdultScene[]> {
  const site = SITES[siteKey];
  if (!site) return [];
  if (signal?.aborted) return [];
  const stdout = await run(
    [
      "--flat-playlist",
      "--dump-single-json",
      "--playlist-end",
      String(limit),
      "--no-progress",
      site.search(query || "trending"),
    ],
    15_000,
  );
  let parsed: FlatPlaylist;
  try {
    parsed = JSON.parse(stdout) as FlatPlaylist;
  } catch {
    return [];
  }
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries.map((entry) => sceneFromEntry(entry, siteKey)).filter((s): s is AdultScene => Boolean(s));
}

export function createWebAdultProvider(): AdultProvider {
  return {
    id: "web",
    label: "Porn sites",
    enabled(config) {
      return config.adult?.web?.enabled !== false;
    },
    async search(query, ctx, limit): Promise<AdultScene[]> {
      if (ctx.config.adult?.web?.enabled === false) return [];
      const sites = adultSites(ctx.config);
      const maxPerSite = Math.min(20, Math.max(2, ctx.config.adult?.web?.maxPerSite ?? 8));
      const key = cacheKey(["web", sites.join(","), query.toLowerCase(), maxPerSite]);
      return searchCache.getOrSet(key, 8 * 60_000, async () => {
        const results: AdultScene[] = [];
        // JSON-API sites first: sub-second, keyless, and they answer even without yt-dlp installed.
        const apiKeys = sites.filter((site) => API_SITES[site]);
        if (apiKeys.length) {
          const apiSettled = await Promise.allSettled(apiKeys.map((site) => apiSearch(site, query, maxPerSite, ctx)));
          for (const result of apiSettled) {
            if (result.status === "fulfilled") results.push(...result.value);
          }
        }
        // yt-dlp sites follow: only some yield entries for a phrase; the rest fail fast
        // (unsupported search URL, Cloudflare). Four at a time with a wall-clock budget keeps the
        // whole fan-out inside the caller's search deadline instead of grinding through every site.
        const ytdlpKeys = sites.filter((site) => SITES[site] && !API_SITES[site]);
        if (results.length < limit && ytdlpKeys.length && (await ytdlpAvailable())) {
          const deadline = Date.now() + 8_000;
          for (let i = 0; i < ytdlpKeys.length; i += 4) {
            if (Date.now() > deadline) break;
            const batch = ytdlpKeys.slice(i, i + 4);
            const settled = await Promise.allSettled(
              batch.map(async (site) => {
                if (site === "pornhub" && query) {
                  const rows = await listingPage(ctx, 1, query).catch(() => []);
                  const matches = rows.filter((scene) => queryMatches(query, [scene.title, ...scene.tags]));
                  if (matches.length) return matches.slice(0, maxPerSite);
                }
                return searchSite(site, query, maxPerSite, ctx.signal);
              }),
            );
            for (const result of settled) {
              if (result.status === "fulfilled") results.push(...result.value);
              else ctx.logger.debug({ err: String(result.reason) }, "adult site search failed");
            }
            if (results.length >= limit) break;
          }
        }
        const seen = new Set<string>();
        return results
          .filter((scene) => {
            if (!scene.webUrl || seen.has(scene.webUrl)) return false;
            // Tube searches are keyword matches, not exact ones: keep scenes whose title, tags or
            // performers actually mention the query (e.g. the requested actress).
            if (!queryMatches(query, [scene.title, ...scene.performers, ...scene.tags])) return false;
            seen.add(scene.webUrl);
            return true;
          })
          .slice(0, limit);
      });
    },
    async find(metaId, _ctx): Promise<AdultScene | undefined> {
      const decoded = unpackId<{ u?: string; t?: string; p?: string; d?: number; x?: string }>(
        metaId.replace(/^quantum:w:/, ""),
      );
      if (!decoded?.u || !decoded.t) return undefined;
      return {
        provider: "web",
        id: metaId,
        title: decodeHtmlEntities(decoded.t),
        ...(decoded.p ? { poster: decoded.p } : {}),
        ...(decoded.d ? { durationMinutes: decoded.d } : {}),
        performers: [],
        tags: [],
        webUrl: decoded.u,
        ...(decoded.x ? { extractor: decoded.x } : {}),
        url: decoded.u,
        protocol: "web",
      };
    },
  };
}

/** Ask yt-dlp for the best single progressive URL for a page. */
export async function resolveWebUrl(pageUrl: string): Promise<{ url: string; hls: boolean }> {
  return resolveCache.getOrSet(cacheKey(["resolve-web", pageUrl]), 20 * 60_000, async () => {
    const stdout = await run(
      ["--no-playlist", "-g", "-f", "best[protocol^=http][ext=mp4]/best[protocol^=http]/best", pageUrl],
      35_000,
    );
    const lines = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^https?:\/\//i.test(line));
    if (!lines.length) throw new Error("yt-dlp returned no playable URL");
    const url = lines.find((line) => !/\.m3u8(?:\?|$)/i.test(line)) ?? lines[0]!;
    return { url, hls: /\.m3u8(?:\?|$)/i.test(url) };
  });
}

export function webHeaders(pageUrl: string): Record<string, string> {
  try {
    const url = new URL(pageUrl);
    return {
      referer: `${url.protocol}//${url.host}/`,
      "user-agent": USER_AGENT,
      origin: `${url.protocol}//${url.host}`,
    };
  } catch {
    return { "user-agent": USER_AGENT };
  }
}

export { USER_AGENT as WEB_USER_AGENT };
