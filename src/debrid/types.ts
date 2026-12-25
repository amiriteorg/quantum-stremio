import type { HttpClient } from "../core/http.js";
import type { CachedResult, Candidate, DebridId, Logger, ResolvedLink, SearchQuery } from "../core/types.js";

export interface DebridContext {
  http: HttpClient;
  logger: Logger;
  key: string;
  clientIp?: string;
  signal?: AbortSignal;
  /** Absolute base URL of this addon (for NZB hand-off). */
  baseUrl: string;
}

export interface DebridResolveOptions {
  timeoutMs: number;
  /** Prefer a file name or an explicit file id when known. */
  fileHint?: string;
}

/** A finished download in the user's own debrid account ("Your debrid library" rows). */
export interface LibraryItem {
  name: string;
  /** BTIH, lower case, when the service reports it. */
  hash?: string;
  /** Video file names inside the torrent, when the service reports them. */
  files?: string[];
}

export interface DebridProvider {
  id: DebridId;
  label: string;
  supportsTorrent: boolean;
  supportsUsenet: boolean;
  /** Whether checkCached can answer without mutating the account. */
  supportsCacheCheck: boolean;
  checkCached(hashes: string[], ctx: DebridContext): Promise<Map<string, CachedResult>>;
  /** Finished downloads in the account, newest first (optional; read-only). */
  library?(ctx: DebridContext): Promise<LibraryItem[]>;
  /**
   * Add an uncached torrent to the account without waiting for it, so a later search finds it
   * cached. Fire-and-forget; must never throw for a merely uncached result.
   */
  warm?(candidate: Candidate, ctx: DebridContext): Promise<void>;
  resolve(
    candidate: Candidate,
    query: SearchQuery,
    ctx: DebridContext,
    opts: DebridResolveOptions,
  ): Promise<ResolvedLink>;
}

export function providerBadge(id: DebridId): string {
  switch (id) {
    case "realdebrid":
      return "RD";
    case "torbox":
      return "TB";
    case "alldebrid":
      return "AD";
    case "offcloud":
      return "OC";
    case "debridlink":
      return "DL";
    case "premiumize":
      return "PM";
  }
}

export function providerLabel(id: DebridId): string {
  switch (id) {
    case "realdebrid":
      return "Real-Debrid";
    case "torbox":
      return "TorBox";
    case "alldebrid":
      return "AllDebrid";
    case "offcloud":
      return "Offcloud";
    case "debridlink":
      return "Debrid-Link";
    case "premiumize":
      return "Premiumize";
  }
}

export function supportsCandidate(provider: DebridProvider, candidate: Candidate): boolean {
  if (candidate.protocol === "torrent") return provider.supportsTorrent;
  if (candidate.protocol === "nzb") return provider.supportsUsenet;
  return false;
}
