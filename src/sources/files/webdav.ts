import { createCache, cacheKey } from "../../core/cache.js";
import { parseReleaseName } from "../../core/title.js";
import { isVideoFile } from "../../core/util.js";
import type { Candidate, Config, WebdavConfig } from "../../core/types.js";
import type { Source, SourceContext } from "../types.js";
import { isArchive } from "./index-source.js";
import { searchFileIndex, type FileIndexEntry } from "./index-store.js";
import { queryTitles } from "../torrent/common.js";

/**
 * Videos on the visitor's own Nextcloud (or any WebDAV drive). Listings are live and per-user:
 * they are never written to the server-wide file index, and the credentials only travel in the
 * visitor's config and the sealed play token.
 */

const listingCache = createCache<WebdavItem[]>({ max: 40, ttlMs: 60_000 });

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/></d:prop></d:propfind>`;

interface WebdavItem {
  url: string;
  name: string;
  size?: number;
  addedAt: number;
  collection?: boolean;
}

function basicAuth(webdav: WebdavConfig): string {
  return `Basic ${Buffer.from(`${webdav.user}:${webdav.password}`).toString("base64")}`;
}

/** Basic auth for a WebDAV URL, when the candidate points inside the configured folder. */
export function webdavAuthHeaders(config: Config, url: string): Record<string, string> {
  const webdav = config.files?.webdav;
  if (!webdav || !url.startsWith(webdav.url)) return {};
  return { authorization: basicAuth(webdav) };
}

/** Inner text of the first `<name>` element (any namespace prefix) in a multistatus block. */
function tagText(block: string, name: string): string | undefined {
  const match = new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>`, "i").exec(block);
  return match?.[1]?.trim();
}

function parseResponses(xml: string, base: URL): WebdavItem[] {
  const items: WebdavItem[] = [];
  const blocks = xml.match(/<(?:[\w.-]+:)?response\b[\s\S]*?<\/(?:[\w.-]+:)?response>/gi) ?? [];
  for (const block of blocks) {
    const href = tagText(block, "href");
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.origin !== base.origin) continue;
    const collection = /<(?:[\w.-]+:)?collection\b/i.test(tagText(block, "resourcetype") ?? "");
    const display = tagText(block, "displayname");
    let rawName = display ?? "";
    if (!rawName) {
      try {
        rawName = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "");
      } catch {
        rawName = url.pathname.split("/").filter(Boolean).pop() ?? "";
      }
    }
    const name = rawName.trim();
    if (!name) continue;
    const size = Number(tagText(block, "getcontentlength") ?? "");
    const modified = Date.parse(tagText(block, "getlastmodified") ?? "");
    items.push({
      url: url.toString(),
      name,
      ...(Number.isFinite(size) && size > 0 ? { size } : {}),
      addedAt: Number.isFinite(modified) ? modified : 0,
      ...(collection ? { collection: true } : {}),
    });
  }
  return items;
}

async function propfind(ctx: SourceContext, webdav: WebdavConfig, url: string): Promise<WebdavItem[]> {
  const response = await ctx.http.text(url, {
    method: "PROPFIND",
    headers: {
      authorization: basicAuth(webdav),
      depth: "1",
      "content-type": "application/xml; charset=utf-8",
    },
    body: PROPFIND_BODY,
    timeoutMs: 8_000,
    signal: ctx.signal,
  });
  return parseResponses(response.body, new URL(url));
}

/**
 * Bounded walk of the folder (two levels, sixteen folders, eight seconds, 400 files). Nextcloud
 * often refuses `Depth: infinity`, and one deep tree must not stall a stream request.
 */
async function listWebdav(ctx: SourceContext, webdav: WebdavConfig): Promise<WebdavItem[]> {
  const key = cacheKey(["webdav", webdav.url, webdav.user]);
  return listingCache.getOrSet(key, 60_000, async () => {
    const files: WebdavItem[] = [];
    const queue: Array<{ url: string; depth: number }> = [{ url: webdav.url, depth: 0 }];
    const seen = new Set<string>();
    const deadline = Date.now() + 8_000;
    let visited = 0;
    while (queue.length && files.length < 400 && visited < 16 && Date.now() < deadline) {
      if (ctx.signal?.aborted) break;
      const next = queue.shift();
      if (!next || seen.has(next.url)) continue;
      seen.add(next.url);
      visited += 1;
      let items: WebdavItem[] = [];
      try {
        items = await propfind(ctx, webdav, next.url);
      } catch (error) {
        ctx.logger.debug({ err: String(error) }, "WebDAV folder listing failed");
        continue;
      }
      for (const item of items) {
        // The response set includes the folder itself.
        if (item.url.replace(/\/+$/, "") === next.url.replace(/\/+$/, "")) continue;
        if (item.collection) {
          if (next.depth < 2) queue.push({ url: item.url, depth: next.depth + 1 });
          continue;
        }
        if (!isVideoFile(item.name)) continue;
        if (isArchive({ title: item.name, url: item.url })) continue;
        files.push(item);
      }
    }
    return files;
  });
}

function webdavCandidate(file: WebdavItem, label: string): Candidate {
  const parsed = parseReleaseName(file.name);
  return {
    key: `webdav:${file.url}`,
    title: file.name,
    parsed,
    protocol: "web",
    sourceId: "webdav",
    sourceLabel: label,
    webUrl: file.url,
    direct: true,
    webdav: true,
    ...(file.size ? { size: file.size } : {}),
    ...(parsed.adult ? { adult: true } : {}),
  };
}

/**
 * The folder's video files, newest first, for the "My cloud" catalog row. The caller decides how
 * adult-looking names are treated; nothing here is cached beyond the short listing cache.
 */
export async function listWebdavVideos(webdav: WebdavConfig, ctx: SourceContext, limit = 60): Promise<Candidate[]> {
  const files = await listWebdav(ctx, webdav);
  const label = webdav.name?.trim() || "My cloud";
  return [...files]
    .sort((a, b) => b.addedAt - a.addedAt || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, Math.min(400, limit)))
    .map((file) => webdavCandidate(file, label));
}

/** A source over one WebDAV folder; searches match the folder's video file names. */
export function createWebdavSource(webdav: WebdavConfig): Source {
  const label = webdav.name?.trim() || "My cloud";
  return {
    id: "webdav",
    label,
    protocol: "web",
    supports(query) {
      return query.type === "movie" || query.type === "series";
    },
    async search(query, ctx, limit): Promise<Candidate[]> {
      const files = await listWebdav(ctx, webdav);
      if (!files.length) return [];
      const byUrl = new Map(files.map((file) => [file.url, file]));
      const entries: FileIndexEntry[] = files.map((file) => ({
        url: file.url,
        title: file.name,
        hoster: "generic",
        source: label,
        addedAt: file.addedAt,
      }));
      const matchedEntries: FileIndexEntry[] = [];
      const seenUrls = new Set<string>();
      for (const title of queryTitles(query, 4)) {
        for (const entry of searchFileIndex(entries, title, { limit, minCoverage: 0.6 })) {
          if (seenUrls.has(entry.url)) continue;
          seenUrls.add(entry.url);
          matchedEntries.push(entry);
          if (matchedEntries.length >= limit) break;
        }
        if (matchedEntries.length >= limit) break;
      }
      const candidates: Candidate[] = [];
      for (const entry of matchedEntries) {
        const file = byUrl.get(entry.url);
        if (!file) continue;
        const candidate = webdavCandidate(file, label);
        // Adult-looking files follow the same opt-in rule as every other source.
        if (candidate.adult && query.adult !== true) continue;
        candidates.push(candidate);
      }
      return candidates;
    },
  };
}
