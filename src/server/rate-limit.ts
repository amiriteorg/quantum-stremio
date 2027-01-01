/**
 * Per-client request limits for the public routes.
 *
 * A fixed one-minute window per client address and route group, kept in memory (no store, no
 * dependency). The limits are generous for a person using Stremio or the website and only stop
 * scripts hammering search, the image proxy or the poster lookups, which would otherwise use up
 * the operator's upstream quotas. Static assets and `/health` are never limited.
 */

export type RateGroup = "addon" | "play" | "media" | "search" | "image" | "page" | "check";

/** Requests per minute per client for each group. */
export const DEFAULT_LIMITS: Record<RateGroup, number> = {
  // Stremio fires manifest, catalog, meta, stream and subtitle requests while browsing.
  addon: 240,
  // Opening a stream or a hoster link.
  play: 60,
  // HLS segments, manifest refreshes and range reads must not exhaust the start budget.
  media: 360,
  // File search, the JSON API, feeds and poster lookups (one page shows ~20 posters).
  search: 120,
  // Proxied images: catalogue art scrolls fast.
  image: 600,
  // Other HTML pages.
  page: 120,
  // "Check my keys": each press contacts several services, so it gets a small budget of its own.
  check: 6,
};

const WINDOW_MS = 60_000;
const MAX_CLIENTS = 50_000;

/** Which group a request path belongs to, or undefined when it is never limited. */
export function rateGroupFor(method: string, path: string): RateGroup | undefined {
  const p = path.split("?")[0] ?? "/";
  if (
    p === "/health" ||
    p.startsWith("/assets/") ||
    p === "/favicon.ico" ||
    p === "/robots.txt" ||
    p === "/app/sw.js" ||
    p === "/app/manifest.webmanifest"
  )
    return undefined;
  // Posters and previews load many per results page: they share the image budget, not search's.
  if (p.startsWith("/img/") || p === "/files/poster" || p === "/files/adult-poster" || p.startsWith("/files/preview/"))
    return "image";
  if (p === "/api/keys/check") return "check";
  if (p.startsWith("/x/")) return "media";
  if (/^\/(?:[^/]+\/)?(?:p|d|x|l)\/[^/]+$/.test(p)) return "play";
  if (p === "/files" || p.startsWith("/files/") || p.startsWith("/api/") || p === "/opensearch.xml")
    return method === "GET" && p === "/files/adult" ? "page" : "search";
  if (/(?:^|\/)(?:manifest\.json|catalog\/|meta\/|stream\/|subtitles\/)/.test(p)) return "addon";
  return "page";
}

export interface RateDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the window resets. */
  resetSeconds: number;
}

export class RateLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limits: Record<RateGroup, number> = DEFAULT_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  check(client: string, group: RateGroup): RateDecision {
    const limit = this.limits[group];
    const at = this.now();
    const key = `${group}|${client}`;
    let entry = this.hits.get(key);
    if (!entry || at - entry.start >= WINDOW_MS) {
      if (!entry && this.hits.size >= MAX_CLIENTS) this.sweep(at);
      entry = { start: at, count: 0 };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    const resetSeconds = Math.max(1, Math.ceil((entry.start + WINDOW_MS - at) / 1000));
    return {
      allowed: entry.count <= limit,
      limit,
      remaining: Math.max(0, limit - entry.count),
      resetSeconds,
    };
  }

  /** Drop finished windows; if every window is live, drop the oldest half. */
  private sweep(at: number): void {
    for (const [key, entry] of this.hits) if (at - entry.start >= WINDOW_MS) this.hits.delete(key);
    if (this.hits.size < MAX_CLIENTS) return;
    let drop = Math.floor(this.hits.size / 2);
    for (const key of this.hits.keys()) {
      if (drop-- <= 0) break;
      this.hits.delete(key);
    }
  }
}

/**
 * Limits from `RATE_LIMIT`: unset or `on` uses the defaults, `off` disables limiting, and a number
 * scales every default (`2` doubles them, `0.5` halves them).
 */
export function rateLimitsFromEnv(value = process.env.RATE_LIMIT): Record<RateGroup, number> | undefined {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "false" || raw === "0") return undefined;
  const factor = raw === "" || raw === "on" || raw === "true" ? 1 : Number(raw);
  if (!Number.isFinite(factor) || factor <= 0) return DEFAULT_LIMITS;
  const scaled = {} as Record<RateGroup, number>;
  for (const [group, limit] of Object.entries(DEFAULT_LIMITS) as Array<[RateGroup, number]>)
    scaled[group] = Math.max(1, Math.round(limit * factor));
  return scaled;
}
