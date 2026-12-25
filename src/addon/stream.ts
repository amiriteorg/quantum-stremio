import { adultEnabled, configuredDebrids, resolveFilters, resolvePlayback } from "../core/config.js";
import type {
  AddonMeta,
  AddonStream,
  Candidate,
  Config,
  DebridId,
  Logger,
  MediaType,
  SearchQuery,
} from "../core/types.js";
import type { HttpClient } from "../core/http.js";
import { seal } from "../core/tokens.js";
import { looksAdult, parseReleaseName, queryCoverage, significantTokens } from "../core/title.js";
import { languageBadge } from "../core/languages.js";
import { buildMagnet, formatBytes, trackersFromMagnet } from "../core/util.js";
import { containsArabic, isArabicCountry, isArabicLanguage } from "../core/arabic.js";
import { fetchCinemetaMeta } from "../meta/cinemeta.js";
import { tmdbMetaById } from "../meta/tmdb.js";
import { fetchAnimeMeta, parseAnilistId } from "../meta/anilist.js";
import { alternativeTitles } from "../meta/elcinema.js";
import { rankCandidates } from "../core/scoring.js";
import { libraryCandidates } from "../debrid/library.js";
import {
  candidatesFromPackedAddonId,
  candidatesFromPornrips,
  imdbIdInText,
  resolveExternalId,
} from "../meta/external-id.js";
import { runSearch } from "../pipeline/search.js";
import { buildAdultProviders } from "../sources/index.js";
import { providerBadge } from "../debrid/types.js";
import { checkCachedForCandidates, createDebridProviders } from "../debrid/index.js";
import { scheduleWarmCache } from "../debrid/warm.js";
import type { AdultScene } from "../sources/types.js";
import { parseStremioId, unpackReleaseMeta } from "./ids.js";
import { formatStreamText } from "./stream-format.js";
import { unpackWebScene } from "../sources/adult/tpdb.js";
import { hosterHasLogin, hosterLabel, hosterNeedsDebrid, hosterUnlockers } from "../sources/hosters/index.js";

/**
 * Stremio's autoplay picks the next episode's stream with the same `bingeGroup`. Keying it on the
 * release (group, quality, source, codec) keeps a binge on the same encode, audio and subtitles
 * episode after episode instead of hopping between releases.
 */
