import { createCache, cacheKey } from "../../core/cache.js";
import type { HttpClient } from "../../core/http.js";
import { parseReleaseName, looksAdult, queryMatches } from "../../core/title.js";
import type { Logger } from "../../core/types.js";
import { packId, unpackId } from "../../core/tokens.js";
import type { AdultProvider, AdultScene } from "../types.js";

const API = "https://api.theporndb.net";
const TPDB_TTL = 10 * 60_000;

const searchCache = createCache<AdultScene[]>({ max: 500, ttlMs: TPDB_TTL });
const findCache = createCache<AdultScene | undefined>({ max: 1000, ttlMs: 6 * 60 * 60_000 });

interface TpdbImage {
  url?: string;
  full?: string;
  large?: string;
  medium?: string;
}

interface TpdbTag {
  name?: string;
  uuid?: string;
}

interface TpdbPerformer {
  name?: string;
}

interface TpdbSite {
  name?: string;
}

interface TpdbScene {
  id?: string;
  uuid?: string;
  title?: string;
  slug?: string;
  description?: string;
  date?: string;
  image?: string | null;
  poster?: string | null;
  poster_image?: string | null;
  background?: TpdbImage;
  posters?: TpdbImage;
  duration?: number | null;
  trailer?: string | null;
  rating?: number | null;
  url?: string;
  performers?: TpdbPerformer[];
  site?: TpdbSite;
  tags?: TpdbTag[];
  type?: string;
}

type TpdbKind = "scenes" | "movies" | "jav";

interface TpdbListResponse {
  data?: TpdbScene[];
}

function authHeaders(key: string): Record<string, string> {
  return {
    authorization: `Bearer ${key}`,
    accept: "application/json",
  };
}

function firstUrl(...values: Array<string | null | undefined>): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && /^https?:\/\//i.test(value)) return value;
  }
  return undefined;
}

function mapScene(item: TpdbScene, kind: TpdbKind): AdultScene {
  const id = item.uuid ?? item.id ?? item.slug ?? "unknown";
  const title = item.title ?? item.slug ?? "Untitled";
  const parsed = parseReleaseName(title);
  const date = item.date ?? undefined;
  const year = date ? Number(date.slice(0, 4)) : parsed.year;
  const poster = firstUrl(
    item.poster,
    item.poster_image,
    item.image,
    item.posters?.full,
    item.posters?.large,
    item.posters?.medium,
    item.background?.full,
  );
  const background = firstUrl(item.background?.full, item.background?.large, poster);
  const performers = (item.performers ?? []).map((p) => p.name).filter((name): name is string => Boolean(name));
  const tags = (item.tags ?? []).map((t) => t.name).filter((name): name is string => Boolean(name));
  const trailer = firstUrl(item.trailer);
  return {
    provider: "tpdb",
    id: `quantum:a:tpdb:${kind}:${id}`,
    title,
    ...(date ? { date } : {}),
    ...(year ? { year } : {}),
    ...(poster ? { poster } : {}),
    ...(background ? { background } : {}),
    ...(item.description ? { description: item.description.slice(0, 2000) } : {}),
    performers,
    ...(item.site?.name ? { site: item.site.name } : {}),
    tags,
    ...(item.duration ? { durationMinutes: Math.round(item.duration / 60) } : {}),
    ...(trailer ? { trailer } : {}),
    ...(typeof item.rating === "number" && Number.isFinite(item.rating) ? { rating: item.rating } : {}),
    ...(item.url ? { url: item.url } : {}),
    protocol: "metadata",
  };
}

function isReleaseLike(query: string): boolean {
  return /\b(?:s\d{1,2}e\d{1,3}|1080p|720p|2160p|4k|web-?dl|bluray|xxx)\b/i.test(query);
}

/** Resolve one TPDB scene/movie id (numeric or uuid) straight to metadata. */
export async function findTpdbScene(
  http: HttpClient,
  apiKey: string | undefined,
  id: string,
  kind: TpdbKind,
  signal?: AbortSignal,
): Promise<AdultScene | undefined> {
  const key = apiKey?.trim();
  const sceneId = id.trim();
  if (!key || !sceneId) return undefined;
  return findCache.getOrSet(cacheKey(["tpdb-find-direct", kind, sceneId]), 6 * 60 * 60_000, async () => {
    try {
      const response = await http.json<{ data?: TpdbScene }>(`${API}/${kind}/${encodeURIComponent(sceneId)}`, {
        timeoutMs: 10_000,
        ...(signal ? { signal } : {}),
        headers: authHeaders(key),
      });
      return response.data ? mapScene(response.data, kind) : undefined;
    } catch {
      return undefined;
    }
  }) as Promise<AdultScene | undefined>;
}

