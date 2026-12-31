import type { HttpClient } from "../../core/http.js";
import type { Config, FileIndexPage, Logger, RssFeedConfig } from "../../core/types.js";
import { decodeHtmlEntities, truncate } from "../../core/util.js";
import { extractHosterLinks, HOSTER_LABELS, hosterIdForUrl } from "../hosters/index.js";
import { fetchHtml } from "../hosters/scrape.js";
import { indexerMayFetch } from "./robots.js";
import {
  DORK_POOL,
  resolveDorkProvider,
  runDork,
  type DorkProvider,
  type ScheduledDork,
  scheduleDorks,
} from "./discovery.js";
import { presetFeeds, presetPages, smgFeedSources, type IndexPreset } from "./presets.js";
import {
  fileIndexFilename,
  isIndexableFileUrl,
  loadFileIndex,
  mergeFileIndex,
  normalizeFileUrl,
  saveFileIndex,
  type FileIndexEntry,
} from "./index-store.js";
import { parseFeed } from "./rss.js";
import { isAdultText } from "./safety.js";
import { isBlockedContent } from "./blocklist.js";
import { firstImage, imageForLink, pageImages, postStarts, socialImage } from "./post-images.js";

/**
 * Builds the local hoster index from two operator-controlled inputs:
 * RSS feeds (each item's title + body) and HTML listing pages.
 *
 * FileJoker itself has no search, so the index is the search: crawl what you
 * already trust, then match titles instantly without touching the network.
 */

export interface IndexContext {
  http: HttpClient;
  logger: Logger;
  signal?: AbortSignal;
  /** Session cookie for feeds that need one (Social Media Girls). */
  cookie?: string;
}

export interface IndexSourceReport {
  name: string;
  found: number;
  error?: string;
}

export interface IndexReport {
  added: number;
  scanned: number;
  total: number;
  updatedAt: number;
  sources: IndexSourceReport[];
}

export interface RefreshOptions {
  /** Built-in/extra presets to include for this run. */
  presets?: IndexPreset[];
  /** Override the dorks from config (CLI --dorks). */
  dorks?: string[];
}

const MAX_DORK_PAGE_FETCHES = 40;

const DORK_PROVIDERS: ReadonlySet<string> = new Set(["google", "brave_api", "searx", "brave"]);