export function bingeGroup(kind: string, candidate: Pick<Candidate, "parsed">): string {
  const p = candidate.parsed;
  const part = (value: string | undefined) => (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return [
    "quantum",
    kind,
    part(p.quality) || "auto",
    part(p.hdr),
    part(p.audio),
    part(p.source),
    part(p.codec),
    part(p.group),
  ]
    .filter(Boolean)
    .join("-");
}

export interface StreamDeps {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  clientIp?: string;
  signal?: AbortSignal;
}

export interface PlayToken {
  c: Config;
  k: Candidate;
  q: SearchQuery;
  /** s = stream, d = download, c = save to the visitor's debrid cloud */
  m: "s" | "d" | "c";
}

async function findScene(config: Config, id: string, deps: StreamDeps): Promise<AdultScene | undefined> {
  const ctx = {
    config,
    http: deps.http,
    logger: deps.logger,
    baseUrl: deps.baseUrl,
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  for (const provider of buildAdultProviders(config)) {
    if (!provider.find) continue;
    try {
      const scene = await provider.find(id, ctx);
      if (scene) return scene;
    } catch (error) {
      deps.logger.debug({ err: String(error), id }, "adult scene lookup failed");
    }
  }
  return undefined;
}

function metaYear(meta: AddonMeta | undefined): number | undefined {
  const match = (meta?.year ?? meta?.releaseInfo)?.match(/\b(19\d{2}|20\d{2})\b/);
  return match?.[1] ? Number(match[1]) : undefined;
}

function parseRuntimeSeconds(value: string | undefined): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const chars = [...raw];
  let total = 0;
  let i = 0;
  while (i < chars.length) {
    while (i < chars.length && !/[0-9]/.test(chars[i] ?? "")) i++;
    const start = i;
    while (i < chars.length && /[0-9]/.test(chars[i] ?? "")) i++;
    if (i === start) break;
    const amount = Number(chars.slice(start, i).join(""));
    while (i < chars.length && chars[i] === " ") i++;
    const unitStart = i;
    while (i < chars.length && /[a-z]/i.test(chars[i] ?? "")) i++;
    const unit = chars.slice(unitStart, i).join("").toLowerCase();
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (unit.startsWith("h")) total += amount * 3600;
    else if (unit.startsWith("m")) total += amount * 60;
    else if (unit.startsWith("s")) total += amount;
    else total += amount * 60;
  }
  return total > 0 ? total : undefined;
}

function p2pSupported(candidate: Candidate, config: Config): boolean {
  if (candidate.protocol !== "torrent") return false;
  return !Object.values(config.debrid).some(Boolean);
}

/**
 * The first configured debrid that can archive an arbitrary URL (a web download). Only Offcloud and
 * TorBox take a generic link; the others unlock known file hosts instead.
 */
function cloudSaveProvider(config: Config, candidate: Candidate): DebridId | undefined {
  if (candidate.protocol !== "web" || !candidate.webUrl) return undefined;
  // PornDD is a scrape-resolved tube site like the yt-dlp scenes; other file hosters are unlocked
  // through the hoster route instead of a generic cloud download.
  if ((candidate.hoster && candidate.hoster !== "porndd") || candidate.webdav) return undefined;
  if (!candidate.webExtractor && !candidate.direct) return undefined;
  return configuredDebrids(config).find((id) => id === "offcloud" || id === "torbox");
}

/** "Save to cloud" action card for a tube scene or a direct web file, when a cloud provider exists. */
function cloudSaveEntry(
  config: Config,
  query: SearchQuery,
  candidate: Candidate,
  deps: StreamDeps,
): AddonStream | undefined {
  const cloud = cloudSaveProvider(config, candidate);
  if (!cloud) return undefined;
  const cloudToken = seal({ c: config, k: candidate, q: query, m: "c" } satisfies PlayToken);
  return {
    name: "Quantum ☁",
    title: `${providerBadge(cloud)} · save to cloud`,
    externalUrl: `${deps.baseUrl}/c/${cloudToken}`,
    behaviorHints: { bingeGroup: "quantum-cloud" },
  };
}

/** True when a premium host has neither a debrid account nor a host login to open it. */
function lockedHoster(candidate: Candidate, config: Config): boolean {
  if (candidate.protocol !== "web" || !candidate.hoster) return false;
  if (!hosterNeedsDebrid(candidate.hoster)) return false;
  return (
    hosterUnlockers(candidate.hoster, configuredDebrids(config)).length === 0 &&
    !hosterHasLogin(candidate.hoster, config)
  );
}

/** Cinemeta genres that mark a film or series as adult. */
const ADULT_GENRES = /^(adult|erotic|erotica)$/i;

/** Premium audio worth showing on the stream card; lossy codecs stay in the filename. */
function audioBadge(candidate: Candidate): string | undefined {
  const audio = candidate.parsed.audio;
  return audio === "Atmos" || audio === "TrueHD" || audio === "DTS-HD" ? audio : undefined;
}

function streamEntry(
  config: Config,
  query: SearchQuery,
  candidate: Candidate,
  deps: StreamDeps,
  mode: "s" | "d",
  runtimeSeconds?: number,
): AddonStream {
  const token = seal({ c: config, k: candidate, q: query, m: mode } satisfies PlayToken);
  const url = `${deps.baseUrl}/${mode === "s" ? "p" : "d"}/${token}`;
  const quality = candidate.parsed.quality ?? candidate.parsed.source ?? "";
  const details: string[] = [];
  if (quality) details.push(quality);
  if (candidate.parsed.hdr) details.push(candidate.parsed.hdr);
  if (candidate.parsed.source === "REMUX") details.push("REMUX");
  if (candidate.parsed.threeD) details.push("3D");
  if (candidate.parsed.codec) details.push(candidate.parsed.codec);
  const audio = audioBadge(candidate);
  if (audio) details.push(audio);
  const languages = languageBadge(candidate.parsed);
  if (languages) details.push(languages);
  if (candidate.size) details.push(formatBytes(candidate.size));
  if (candidate.seeders !== undefined && candidate.protocol !== "web") details.push(`${candidate.seeders} seeders`);
  if (candidate.cachedBy?.length) {
    details.push(`💾 ${candidate.cachedBy.map(providerBadge).join("+")}`);
  }
  if (candidate.protocol === "nzb") details.push(config.easynews ? "🛰 Easynews" : "🛰 Usenet");
  if (candidate.warming) details.push("⏳ caching");
  if (candidate.parsed.adult || candidate.adult) details.push("Adult");
  if (candidate.hoster && candidate.hoster !== "generic") {
    const label = hosterLabel(candidate.hoster);
    if (!(candidate.sourceLabel ?? "").includes(label)) details.push(label);
    // Label what opens this premium link: the user's debrid account, or their host login.
    if (hosterNeedsDebrid(candidate.hoster)) {
      const unlockers = hosterUnlockers(candidate.hoster, configuredDebrids(config));
      if (unlockers.length) details.push(`⇄ ${unlockers.map(providerBadge).join("+")}`);
      else if (hosterHasLogin(candidate.hoster, config)) details.push("⇄ login");
      else if (configuredDebrids(config).length) details.push("host login needed");
      else details.push("needs debrid");
    }
  }
  if (candidate.sourceLabel) details.push(candidate.sourceLabel);
  const text = details.join(" · ");
  const originalName = mode === "s" ? `Quantum${quality ? ` ${quality}` : ""}` : "Quantum ⬇";
  const formatted =
    mode === "s"
      ? formatStreamText(config, query, query.type, candidate, originalName, text, {
          durationSeconds: runtimeSeconds,
        })
      : { name: originalName, title: text };
  return {
    name: formatted.name,
    title: formatted.title,
    url,
    behaviorHints: {
      bingeGroup: bingeGroup(candidate.protocol, candidate),
      filename: candidate.title,
      ...(candidate.size ? { videoSize: candidate.size } : {}),
      ...(candidate.protocol === "web" ? { notWebReady: false } : {}),
    },
  };
}

function p2pEntry(
  config: Config,
  query: SearchQuery,
  candidate: Candidate,
  runtimeSeconds?: number,
): AddonStream | undefined {
  if (!candidate.infoHash) return undefined;
  const magnet = candidate.magnet ?? buildMagnet(candidate.infoHash, candidate.title);
  const trackers = trackersFromMagnet(magnet).map((tracker) =>
    tracker.startsWith("tracker:") ? tracker : `tracker:${tracker}`,
  );
  const details = [
    candidate.parsed.quality ?? candidate.parsed.source,
    candidate.parsed.hdr,
    audioBadge(candidate),
    languageBadge(candidate.parsed) || undefined,
    candidate.size ? formatBytes(candidate.size) : undefined,
    candidate.seeders !== undefined ? `${candidate.seeders} seeders` : undefined,
    "P2P",
  ].filter(Boolean);
  const originalName = `Quantum P2P${candidate.parsed.quality ? ` ${candidate.parsed.quality}` : ""}`;
  const originalTitle = details.join(" · ") || candidate.title;
  const formatted = formatStreamText(config, query, query.type, candidate, originalName, originalTitle, {
    p2p: true,
    durationSeconds: runtimeSeconds,
  });
  return {
    name: formatted.name,
    title: formatted.title,
    infoHash: candidate.infoHash,
    fileIdx: candidate.fileIdx ?? 0,
    ...(trackers.length ? { sources: trackers } : {}),
    behaviorHints: {
      filename: candidate.title,
      bingeGroup: bingeGroup("p2p", candidate),
    },
  };
}

/** A YouTube trailer as a last resort when no playable source was found. */
function trailerEntry(meta: AddonMeta | undefined): AddonStream | undefined {
  const trailer = meta?.trailerStreams?.find((entry) => entry.ytId);
  if (!trailer?.ytId) return undefined;
  return {
    name: "Quantum · Trailer",
    title: `Trailer${trailer.title ? ` · ${trailer.title}` : ""} · YouTube`,
    ytId: trailer.ytId,
    behaviorHints: { bingeGroup: "quantum-trailer" },
  };
}

/** A readable release title from a file-host URL ("/id/Lena.Paul.Scene.1080p.mp4"). */
function filenameTitleFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    if (!/\.[a-z0-9]{2,4}$/i.test(name)) return undefined;
    const title = name
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      .replace(/[._+]+/g, " ")
      .replace(/-+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return significantTokens(title).length >= 2 ? title : undefined;
  } catch {
    return undefined;
  }
}

