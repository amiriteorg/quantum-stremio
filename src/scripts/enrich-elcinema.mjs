#!/usr/bin/env node
/**
 * Zero-dependency Windows/Linux/macOS script to clean & enrich `.quantum-elcinema-index.json`
 * with IMDb (`tt...`) and TVDB ids. Works directly with Node 20+ without tsx/esbuild.
 *
 * Windows PowerShell examples:
 *   $env:TMDB_API_KEY="YOUR_KEY"; $env:TVDB_API_KEY="YOUR_KEY"; node src/scripts/enrich-elcinema.mjs --all
 *   node src/scripts/enrich-elcinema.mjs --limit 500
 *   node src/scripts/enrich-elcinema.mjs --type series --limit 300 --delay 150
 *   node src/scripts/enrich-elcinema.mjs --clean-only
 */

import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ELCINEMA_INDEX_VERSION = 1;

function containsArabic(value) {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x0600 && code <= 0x06ff) return true;
  }
  return false;
}

function arabicNormalized(value) {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code === 0x0640 ||
      (code >= 0x064b && code <= 0x065f) ||
      code === 0x0670 ||
      (code >= 0x06d6 && code <= 0x06ed)
    ) {
      continue;
    }
    if (char === "ؤ" || char === "أ" || char === "إ" || char === "ٱ") out += "ا";
    else if (char === "ى") out += "ي";
    else if (char === "ة") out += "ه";
    else out += char;
  }
  return out.split(/\s+/).filter(Boolean).join(" ");
}

function latinFolded(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

function plainTitle(value) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseArgs(argv) {
  const getVal = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const numVal = (flag, fallback, min = 0, max = 200_000) => {
    const raw = getVal(flag);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(parsed)));
  };
  const rawType = getVal("--type");
  const type = rawType === "movie" || rawType === "series" ? rawType : undefined;
  const rawFile = getVal("--file");
  const cleanOnly = argv.includes("--clean-only");
  const all = argv.includes("--all");
  const filePath = resolve(rawFile ?? process.env.ELCINEMA_INDEX_FILE ?? ".quantum-elcinema-index.json");
  return {
    filePath,
    checkpointPath: `${filePath}.checked.json`,
    cleanOnly,
    all,
    dryRun: argv.includes("--dry-run"),
    limit: numVal("--limit", all ? 200_000 : 200, 1, 200_000),
    offset: numVal("--offset", 0, 0, 200_000),
    type,
    delayMs: numVal("--delay", all ? 120 : 120, 0, 5_000),
    concurrency: numVal("--concurrency", all ? 3 : 3, 1, 8),
    saveEvery: numVal("--save-every", 50, 5, 1_000),
    backup: argv.includes("--backup") || cleanOnly,
    resetChecked: argv.includes("--reset-checked"),
  };
}

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function cleanText(value) {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\s+/g, " ").trim().slice(0, 300);
  return cleaned || undefined;
}

function compareIdDesc(a, b) {
  if (a.length !== b.length) return b.length - a.length;
  return b.localeCompare(a);
}

