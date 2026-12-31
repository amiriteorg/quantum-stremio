/**
 * Response times and failure rates of the public search sources, for `/health`.
 *
 * In memory, since the last restart. Only the built-in public sources are recorded: users' own
 * indexers, Easynews and file feeds are private to them and never appear here.
 */

const PUBLIC_SOURCES = new Set([
  "apibay",
  "bitsearch",
  "knaben",
  "yts",
  "eztv",
  "torrentscsv",
  "nyaa",
  "archive",
  "index",
]);

interface Stat {
  requests: number;
  errors: number;
  /** Exponentially weighted moving average of response time. */
  avgMs: number;
  lastMs: number;
  lastError?: number;
  samples: number[];
  /** Outcomes of the most recent requests (true = ok), so recovery shows up quickly. */
  recent: boolean[];
}

const stats = new Map<string, Stat>();
const SAMPLE_SIZE = 200;
const RECENT_SIZE = 20;

export function recordSource(id: string, ms: number, ok: boolean, now = Date.now()): void {
  if (!PUBLIC_SOURCES.has(id)) return;
  const stat = stats.get(id) ?? { requests: 0, errors: 0, avgMs: ms, lastMs: ms, samples: [], recent: [] };
  stat.recent.push(ok);
  if (stat.recent.length > RECENT_SIZE) stat.recent.shift();
  stat.requests += 1;
  stat.lastMs = Math.round(ms);
  stat.avgMs = stat.avgMs * 0.8 + ms * 0.2;
  stat.samples.push(ms);
  if (stat.samples.length > SAMPLE_SIZE) stat.samples.shift();
  if (!ok) {
    stat.errors += 1;
    stat.lastError = now;
  }
  stats.set(id, stat);
}

export interface SourceHealth {
  id: string;
  requests: number;
  errorRate: number;
  avgMs: number;
  p95Ms: number;
  lastErrorAt?: string;
  /** Requests in the recent window (up to the last 20) and their error rate. */
  recentRequests: number;
  recentErrorRate: number;
}

export function sourceHealth(): SourceHealth[] {
  return [...stats.entries()]
    .map(([id, stat]) => {
      const sorted = [...stat.samples].sort((a, b) => a - b);
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
      return {
        id,
        requests: stat.requests,
        errorRate: stat.requests ? Math.round((stat.errors / stat.requests) * 1000) / 1000 : 0,
        avgMs: Math.round(stat.avgMs),
        p95Ms: Math.round(p95),
        recentRequests: stat.recent.length,
        recentErrorRate: stat.recent.length
          ? Math.round((stat.recent.filter((ok) => !ok).length / stat.recent.length) * 1000) / 1000
          : 0,
        ...(stat.lastError ? { lastErrorAt: new Date(stat.lastError).toISOString() } : {}),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Test hook. */
export function resetSourceStats(): void {
  stats.clear();
}