/** An optional second search backend, run in the same refresh as the primary one. */
function extraDorkProvider(): DorkProvider | undefined {
  const value = process.env.FILE_INDEX_EXTRA_SEARCH?.trim().toLowerCase();
  return value && DORK_PROVIDERS.has(value) ? (value as DorkProvider) : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cookieFor(url: string, ctx: IndexContext): Record<string, string> {
  if (!ctx.cookie) return {};
  try {
    if (/(?:^|\.)socialmediagirls\.com$/i.test(new URL(url).hostname)) {
      return { cookie: ctx.cookie };
    }
  } catch {
    // ignore malformed URLs here; config validation handles feed/page URLs
  }
  return {};
}

function feedHeaders(feed: RssFeedConfig, ctx: IndexContext): Record<string, string> {
  return cookieFor(feed.url, ctx);
}

function uniqueFeeds(feeds: RssFeedConfig[]): RssFeedConfig[] {
  const seen = new Set<string>();
  return feeds.filter((feed) => {
    if (seen.has(feed.url)) return false;
    seen.add(feed.url);
    return true;
  });
}

const GENERIC_ANCHOR = /^(?:download|dl|here|link|links|click|click here|source|mirror|file|files?)$/i;

/** Anchors that name an action ("Download or WATCH ONLINE - 143.6 MB") instead of the release. */
function isActionAnchor(anchor: string): boolean {
  const text = anchor
    .replace(/\b\d{3,4}p\b|\b4k\b/gi, " ")
    .replace(/[\d.,]+\s*(?:b|kb|mb|gb|tb)\b/gi, " ")
    .replace(/[^a-z]+/gi, " ")
    .trim()
    .replace(/\s+/g, " ");
  return /^(?:dl|download|watch|stream|play)(?: (?:or|and|download|watch|stream|play|online|now|here|fast|video|link|file|part|full|hd|sd|mkv|mp4))*$/i.test(
    text,
  );
}
const MAX_ARTICLE_FETCHES = 25;

/**
 * Articles and threads already harvested by this process. Their first page rarely changes, so
 * later refreshes skip them and spend their budget on new posts instead of re-fetching the same
 * pages every few hours. Bounded; a restart simply starts over.
 */
const followed = new Set<string>();
const MAX_FOLLOWED = 50_000;
function rememberFollowed(url: string): void {
  if (followed.size >= MAX_FOLLOWED) {
    const oldest = followed.values().next().value;
    if (oldest !== undefined) followed.delete(oldest);
  }
  followed.add(url);
}
/** Test hook. */
export function clearFollowedMemory(): void {
  followed.clear();
}
const MAX_THREADS_PER_REFRESH = 180;

interface CrawlBudget {
  threads: number;
  visited: Set<string>;
}

/** Same-site forum thread links worth following once. */
function threadLinks(html: string, pageUrl: string, limit: number): string[] {
  let origin = "";
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    const absolute = absoluteUrl(match[1] ?? "", pageUrl);
    if (!absolute) continue;
    let parsed: URL;
    try {
      parsed = new URL(absolute);
    } catch {
      continue;
    }
    if (parsed.origin !== origin) continue;
    // XenForo /threads/, phpBB viewtopic / SEO "-t123.html", vBulletin showthread.php.
    if (!/\/(?:threads|topic|viewtopic)\/|showthread\.php|-t\d+\.html$/i.test(parsed.pathname)) continue;
    // Sticky rules/announcement threads contain no releases and would eat the crawl budget.
    const anchor = cleanAnchorText(match[2] ?? "");
    if (
      /(?:^|[-/])(?:rules|announcements?)-t\d+\.html$/i.test(parsed.pathname) ||
      /\b(?:section|forum|board|site)\s+(?:special\s+)?rules\b|\bannouncements?\b/i.test(anchor)
    ) {
      continue;
    }
    // Quote/permalink links add #post anchors to the same thread; canonicalise before dedupe.
    parsed.hash = "";
    const url = parsed.toString();
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= limit) break;
  }
  return out;
}