function cleanAndOrganizeWorks(works) {
  const stats = {
    total: 0,
    movedEnToAr: 0,
    droppedDuplicateEn: 0,
    droppedDuplicateAr: 0,
    normalizedWhitespace: 0,
  };
  const byId = new Map();
  for (const raw of works) {
    const id = typeof raw.id === "string" ? raw.id.trim() : String(raw.id ?? "").trim();
    if (!/^\d+$/.test(id)) continue;
    const type = raw.type === "movie" || raw.type === "series" ? raw.type : undefined;
    if (!type) continue;

    let ar = cleanText(raw.ar);
    let en = cleanText(raw.en);
    if ((raw.ar && raw.ar !== ar) || (raw.en && raw.en !== en)) stats.normalizedWhitespace += 1;

    if (en && containsArabic(en) && !ar) {
      ar = en;
      en = undefined;
      stats.movedEnToAr += 1;
    }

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

function normTitleForCompare(value) {
  return containsArabic(value) ? arabicNormalized(value).toLowerCase() : plainTitle(latinFolded(value));
}

function titlesClose(work, candidateTitle) {
  const cand = normTitleForCompare(candidateTitle);
  if (!cand) return false;
  for (const title of [work.en, work.ar]) {
    if (!title) continue;
    if (normTitleForCompare(title) === cand) return true;
  }
  return false;
}

let globalPauseUntil = 0;

function retryAfterMs(res, attempt) {
  const raw = res.headers.get("retry-after")?.trim();
  if (raw) {
    if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.min(60_000, Math.max(1_000, Number(raw) * 1_000));
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return Math.min(60_000, Math.max(1_000, parsed - Date.now()));
  }
  return Math.min(60_000, 2_000 * 2 ** attempt);
}

async function fetchJson(url, headers = {}, timeoutMs = 8_000, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const pauseLeft = globalPauseUntil - Date.now();
    if (pauseLeft > 0) await sleep(pauseLeft);
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "quantum-stremio/1.0", ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 || res.status === 503) {
        if (attempt >= retries) return undefined;
        const wait = retryAfterMs(res, attempt);
        globalPauseUntil = Math.max(globalPauseUntil, Date.now() + wait);
        console.log(`Rate limit (${res.status}) — pausing ${Math.round(wait / 1000)}s before retry...`);
        await sleep(wait);
        continue;
      }
      if (res.status === 401) return { __authError: true };
      if (!res.ok) return undefined;
      return await res.json();
    } catch {
      if (attempt >= retries) return undefined;
      await sleep(500 * (attempt + 1));
    }
  }
  return undefined;
}

