import { createCache, cacheKey } from "../../core/cache.js";
import type { Candidate, SearchQuery } from "../../core/types.js";
import { parseReleaseName } from "../../core/title.js";
import { isVideoFile, truncate } from "../../core/util.js";
import { queryTitles } from "./common.js";
import type { Source, SourceContext } from "../types.js";

const SEARCH_TTL = 10 * 60_000;
const META_TTL = 6 * 60 * 60_000;

const searchCache = createCache<Candidate[]>({ max: 300, ttlMs: SEARCH_TTL });
const metaCache = createCache<ArchiveCandidate | undefined>({ max: 600, ttlMs: META_TTL });

export interface ArchiveCandidate extends Candidate {
  identifier?: string;
}

interface ArchiveDoc {
  identifier?: string;
  title?: string;
  year?: string | number;
  description?: string;
}

interface ArchiveSearchResponse {
  response?: { numFound?: number; docs?: ArchiveDoc[] };
}

interface ArchiveFile {
  name?: string;
  size?: string | number;
  format?: string;
  length?: string | number;
}

interface ArchiveMetadataResponse {
  metadata?: { title?: string; year?: string | number; description?: string | string[] };
  files?: ArchiveFile[];
  server?: string;
  dir?: string;
}

function yearOf(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = String(value).match(/\b(18|19|20)\d{2}\b/);
  return match ? Number(match[0]) : undefined;
}

function bestFile(files: ArchiveFile[]): ArchiveFile | undefined {
  const videos = files.filter((file) => file.name && isVideoFile(file.name) && Number(file.size ?? 0) > 20_000_000);
  if (!videos.length) return undefined;
  const score = (file: ArchiveFile): number => {
    const name = (file.name ?? "").toLowerCase();
    let value = Math.log10(Number(file.size ?? 1));
    if (/\.mp4$/.test(name)) value += 8;
    if (/\.mkv$/.test(name)) value += 6;
    if (/\.webm$/.test(name)) value += 4;
    if (/512kb|256kb/.test(name)) value -= 3;
    if (/sample|trailer/.test(name)) value -= 4;
    return value;
  };
  return [...videos].sort((a, b) => score(b) - score(a))[0];
}

function directUrl(identifier: string, name: string): string {
  const path = name.split("/").map(encodeURIComponent).join("/");
  return `https://archive.org/download/${encodeURIComponent(identifier)}/${path}`;
}

async function metadataCandidate(
  doc: ArchiveDoc,
  query: SearchQuery,
  ctx: SourceContext,
): Promise<ArchiveCandidate | undefined> {
  const identifier = doc.identifier;
  if (!identifier) return undefined;
  const cached = await metaCache.getOrSet(cacheKey(["archive-meta", identifier]), META_TTL, async () => {
    let metadata: ArchiveMetadataResponse;
    try {
      metadata = await ctx.http.json<ArchiveMetadataResponse>(
        `https://archive.org/metadata/${encodeURIComponent(identifier)}`,
        {
          timeoutMs: 12_000,
          signal: ctx.signal,
        },
      );
    } catch {
      return undefined;
    }
    const file = bestFile(metadata.files ?? []);
    if (!file?.name) return undefined;
    const title = String(metadata.metadata?.title ?? doc.title ?? identifier);
    const year = yearOf(metadata.metadata?.year) ?? yearOf(doc.year);
    const description = Array.isArray(metadata.metadata?.description)
      ? metadata.metadata?.description.join(" ")
      : metadata.metadata?.description;
    const parsed = parseReleaseName(`${title} ${file.name}`);
    const size = Number(file.size ?? 0);
    return {
      key: `web:archive:${identifier}`,
      title: `${title}${year ? ` (${year})` : ""}${parsed.quality ? ` ${parsed.quality}` : ""}`.trim(),
      parsed,
      protocol: "web",
      sourceId: "archive",
      sourceLabel: "Internet Archive",
      webUrl: directUrl(identifier, file.name),
      webExtractor: "archive",
      direct: true,
      adult: false,
      identifier,
      ...(size > 0 ? { size } : {}),
      ...(year ? { year } : {}),
      poster: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
      ...(description ? { description: truncate(String(description), 800) } : {}),
    } satisfies ArchiveCandidate;
  });
  // Only keep results close to the requested title's year when both are known.
  if (cached?.year && query.year && Math.abs(cached.year - query.year) > 2) return undefined;
  return cached;
}

/**
 * Internet Archive's feature-film collection is a large, legal, keyless source
 * of direct MP4/MKV streams — a useful free fallback for older and public-domain
 * cinema.
 */
export const archiveSource: Source = {
  id: "archive",
  label: "Internet Archive",
  protocol: "web",
  supports(query) {
    return query.type === "movie" && !query.adult;
  },
  async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
    if (ctx.config.torrent?.archive === false) return [];
    const titles = queryTitles(query);
    if (!titles.length) return [];
    const key = cacheKey(["archive", titles.map((title) => title.toLowerCase()).join("|"), query.year, limit]);
    const results = await searchCache.getOrSet(key, SEARCH_TTL, async () => {
      const searchOne = async (title: string): Promise<ArchiveDoc[]> => {
        const url = new URL("https://archive.org/advancedsearch.php");
        const terms = [`title:(${title.replace(/["()]/g, " ").trim()})`, "mediatype:movies"];
        if (query.year) terms.push(`year:[${query.year - 1} TO ${query.year + 1}]`);
        url.searchParams.set("q", terms.join(" AND "));
        for (const field of ["identifier", "title", "year", "description"]) {
          url.searchParams.append("fl[]", field);
        }
        url.searchParams.set("rows", String(Math.min(12, Math.max(4, limit))));
        url.searchParams.set("page", "1");
        url.searchParams.set("output", "json");
        url.searchParams.set("sort[]", "downloads desc");
        try {
          const response = await ctx.http.json<ArchiveSearchResponse>(url.toString(), {
            timeoutMs: 12_000,
            signal: ctx.signal,
          });
          return (response.response?.docs ?? []).filter((doc) => doc.identifier && doc.title);
        } catch (error) {
          ctx.logger.debug({ err: String(error), source: "archive" }, "archive search failed");
          return [];
        }
      };
      let docBatches: ArchiveDoc[][];
      if (titles.length === 1 && titles[0]) {
        docBatches = [await searchOne(titles[0])];
      } else {
        const settled = await Promise.allSettled(titles.map(searchOne));
        docBatches = settled.map((result) => (result.status === "fulfilled" ? result.value : []));
      }
      const docs: ArchiveDoc[] = [];
      const seen = new Set<string>();
      for (const batch of docBatches) {
        for (const doc of batch) {
          if (!doc.identifier || seen.has(doc.identifier)) continue;
          seen.add(doc.identifier);
          docs.push(doc);
        }
      }
      const settled = await Promise.allSettled(docs.slice(0, 6).map((doc) => metadataCandidate(doc, query, ctx)));
      const out: Candidate[] = [];
      for (const result of settled) {
        if (result.status === "fulfilled" && result.value) out.push(result.value);
      }
      return out;
    });
    return results.slice(0, limit);
  },
};
