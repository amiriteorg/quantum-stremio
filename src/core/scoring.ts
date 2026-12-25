import { isArabicSubtitlesOnly, languageMatch } from "./languages.js";
import { resolveFilters } from "./config.js";
import { containsArabic, originalTitleForms, titleMatches, variants } from "./arabic.js";
import { significantTokens, normalizeText, seasonEpisodeLabel, looksAdult, tokenize } from "./title.js";
import type { Candidate, Config, FiltersConfig, SearchQuery } from "./types.js";
import { clamp, isVideoFile } from "./util.js";

function queryTitleBases(query: SearchQuery): string[] {
  const out: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  push(query.title);
  for (const alt of query.altTitles ?? []) {
    push(alt);
    if (!query.adult) {
      for (const form of originalTitleForms(alt)) push(form);
    }
    for (const variant of variants(alt)) push(variant);
  }
  for (const variant of variants(query.title)) push(variant);
  if (!query.adult) {
    for (const form of originalTitleForms(query.title)) push(form);
  }
  return out;
}

const SOURCE_TRUST: Record<string, number> = {
  yts: 0.04,
  eztv: 0.04,
  tpdb: 0.05,
  stashdb: 0.04,
  library: 0.05,
  newznab: 0.03,
  prowlarr: 0.03,
  apibay: 0.01,
  knaben: 0.01,
  torrentscsv: 0.0,
  web: 0.02,
  index: 0.02,
};

function tokenHit(queryToken: string, candidateTokens: Set<string>): number {
  if (candidateTokens.has(queryToken)) return 1;
  if (queryToken.length >= 4) {
    // Whole-word prefixes and typos only: no substring hits ("bang" must not match "bangbros",
    // "lena" must not match "helena").
    for (const token of candidateTokens) {
      if (token.startsWith(queryToken) && token.length - queryToken.length <= 2) return 0.92;
      if (
        Math.abs(token.length - queryToken.length) <= 1 &&
        token.length >= 5 &&
        editDistanceAtMostOne(token, queryToken)
      ) {
        return 0.85;
      }
    }
  }
  return 0;
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else {
      i++;
      j++;
    }
  }
  return true;
}

export interface ScoreResult {
  score: number;
  coverage: number;
  rejected: boolean;
  reason?: string;
}

/**
 * Relevance score for a release versus the intended title/episode.
 * The important part is rejection: wrong episodes and wrong years are worse
 * than a missing result, so they are dropped early.
 */
