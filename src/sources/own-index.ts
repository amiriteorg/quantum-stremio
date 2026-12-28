import { titleMatches } from "../core/arabic.js";
import { looksAdult, parseReleaseName, queryMatches } from "../core/title.js";
import type { Candidate, SearchQuery } from "../core/types.js";
import { normalizeHash } from "../core/util.js";
import { makeTorrentCandidate, queryTitles } from "./torrent/common.js";
import { isSafeCandidate } from "./files/safety.js";
import type { Source, SourceContext } from "./types.js";

/**
 * Supplementary source backed by a self-hosted qntm-core instance (own DHT index).
 *
 * Off unless the operator sets `QNTM_CORE_URL` in the server environment. It is additive: live
 * torrent/NZB/index sources stay authoritative, and failures or timeouts degrade to no results.
 * Results stay metadata-only magnets, and adult names never enter safe-mode searches.
 */

const QNTM_CORE_TIMEOUT_MS = 3_000;

interface QntmCoreHit {
  info_hash?: unknown;
  title?: unknown;
  total_size?: unknown;
  seeders?: unknown;
  kind?: unknown;
  year?: unknown;
  season?: unknown;
  episode?: unknown;
  files?: unknown;
}

interface QntmCoreSearchResponse {
  hits?: unknown;
}

export function qntmCoreUrl(): string | undefined {
  const raw = process.env.QNTM_CORE_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function fileCount(value: unknown): number | undefined {
  return Array.isArray(value) && value.length ? value.length : undefined;
}

function matchesQuery(hit: QntmCoreHit, title: string, query: SearchQuery): boolean {
  const kind = asString(hit.kind);
  if (kind && kind !== "movie" && kind !== "series" && kind !== "anime") return false;
  const parsed = parseReleaseName(title);
  if (query.adult !== true && (parsed.adult === true || looksAdult(title))) return false;
  if (query.type === "movie") {
    if (kind === "series" || kind === "anime") return false;
    if (parsed.season !== undefined || parsed.episode !== undefined) return false;
    if (query.year !== undefined && parsed.year !== undefined && Math.abs(parsed.year - query.year) > 1) {
      return false;
    }
  } else {
    const season = asNumber(hit.season) ?? parsed.season;
    const episode = asNumber(hit.episode) ?? parsed.episode;
    if (season === undefined && episode === undefined) return false;
    if (query.season !== undefined && season !== undefined && season !== query.season) return false;
    if (query.episode !== undefined && episode !== undefined && episode !== query.episode) return false;
  }
  const bases = [query.title, ...(query.altTitles ?? [])];
  return bases.some((base) => queryMatches(base, [title])) || titleMatches(bases, title);
}

export function createQntmCoreSource(baseUrl: string): Source {
  const base = baseUrl.replace(/\/+$/, "");
  return {
    id: "qntm-core",
    label: "QNTM Index",
    protocol: "torrent",
    supports(query) {
      return Boolean(query.title.trim());
    },
    async search(query: SearchQuery, ctx: SourceContext, limit: number): Promise<Candidate[]> {
      const titles = queryTitles(query, 4);
      if (!titles.length) return [];
      const candidates: Candidate[] = [];
      const seen = new Set<string>();
      for (const title of titles) {
        const params = new URLSearchParams({
          q: title,
          limit: String(Math.min(50, Math.max(limit * 2, 10))),
        });
        let body: QntmCoreSearchResponse;
        try {
          body = await ctx.http.json<QntmCoreSearchResponse>(`${base}/search?${params.toString()}`, {
            timeoutMs: QNTM_CORE_TIMEOUT_MS,
            retries: 0,
            signal: ctx.signal,
          });
        } catch (error) {
          ctx.logger.debug({ err: String(error) }, "qntm-core search failed");
          continue;
        }
        const hits = Array.isArray(body?.hits) ? (body.hits as QntmCoreHit[]) : [];
        let added = 0;
        for (const hit of hits) {
          if (candidates.length >= Math.max(1, limit)) break;
          const hitTitle = asString(hit?.title);
          const hash = normalizeHash(asString(hit?.info_hash));
          if (!hitTitle || !hash) continue;
          if (!matchesQuery(hit, hitTitle, query)) continue;
          const seeders = asNumber(hit.seeders);
          const size = asNumber(hit.total_size);
          const candidate = makeTorrentCandidate({
            title: hitTitle,
            sourceId: "qntm-core",
            sourceLabel: "QNTM Index",
            hash,
            size,
            seeders,
            query,
            fileCount: fileCount(hit.files),
            ...(query.adult === true ? { adult: true } : {}),
          });
          if (!candidate || seen.has(candidate.key)) continue;
          if (query.adult !== true && !isSafeCandidate(candidate)) continue;
          // year/season/episode from the index's parser fill gaps in the TS parser result.
          const year = asNumber(hit.year);
          const season = asNumber(hit.season);
          const episode = asNumber(hit.episode);
          const parsed = { ...candidate.parsed };
          if (parsed.season === undefined && season !== undefined) parsed.season = season;
          if (parsed.episode === undefined && episode !== undefined) parsed.episode = episode;
          const resolvedYear = candidate.year ?? year ?? parsed.year;
          seen.add(candidate.key);
          added += 1;
          candidates.push({
            ...candidate,
            parsed,
            ...(resolvedYear !== undefined ? { year: resolvedYear } : {}),
          });
        }
        if (added > 0) break;
      }
      return candidates;
    },
  };
}
