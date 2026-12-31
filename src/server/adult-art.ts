import { cacheKey, createCache } from "../core/cache.js";
import type { HttpClient } from "../core/http.js";
import { normalizeText } from "../core/title.js";
import { detectAdultRelease } from "../core/adult-detect.js";
import { shortHash } from "../core/tokens.js";
import type { Config, Logger } from "../core/types.js";
import { metadataProviders } from "../sources/index.js";
import { pornddSource } from "../sources/files/porndd.js";
import type { AdultScene, SourceContext } from "../sources/types.js";

/**
 * Artwork for adult torrent, NZB and file releases.
 *
 * Mainstream releases resolve posters through Cinemeta. Adult releases have no IMDb page, so a
 * release name is matched against the visitor's adult metadata providers (ThePornDB, StashDB,
 * FansDB) first, then against the keyless PornDD search catalog for a scene thumbnail. Answers are
 * cached (and in-flight deduplicated) so a catalog page or detail view never hammers providers.
 */

export interface AdultArt {
  poster: string;
  background?: string;
  source: "tpdb" | "stashdb" | "fansdb" | "porndd";
  scene?: AdultScene;
  description?: string;
  performers?: string[];
  site?: string;
  tags?: string[];
  year?: number;
}

const artCache = createCache<AdultArt | null>({ max: 4_000, ttlMs: 6 * 60 * 60_000 });
const inflight = new Map<string, Promise<AdultArt | undefined>>();

const RELEASE_NOISE =
  /\b(?:xxx|1080p|2160p|1440p|720p|480p|540p|4k|uhd|hdr(?:10)?|sdr|dv|dovi|remux|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|hdrip|dvdrip|hdtv|x264|x265|h264|h265|hevc|avc|aac|ac3|eac3|ddp?\d*(?:[._]\d)?|flac|dts|10bit|8bit|proper|repack|internal|complete|extended|uncut|unrated|mp4|mkv|avi|wmv|mov|webm|m4v|siterip)\b/gi;

/** Turn an adult release name into a short scene-title query, or undefined when nothing remains. */
export function adultArtQuery(releaseTitle: string): string | undefined {
  const spaced = String(releaseTitle ?? "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!spaced) return undefined;
  // Date-coded scene names ("Brazzers 25 02 11 ...") add noise to provider queries.
  const cleaned = spaced
    .replace(RELEASE_NOISE, " ")
    .replace(/\b\d{1,2} \d{1,2} \d{1,2}\b/g, " ")
    .replace(/[^a-z0-9][-–—]+$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2) return undefined;
  return cleaned.slice(0, 120);
}

/** Queries for the keyless PornDD fallback, broadest last (release title, then performer/title tails). */
export function adultArtQueries(releaseTitle: string): string[] {
  const primary = adultArtQuery(releaseTitle);
  if (!primary) return [];
  const out = [primary];
  const words = primary.split(/\s+/).filter(Boolean);
  if (words.length > 2) out.push(words.slice(-2).join(" "));
  const studio = detectAdultRelease(releaseTitle).studio;
  if (studio) {
    const lower = studio.toLowerCase();
    const rest = words.filter((word) => word.toLowerCase() !== lower).join(" ");
    if (rest.split(/\s+/).length >= 2) out.push(rest);
  }
  return [...new Set(out.filter((query) => query.length >= 2))].slice(0, 3);
}

function providerSignature(config: Config): string {
  const ids = metadataProviders(config).map((provider) => provider.id);
  const keyHash = shortHash(
    JSON.stringify([
      config.adult?.tpdb ?? "",
      config.adult?.stashdb?.url ?? "",
      config.adult?.stashdb?.key ?? "",
      config.adult?.fansdb ?? "",
      config.files?.enabled !== false && config.files?.porndd !== false,
    ]),
    12,
  );
  return `${ids.join(",")}|${keyHash}`;
}

function boundedSignal(parent: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

function artFromScene(scene: AdultScene & { poster: string }): AdultArt {
  return {
    poster: scene.poster,
    source: scene.provider === "web" ? "tpdb" : scene.provider,
    scene,
    ...(scene.background ? { background: scene.background } : {}),
    ...(scene.description ? { description: scene.description } : {}),
    ...(scene.performers.length ? { performers: scene.performers } : {}),
    ...(scene.site ? { site: scene.site } : {}),
    ...(scene.tags.length ? { tags: scene.tags } : {}),
    ...(scene.year ? { year: scene.year } : {}),
  };
}

export async function findAdultArt(
  config: Config,
  http: HttpClient,
  logger: Logger,
  releaseTitle: string,
  signal?: AbortSignal,
): Promise<AdultArt | undefined> {
  const query = adultArtQuery(releaseTitle);
  if (!query) return undefined;
  const key = cacheKey(["adult-art", providerSignature(config), normalizeText(query)]);
  const cached = artCache.get(key);
  if (cached !== undefined) return cached ?? undefined;
  const pending = inflight.get(key);
  if (pending) return pending;

  const lookup = (async (): Promise<AdultArt | undefined> => {
    const baseCtx: SourceContext = {
      config,
      http,
      logger,
      baseUrl: "https://qntm.sh",
      ...(signal ? { signal } : {}),
    };
    const providers = metadataProviders(config);
    if (providers.length) {
      const settled = await Promise.allSettled(
        providers.map(async (provider) => {
          const scenes = await provider.search(query, { ...baseCtx, signal: boundedSignal(signal, 4_500) }, 6);
          return scenes.find((scene): scene is AdultScene & { poster: string } => Boolean(scene.poster));
        }),
      );
      for (const result of settled) {
        if (result.status === "fulfilled" && result.value) {
          const art = artFromScene(result.value);
          artCache.set(key, art);
          return art;
        }
      }
    }

    // Keyless fallback: PornDD's search cards already carry a scene thumbnail. Try the full title
    // first, then shorter performer/title tails so date codes and studio prefixes do not hide a match.
    if (config.files?.enabled !== false && config.files?.porndd !== false) {
      for (const pornddQuery of adultArtQueries(releaseTitle)) {
        try {
          const hits = await pornddSource.search(
            { type: "movie", title: pornddQuery, adult: true },
            { ...baseCtx, signal: boundedSignal(signal, 2_800) },
            3,
          );
          const hit = hits.find((candidate) => Boolean(candidate.poster));
          if (hit?.poster) {
            const art: AdultArt = {
              poster: hit.poster,
              source: "porndd",
              ...(hit.description ? { description: hit.description } : {}),
              ...(hit.site ? { site: hit.site } : {}),
              ...(hit.tags?.length ? { tags: hit.tags } : {}),
              ...(hit.year ? { year: hit.year } : {}),
            };
            artCache.set(key, art);
            return art;
          }
        } catch (error) {
          logger.debug({ err: String(error), query: pornddQuery }, "adult art PornDD lookup failed");
        }
      }
    }

    // Missing art is remembered briefly so a burst of requests does not repeat the lookups.
    artCache.set(key, null, 30 * 60_000);
    return undefined;
  })();

  inflight.set(key, lookup);
  try {
    return await lookup;
  } finally {
    inflight.delete(key);
  }
}

/** Lazy image URL for adult rows: the route resolves the scene cover, else the neutral 18+ cover. */
export function adultPosterRoute(baseUrl: string, releaseTitle: string): string {
  return `${baseUrl}/files/adult-poster?t=${encodeURIComponent(releaseTitle.slice(0, 200))}`;
}

/** Test hook. */
export function resetAdultArtCache(): void {
  artCache.clear();
  inflight.clear();
}