export function scoreCandidate(candidate: Candidate, query: SearchQuery): ScoreResult {
  const bases = queryTitleBases(query);
  // A title like "From" or "The" is made only of stopwords: score that base with raw tokens
  // instead of letting it disappear (other aliases may still have significant tokens).
  const baseTokenSets = bases
    .map((base) => {
      const tokens = significantTokens(base);
      return tokens.length ? tokens : tokenize(base);
    })
    .filter((tokens) => tokens.length > 0);
  const titleSignificant = significantTokens(query.title);
  const stopwordOnlyTitle = titleSignificant.length === 0 && tokenize(query.title).length > 0;
  const titleTokens = titleSignificant.length ? titleSignificant : tokenize(query.title);
  const extraTokens = (query.extraTerms ?? []).flatMap(significantTokens);
  const candidateText = [candidate.title, candidate.site, ...(candidate.performers ?? [])].filter(Boolean).join(" ");
  const candidateNormalized = normalizeText(candidateText);
  const candidateTokens = new Set(tokenize(candidateText));
  const arabicQuery = containsArabic(query.title) || (query.altTitles ?? []).some((title) => containsArabic(title));

  if (!baseTokenSets.length) return { score: 0, coverage: 0, rejected: true, reason: "empty title" };

  let coverage = 0;
  for (const tokens of baseTokenSets) {
    let matched = 0;
    for (const token of tokens) matched += tokenHit(token, candidateTokens);
    coverage = Math.max(coverage, matched / tokens.length);
  }

  // Extra terms (performers/site) help, but must never dominate the title.
  let extraMatched = 0;
  for (const token of extraTokens) extraMatched += tokenHit(token, candidateTokens);
  const extraCoverage = extraTokens.length ? extraMatched / extraTokens.length : 0;
  coverage = clamp(coverage * 0.88 + extraCoverage * 0.12, 0, 1);

  const exactPhrase = bases.some((base) => {
    const wantedPhrase = normalizeText(base);
    return wantedPhrase.length >= 3 && candidateNormalized.includes(wantedPhrase);
  });
  if (exactPhrase) coverage = Math.min(1, coverage + 0.12);
  if ((query.adult || query.includeAdult) && candidate.adult) coverage = Math.min(1, coverage + 0.03);
  // Franco/Arabic spelling differences can leave token coverage low even when the release is the
  // same work (e.g. "El Heiba" vs "Al Hayba"); the consonant skeleton decides those.
  if (
    !exactPhrase &&
    coverage < 0.62 &&
    !query.adult &&
    (containsArabic(query.title) || Boolean(query.altTitles?.length)) &&
    titleMatches(bases, candidate.title)
  ) {
    coverage = Math.max(coverage, 0.9);
  }

  let score = coverage;
  if (exactPhrase) score += 0.08;

  // Arabic/alternative-title queries and stopword-only titles ("From") must align with the
  // start of one of the known title forms. Sharing one generic word anywhere in a longer release
  // name ("How To Get To Heaven From Belfast") is not enough.
  if ((arabicQuery || stopwordOnlyTitle) && !titleMatches(bases, candidate.title)) {
    return { score, coverage, rejected: true, reason: "title mismatch" };
  }

  // Year checks. A release with a different year is usually a remake or a
  // sequel, so reject it unless it is clearly the same title and we have no
  // better signal.
  if (query.year !== undefined && candidate.parsed.year !== undefined) {
    const diff = Math.abs(query.year - candidate.parsed.year);
    if (diff === 0) score += 0.08;
    else if (diff === 1) score -= 0.06;
    else if (diff >= 2) {
      if (!exactPhrase || arabicQuery) return { score, coverage, rejected: true, reason: "year mismatch" };
      score -= 0.18;
    }
  }

  // Episodes matter more than anything for series.
  if (query.type === "series") {
    const wantedSeason = query.season;
    const wantedEpisode = query.episode;
    const season = candidate.parsed.season ?? candidate.season;
    const episode = candidate.parsed.episode ?? candidate.episode;
    if (wantedSeason !== undefined && wantedEpisode !== undefined) {
      if (season === wantedSeason && episode === wantedEpisode) {
        score += 0.18;
      } else if (season === wantedSeason && episode === undefined) {
        score += 0.06;
        candidate.parsed.isPack = true;
      } else if (season !== undefined && episode !== undefined) {
        return {
          score,
          coverage,
          rejected: true,
          reason: `episode ${seasonEpisodeLabel(season, episode)} != ${seasonEpisodeLabel(wantedSeason, wantedEpisode)}`,
        };
      } else {
        // No episode info at all: a complete series or an unlabelled release.
        score -= 0.1;
      }
    } else if (wantedSeason !== undefined) {
      if (season === wantedSeason) score += 0.12;
      else if (season !== undefined) return { score, coverage, rejected: true, reason: "season mismatch" };
    }
  }

  score += SOURCE_TRUST[candidate.sourceId] ?? 0;
  if (candidate.seeders) score += Math.min(0.03, Math.log10(candidate.seeders + 1) / 100);
  if (candidate.parsed.threeD) score -= 0.06;
  if (candidate.parsed.cam) score -= 0.04;

  // Adult titles usually start with performer names, so a low threshold lets another scene with
  // the same performer pass as a match; require most of the scene title for adult queries.
  const threshold = query.adult ? (titleTokens.length <= 2 ? 0.62 : 0.66) : titleTokens.length <= 2 ? 0.62 : 0.5;
  if (coverage < threshold) {
    return { score, coverage, rejected: true, reason: "low title match" };
  }
  return { score: clamp(score, 0, 1.5), coverage, rejected: false };
}

function qualityRank(quality: string | undefined, order: string[]): number {
  if (!quality) return order.length + 1;
  const index = order.indexOf(quality);
  return index >= 0 ? index : order.length;
}

const CAM_QUALITIES = new Set(["CAM", "HDCAM", "TS", "TC", "PDVD", "R5"]);

/** Small ranking lifts inside one resolution: dynamic range, premium audio, remux. */
const HDR_BONUS: Record<string, number> = { DV: 1.2, "HDR10+": 1, HDR10: 0.8, HDR: 0.6 };

