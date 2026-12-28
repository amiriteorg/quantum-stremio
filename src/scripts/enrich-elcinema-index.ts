import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { containsArabic, arabicNormalized, latinFolded, plainTitle } from "../core/arabic.js";
import type { MediaType } from "../core/types.js";
import { ELCINEMA_INDEX_VERSION, elcinemaIndexPath, type ElcinemaWork } from "../meta/elcinema-index.js";

/**
 * Clean, organize, and enrich `.quantum-elcinema-index.json` with IMDb (`tt...`) and TVDB ids.
 *
 * Usage:
 *   npm run enrich:elcinema -- --clean-only
 *   npm run enrich:elcinema -- --limit 500
 *   npm run enrich:elcinema -- --type series --limit 300 --delay 150
 *   TMDB_API_KEY=... npm run enrich:elcinema -- --limit 1000
 *
 * Flags:
 *   --clean-only     Organize & deduplicate titles only (no network calls)
 *   --dry-run        Print stats without writing to disk
 *   --limit <n>      Max works to query from remote APIs (default: 200)
 *   --offset <n>     Skip the first <n> candidate works (default: 0)
 *   --type <t>       Only enrich `movie` or `series`
 *   --delay <ms>     Delay between remote lookups per worker (default: 120)
 *   --concurrency <n> Parallel workers (default: 3)
 *   --save-every <n> Persist progress after every <n> updates (default: 50)
 *   --backup         Write a `.bak` copy before modifying (auto-enabled on --clean-only)
 */

interface RawIndex {
  v?: number;
  updatedAt?: number;
  works?: ElcinemaWork[];
}

interface CliOptions {
  filePath: string;
  cleanOnly: boolean;
  dryRun: boolean;
  limit: number;
  offset: number;
  type?: MediaType;
  delayMs: number;
  concurrency: number;
  saveEvery: number;
  backup: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const numVal = (flag: string, fallback: number, min = 0, max = 100_000): number => {
    const raw = getVal(flag);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(parsed)));
  };
  const rawType = getVal("--type");
  const type: MediaType | undefined = rawType === "movie" || rawType === "series" ? rawType : undefined;
  const rawFile = getVal("--file");
  const cleanOnly = argv.includes("--clean-only");
  return {
    filePath: rawFile ? resolve(rawFile) : elcinemaIndexPath(),
    cleanOnly,
    dryRun: argv.includes("--dry-run"),
    limit: numVal("--limit", 200, 1, 200_000),
    offset: numVal("--offset", 0, 0, 200_000),
    ...(type ? { type } : {}),
    delayMs: numVal("--delay", 120, 0, 5_000),
    concurrency: numVal("--concurrency", 3, 1, 8),
    saveEvery: numVal("--save-every", 50, 5, 1_000),
    backup: argv.includes("--backup") || cleanOnly,
  };
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function cleanText(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\s+/g, " ").trim().slice(0, 300);
  return cleaned || undefined;
}

function compareIdDesc(a: string, b: string): number {
  if (a.length !== b.length) return b.length - a.length;
  return b.localeCompare(a);
}

export interface CleanStats {
  total: number;
  movedEnToAr: number;
  droppedDuplicateEn: number;
  droppedDuplicateAr: number;
  normalizedWhitespace: number;
}

function cleanAndOrganizeWorks(works: ElcinemaWork[]): { works: ElcinemaWork[]; stats: CleanStats } {
  const stats: CleanStats = {
    total: 0,
    movedEnToAr: 0,
    droppedDuplicateEn: 0,
    droppedDuplicateAr: 0,
    normalizedWhitespace: 0,
  };
  const byId = new Map<string, ElcinemaWork>();
  for (const raw of works) {
    const id = typeof raw.id === "string" ? raw.id.trim() : String(raw.id ?? "").trim();
    if (!/^\d+$/.test(id)) continue;
    const type: MediaType | undefined = raw.type === "movie" || raw.type === "series" ? raw.type : undefined;
    if (!type) continue;

    let ar = cleanText(raw.ar);
    let en = cleanText(raw.en);
    if ((raw.ar && raw.ar !== ar) || (raw.en && raw.en !== en)) stats.normalizedWhitespace += 1;

    // Move Arabic mistakenly stored only in `en` into `ar`.
    if (en && containsArabic(en) && !ar) {
      ar = en;
      en = undefined;
      stats.movedEnToAr += 1;
    }

    // Remove identical duplicates depending on script.
    if (ar && en && ar === en) {
      if (containsArabic(ar)) {
        en = undefined;
        stats.droppedDuplicateEn += 1;
      } else {
        ar = undefined;
        stats.droppedDuplicateAr += 1;
      }
    }

    if (!ar && !en) continue;
    const year =
      typeof raw.year === "number" && Number.isInteger(raw.year) && raw.year >= 1870 && raw.year <= 2100
        ? raw.year
        : undefined;
    const imdbId =
      typeof raw.imdbId === "string" && /^tt\d{5,10}$/i.test(raw.imdbId.trim())
        ? raw.imdbId.trim().toLowerCase()
        : undefined;
    const tvdbId =
      typeof raw.tvdbId === "number" && Number.isInteger(raw.tvdbId) && raw.tvdbId > 0 && raw.tvdbId <= 999_999_999
        ? raw.tvdbId
        : undefined;

    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, {
        id,
        type,
        ...(year !== undefined ? { year } : {}),
        ...(ar ? { ar } : {}),
        ...(en ? { en } : {}),
        ...(imdbId ? { imdbId } : {}),
        ...(tvdbId !== undefined ? { tvdbId } : {}),
      });
    } else {
      const mergedYear = existing.year ?? year;
      const mergedAr = existing.ar ?? ar;
      const mergedEn = existing.en ?? en;
      const mergedImdb = existing.imdbId ?? imdbId;
      const mergedTvdb = existing.tvdbId ?? tvdbId;
      byId.set(id, {
        id,
        type: existing.type,
        ...(mergedYear !== undefined ? { year: mergedYear } : {}),
        ...(mergedAr ? { ar: mergedAr } : {}),
        ...(mergedEn ? { en: mergedEn } : {}),
        ...(mergedImdb ? { imdbId: mergedImdb } : {}),
        ...(mergedTvdb !== undefined ? { tvdbId: mergedTvdb } : {}),
      });
    }
  }
  const sorted = [...byId.values()].sort((a, b) => compareIdDesc(a.id, b.id));
  stats.total = sorted.length;
  return { works: sorted, stats };
}