export function createTpdbProvider(key: string | undefined): AdultProvider {
  return {
    id: "tpdb",
    label: "ThePornDB",
    enabled(config) {
      return Boolean(config.adult?.tpdb ?? key);
    },
    async search(query, ctx, limit): Promise<AdultScene[]> {
      const apiKey = ctx.config.adult?.tpdb ?? key;
      if (!apiKey || !query.trim()) return [];
      const cacheId = cacheKey(["tpdb", query.toLowerCase(), limit]);
      return searchCache.getOrSet(cacheId, TPDB_TTL, async () => {
        const param = isReleaseLike(query) ? "parse" : "q";
        // JAV is excluded by operator decision (see src/sources/files/blocklist.ts).
        const kinds: TpdbKind[] = ["scenes", "movies"];
        const settled = await Promise.allSettled(
          kinds.map(async (kind) => {
            const url = new URL(`${API}/${kind}`);
            url.searchParams.set(param, query);
            url.searchParams.set("per_page", String(Math.min(20, Math.max(8, Math.ceil(limit / 2)))));
            url.searchParams.set("orderBy", "most_relevant");
            try {
              const response = await ctx.http.json<TpdbListResponse>(url.toString(), {
                timeoutMs: 10_000,
                signal: ctx.signal,
                headers: authHeaders(apiKey),
              });
              return (response.data ?? []).map((item) => mapScene(item, kind));
            } catch (error) {
              ctx.logger.debug({ err: String(error), source: "tpdb", kind }, "TPDB search failed");
              return [];
            }
          }),
        );
        const scenes: AdultScene[] = [];
        const seen = new Set<string>();
        for (const result of settled) {
          if (result.status !== "fulfilled") continue;
          for (const scene of result.value) {
            if (seen.has(scene.id)) continue;
            seen.add(scene.id);
            scenes.push(scene);
          }
        }
        return scenes
          .filter((scene) => queryMatches(query, [scene.title, ...scene.performers, ...scene.tags]))
          .slice(0, limit);
      });
    },
    async find(metaId, ctx): Promise<AdultScene | undefined> {
      const parts = metaId.split(":");
      // quantum:a:tpdb:<kind>:<id>
      const kind = parts[3] as TpdbKind | undefined;
      const id = parts.slice(4).join(":");
      if (!kind || !["scenes", "movies", "jav"].includes(kind) || !id) return undefined;
      const apiKey = ctx.config.adult?.tpdb ?? key;
      if (!apiKey) return undefined;
      return findCache.getOrSet(cacheKey(["tpdb-find", metaId]), 6 * 60 * 60_000, async () => {
        try {
          const url = `${API}/${kind}/${encodeURIComponent(id)}`;
          const response = await ctx.http.json<{ data?: TpdbScene }>(url, {
            timeoutMs: 10_000,
            signal: ctx.signal,
            headers: authHeaders(apiKey),
          });
          return response.data ? mapScene(response.data, kind) : undefined;
        } catch (error) {
          ctx.logger.debug({ err: String(error), metaId }, "TPDB find failed");
          return undefined;
        }
      }) as Promise<AdultScene | undefined>;
    },
    async recent(ctx, limit, genre, page = 1): Promise<AdultScene[]> {
      const apiKey = ctx.config.adult?.tpdb ?? key;
      if (!apiKey) return [];
      const kind: TpdbKind = "scenes";
      const url = new URL(`${API}/${kind}`);
      url.searchParams.set("per_page", String(Math.min(25, Math.max(10, limit))));
      url.searchParams.set("page", String(Math.max(1, Math.trunc(page))));
      if (genre) {
        url.searchParams.set("q", genre);
        url.searchParams.set("orderBy", "most_relevant");
      } else {
        url.searchParams.set("orderBy", "recently_released");
      }
      return searchCache.getOrSet(cacheKey(["tpdb-recent", kind, genre, limit, page]), TPDB_TTL, async () => {
        try {
          const response = await ctx.http.json<TpdbListResponse>(url.toString(), {
            timeoutMs: 10_000,
            signal: ctx.signal,
            headers: authHeaders(apiKey),
          });
          const scenes = (response.data ?? []).map((item) => mapScene(item, kind));
          if (genre) {
            const g = genre.toLowerCase();
            return scenes.filter((s) => s.tags.some((tag) => tag.toLowerCase().includes(g)) || looksAdult(s.title));
          }
          return scenes;
        } catch (error) {
          ctx.logger.debug({ err: String(error), source: "tpdb", kind }, "TPDB recent failed");
          return [];
        }
      });
    },
  };
}

export function tpdbSceneFromCatalogId(id: string): { kind: TpdbKind; id: string } | undefined {
  const parts = id.split(":");
  if (parts[0] !== "quantum" || parts[1] !== "a" || parts[2] !== "tpdb") return undefined;
  const kind = parts[3] as TpdbKind | undefined;
  const sceneId = parts.slice(4).join(":");
  if (!kind || !sceneId) return undefined;
  return { kind, id: sceneId };
}

export function encodeTpdbMeta(kind: TpdbKind, id: string): string {
  return `quantum:a:tpdb:${kind}:${id}`;
}

export function packWebScene(scene: AdultScene): string {
  return `quantum:w:${packId({
    u: scene.webUrl,
    t: scene.title,
    p: scene.poster,
    d: scene.durationMinutes,
    x: scene.extractor,
    ...(scene.tags?.length ? { g: scene.tags.slice(0, 6) } : {}),
    ...(scene.rating ? { r: scene.rating } : {}),
  })}`;
}

export function unpackWebScene(id: string):
  | {
      url: string;
      title: string;
      poster?: string;
      duration?: number;
      extractor?: string;
      tags?: string[];
      rating?: number;
    }
  | undefined {
  if (!id.startsWith("quantum:w:")) return undefined;
  const payload = unpackId<{ u?: string; t?: string; p?: string; d?: number; x?: string; g?: unknown; r?: unknown }>(
    id.slice("quantum:w:".length),
  );
  if (!payload?.u || !payload.t) return undefined;
  const tags = Array.isArray(payload.g)
    ? payload.g.filter((tag): tag is string => typeof tag === "string" && tag.length > 0).slice(0, 6)
    : [];
  return {
    url: payload.u,
    title: payload.t,
    ...(payload.p ? { poster: payload.p } : {}),
    ...(payload.d ? { duration: payload.d } : {}),
    ...(payload.x ? { extractor: payload.x } : {}),
    ...(tags.length ? { tags } : {}),
    ...(typeof payload.r === "number" && Number.isFinite(payload.r) && payload.r > 0 ? { rating: payload.r } : {}),
  };
}

export type { Logger };
