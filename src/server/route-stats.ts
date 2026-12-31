/**
 * Response times of this server's own routes, for `/health` and `/status`.
 *
 * In memory, since the last restart: request counts, server errors and p50/p95 latency over the
 * last few hundred requests per route kind. Nothing about the request (URL, config, client) is
 * kept — only which kind of route it was, how long it took and whether it failed.
 */

export type RouteKind =
  "stream" | "catalog" | "meta" | "subtitles" | "manifest" | "play" | "files" | "preview" | "image" | "api" | "page";

const SAMPLE_SIZE = 500;

interface RouteStat {
  requests: number;
  serverErrors: number;
  samples: number[];
}

const stats = new Map<RouteKind, RouteStat>();

/** Which kind of route a path is; undefined for health checks and static assets. */
export function routeKind(path: string): RouteKind | undefined {
  const p = path.split("?")[0] ?? "/";
  if (p === "/health" || p === "/status" || p.startsWith("/assets/") || p === "/favicon.ico" || p === "/robots.txt")
    return undefined;
  if (/(?:^|\/)stream\//.test(p)) return "stream";
  if (/(?:^|\/)catalog\//.test(p)) return "catalog";
  if (/(?:^|\/)meta\//.test(p)) return "meta";
  if (/(?:^|\/)subtitles\//.test(p)) return "subtitles";
  if (/(?:^|\/)manifest\.json$/.test(p)) return "manifest";
  if (/^\/(?:[^/]+\/)?(?:p|d|x|l)\/[^/]+$/.test(p)) return "play";
  if (p.startsWith("/files/preview/")) return "preview";
  if (p.startsWith("/img/") || p === "/files/poster" || p === "/files/adult-poster") return "image";
  if (p === "/files" || p.startsWith("/files/") || p.startsWith("/api/files")) return "files";
  if (p.startsWith("/api/")) return "api";
  return "page";
}

export function recordRoute(kind: RouteKind, ms: number, status: number): void {
  const stat = stats.get(kind) ?? { requests: 0, serverErrors: 0, samples: [] };
  stat.requests += 1;
  if (status >= 500) stat.serverErrors += 1;
  stat.samples.push(ms);
  if (stat.samples.length > SAMPLE_SIZE) stat.samples.shift();
  stats.set(kind, stat);
}

export interface RouteHealth {
  route: RouteKind;
  requests: number;
  serverErrors: number;
  p50Ms: number;
  p95Ms: number;
}

function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
}

export function routeHealth(): RouteHealth[] {
  return [...stats.entries()]
    .map(([route, stat]) => {
      const sorted = [...stat.samples].sort((a, b) => a - b);
      return {
        route,
        requests: stat.requests,
        serverErrors: stat.serverErrors,
        p50Ms: Math.round(percentile(sorted, 0.5)),
        p95Ms: Math.round(percentile(sorted, 0.95)),
      };
    })
    .sort((a, b) => b.requests - a.requests);
}

/** Test hook. */
export function resetRouteStats(): void {
  stats.clear();
}
