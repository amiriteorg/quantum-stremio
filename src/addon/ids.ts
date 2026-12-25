import { packId, unpackId } from "../core/tokens.js";
import { parseReleaseName } from "../core/title.js";
import type { Candidate } from "../core/types.js";

export interface ParsedStremioId {
  baseId: string;
  season?: number;
  episode?: number;
}

export function parseStremioId(id: string): ParsedStremioId {
  if (id.startsWith("quantum:")) return { baseId: id };
  // Older catalog saves use `<id>_s1e2`; standard Stremio episodes use `<id>:<season>:<episode>`.
  const underscore = id.match(/^(.*?)_s(\d{1,3})e(\d{1,4})$/i);
  if (underscore?.[1]) {
    return {
      baseId: underscore[1],
      season: Number(underscore[2]),
      episode: Number(underscore[3]),
    };
  }
  const parts = id.split(":");
  // Only strip the last two segments when they are a numeric season/episode pair. Custom addon
  // ids often contain colons themselves (e.g. `tmdb:307825`, `arabcity:...`), so the old
  // `parts[0]` base id dropped their real identifier.
  if (parts.length >= 3 && /^\d+$/.test(parts[parts.length - 1] ?? "") && /^\d+$/.test(parts[parts.length - 2] ?? "")) {
    return {
      baseId: parts.slice(0, -2).join(":"),
      season: Number(parts[parts.length - 2]),
      episode: Number(parts[parts.length - 1]),
    };
  }
  return { baseId: id };
}

export function isAdultId(id: string): boolean {
  return (
    id.startsWith("quantum:a:") ||
    id.startsWith("quantum:s:") ||
    id.startsWith("quantum:f:") ||
    id.startsWith("quantum:w:") ||
    id.startsWith("quantum:r:")
  );
}

export interface PackedRelease {
  h?: string;
  m?: string;
  t: string;
  l?: string;
  sz?: number;
  sd?: number;
  a?: 1;
  y?: number;
  p?: string;
  g?: string;
  /** Web URL, for direct/web releases. */
  u?: string;
  /** Web release marker. */
  w?: 1;
  /** URL is already a playable file. */
  v?: 1;
  /** The URL is on the visitor's own WebDAV drive (needs their Basic auth on play). */
  wd?: 1;
  x?: string;
  /** File-hoster id. */
  hs?: string;
  /** Adult scene performers, for the detail page. */
  pf?: string[];
  /** Adult scene studio/site. */
  si?: string;
  /** Adult scene tags, for genres. */
  tg?: string[];
}

export function packReleaseMeta(candidate: Candidate): string {
  const payload: PackedRelease = {
    t: candidate.title,
    ...(candidate.infoHash ? { h: candidate.infoHash } : {}),
    ...(candidate.magnet ? { m: candidate.magnet } : {}),
    ...(candidate.sourceLabel ? { l: candidate.sourceLabel } : {}),
    ...(candidate.size ? { sz: candidate.size } : {}),
    ...(candidate.seeders !== undefined ? { sd: candidate.seeders } : {}),
    ...(candidate.adult ? { a: 1 } : {}),
    ...(candidate.year ? { y: candidate.year } : {}),
    ...(candidate.poster ? { p: candidate.poster } : {}),
    ...(candidate.parsed.group ? { g: candidate.parsed.group } : {}),
    ...(candidate.webUrl ? { u: candidate.webUrl, w: 1 } : {}),
    ...(candidate.direct ? { v: 1 } : {}),
    ...(candidate.webdav ? { wd: 1 } : {}),
    ...(candidate.webExtractor ? { x: candidate.webExtractor } : {}),
    ...(candidate.hoster ? { hs: candidate.hoster } : {}),
    ...(candidate.performers?.length ? { pf: candidate.performers.slice(0, 8) } : {}),
    ...(candidate.site ? { si: candidate.site } : {}),
    ...(candidate.tags?.length ? { tg: candidate.tags.slice(0, 8) } : {}),
  };
  return `quantum:r:${packId(payload)}`;
}

export function unpackReleaseMeta(id: string): Candidate | undefined {
  if (!id.startsWith("quantum:r:")) return undefined;
  const payload = unpackId<PackedRelease>(id.slice("quantum:r:".length));
  if (!payload?.t) return undefined;
  const parsed = parseReleaseName(payload.t);
  const web = payload.w === 1 && payload.u;
  return {
    key: payload.h ? `t:${payload.h}` : web ? `web:${payload.u}` : `t:packed:${payload.t}`,
    title: payload.t,
    parsed: { ...parsed, ...(payload.a ? { adult: true } : {}) },
    protocol: web ? "web" : "torrent",
    sourceId: "packed",
    sourceLabel: payload.l ?? "Quantum",
    ...(payload.h ? { infoHash: payload.h } : {}),
    ...(payload.m ? { magnet: payload.m } : {}),
    ...(web ? { webUrl: payload.u } : {}),
    ...(payload.v ? { direct: true } : {}),
    ...(payload.wd ? { webdav: true } : {}),
    ...(payload.x ? { webExtractor: payload.x } : {}),
    ...(payload.hs ? { hoster: payload.hs } : {}),
    ...(payload.sz ? { size: payload.sz } : {}),
    ...(payload.sd !== undefined ? { seeders: payload.sd } : {}),
    ...(payload.a ? { adult: true } : {}),
    ...(payload.y ? { year: payload.y } : {}),
    ...(payload.p ? { poster: payload.p } : {}),
    ...(payload.pf?.length ? { performers: payload.pf } : {}),
    ...(payload.si ? { site: payload.si } : {}),
    ...(payload.tg?.length ? { tags: payload.tg } : {}),
  };
}
