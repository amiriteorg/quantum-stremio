import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import {
  ELCINEMA_INDEX_VERSION,
  elcinemaIndexPath,
  parseElcinemaIndex,
  type ElcinemaIndexState,
} from "../meta/elcinema-index.js";
import {
  WATCHER_PLATFORMS,
  mergeCatalogAliases,
  parseShahidCatalog,
  parseWatcherFullRecord,
  parseWatcherIndex,
  type CatalogAliasRecord,
  type MergeStats,
} from "../meta/elcinema-merge.js";

/**
 * Enrich the local elCinema index with Arabic/Latin aliases and streaming-platform tags from:
 * - Shahid-artwork-index `data/catalog.json` (Shahid titles)
 * - Watcher-Data `platforms/<platform>/index.json` (Netflix, Prime Video, Shahid, STARZPLAY, TOD)
 *
 * Only works already in the index are enriched; no works are added.
 *
 * Usage:
 *   npm run merge:elcinema
 *   npm run merge:elcinema -- --file=/data/elcinema-index.json --backup
 *   npm run merge:elcinema -- --shahid=./catalog.json --watcher=./Watcher-Data --no-watcher
 *   npm run merge:elcinema -- --dry-run
 *
 * Flags:
 *   --file <path>       Local index file (default: ELCINEMA_INDEX_FILE or .quantum-elcinema-index.json)
 *   --shahid <url|path> Shahid catalog.json (default: upstream raw GitHub URL)
 *   --watcher <url|dir> Watcher-Data repository base (default: upstream raw GitHub URL)
 *   --no-shahid         Skip the Shahid source
 *   --no-watcher        Skip the Watcher-Data source
 *   --no-audio          Skip the Watcher-Data full feeds (Arabic-audio flag)
 *   --dry-run           Print stats without writing
 *   --backup            Write a `.bak` copy before modifying
 */

const SHAHID_DEFAULT = "https://raw.githubusercontent.com/hfip/Shahid-artwork-index/main/data/catalog.json";
const WATCHER_DEFAULT = "https://raw.githubusercontent.com/redwolf966/Watcher-Data/main";
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

interface CliOptions {
  filePath: string;
  shahid?: string;
  watcher?: string;
  audio: boolean;
  dryRun: boolean;
  backup: boolean;
}

interface WatcherManifest {
  repository?: unknown;
  version?: unknown;
  platforms?: Record<string, { files?: Record<string, { name?: unknown; version?: unknown }> }>;
}

function parseArgs(argv: string[]): CliOptions {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    if (index >= 0) return argv[index + 1];
    const inline = argv.find((arg) => arg.startsWith(`${flag}=`));
    return inline ? inline.slice(flag.length + 1) : undefined;
  };
  const rawFile = value("--file");
  const watcher = argv.includes("--no-watcher") ? undefined : (value("--watcher") ?? WATCHER_DEFAULT);
  return {
    filePath: rawFile ? resolve(rawFile) : elcinemaIndexPath(),
    ...(argv.includes("--no-shahid") ? {} : { shahid: value("--shahid") ?? SHAHID_DEFAULT }),
    ...(watcher ? { watcher } : {}),
    audio: Boolean(watcher) && !argv.includes("--no-audio"),
    dryRun: argv.includes("--dry-run"),
    backup: argv.includes("--backup"),
  };
}