function cleanAnchorText(value: string): string {
  return decodeHtmlEntities(
    value
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function entryFromLink(
  url: string,
  title: string,
  source: string,
  addedAt: number,
  image?: string,
): FileIndexEntry | undefined {
  const normalized = normalizeFileUrl(url);
  if (!normalized) return undefined;
  const hoster = hosterIdForUrl(normalized);
  if (!hoster || !isIndexableFileUrl(normalized, hoster)) return undefined;
  const cleaned = truncate(cleanAnchorText(title), 300);
  const usable = /^https?:\/\//i.test(cleaned) ? "" : cleaned;
  const finalTitle = usable || fileIndexFilename(normalized) || hoster;
  // A bare file id ("68a079d6c8798ca9…") can never be searched for; skip it.
  if (/^[a-z0-9]{8,64}$/i.test(finalTitle) && !/[a-z]{4}/i.test(finalTitle.replace(/[0-9a-f]/gi, ""))) return undefined;
  if (isBlockedContent(finalTitle, source, normalized)) return undefined;
  return {
    url: normalized,
    title: finalTitle,
    hoster,
    source: truncate(source, 120),
    addedAt,
    ...(image ? { image } : {}),
  };
}

function absoluteUrl(href: string, base: string): string | undefined {
  try {
    return new URL(decodeHtmlEntities(href), base).toString();
  } catch {
    return undefined;
  }
}

/** Pull hoster links out of arbitrary HTML using anchor text and filenames. */
/** Link text that only names the host ("RAPiDGATOR", "NF", "Download from Nitroflare"). */
const HOSTER_WORDS = new Set(
  [
    ...Object.keys(HOSTER_LABELS),
    ...Object.values(HOSTER_LABELS),
    "rg",
    "nf",
    "ddl",
    "fj",
    "k2s",
    "1f",
    "rapidgatornet",
    "nitroflarecom",
    "ddownloadcom",
  ].map((word) => word.toLowerCase().replace(/[^a-z0-9]/g, "")),
);

function isHosterAnchor(anchor: string): boolean {
  const word = anchor
    .toLowerCase()
    .replace(/^(?:download|mirror|get it)\s+(?:from|on|at|via)?\s*/i, "")
    .replace(/[^a-z0-9]/g, "");
  return Boolean(word) && HOSTER_WORDS.has(word);
}

/**
 * Some blogs shorten filenames to initials ("T.E.S.T.2026.720p.WEB.H264-JFF.mkv"). When the post
 * heading names the release ("The Eternal Sunshine Tour 2026 …"), put the full name back while
 * keeping the file's own quality and group: "The.Eternal.Sunshine.Tour.2026.720p.WEB.H264-JFF.mkv".
 * Returns "" when the filename is not abbreviated or the heading does not match its initials.
 */
export function expandInitials(filename: string, heading: string): string {
  const abbreviated = filename.match(/^((?:[A-Za-z0-9]\.){2,})((?:19|20)\d\d\b|S\d{2}(?:E\d{2})?\b)/i);
  if (!abbreviated || !heading) return "";
  const initials = (abbreviated[1] ?? "").replace(/\./g, "").toLowerCase();
  const marker = abbreviated[2] ?? "";
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = heading.match(new RegExp(`^(.*?)[\\s.]+${escaped}\\b`, "i"));
  const words = (named?.[1] ?? "").split(/[\s.]+/).filter(Boolean);
  if (!words.length) return "";
  const headingInitials = words
    .map((w) => w[0] ?? "")
    .join("")
    .toLowerCase();
  if (headingInitials !== initials) return "";
  return `${words.join(".")}.${filename.slice((abbreviated[1] ?? "").length)}`;
}

/**
 * Best title for one hoster link given its context (post heading or feed item title): the
 * filename when it is a full release name, expanded when abbreviated, a long descriptive filename
 * (adult posts often title with the file itself), else the context.
 */
export function titleForLink(url: string, context: string): string {
  const filename = releaseFilename(url);
  if (!filename) return context;
  if (
    context &&
    /^(?:file|video|clip|download|movie)(?:[. _-]+(?:\d{3,4}p|4k|hd|web|x26[45]))*\.\w{2,4}$/i.test(filename)
  ) {
    return context;
  }
  const expanded = expandInitials(filename, context);
  if (expanded) return expanded;
  if (/^(?:[A-Za-z0-9]\.){2,}/.test(filename)) return context || filename;
  if (/(?:19|20)\d\d|S\d{2}E\d{2}|\d{3,4}p/i.test(filename)) return filename;
  // "0001 - 960122 - Drinking Cream Pie From A Glass.mp4" names the release better than
  // "Download or WATCH ONLINE - 143.6 MB".
  const words = filename
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .split(/\s+/)
    .filter((word) => /[a-z]{2,}/i.test(word));
  return filename.length >= 20 && words.length >= 4 ? filename : context || filename;
}

/** A release-style filename from a hoster URL ("Show.S01E02.1080p.mkv"), or "" when there is none. */
function releaseFilename(url: string): string {
  const name = fileIndexFilename(url);
  return /\.[a-z0-9]{2,4}$/i.test(name) && name.length >= 8 ? name : "";
}

/** "Scene Title - pornBB" / "Scene Title | Akiba-Online" → "Scene Title" when the suffix names the site. */
export function stripSiteSuffix(title: string, pageUrl: string): string {
  let host = "";
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, "");
  } catch {
    return title;
  }
  const stem = (host.split(".").slice(-2, -1)[0] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!stem) return title;
  // Last " - X" / " | X" segment; X may itself contain hyphens ("Akiba-Online").
  const match = title.match(/^(.*\S)\s+[-|–—:·]\s+((?:(?!\s[-|–—:·]\s).){2,40})$/);
  if (!match) return title;
  const suffix = (match[2] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return suffix && (suffix.includes(stem) || stem.includes(suffix)) ? (match[1] ?? title) : title;
}

export function extractPageEntries(html: string, pageUrl: string, source: string, now = Date.now()): FileIndexEntry[] {
  const out: FileIndexEntry[] = [];
  const seen = new Set<string>();
  const ogTitle =
    html.match(/<meta[^>]+(?:property|name)=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1] ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:title["']/i)?.[1];
  const pageTitle = stripSiteSuffix(
    cleanAnchorText(ogTitle ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
    pageUrl,
  );
  const push = (url: string, title: string, image?: string) => {
    const entry = entryFromLink(url, title || pageTitle, source, now, image);
    if (!entry || seen.has(entry.url)) return;
    seen.add(entry.url);
    out.push(entry);
  };

  // Collection pages often repeat one heading for dozens of distinct files. Prefer a
  // descriptive filename, but never discard an exclusion or adult marker from the heading.
  const pushFromContext = (url: string, context: string, image?: string) => {
    const heading = context || pageTitle;
    if (isBlockedContent(heading, source, url)) return;
    const name = titleForLink(url, heading);
    push(url, isAdultText(heading, source) && !isAdultText(name, source) ? heading : name, image);
  };

  // Post headings ("<h1 class=entry-title>Show S01E02 1080p WEB</h1>") in document order, so a
  // link labelled only with its host can take the title of the post it sits in.
  const headings: Array<{ at: number; text: string }> = [];
  for (const h of html.matchAll(/<h([1-3])\b([^>]*)>([\s\S]{0,400}?)<\/h\1>/gi)) {
    if (/page-title|site-title|widget/i.test(h[2] ?? "")) continue;
    const text = cleanAnchorText(h[3] ?? "");
    if (text.length >= 6 && !GENERIC_ANCHOR.test(text)) headings.push({ at: h.index ?? 0, text });
  }
  const headingBefore = (at: number): string => {
    let best = "";
    for (const h of headings) {
      if (h.at > at) break;
      if (at - h.at < 40_000) best = h.text;
    }
    return best;
  };

  // Preview pictures: the first content image of the post each link sits in. A single-post
  // article (WordPress `og:type=article`, one `<article>`) often carries its cover only in the
  // social-card tags, so that picture stands in for links that have none of their own.
  const images = pageImages(html, pageUrl);
  const boundaries = [...headings.map((h) => h.at), ...postStarts(html)].sort((a, b) => a - b);
  const imageAt = (at: number) => imageForLink(images, at, boundaries);
  const articleLike =
    /<meta[^>]+(?:property|name)=["']og:type["'][^>]*content=["']article["']/i.test(html) ||
    (html.match(/<article\b/gi)?.length ?? 0) === 1;
  const cover = articleLike ? socialImage(html, pageUrl) : undefined;

  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
    const href = absoluteUrl(match[1] ?? "", pageUrl);
    if (!href || !hosterIdForUrl(href)) continue;
    const anchor = cleanAnchorText(match[2] ?? "");
    const image = imageAt(match.index ?? 0) ?? cover;
    if (
      /^https?:\/\//i.test(anchor) ||
      GENERIC_ANCHOR.test(anchor) ||
      isHosterAnchor(anchor) ||
      isActionAnchor(anchor)
    ) {
      pushFromContext(href, headingBefore(match.index ?? 0), image);
      continue;
    }
    push(href, anchor, image);
  }

  // Links pasted as plain text or hidden in scripts/JSON blobs: give each one the preview and
  // heading of the post it sits in, the same way an anchor is handled.
  for (const link of extractHosterLinks(html)) {
    const at = html.indexOf(link.url);
    const image = at >= 0 ? imageAt(at) : images.length === 1 ? images[0]?.url : cover;
    const context = at >= 0 ? headingBefore(at) : "";
    if (!seen.has(link.url)) pushFromContext(link.url, context, image);
  }
  return out;
}

export class RobotsDisallowedError extends Error {
  constructor(url: string) {
    super(`robots.txt disallows ${new URL(url).origin}${new URL(url).pathname}`);
    this.name = "RobotsDisallowedError";
  }
}

/** Fetch a page for the indexer, honouring robots.txt; file hosts are never fetched. */
async function politeHtml(url: string, ctx: IndexContext): Promise<string> {
  if (!(await indexerMayFetch(url, ctx.http, ctx.signal))) throw new RobotsDisallowedError(url);
  return fetchHtml(url, ctx, { headers: cookieFor(url, ctx) });
}

async function crawlFeed(feed: RssFeedConfig, ctx: IndexContext, now: number): Promise<FileIndexEntry[]> {
  if (!(await indexerMayFetch(feed.url, ctx.http, ctx.signal))) throw new RobotsDisallowedError(feed.url);
  const response = await ctx.http.text(feed.url, {
    timeoutMs: 15_000,
    retries: 1,
    signal: ctx.signal,
    headers: {
      accept: "application/rss+xml, application/xml, text/xml, text/html",
      ...feedHeaders(feed, ctx),
    },
  });
  const entries: FileIndexEntry[] = [];
  const items = parseFeed(response.body).slice(0, 500);
  let articleFetches = 0;
  for (const item of items) {
    const text = [item.description, item.link, item.enclosure].filter(Boolean).join("\n");
    const addedAt = item.pubDate ? Date.parse(item.pubDate) || now : now;
    let found = false;
    const image = firstImage(item.description, item.link ?? feed.url) ?? item.image;
    for (const link of extractHosterLinks(text)) {
      const entry = entryFromLink(link.url, titleForLink(link.url, item.title ?? ""), feed.name, addedAt, image);
      if (entry) {
        entries.push(entry);
        found = true;
      }
    }
    // Many feeds only carry a summary: follow the article once to find the
    // hoster links, bounded so one feed cannot turn into a site crawl.
    if (
      !found &&
      item.link &&
      !followed.has(item.link) &&
      articleFetches < MAX_ARTICLE_FETCHES &&
      /^https?:\/\//i.test(item.link)
    ) {
      articleFetches += 1;
      try {
        const html = await politeHtml(item.link, ctx);
        entries.push(...extractPageEntries(html, item.link, feed.name, addedAt));
        rememberFollowed(item.link);
      } catch (error) {
        ctx.logger.debug({ err: String(error), url: item.link }, "index article failed");
      }
    }
  }
  return entries;
}

function nextPageFromHtml(html: string, base: string): string | undefined {
  const patterns = [
    /<link[^>]+rel=["']next["'][^>]+href=["']([^"']+)["']/i,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']next["']/i,
    /<a[^>]+rel=["']next["'][^>]+href=["']([^"']+)["']/i,
    /<a[^>]+href=["']([^"']+)["'][^>]+rel=["']next["']/i,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      const url = absoluteUrl(match[1], base);
      if (url) return url;
    }
  }
  return undefined;
}

function withPageNumber(url: string, page: number): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}page=${page}`;
}

async function crawlPage(
  page: FileIndexPage,
  ctx: IndexContext,
  now: number,
  budget: CrawlBudget,
): Promise<FileIndexEntry[]> {
  // `{page}` → 1, 2, 3…; `{offset}` → 0, step, 2·step… (phpBB-style "f3-50.html" listings).
  const template = page.url.replace(/%7B(page|offset)%7D/gi, "{$1}");
  const templated = /\{(?:page|offset)\}/.test(template);
  const step = Math.max(1, Math.min(500, page.step ?? 50));
  const pageUrl = (n: number) =>
    template.replace(/\{page\}/g, String(n)).replace(/\{offset\}/g, String((n - 1) * step));
  const maxPages = templated ? Math.max(1, Math.min(50, page.pages ?? 1)) : Math.max(1, Math.min(20, page.pages ?? 5));
  const entries: FileIndexEntry[] = [];
  const visited = new Set<string>();
  let firstError: string | undefined;
  let url: string | undefined = templated ? pageUrl(1) : page.url;

  for (let n = 1; n <= maxPages && url; n++) {
    if (visited.has(url)) break;
    visited.add(url);
    let html: string;
    try {
      html = await politeHtml(url, ctx);
    } catch (error) {
      // One 429 or timeout must not drop the rest of the pages: skip to the next page (when the
      // URL template gives us one) and surface the reason if the whole source ends up empty.
      if (!firstError) firstError = truncate(String(error), 200);
      ctx.logger.debug({ err: String(error), url }, "index page failed");
      if (templated) {
        url = n < maxPages ? pageUrl(n + 1) : undefined;
        continue;
      }
      break;
    }
    entries.push(...extractPageEntries(html, url, page.name, now));

    if (page.follow !== false && budget.threads > 0) {
      // Walk the whole listing page and skip already-harvested threads *before* spending budget;
      // capping the candidate list first left every "found 0" forum stuck on its first 20 threads.
      for (const thread of threadLinks(html, url, 200)) {
        if (budget.threads <= 0) break;
        if (budget.visited.has(thread) || followed.has(thread)) continue;
        budget.visited.add(thread);
        budget.threads -= 1;
        try {
          const threadHtml = await politeHtml(thread, ctx);
          entries.push(...extractPageEntries(threadHtml, thread, page.name, now));
          rememberFollowed(thread);
        } catch (error) {
          ctx.logger.debug({ err: String(error), url: thread }, "index thread failed");
        }
      }
    }

    if (templated) {
      url = n < maxPages ? pageUrl(n + 1) : undefined;
    } else {
      // Follow rel=next when the site offers it; otherwise fall back to
      // ?page=N only when the operator configured a page count.
      url = nextPageFromHtml(html, url) ?? (page.pages ? withPageNumber(page.url, n + 1) : undefined);
      if (page.pages && n + 1 > maxPages) url = undefined;
    }
  }
  if (!entries.length && firstError) throw new Error(firstError);
  return entries;
}

export function hasIndexSources(config: Config, presets: IndexPreset[] = []): boolean {
  if (config.files?.index?.enabled === false || config.files?.enabled === false) return false;
  return Boolean(
    config.files?.feeds?.length ||
      config.files?.index?.pages?.length ||
      config.files?.index?.dorks?.length ||
      presets.length ||
      smgFeedSources(config).length,
  );
}

/**
 * Crawl every configured source, merge into the on-disk index and save it.
 * Failures are per source: one dead feed never discards the rest.
 */
export async function refreshFileIndex(
  config: Config,
  ctx: IndexContext,
  path?: string,
  opts: RefreshOptions = {},
): Promise<IndexReport> {
  const state = await loadFileIndex(path);
  const now = Date.now();
  const sources: IndexSourceReport[] = [];
  const found: FileIndexEntry[] = [];
  let scanned = 0;

  const presets = opts.presets ?? [];
  const feeds = uniqueFeeds([...(config.files?.feeds ?? []), ...presetFeeds(presets), ...smgFeedSources(config)]);
  const pages = [...(config.files?.index?.pages ?? []), ...presetPages(presets)];
  const configuredBudget = Math.round(Number(process.env.FILE_INDEX_THREAD_BUDGET ?? ""));
  const threadBudget =
    Number.isFinite(configuredBudget) && configuredBudget > 0
      ? Math.min(2000, configuredBudget)
      : MAX_THREADS_PER_REFRESH;
  const budget: CrawlBudget = { threads: threadBudget, visited: new Set() };

  for (const feed of feeds) {
    scanned += 1;
    try {
      const entries = await crawlFeed(feed, ctx, now);
      found.push(...entries);
      sources.push({ name: feed.name, found: entries.length });
    } catch (error) {
      sources.push({ name: feed.name, found: 0, error: truncate(String(error), 200) });
    }
  }

  // Share the thread budget fairly: each source that follows threads gets an equal slice, and
  // whatever a source leaves unused rolls over to the ones after it.
  let following = pages.filter((p) => p.follow !== false).length;
  for (const page of pages) {
    scanned += 1;
    try {
      let slice = budget;
      if (page.follow !== false && following > 0) {
        const share = Math.max(20, Math.floor(budget.threads / following));
        slice = { threads: Math.min(share, budget.threads), visited: budget.visited };
        following -= 1;
      }
      const before = slice.threads;
      const entries = await crawlPage(page, ctx, now, slice);
      if (slice !== budget) budget.threads -= before - slice.threads;
      found.push(...entries);
      sources.push({ name: page.name, found: entries.length });
    } catch (error) {
      sources.push({ name: page.name, found: 0, error: truncate(String(error), 200) });
    }
  }

  const configured = opts.dorks ?? config.files?.index?.dorks ?? [];
  const auto = configured.length > 0 && configured.every((dork) => /^(?:auto|default|defaults)$/i.test(dork));
  const pool = auto ? DORK_POOL : configured;
  // FILE_INDEX_DORKS_PER_RUN rotates through the pool (and its deeper result pages) a few dorks
  // per refresh, so a small API quota reaches every query. "auto" rotates 4 per run by default;
  // an explicit list without the variable runs every dork each time, as before.
  const perRunRaw = Math.round(Number(process.env.FILE_INDEX_DORKS_PER_RUN ?? ""));
  const perRun = Number.isFinite(perRunRaw) && perRunRaw > 0 ? perRunRaw : auto ? 4 : 0;
  const refreshHours = config.files?.index?.refreshHours || 6;
  const slot = Math.floor(now / (refreshHours * 3_600_000));
  const scheduled: ScheduledDork[] =
    perRun > 0 ? scheduleDorks(pool, perRun, slot) : pool.map((query) => ({ query, page: 0 }));
  const dorks = scheduled;
  if (dorks.length) {
    const provider = resolveDorkProvider(config);
    // A metered backend (Brave) can be paired with a free one (a local SearxNG) so every dork
    // reaches two indexes without spending more quota. FILE_INDEX_EXTRA_SEARCH names it.
    const extra = extraDorkProvider();
    const extraProvider = extra && extra !== provider ? extra : undefined;
    const perDork = config.files?.index?.maxResultsPerDork ?? 10;
    const budgetRaw = Math.round(Number(process.env.FILE_INDEX_DORK_PAGE_FETCHES ?? ""));
    let pageBudget = Math.min(
      200,
      Math.max(1, Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : MAX_DORK_PAGE_FETCHES),
    );
    const visitedHits = new Set<string>();
    /** Turn search hits into index entries, following result pages within the shared budget. */
    const collect = async (hits: Array<{ url: string; title?: string }>, label: string): Promise<number> => {
      let hitsFound = 0;
      for (const hit of hits) {
        if (hosterIdForUrl(hit.url)) {
          const entry = entryFromLink(hit.url, hit.title ?? "", label, now);
          if (entry) {
            found.push(entry);
            hitsFound += 1;
          }
          continue;
        }
        if (visitedHits.has(hit.url)) continue;
        visitedHits.add(hit.url);
        if (pageBudget <= 0) continue;
        pageBudget -= 1;
        try {
          const html = await politeHtml(hit.url, ctx);
          const entries = extractPageEntries(html, hit.url, label, now);
          found.push(...entries);
          hitsFound += entries.length;
        } catch (error) {
          ctx.logger.debug({ err: String(error), url: hit.url }, "dork result page failed");
        }
      }
      return hitsFound;
    };
    let primaryRateLimited = false;
    let extraRateLimited = false;
    for (const { query: dork, page: dorkPage } of dorks) {
      const label = `Dork: ${dork}`;
      scanned += 1;
      try {
        const hits = await runDork(dork, provider, ctx, perDork, dorkPage);
        const hitsFound = await collect(hits, label);
        sources.push({ name: label, found: hitsFound });
      } catch (error) {
        sources.push({ name: label, found: 0, error: truncate(String(error), 200) });
        // Search engines punish bursts; keep what we have and stop this run.
        if (/HTTP 429|429/.test(String(error))) {
          ctx.logger.warn({ provider }, "dork backend rate-limited; stopping this run");
          primaryRateLimited = true;
        }
      }
      if (extraProvider && !extraRateLimited) {
        const extraLabel = `Extra (${extraProvider}): ${dork}`;
        scanned += 1;
        try {
          const hits = await runDork(dork, extraProvider, ctx, perDork, dorkPage);
          const hitsFound = await collect(hits, extraLabel);
          sources.push({ name: extraLabel, found: hitsFound });
        } catch (error) {
          sources.push({ name: extraLabel, found: 0, error: truncate(String(error), 200) });
          if (/HTTP 429|429/.test(String(error))) {
            ctx.logger.warn({ provider: extraProvider }, "extra dork backend rate-limited; skipping it");
            extraRateLimited = true;
          }
        }
      }
      if (primaryRateLimited) break;
      // Keep automated queries gentle; Brave's HTML endpoint is rate-limited.
      await sleep(provider === "brave" ? 12_000 : 1_200);
    }
  }

  const entries = mergeFileIndex(state.entries, found);
  const updatedAt = now;
  await saveFileIndex({ entries, updatedAt }, path);
  return {
    added: Math.max(0, entries.length - state.entries.length),
    scanned,
    total: entries.length,
    updatedAt,
    sources,
  };
}
