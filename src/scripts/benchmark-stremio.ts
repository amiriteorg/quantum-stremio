import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig } from "../core/config.js";
import { createHttp } from "../core/http.js";
import { createLogger } from "../core/logger.js";
import { searchAdultIndexOnly } from "../sources/files/index.js";
import { indexSource } from "../sources/files/index-source.js";
import { indexSnapshot, saveFileIndex, type FileIndexEntry } from "../sources/files/index-store.js";

// Exercise the actual source and catalog readers, including the first query after a minute.
// Only the wall clock advances. Durations use the monotonic clock.
export async function benchmarkStremio(count: number): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "quantum-bench-"));
  const previous = process.env.FILE_INDEX_FILE;
  const now = Date.now;
  let clock = now();
  try {
    process.env.FILE_INDEX_FILE = join(dir, "index.json");
    Date.now = () => clock;
    const entries = Array.from({ length: count }, (_, i): FileIndexEntry => {
      const safe = i % 3 === 0;
      const title = `${safe ? "Quiet.Harbor" : "Studio.Scene.XXX"}.${i % 101}.2024.1080p.WEB-DL.mkv`;
      return {
        url: `https://filejoker.net/${String(i).padStart(12, "0")}/${title}`,
        title,
        hoster: "filejoker",
        source: safe ? "Movies" : "Adult",
        addedAt: clock - i,
      };
    });
    await saveFileIndex({ entries, updatedAt: clock });
    const ctx = {
      config: normalizeConfig({ adult: { enabled: true }, files: { hosters: { filejoker: { apiKey: "fixture" } } } }),
      logger: createLogger(),
      http: createHttp(),
      baseUrl: "https://example.test",
    };
    if (process.argv.includes("--first-page")) {
      const { buildServer } = await import("../server/app.js");
      const app = buildServer({ envConfig: normalizeConfig({ files: { enabled: false } }), alertWebhook: null });
      try {
        await app.ready();
        const started = performance.now();
        const snapshot = await indexSnapshot();
        if (snapshot.entries.length !== count) throw new Error("unexpected index size");
        console.log("load ms", Math.round(performance.now() - started));
        for (const q of ["Quiet Harbor", "Quiet Harbor", "Studio Scene", "Harrbor"]) {
          const start = performance.now();
          const response = await app.inject({ url: "/files?q=" + encodeURIComponent(q) });
          if (response.statusCode !== 200) throw new Error("file search failed");
          console.log(q, "ms", (performance.now() - start).toFixed(1), "bytes", response.rawPayload.length);
        }
        console.log("peak RSS KiB", process.resourceUsage().maxRSS);
      } finally {
        await app.close();
      }
      return;
    }
    const queries = {
      safe: () => indexSource.search({ type: "movie", title: "Quiet Harbor" }, ctx, 30),
      adult: () => indexSource.search({ type: "movie", title: "Studio Scene", adult: true }, ctx, 30),
      catalog: () => searchAdultIndexOnly("Studio Scene", 30),
    };
    const sample = async () => {
      const times: Record<string, number> = {};
      for (const [label, search] of Object.entries(queries)) {
        const start = performance.now();
        const results = await search();
        times[label] = Number((performance.now() - start).toFixed(3));
        if (results.length !== 30) throw new Error(`${label}: expected 30 rows, got ${results.length}`);
      }
      return times;
    };
    console.log("cold ms", await sample());
    for (let i = 0; i < 10; i++) {
      clock += 61_000;
      console.log("recheck ms", await sample(), "repeat ms", await sample());
    }
    console.log("peak RSS KiB", process.resourceUsage().maxRSS);
  } finally {
    Date.now = now;
    if (previous === undefined) delete process.env.FILE_INDEX_FILE;
    else process.env.FILE_INDEX_FILE = previous;
    await rm(dir, { recursive: true, force: true });
  }
}