function normTitleForCompare(value: string): string {
  return containsArabic(value) ? arabicNormalized(value).toLowerCase() : plainTitle(latinFolded(value));
}

function titlesClose(work: ElcinemaWork, candidateTitle: string): boolean {
  const cand = normTitleForCompare(candidateTitle);
  if (!cand) return false;
  for (const title of [work.en, work.ar]) {
    if (!title) continue;
    if (normTitleForCompare(title) === cand) return true;
  }
  return false;
}

async function fetchJson<T>(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 8_000,
): Promise<T | undefined> {
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "quantum-stremio/1.0", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    return (await res.json()) as T;
  } catch {
    return undefined;
  }
}

interface ImdbSuggestion {
  id?: string;
  l?: string;
  qid?: string;
  y?: number;
}

async function lookupImdbSuggestion(work: ElcinemaWork): Promise<string | undefined> {
  const queryTitle = work.en ?? work.ar;
  if (!queryTitle) return undefined;
  const url = `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(queryTitle)}.json`;
  const data = await fetchJson<{ d?: ImdbSuggestion[] }>(url);
  const items = data?.d ?? [];
  const wantedQids =
    work.type === "movie" ? new Set(["movie", "tvMovie", "short", "video"]) : new Set(["tvSeries", "tvMiniSeries"]);
  for (const item of items) {
    if (!item.id || !/^tt\d{5,10}$/i.test(item.id)) continue;
    if (item.qid && !wantedQids.has(item.qid)) continue;
    if (work.year !== undefined && item.y !== undefined && Math.abs(item.y - work.year) > 1) continue;
    if (!item.l || !titlesClose(work, item.l)) continue;
    return item.id.toLowerCase();
  }
  return undefined;
}

interface TmdbSearchResult {
  results?: Array<{
    id?: number;
    title?: string;
    name?: string;
    original_title?: string;
    original_name?: string;
    release_date?: string;
    first_air_date?: string;
  }>;
}

interface TmdbExternalIds {
  imdb_id?: string | null;
  tvdb_id?: number | null;
}