function formatBonus(candidate: Candidate): number {
  const hdr = candidate.parsed.hdr ? (HDR_BONUS[candidate.parsed.hdr] ?? 0.6) : 0;
  const audio =
    candidate.parsed.audio === "Atmos"
      ? 0.7
      : candidate.parsed.audio === "TrueHD"
        ? 0.35
        : candidate.parsed.audio === "DTS-HD"
          ? 0.2
          : 0;
  const remux = candidate.parsed.source === "REMUX" ? 0.3 : 0;
  // Capped below one resolution step (2.2): a great 1080p encode never outranks plain 4K.
  return Math.min(2, hdr + audio + remux);
}

export function demoteQuality(candidate: Candidate): boolean {
  const quality = candidate.parsed.source ?? "";
  return CAM_QUALITIES.has(quality) || candidate.parsed.cam === true;
}

/** Filter, dedupe and rank. Cached results win ties; relevance wins overall. */
export function rankCandidates(
  candidates: Candidate[],
  query: SearchQuery,
  config: Config,
  filtersIn?: FiltersConfig,
): Candidate[] {
  const filters = { ...resolveFilters(config), ...(filtersIn ?? {}) };
  const minSize = (filters.minSizeMB ?? 0) * 1_000_000;
  const maxSize = (filters.maxSizeGB ?? 200) * 1_000_000_000;
  const order = filters.qualities ?? ["2160p", "1080p", "720p", "480p"];
  const arabicAudio = query.arabicAudio === true;
  const preferred = filters.languages?.length ? filters.languages : arabicAudio ? ["ar"] : [];
  // A release in the wrong language is useless even when cached, so this outweighs the cache bonus.
  const languageBonus = (c: Candidate) => {
    if (!preferred.length) return 0;
    const score = languageMatch(c.parsed, preferred) * 30;
    // Arabic-subtitled releases are kept as a useful fallback below Arabic audio, not dropped.
    return arabicAudio && isArabicSubtitlesOnly(c.title) ? Math.max(score, 18) : score;
  };

  const scored: Candidate[] = [];
  for (const candidate of candidates) {
    // Never surface a result we cannot turn into a playable link.
    if (!candidateLooksPlayable(candidate)) continue;
    // Adult releases stay out of ordinary movie/series searches unless the viewer explicitly
    // opted into adult pools (`query.adult`).
    if (
      !query.adult &&
      !query.includeAdult &&
      (candidate.adult || candidate.parsed.adult || looksAdult(candidate.title))
    )
      continue;
    if (arabicAudio && !isArabicSubtitlesOnly(candidate.title)) {
      // Drop releases explicitly tagged with another audio language unless they carry Arabic
      // subtitles. Untagged releases and multi-audio stay (Arabic movies are often untagged).
      const languages = candidate.parsed.languages ?? [];
      const hasArabic = languages.includes("ar");
      if (languages.length > 0 && !hasArabic && candidate.parsed.multi !== true) continue;
    }
    if (candidate.protocol === "torrent") {
      if (candidate.seeders !== undefined && candidate.seeders < (filters.minSeeders ?? 0)) continue;
      if (!candidate.infoHash && !candidate.magnet) continue;
    }
    // Release-size filters exist to trim junk from scrapes; a file on the visitor's own drive is
    // curated by definition (a 20 MB clip is still their video), so WebDAV skips them.
    if (candidate.size !== undefined && candidate.size > 0 && !candidate.webdav) {
      if (candidate.size < minSize || candidate.size > maxSize) continue;
      // A multi-file pack's total size can be huge; keep it if no single file
      // size is known, but drop obvious samples.
      if (candidate.size < 15 * 1_000_000 && !candidate.adult && query.type === "movie") continue;
    }
    if (filters.excludeCam && demoteQuality(candidate)) continue;
    if (filters.exclude3d && candidate.parsed.threeD) continue;
    if (filters.excludeHdr && candidate.parsed.hdr) continue;
    if (preferred.length && filters.languagesOnly && languageMatch(candidate.parsed, preferred) === 0) continue;
    // Web links (tube scenes, file-host pages) cannot be cache-checked; "cached only" filters
    // torrents and NZBs to releases a debrid account confirmed.
    if (filters.requireCached && candidate.protocol !== "web" && !candidate.cachedBy?.length) continue;

    const result = scoreCandidate(candidate, query);
    if (result.rejected) continue;
    candidate.score = result.score;
    candidate.coverage = result.coverage;
    scored.push(candidate);
  }

  // Dedupe by info hash, then by normalised title + size for NZB/web.
  const byHash = new Map<string, Candidate>();
  const byKey = new Map<string, Candidate>();
  for (const candidate of scored) {
    if (candidate.infoHash) {
      const existing = byHash.get(candidate.infoHash);
      if (existing) {
        existing.cachedBy = [...new Set([...(existing.cachedBy ?? []), ...(candidate.cachedBy ?? [])])];
        if ((candidate.seeders ?? 0) > (existing.seeders ?? 0)) existing.seeders = candidate.seeders;
        if (!existing.poster && candidate.poster) existing.poster = candidate.poster;
        if (!existing.metadataId && candidate.metadataId) existing.metadataId = candidate.metadataId;
        if (candidate.sourceId !== existing.sourceId && !existing.sourceLabel.includes(candidate.sourceLabel)) {
          existing.sourceLabel = `${existing.sourceLabel}, ${candidate.sourceLabel}`;
        }
        existing.score = Math.max(existing.score ?? 0, candidate.score ?? 0);
        continue;
      }
      byHash.set(candidate.infoHash, candidate);
      continue;
    }
    const key = `${normalizeText(candidate.title)}|${candidate.size ?? 0}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.cachedBy = [...new Set([...(existing.cachedBy ?? []), ...(candidate.cachedBy ?? [])])];
      existing.score = Math.max(existing.score ?? 0, candidate.score ?? 0);
      if (candidate.sourceId !== existing.sourceId && !existing.sourceLabel.includes(candidate.sourceLabel)) {
        existing.sourceLabel = `${existing.sourceLabel}, ${candidate.sourceLabel}`;
      }
      continue;
    }
    byKey.set(key, candidate);
  }

  const unique = [...byHash.values(), ...byKey.values()];
  // Torrents/magnets and NZBs lead the list; web/tube/file links follow. Within each group the
  // existing relevance, cache, quality and seeder ordering still applies.
  const protocolTier = (candidate: Candidate) =>
    candidate.protocol === "torrent" || candidate.protocol === "nzb" ? 0 : 1;
  unique.sort((a, b) => {
    const tierDiff = protocolTier(a) - protocolTier(b);
    if (tierDiff !== 0) return tierDiff;
    const cachedA = a.cachedBy?.length ? 1 : 0;
    const cachedB = b.cachedBy?.length ? 1 : 0;
    const qualityA = qualityRank(a.parsed.quality, order);
    const qualityB = qualityRank(b.parsed.quality, order);
    const seederA = Math.log10((a.seeders ?? 0) + 1);
    const seederB = Math.log10((b.seeders ?? 0) + 1);
    const totalA =
      (a.score ?? 0) * 100 + cachedA * 16 - qualityA * 2.2 + seederA * 1.4 + languageBonus(a) + formatBonus(a);
    const totalB =
      (b.score ?? 0) * 100 + cachedB * 16 - qualityB * 2.2 + seederB * 1.4 + languageBonus(b) + formatBonus(b);
    if (Math.abs(totalA - totalB) > 0.001) return totalB - totalA;
    return (b.size ?? 0) - (a.size ?? 0);
  });

  const maxResults = filters.maxResults && filters.maxResults > 0 ? filters.maxResults : unique.length;
  const capped = unique.slice(0, maxResults);
  const perResolution = filters.maxPerResolution ?? 0;
  if (perResolution <= 0) return capped;
  const counts = new Map<string, number>();
  return capped.filter((candidate) => {
    const key = candidate.parsed.quality ?? "sd";
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return next <= perResolution;
  });
}

export function candidateLooksPlayable(candidate: Candidate): boolean {
  if (candidate.protocol === "torrent") return Boolean(candidate.infoHash || candidate.magnet);
  if (candidate.protocol === "nzb") return Boolean(candidate.nzbUrl);
  return Boolean(candidate.webUrl);
}

export function candidateFileLooksVideo(candidate: Candidate): boolean {
  if (candidate.protocol === "web") return true;
  return isVideoFile(candidate.title);
}