function isHttp(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

async function loadJson(location: string): Promise<unknown> {
  if (!isHttp(location)) {
    return JSON.parse(await readFile(resolve(location), "utf8")) as unknown;
  }
  const response = await fetch(location, {
    headers: { accept: "application/json", "user-agent": "quantum-stremio-index-merge" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GET ${location} failed: HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_SOURCE_BYTES) throw new Error(`GET ${location} exceeded ${MAX_SOURCE_BYTES} bytes`);
  return JSON.parse(text) as unknown;
}

function watcherPlatformLocation(base: string, platform: string): string {
  if (isHttp(base)) return `${base.replace(/\/+$/, "")}/platforms/${platform}/index.json`;
  return resolve(base, "platforms", platform, "index.json");
}

function watcherManifestLocation(base: string): string {
  if (isHttp(base)) return `${base.replace(/\/+$/, "")}/manifest.json`;
  return resolve(base, "manifest.json");
}

function watcherFullLocation(base: string, manifest: WatcherManifest, platform: string): string | undefined {
  const descriptor = manifest.platforms?.[platform]?.files?.full;
  const name = typeof descriptor?.name === "string" ? descriptor.name : undefined;
  const version = typeof descriptor?.version === "string" ? descriptor.version : undefined;
  if (!name || !version) return undefined;
  if (isHttp(base)) {
    const repository =
      typeof manifest.repository === "string" && /^[^/\s]+\/[^/\s]+$/.test(manifest.repository)
        ? manifest.repository
        : "redwolf966/Watcher-Data";
    return `https://github.com/${repository}/releases/download/${encodeURIComponent(version)}/${name}`;
  }
  for (const candidate of [
    resolve(base, name),
    resolve(base, "files", name),
    resolve(base, "releases", version, name),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return resolve(base, name);
}

interface LineStats {
  lines: number;
  invalid: number;
}

/** Stream one gzipped JSON Lines source (URL or local path) and hand each parsed record to `visit`. */
async function streamGzipJsonLines(location: string, visit: (record: unknown) => void): Promise<LineStats> {
  let source: Readable;
  if (isHttp(location)) {
    const response = await fetch(location, {
      headers: { accept: "application/gzip", "user-agent": "quantum-stremio-index-merge" },
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body) throw new Error(`GET ${location} failed: HTTP ${response.status}`);
    source = Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream);
  } else {
    source = createReadStream(location);
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let lines = 0;
  let invalid = 0;
  const handleLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    lines += 1;
    try {
      visit(JSON.parse(line) as unknown);
    } catch {
      invalid += 1;
    }
  };
  for await (const chunk of source.pipe(createGunzip())) {
    buffer += decoder.decode(chunk as Buffer, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleLine(buffer);
  return { lines, invalid };
}

async function collectWatcherAudioRecords(
  opts: CliOptions,
): Promise<Array<{ label: string; rows: CatalogAliasRecord[]; lines: number; invalid: number }>> {
  if (!opts.audio || !opts.watcher) return [];
  const manifestRaw = await loadJson(watcherManifestLocation(opts.watcher));
  if (!manifestRaw || typeof manifestRaw !== "object") throw new Error("Watcher-Data manifest is not an object");
  const manifest = manifestRaw as WatcherManifest;
  const out: Array<{ label: string; rows: CatalogAliasRecord[]; lines: number; invalid: number }> = [];
  for (const platform of Object.keys(WATCHER_PLATFORMS)) {
    const location = watcherFullLocation(opts.watcher, manifest, platform);
    if (!location) {
      console.warn(`Watcher audio skipped for ${platform}: manifest has no full asset`);
      continue;
    }
    const rows: CatalogAliasRecord[] = [];
    const stats = await streamGzipJsonLines(location, (record) => {
      const alias = parseWatcherFullRecord(platform, record);
      if (alias?.arabicAudio) rows.push(alias);
    });
    console.log(
      `Watcher-Data/${platform}/full: lines=${stats.lines} invalid=${stats.invalid} arabicAudio=${rows.length}`,
    );
    out.push({ label: `Watcher-Data/${platform}/audio`, rows, lines: stats.lines, invalid: stats.invalid });
  }
  return out;
}

async function saveIndex(path: string, works: ElcinemaIndexState["works"], dryRun: boolean): Promise<void> {
  if (dryRun) return;
  const payload = JSON.stringify({ v: ELCINEMA_INDEX_VERSION, updatedAt: Date.now(), works });
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, payload, "utf8");
  await rename(tmpPath, path);
}

function logStats(label: string, stats: MergeStats): void {
  console.log(
    `${label}: records=${stats.records} matched=${stats.matched} +en=${stats.filledEn} +ar=${stats.filledAr} +platforms=${stats.platformsAdded} +arabicAudio=${stats.flaggedArabicAudio} ambiguous=${stats.ambiguous} unmatched=${stats.unmatched}`,
  );
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.filePath)) {
    console.error(`Index file not found: ${opts.filePath}`);
    process.exitCode = 1;
    return;
  }
  const state = parseElcinemaIndex(await readFile(opts.filePath, "utf8"));
  const works = state.works;
  console.log(`Loaded ${works.length} works from ${opts.filePath}`);

  const records: Array<{ label: string; rows: CatalogAliasRecord[] }> = [];
  if (opts.shahid) {
    try {
      const raw = await loadJson(opts.shahid);
      records.push({ label: "Shahid-artwork-index", rows: parseShahidCatalog(raw) });
    } catch (error) {
      console.error(`Shahid source failed (${opts.shahid}): ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
  if (opts.watcher) {
    for (const platform of Object.keys(WATCHER_PLATFORMS)) {
      const location = watcherPlatformLocation(opts.watcher, platform);
      try {
        const raw = await loadJson(location);
        records.push({ label: `Watcher-Data/${platform}`, rows: parseWatcherIndex(platform, raw) });
      } catch (error) {
        console.error(`Watcher source failed (${location}): ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    }
  }
  if (!records.length) {
    console.error("No sources loaded; nothing to merge.");
    process.exitCode = 1;
    return;
  }

  let changed = false;
  for (const source of records) {
    const stats = mergeCatalogAliases(works, source.rows);
    logStats(source.label, stats);
    if (stats.filledEn || stats.filledAr || stats.platformsAdded || stats.flaggedArabicAudio) changed = true;
  }

  if (opts.watcher && opts.audio) {
    try {
      const audioSources = await collectWatcherAudioRecords(opts);
      for (const source of audioSources) {
        const stats = mergeCatalogAliases(works, source.rows);
        logStats(source.label, stats);
        if (stats.flaggedArabicAudio) changed = true;
      }
    } catch (error) {
      console.error(`Watcher audio source failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }

  const withPlatforms = works.filter((work) => work.platforms?.length).length;
  const withAr = works.filter((work) => work.ar).length;
  const withEn = works.filter((work) => work.en).length;
  const withArabicAudio = works.filter((work) => work.arabicAudio).length;
  console.log(
    `Index totals: works=${works.length} ar=${withAr} en=${withEn} platforms=${withPlatforms} arabicAudio=${withArabicAudio} bytes=${JSON.stringify({ v: ELCINEMA_INDEX_VERSION, updatedAt: 0, works }).length}`,
  );

  if (!changed) {
    console.log("No changes; index file left untouched.");
    return;
  }
  if (opts.dryRun) {
    console.log("Dry run complete.");
    return;
  }
  if (opts.backup) {
    const bakPath = `${opts.filePath}.bak`;
    await copyFile(opts.filePath, bakPath);
    console.log(`Backup written to ${bakPath}`);
  }
  await saveIndex(opts.filePath, works, opts.dryRun);
  console.log(`Saved enriched index to ${opts.filePath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