async function lookupTmdbIds(work: ElcinemaWork, apiKey: string): Promise<{ imdbId?: string; tvdbId?: number }> {
  const queryTitle = work.en ?? work.ar;
  if (!queryTitle) return {};
  const kind = work.type === "movie" ? "movie" : "tv";
  const url = new URL(`https://api.themoviedb.org/3/search/${kind}`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("query", queryTitle);
  if (work.year !== undefined)
    url.searchParams.set(kind === "movie" ? "year" : "first_air_date_year", String(work.year));
  const data = await fetchJson<TmdbSearchResult>(url.toString());
  const results = data?.results ?? [];
  let matchedId: number | undefined;
  for (const item of results) {
    if (!item.id) continue;
    const date = item.release_date ?? item.first_air_date ?? "";
    const yearMatch = date.match(/^(\d{4})/);
    const candYear = yearMatch?.[1] ? Number(yearMatch[1]) : undefined;
    if (work.year !== undefined && candYear !== undefined && Math.abs(candYear - work.year) > 1) continue;
    const names = [item.title, item.name, item.original_title, item.original_name].filter((v): v is string =>
      Boolean(v),
    );
    if (names.some((name) => titlesClose(work, name))) {
      matchedId = item.id;
      break;
    }
  }
  if (!matchedId) return {};
  const extUrl = `https://api.themoviedb.org/3/${kind}/${matchedId}/external_ids?api_key=${encodeURIComponent(apiKey)}`;
  const ext = await fetchJson<TmdbExternalIds>(extUrl);
  const out: { imdbId?: string; tvdbId?: number } = {};
  if (ext?.imdb_id && /^tt\d{5,10}$/i.test(ext.imdb_id)) out.imdbId = ext.imdb_id.toLowerCase();
  if (typeof ext?.tvdb_id === "number" && Number.isInteger(ext.tvdb_id) && ext.tvdb_id > 0) out.tvdbId = ext.tvdb_id;
  return out;
}

async function saveIndex(path: string, works: ElcinemaWork[], dryRun: boolean): Promise<void> {
  if (dryRun) return;
  const payload = JSON.stringify({ v: ELCINEMA_INDEX_VERSION, updatedAt: Date.now(), works });
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, payload, "utf8");
  await rename(tmpPath, path);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.filePath)) {
    console.error(`Index file not found: ${opts.filePath}`);
    process.exitCode = 1;
    return;
  }
  const raw = JSON.parse(await readFile(opts.filePath, "utf8")) as RawIndex;
  const { works, stats } = cleanAndOrganizeWorks(Array.isArray(raw.works) ? raw.works : []);
  console.log(
    `Organized ${stats.total} works (moved en->ar: ${stats.movedEnToAr}, dropped dup en: ${stats.droppedDuplicateEn}, dropped dup ar: ${stats.droppedDuplicateAr}, whitespace: ${stats.normalizedWhitespace})`,
  );

  if (opts.backup && !opts.dryRun) {
    const bakPath = `${opts.filePath}.bak`;
    await copyFile(opts.filePath, bakPath);
    console.log(`Backup written to ${bakPath}`);
  }

  if (opts.cleanOnly) {
    await saveIndex(opts.filePath, works, opts.dryRun);
    console.log(opts.dryRun ? "Dry run complete." : `Saved cleaned index to ${opts.filePath}`);
    return;
  }

  const tmdbKey = process.env.TMDB_API_KEY?.trim() || undefined;
  console.log(
    `Enrichment mode: ${tmdbKey ? "TMDB (+ IMDb fallback)" : "IMDb public suggestion API (set TMDB_API_KEY for TVDB IDs too)"}`,
  );

  const candidates = works.filter((work) => {
    if (opts.type && work.type !== opts.type) return false;
    const needsImdb = !work.imdbId;
    const needsTvdb = Boolean(tmdbKey && work.type === "series" && work.tvdbId === undefined);
    return needsImdb || needsTvdb;
  });
  const slice = candidates.slice(opts.offset, opts.offset + opts.limit);
  console.log(`Candidates needing IDs: ${candidates.length} (processing ${slice.length} from offset ${opts.offset})`);

  let next = 0;
  let processed = 0;
  let matchedImdb = 0;
  let matchedTvdb = 0;
  let unsaved = 0;

  const worker = async () => {
    while (next < slice.length) {
      const work = slice[next++];
      if (!work) continue;
      let changed = false;
      if (tmdbKey) {
        const ids = await lookupTmdbIds(work, tmdbKey);
        if (!work.imdbId && ids.imdbId) {
          work.imdbId = ids.imdbId;
          matchedImdb += 1;
          changed = true;
        }
        if (work.type === "series" && work.tvdbId === undefined && ids.tvdbId !== undefined) {
          work.tvdbId = ids.tvdbId;
          matchedTvdb += 1;
          changed = true;
        }
      }
      if (!work.imdbId) {
        const imdbId = await lookupImdbSuggestion(work);
        if (imdbId) {
          work.imdbId = imdbId;
          matchedImdb += 1;
          changed = true;
        }
      }
      processed += 1;
      if (changed) unsaved += 1;
      if (unsaved >= opts.saveEvery) {
        unsaved = 0;
        await saveIndex(opts.filePath, works, opts.dryRun);
        console.log(
          `Progress: ${processed}/${slice.length} | +imdbId: ${matchedImdb} | +tvdbId: ${matchedTvdb} (saved)`,
        );
      } else if (processed % 50 === 0 || processed === slice.length) {
        console.log(`Progress: ${processed}/${slice.length} | +imdbId: ${matchedImdb} | +tvdbId: ${matchedTvdb}`);
      }
      if (opts.delayMs > 0) await sleep(opts.delayMs);
    }
  };

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, slice.length) }, () => worker()));
  await saveIndex(opts.filePath, works, opts.dryRun);
  console.log(
    `Done. Processed: ${processed} | +imdbId: ${matchedImdb} | +tvdbId: ${matchedTvdb} | total with imdbId: ${works.filter((w) => w.imdbId).length} | total with tvdbId: ${works.filter((w) => w.tvdbId !== undefined).length}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
