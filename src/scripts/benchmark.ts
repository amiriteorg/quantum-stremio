import { normalizeText, parseReleaseName } from "../core/title.js";
import {
  FILE_INDEX_MAX_ENTRIES,
  mergeFileIndex,
  searchFileIndex,
  type FileIndexEntry,
} from "../sources/files/index-store.js";

/**
 * Local benchmark for Quantum's hot paths. Run with `npm run benchmark`.
 * Uses deterministic synthetic data so numbers are comparable between runs.
 */

const TITLES_WORDS = [
  "Lena",
  "Paul",
  "Brazzers",
  "Scene",
  "1080p",
  "2160p",
  "WEB",
  "DL",
  "x264",
  "GRP",
  "Anal",
  "Big",
  "Tits",
  "OnlyFans",
  "Fansly",
  "Amateur",
  "HD",
  "VR",
  "Matrix",
  "Reloaded",
  "Season",
  "Complete",
  "BluRay",
  "HDR",
  "Vlog",
  "Tender",
];
const HOSTS = ["filejoker", "keep2share", "rapidgator", "nitroflare", "uploady", "mega"] as const;

function seededEntries(count: number): FileIndexEntry[] {
  let seed = 123456789;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const out: FileIndexEntry[] = [];
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const host = HOSTS[Math.floor(rnd() * HOSTS.length)] ?? HOSTS[0];
    const words = Array.from(
      { length: 4 + Math.floor(rnd() * 8) },
      () => TITLES_WORDS[Math.floor(rnd() * TITLES_WORDS.length)] ?? "Scene",
    ).join(rnd() > 0.5 ? "." : " ");
    const title = `${words}.${2020 + Math.floor(rnd() * 5)}.1080p.WEB-DL.x264-GRP${i}.mkv`;
    const url =
      host === "keep2share"
        ? `https://k2s.cc/file/${String(i).padStart(12, "0")}/x.mkv`
        : `https://${host}.net/${String(i).padStart(12, "0")}/x.mkv`;
    out.push({
      url,
      title,
      hoster: host,
      source: rnd() > 0.3 ? "PornBB HD Videos" : "RlsBB TV",
      addedAt: now - i * 1000,
    });
  }
  return out;
}

function timed(label: string, run: () => unknown): number {
  const start = performance.now();
  const result = run();
  const ms = performance.now() - start;
  const size = Array.isArray(result) ? ` (${result.length})` : "";
  console.log(`${label.padEnd(42)} ${ms.toFixed(1).padStart(8)} ms${size}`);
  return ms;
}

const countArg = process.argv.find((arg) => arg.startsWith("--entries="));
// Allow the QA spec's 20x current-index-size run (100k live cap -> 2M synthetic entries).
const count = Math.max(1_000, Math.min(2_000_000, Number(countArg?.split("=")[1] ?? 100_000) || 100_000));
console.log(`Quantum benchmark — ${count.toLocaleString()} synthetic index entries`);
if (process.argv.includes("--stremio")) {
  const { benchmarkStremio } = await import("./benchmark-stremio.js");
  await benchmarkStremio(count);
} else {
  benchmarkIndex();
}

function benchmarkIndex(): void {
  const entries = seededEntries(count);
  timed("index search cold (Lena Paul)", () => searchFileIndex(entries, "Lena Paul", { limit: 30 }));
  timed("index search warm same query", () => searchFileIndex(entries, "Lena Paul", { limit: 30 }));
  timed("index search warm new query", () => searchFileIndex(entries, "Brazzers Anal", { limit: 30 }));
  timed("index search language filter", () => searchFileIndex(entries, "Matrix", { limit: 30, lang: "fr" }));
  const pool = entries.filter((_, index) => index % 2 === 0);
  timed("filtered pool search cold", () => searchFileIndex(pool, "OnlyFans VR", { limit: 30 }));
  timed("filtered pool search warm", () => searchFileIndex(pool, "OnlyFans VR", { limit: 30 }));
  timed("merge existing + 5k incoming", () => mergeFileIndex(entries, seededEntries(5_000), FILE_INDEX_MAX_ENTRIES));
  timed("normalize 50k titles", () => {
    for (let i = 0; i < Math.min(50_000, entries.length); i++) normalizeText(entries[i]?.title ?? "");
  });
  timed("parseReleaseName 20k titles", () => {
    for (let i = 0; i < Math.min(20_000, entries.length); i++) parseReleaseName(entries[i]?.title ?? "");
  });
}