/** Prefer the file name when the stored title is a generic thread/collection heading. */
function alternativeQueryTitle(fixed: Candidate | undefined, fallback: string): string {
  if (!fixed?.webUrl) return fallback;
  const fromFile = filenameTitleFromUrl(fixed.webUrl);
  if (!fromFile) return fallback;
  const genericHeading = /\b(?:page\s+\d+|megathread|mega[- ]thread|collection|forum|thread)\b/i.test(fallback);
  if (genericHeading || queryCoverage(fallback, [fromFile]) < 0.5) return fromFile;
  return fallback;
}

export async function handleStream(
  config: Config,
  type: MediaType,
  id: string,
  deps: StreamDeps,
): Promise<{ streams: AddonStream[] }> {
  const { baseId, season, episode } = parseStremioId(id);
  let query: SearchQuery | undefined;
  let fixed: Candidate | undefined;
  let titleMeta: AddonMeta | undefined;
  let adultScene: AdultScene | undefined;
  let explicitAdultWork = false;
  const embeddedCandidates = [
    ...candidatesFromPackedAddonId(baseId),
    ...(await candidatesFromPornrips(deps.http, baseId, {
      ...(deps.signal ? { signal: deps.signal } : {}),
    })),
  ];

  if (id.startsWith("quantum:a:") || id.startsWith("quantum:s:") || id.startsWith("quantum:f:")) {
    const scene = await findScene(config, id, deps);
    if (!scene) return { streams: [] };
    adultScene = scene;
    explicitAdultWork = true;
    query = {
      type: "movie",
      title: scene.title,
      adult: true,
      ...(scene.performers.length ? { performers: scene.performers } : {}),
      ...(scene.site ? { site: scene.site } : {}),
      // Performer names are the strongest match against scene file names ("Performer.26.01.01…");
      // tags only refine. Both feed the extra-term scoring, never the main title coverage.
      ...(scene.performers.length || scene.tags.length
        ? { extraTerms: [...scene.performers.slice(0, 2), ...scene.tags.slice(0, 2)] }
        : {}),
      ...(scene.year ? { year: scene.year } : {}),
    };
  } else if (id.startsWith("quantum:w:")) {
    const scene = unpackWebScene(id);
    if (!scene) return { streams: [] };
    explicitAdultWork = true;
    query = { type: "movie", title: scene.title, adult: true };
    fixed = {
      key: `web:${scene.url}`,
      title: scene.title,
      parsed: { ...parseReleaseName(scene.title), adult: true },
      protocol: "web",
      sourceId: "web",
      sourceLabel: scene.extractor ?? "Stream",
      webUrl: scene.url,
      adult: true,
      ...(scene.poster ? { poster: scene.poster } : {}),
      ...(scene.extractor ? { webExtractor: scene.extractor } : {}),
      metadataId: id,
    };
  } else if (id.startsWith("anilist:")) {
    const parsed = parseAnilistId(id);
    const meta = parsed ? await fetchAnimeMeta(deps.http, parsed.id, deps.signal) : undefined;
    if (!parsed || !meta) return { streams: [] };
    titleMeta = meta;
    query = {
      type: meta.type,
      title: meta.name,
      anime: true,
      animeId: parsed.id,
      ...(meta.year ? { year: Number(meta.year) } : {}),
      ...(parsed.season !== undefined ? { season: parsed.season } : {}),
      ...(parsed.episode !== undefined ? { episode: parsed.episode } : {}),
      ...(parsed.episode !== undefined ? { extraTerms: [`${parsed.episode}`] } : {}),
    };
  } else if (id.startsWith("quantum:r:")) {
    fixed = unpackReleaseMeta(id);
    if (!fixed) return { streams: [] };
    explicitAdultWork = Boolean(fixed.parsed.adult || fixed.adult);
    const baseTitle = fixed.parsed.cleanTitle || fixed.title;
    query = {
      type,
      title: alternativeQueryTitle(fixed, baseTitle),
      ...(fixed.parsed.adult || fixed.adult ? { adult: true } : {}),
      ...(fixed.parsed.year ? { year: fixed.parsed.year } : {}),
      ...(fixed.performers?.length || fixed.tags?.length
        ? { extraTerms: [...(fixed.performers ?? []), ...(fixed.tags ?? [])] }
        : {}),
      ...(type === "series" && fixed.parsed.season !== undefined ? { season: fixed.parsed.season } : {}),
      ...(type === "series" && fixed.parsed.episode !== undefined ? { episode: fixed.parsed.episode } : {}),
    };
  } else {
    // Stream requests can come from any installed catalog, not only Quantum's own/IMDb items:
    // `tmdb:<id>`, Tarboosh's `tarboosh...-d<tmdb id>`, `mal:<id>`, or slug ids from Arabic
    // catalogs. Resolve them to a searchable title/IMDb id first so Quantum still finds sources.
    let meta: AddonMeta | undefined;
    let imdbId: string | undefined;
    let resolvedTitle: string | undefined;
    let resolvedYear: number | undefined;
    let resolvedAltTitles: string[] = [];
    let resolvedExtraTerms: string[] = [];
    let resolvedAdult = false;
    let animeId: number | undefined;
    const embeddedImdb = imdbIdInText(baseId);
    if (baseId.startsWith("tt") || embeddedImdb) {
      imdbId = embeddedImdb ?? baseId;
      meta = await fetchCinemetaMeta(deps.http, type, imdbId, deps.signal);
    } else {
      const resolved = await resolveExternalId(config, deps.http, type, baseId, {
        ...(deps.signal ? { signal: deps.signal } : {}),
        logger: deps.logger,
      });
      meta = resolved.meta;
      imdbId = resolved.imdbId;
      resolvedTitle = resolved.title;
      resolvedYear = resolved.year;
      resolvedAltTitles = resolved.altTitles ?? [];
      resolvedExtraTerms = resolved.extraTerms ?? [];
      resolvedAdult = resolved.adult === true;
      animeId = resolved.animeId;
    }
    titleMeta = meta;
    const title = meta?.name ?? resolvedTitle ?? baseId;
    const year = metaYear(meta) ?? resolvedYear;
    // An explicitly adult title (from an adult catalog or adult metadata) searches the adult
    // pool. Ordinary movies/series only include adult sources when the visitor turned on
    // "Include adult sources in ordinary movie searches"; keeping adult catalogs enabled alone
    // must not leak them into normal searches.
    const explicitAdult =
      resolvedAdult || (meta?.genres ?? []).some((genre) => ADULT_GENRES.test(genre)) || looksAdult(title);
    explicitAdultWork = explicitAdult;
    const adultQuery = adultEnabled(config) && explicitAdult;
    query = {
      type: animeId !== undefined ? (meta?.type ?? type) : type,
      title,
      ...(year ? { year } : {}),
      ...(adultQuery ? { adult: true } : {}),
      ...(season !== undefined ? { season } : {}),
      ...(episode !== undefined ? { episode } : {}),
      ...(imdbId ? { imdbId } : {}),
      ...(animeId !== undefined ? { anime: true, animeId } : {}),
      ...(resolvedAltTitles.length ? { altTitles: resolvedAltTitles } : {}),
      ...(resolvedExtraTerms.length ? { extraTerms: resolvedExtraTerms } : {}),
    };
  }

  if (!query) return { streams: [] };
  // `showInMain` opts ordinary searches into the adult pool alongside mainstream sources, never
  // replacing them (an ordinary Arabic film must still search NZB Atlas/Easynews normally).
  if (
    !explicitAdultWork &&
    !query.anime &&
    query.adult !== true &&
    adultEnabled(config) &&
    config.adult?.showInMain === true
  ) {
    query = { ...query, includeAdult: true };
  }

  // Arabic works keep Arabic audio releases and drop explicitly foreign-audio ones by default;
  // a visitor who chose a preferred language in Configure keeps that explicit choice instead.
  let arabicWorkContext = false;
  let foreignOrigin = false;
  if (!explicitAdultWork && !query.anime && resolveFilters(config).languages.length === 0) {
    const originText = [titleMeta?.country, titleMeta?.language].filter(Boolean).join(" ");
    const knownForeignOrigin =
      Boolean(originText) &&
      !isArabicCountry(titleMeta?.country) &&
      !isArabicLanguage(titleMeta?.language) &&
      !/turk/i.test(originText);
    let arabicWork =
      containsArabic(query.title) ||
      (query.altTitles ?? []).some((title) => containsArabic(title)) ||
      isArabicCountry(titleMeta?.country) ||
      isArabicLanguage(titleMeta?.language);
    // Some Cinemeta rows omit country/language (e.g. new Arabic films); enrich from TMDB when
    // the visitor's TMDB key and a TMDB id are available.
    if (!arabicWork && titleMeta?.tmdbId && config.tmdb?.apiKey) {
      const detail = await tmdbMetaById(deps.http, {
        id: titleMeta.tmdbId,
        type: query.type,
        apiKey: config.tmdb.apiKey,
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
      const originalLanguage = detail?.originalLanguage?.toLowerCase();
      arabicWork = originalLanguage === "ar" || Boolean(detail?.countries?.some((country) => isArabicCountry(country)));
      if (!arabicWork && originalLanguage && originalLanguage !== "tr") foreignOrigin = true;
    }
    if (knownForeignOrigin && !containsArabic(query.title)) foreignOrigin = true;
    arabicWorkContext = arabicWork;
    if (arabicWork) query = { ...query, arabicAudio: true };
  }

  // A tube scene or a direct file plays instantly on its own: no title search, no hoster. Every
  // other entry (premium file links included) runs the normal search too — the comment below.
  const runtimeSeconds = parseRuntimeSeconds(titleMeta?.runtime);
  const directOnly = fixed?.protocol === "web" && Boolean(fixed.webUrl) && (!fixed.hoster || fixed.hoster === "porndd");
  if (fixed && directOnly) {
    const playback = resolvePlayback(config);
    const direct: AddonStream[] = [streamEntry(config, query, fixed, deps, "s", runtimeSeconds)];
    if (playback.downloads) {
      direct.push(streamEntry(config, query, fixed, deps, "d", runtimeSeconds));
      const cloud = cloudSaveEntry(config, query, fixed, deps);
      if (cloud) direct.push(cloud);
    }
    return { streams: direct };
  }

  // Arabic/Franco and elCinema spellings join the search for the same work, so a Latin Cinemeta
  // title also finds Arabic-named releases (and an Arabic title finds Latin ones). A known foreign
  // (non-Arabic/Turkish) work skips this lookup: its catalogue title is enough and saves the wait.
  if (!explicitAdultWork && !query.anime && !foreignOrigin) {
    const altTitles = await alternativeTitles(deps.http, query.title, {
      ...(query.year !== undefined ? { year: query.year } : {}),
      ...(query.imdbId ? { imdbId: query.imdbId } : {}),
      ...(arabicWorkContext && titleMeta?.tmdbId ? { tmdbId: titleMeta.tmdbId } : {}),
      ...(config.tmdb?.apiKey ? { tmdbApiKey: config.tmdb.apiKey } : {}),
      ...(config.tvdb?.apiKey ? { tvdbApiKey: config.tvdb.apiKey } : {}),
      ...(config.tvdb?.pin ? { tvdbPin: config.tvdb.pin } : {}),
      type: query.type,
      ...(deps.signal ? { signal: deps.signal } : {}),
      // Never let a slow title lookup hold the stream response: wait briefly, keep warming the
      // cache in the background (also prefetched from the meta request), and search now.
      waitMs: 800,
    });
    const mergedAltTitles = [...new Set([...(query.altTitles ?? []), ...altTitles])];
    if (mergedAltTitles.length) {
      query = { ...query, altTitles: mergedAltTitles };
      // Bridges such as elCinema can add the Arabic name after the first pass; switch on
      // Arabic-audio preference now so Arabic-speaking works keep dubbed releases.
      if (
        query.arabicAudio !== true &&
        resolveFilters(config).languages.length === 0 &&
        mergedAltTitles.some((title) => containsArabic(title))
      ) {
        query = { ...query, arabicAudio: true };
      }
    }
  }

  const searchCtx = {
    http: deps.http,
    logger: deps.logger,
    baseUrl: deps.baseUrl,
    ...(deps.clientIp ? { clientIp: deps.clientIp } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  const shouldCheckLibraryFallback = config.library !== true && configuredDebrids(config).length > 0;
  const libraryFallbackPromise = shouldCheckLibraryFallback
    ? libraryCandidates(config, query, searchCtx, { fallback: true }).catch((error) => {
        deps.logger.debug({ err: String(error) }, "debrid library fallback failed");
        return [] as Candidate[];
      })
    : undefined;
  let candidates = await runSearch(config, query, searchCtx);
  // A file only on a host/provider the visitor lacks still gets a second chance: retry by the
  // file-name title when the first query came from a generic heading and found nothing.
  if (fixed?.hoster && candidates.length === 0) {
    const alternate = filenameTitleFromUrl(fixed.webUrl);
    if (alternate && alternate.toLowerCase() !== query.title.toLowerCase()) {
      const retry = await runSearch(
        config,
        {
          ...query,
          title: alternate,
          ...(fixed.performers?.length || fixed.tags?.length
            ? { extraTerms: [...(fixed.performers ?? []), ...(fixed.tags ?? [])] }
            : {}),
        },
        searchCtx,
      );
      candidates = retry;
    }
  }

  // If the normal search found nothing playable, or only Usenet releases whose plan/Easynews copy
  // may be unavailable, a torrent the visitor already has in their debrid library is the most
  // reliable stream. The library catalog row stays opt-in, but stream requests can use it as a
  // fallback so cached episodes (e.g. from ArabP2P) play without waiting on the tracker quota.
  const usenetOnly = candidates.length > 0 && candidates.every((candidate) => candidate.protocol === "nzb");
  if (libraryFallbackPromise && (candidates.length === 0 || usenetOnly)) {
    const library = await libraryFallbackPromise;
    if (library.length) {
      const ranked = rankCandidates([...candidates, ...library], query, config);
      const existingKeys = new Set(candidates.map((candidate) => candidate.key));
      // Keep Usenet/Easynews results they found first; cached library releases stay below as a
      // fallback for plans where the Usenet article cannot be fetched.
      candidates =
        candidates.length > 0
          ? [
              ...ranked.filter((candidate) => existingKeys.has(candidate.key)),
              ...ranked.filter((candidate) => !existingKeys.has(candidate.key)),
            ]
          : ranked;
    }
  }

  if (embeddedCandidates.length) {
    const existingHashes = new Set(candidates.map((candidate) => candidate.infoHash).filter(Boolean));
    candidates = [
      ...embeddedCandidates.filter((candidate) => !candidate.infoHash || !existingHashes.has(candidate.infoHash)),
      ...candidates,
    ];
  }
  if (fixed && !candidates.some((candidate) => candidate.key === fixed.key)) {
    // Provider results (torrents, magnets, NZBs) rank first; a fixed torrent/NZB leads too, while
    // a premium file-host link comes after them so it never crowds out a provider stream.
    if (fixed.protocol === "torrent" || fixed.protocol === "nzb") candidates.unshift(fixed);
    else candidates.push(fixed);
  }

  const playback = resolvePlayback(config);
  const providers = createDebridProviders(config);
  const usenet = providers.some((provider) => provider.supportsUsenet) || Boolean(config.easynews);
  // Fixed/embedded catalog rows are not part of runSearch's cache check or warm queue. Check them
  // against the attached providers and queue them so a torrent found this way resolves through an
  // account that can actually serve it.
  const directTorrents = [
    ...embeddedCandidates.filter((candidate) => candidates.includes(candidate)),
    ...(fixed && candidates.includes(fixed) ? [fixed] : []),
  ].filter((candidate) => candidate.protocol === "torrent" && candidate.infoHash);
  if (directTorrents.length && providers.length) {
    const resolveCtx = {
      http: deps.http,
      logger: deps.logger,
      baseUrl: deps.baseUrl,
      ...(deps.clientIp ? { clientIp: deps.clientIp } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
    };
    await checkCachedForCandidates(
      directTorrents,
      providers,
      config,
      { ...resolveCtx, key: "" },
      resolveFilters(config).cacheCheckTimeoutMs,
    );
    scheduleWarmCache(config, directTorrents, resolveCtx);
  }
  const streams: AddonStream[] = [];
  for (const candidate of candidates) {
    if (candidate.protocol === "nzb" && !usenet) continue;
    if (candidate.protocol === "web") {
      // Other locked hosters are dead ends too; keep alternatives to streams the visitor can play
      // plus the fixed row's own host-page card for context.
      if (fixed && candidate.key !== fixed.key && lockedHoster(candidate, config) && candidate.webUrl) continue;
      if (lockedHoster(candidate, config) && candidate.webUrl) {
        const label = hosterLabel(candidate.hoster ?? "generic");
        const hasDebrids = configuredDebrids(config).length > 0;
        streams.push({
          name: "Quantum · Host page",
          title: hasDebrids ? `${label} · not unlocked by your debrids` : `${label} · needs debrid or login`,
          externalUrl: candidate.webUrl,
          behaviorHints: { bingeGroup: "quantum-host-page" },
        });
        continue;
      }
      streams.push(streamEntry(config, query, candidate, deps, "s", runtimeSeconds));
      if (playback.downloads) streams.push(streamEntry(config, query, candidate, deps, "d", runtimeSeconds));
      // A tube scene has no file host behind it; a debrid web download is how it becomes a lasting
      // copy. The action opens in the browser (externalUrl) because it is a save, not a player.
      const cloud = playback.downloads ? cloudSaveEntry(config, query, candidate, deps) : undefined;
      if (cloud) streams.push(cloud);
      continue;
    }
    if (p2pSupported(candidate, config)) {
      const p2p = p2pEntry(config, query, candidate, runtimeSeconds);
      if (p2p) streams.push(p2p);
      continue;
    }
    streams.push(streamEntry(config, query, candidate, deps, "s", runtimeSeconds));
    if (playback.downloads) streams.push(streamEntry(config, query, candidate, deps, "d", runtimeSeconds));
  }

  if (adultScene?.trailer) {
    streams.push({
      name: "Quantum · Preview",
      title: `Preview${adultScene.site ? ` · ${adultScene.site}` : ""}`,
      url: adultScene.trailer,
      behaviorHints: { bingeGroup: "quantum-preview" },
    });
  }

  // A metadata scene with no playable source still tells the visitor where the provider is.
  if (!streams.length && adultScene?.url) {
    streams.push({
      name: "Quantum · Source",
      title: `Open on ${adultScene.site ?? "the source site"}`,
      externalUrl: adultScene.url,
      behaviorHints: { bingeGroup: "quantum-source" },
    });
  }

  if (!streams.length) {
    const trailer = trailerEntry(titleMeta);
    if (trailer) streams.push(trailer);
  }

  deps.logger.debug(
    { id, type, query: query.title, candidates: candidates.length, streams: streams.length },
    "streams built",
  );

  return { streams };
}

export { parseReleaseName };