async function lookupImdbSuggestion(work) {
  const queryTitle = work.en ?? work.ar;
  if (!queryTitle) return undefined;
  const url = `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(queryTitle)}.json`;
  const data = await fetchJson(url);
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

async function lookupTmdbIds(work, apiKey) {
  const queries = [work.en, work.ar].filter(Boolean);
  if (!queries.length) return {};
  const kind = work.type === "movie" ? "movie" : "tv";
  let matchedId;
  for (const queryTitle of queries) {
    const url = new URL(`https://api.themoviedb.org/3/search/${kind}`);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("query", queryTitle);
    if (work.year !== undefined) {
      url.searchParams.set(kind === "movie" ? "year" : "first_air_date_year", String(work.year));
    }
    const data = await fetchJson(url.toString());
    const results = data?.results ?? [];
    for (const item of results) {
      if (!item.id) continue;
      const date = item.release_date ?? item.first_air_date ?? "";
      const yearMatch = date.match(/^(\d{4})/);
      const candYear = yearMatch?.[1] ? Number(yearMatch[1]) : undefined;
      if (work.year !== undefined && candYear !== undefined && Math.abs(candYear - work.year) > 1) continue;
      const names = [item.title, item.name, item.original_title, item.original_name].filter(Boolean);
      if (names.some((name) => titlesClose(work, name))) {
        matchedId = item.id;
        break;
      }
    }
    if (matchedId) break;
  }
  if (!matchedId) return {};
  const extUrl = `https://api.themoviedb.org/3/${kind}/${matchedId}/external_ids?api_key=${encodeURIComponent(apiKey)}`;
  const ext = await fetchJson(extUrl);
  const out = {};
  if (ext?.imdb_id && /^tt\d{5,10}$/i.test(ext.imdb_id)) out.imdbId = ext.imdb_id.toLowerCase();
  if (typeof ext?.tvdb_id === "number" && Number.isInteger(ext.tvdb_id) && ext.tvdb_id > 0) out.tvdbId = ext.tvdb_id;
  return out;
}

async function loginTvdb(apiKey, pin) {
  try {
    const res = await fetch("https://api4.thetvdb.com/v4/login", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(pin ? { apikey: apiKey, pin } : { apikey: apiKey }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return undefined;
    const data = await res.json();
    return data?.data?.token || undefined;
  } catch {
    return undefined;
  }
}

async function lookupTvdbIds(work, token) {
  if (work.type !== "series") return {};
  const queries = [work.en, work.ar].filter(Boolean);
  for (const queryTitle of queries) {
    const url = new URL("https://api4.thetvdb.com/v4/search");
    url.searchParams.set("query", queryTitle);
    url.searchParams.set("type", "series");
    if (work.year !== undefined) url.searchParams.set("year", String(work.year));
    const data = await fetchJson(url.toString(), { authorization: `Bearer ${token}` });
    if (data?.__authError) return { __authError: true };
    const items = data?.data ?? [];
    for (const item of items) {
      const candYear = item.year ? Number(item.year) : undefined;
      if (work.year !== undefined && Number.isFinite(candYear) && Math.abs(candYear - work.year) > 1) continue;
      const names = [
        item.name,
        ...(Array.isArray(item.aliases) ? item.aliases : []),
        ...(item.translations ? Object.values(item.translations) : []),
      ].filter((v) => typeof v === "string");
      if (!names.some((name) => titlesClose(work, name))) continue;
      const out = {};
      const tvdbNum = Number(item.tvdb_id ?? String(item.id ?? "").replace(/^series-/, ""));
      if (Number.isInteger(tvdbNum) && tvdbNum > 0) out.tvdbId = tvdbNum;
      const remoteIds = Array.isArray(item.remote_ids) ? item.remote_ids : [];
      for (const rem of remoteIds) {
        if (rem?.sourceName === "IMDB" && typeof rem.id === "string" && /^tt\d{5,10}$/i.test(rem.id)) {
          out.imdbId = rem.id.toLowerCase();
          break;
        }
      }
      if (out.tvdbId !== undefined || out.imdbId) return out;
    }
  }
  return {};
}

async function loadCheckedSet(path, reset) {
  if (reset || !existsSync(path)) return new Set();
  try {
    const data = JSON.parse(await readFile(path, "utf8"));
    return new Set(Array.isArray(data) ? data.map((v) => String(v)) : []);
  } catch {
    return new Set();
  }
}

async function saveCheckedSet(path, checked, dryRun) {
  if (dryRun) return;
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, JSON.stringify([...checked]), "utf8");
  await rename(tmpPath, path);
}

async function saveIndex(path, works, dryRun) {
  if (dryRun) return;
  const payload = JSON.stringify({ v: ELCINEMA_INDEX_VERSION, updatedAt: Date.now(), works });
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, payload, "utf8");
  await rename(tmpPath, path);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.filePath)) {
    console.error(`Index file not found: ${opts.filePath}`);
    process.exitCode = 1;
    return;
  }
  const raw = JSON.parse(await readFile(opts.filePath, "utf8"));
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
  const tvdbKey = process.env.TVDB_API_KEY?.trim() || undefined;
  const tvdbPin = process.env.TVDB_PIN?.trim() || undefined;
  let tvdbToken = tvdbKey ? await loginTvdb(tvdbKey, tvdbPin) : undefined;
  const checked = await loadCheckedSet(opts.checkpointPath, opts.resetChecked);
  console.log(
    `Enrichment mode: ${[tmdbKey ? "TMDB" : null, tvdbToken ? "TVDB v4" : null, "IMDb suggestion"].filter(Boolean).join(" + ")}` +
      `${opts.all ? " [AUTO --all]" : ""} | already checked: ${checked.size}`,
  );

  // Prioritize released years (2025 -> older) ahead of future/unreleased stubs (2026+)
  const candidates = works
    .filter((work) => {
      if (opts.type && work.type !== opts.type) return false;
      if (checked.has(work.id)) return false;
      const needsImdb = !work.imdbId;
      const needsTvdb = Boolean((tmdbKey || tvdbToken) && work.type === "series" && work.tvdbId === undefined);
      return needsImdb || needsTvdb;
    })
    .sort((a, b) => {
      const aYear = a.year ?? 0;
      const bYear = b.year ?? 0;
      const aRel = aYear > 0 && aYear <= 2025 ? 0 : 1;
      const bRel = bYear > 0 && bYear <= 2025 ? 0 : 1;
      if (aRel !== bRel) return aRel - bRel;
      return bYear - aYear;
    });
  const slice = opts.all ? candidates : candidates.slice(opts.offset, opts.offset + opts.limit);
  console.log(
    `Candidates remaining: ${candidates.length} (processing ${slice.length}${opts.all ? " until complete" : ` from offset ${opts.offset}`})`,
  );

  let next = 0;
  let processed = 0;
  let matchedImdb = 0;
  let matchedTvdb = 0;
  let unsavedProcessed = 0;
  let stopping = false;
  let saving = Promise.resolve();

  const persist = () => {
    saving = saving.then(async () => {
      await saveIndex(opts.filePath, works, opts.dryRun);
      await saveCheckedSet(opts.checkpointPath, checked, opts.dryRun);
    });
    return saving;
  };

  const onSigint = () => {
    if (stopping) return;
    stopping = true;
    console.log("\nStopping gracefully and saving progress...");
  };
  process.on("SIGINT", onSigint);

  const worker = async () => {
    while (next < slice.length && !stopping) {
      const work = slice[next++];
      if (!work) continue;
      if (tmdbKey) {
        const ids = await lookupTmdbIds(work, tmdbKey);
        if (!work.imdbId && ids.imdbId) {
          work.imdbId = ids.imdbId;
          matchedImdb += 1;
        }
        if (work.type === "series" && work.tvdbId === undefined && ids.tvdbId !== undefined) {
          work.tvdbId = ids.tvdbId;
          matchedTvdb += 1;
        }
      }
      if (tvdbToken && work.type === "series" && (work.tvdbId === undefined || !work.imdbId)) {
        let ids = await lookupTvdbIds(work, tvdbToken);
        if (ids.__authError && tvdbKey) {
          const fresh = await loginTvdb(tvdbKey, tvdbPin);
          if (fresh) {
            tvdbToken = fresh;
            ids = await lookupTvdbIds(work, tvdbToken);
          }
        }
        if (!work.imdbId && ids.imdbId) {
          work.imdbId = ids.imdbId;
          matchedImdb += 1;
        }
        if (work.tvdbId === undefined && ids.tvdbId !== undefined) {
          work.tvdbId = ids.tvdbId;
          matchedTvdb += 1;
        }
      }
      if (!work.imdbId) {
        const imdbId = await lookupImdbSuggestion(work);
        if (imdbId) {
          work.imdbId = imdbId;
          matchedImdb += 1;
        }
      }
      checked.add(work.id);
      processed += 1;
      unsavedProcessed += 1;
      if (unsavedProcessed >= opts.saveEvery) {
        unsavedProcessed = 0;
        await persist();
        const pct = slice.length ? ((processed / slice.length) * 100).toFixed(1) : "100.0";
        console.log(
          `Progress: ${processed}/${slice.length} (${pct}%) | +imdbId: ${matchedImdb} | +tvdbId: ${matchedTvdb} (saved)`,
        );
      }
      if (opts.delayMs > 0) await sleep(opts.delayMs);
    }
  };

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, slice.length) }, () => worker()));
  process.off("SIGINT", onSigint);
  await persist();
  console.log(
    `${stopping ? "Paused cleanly." : "Done."} Processed: ${processed} | +imdbId: ${matchedImdb} | +tvdbId: ${matchedTvdb} | total with imdbId: ${works.filter((w) => w.imdbId).length} | total with tvdbId: ${works.filter((w) => w.tvdbId !== undefined).length} | total checked: ${checked.size}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
