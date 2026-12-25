import { resolveFilters, resolvePlayback } from "../core/config.js";
import type { HttpClient } from "../core/http.js";
import type { Candidate, Config, Logger, ResolvedLink, SearchQuery } from "../core/types.js";
import {
  checkCachedForCandidates,
  createDebridProviders,
  providerChain,
  resolveWithFallback,
} from "../debrid/index.js";
import { resolveWebUrl, webHeaders } from "../sources/adult/web.js";
import { hosterHasLogin, hosterLabel, hosterNeedsDebrid, resolveHoster } from "../sources/hosters/index.js";
import { webdavAuthHeaders } from "../sources/files/webdav.js";
import { easynewsAuth, findEasynewsRelease, isEasynewsUrl } from "../sources/easynews.js";
import { easynewsNntpUrl } from "../sources/easynews-nntp.js";

export interface ResolveContext {
  http: HttpClient;
  logger: Logger;
  baseUrl: string;
  clientIp?: string;
  signal?: AbortSignal;
}

export async function resolveCandidate(
  config: Config,
  candidate: Candidate,
  query: SearchQuery,
  ctx: ResolveContext,
): Promise<ResolvedLink> {
  if (candidate.protocol === "web") {
    const pageUrl = candidate.webUrl;
    if (!pageUrl) throw new Error("Web candidate has no URL");
    if (candidate.sourceId === "easynews") {
      // The login is added here, server-side, and only ever sent to Easynews itself.
      if (!config.easynews) throw new Error("Easynews is not configured for this account");
      if (!isEasynewsUrl(pageUrl)) throw new Error("Not an Easynews link");
      return { url: pageUrl, headers: easynewsAuth(config.easynews), filename: candidate.title };
    }
    if (candidate.direct) {
      return {
        url: pageUrl,
        headers: {
          ...webHeaders(pageUrl),
          // The visitor's own WebDAV drive needs their Basic auth; it stays inside the sealed
          // proxy token and is only attached for URLs inside the configured folder.
          ...(candidate.webdav ? webdavAuthHeaders(config, pageUrl) : {}),
        },
        ...(candidate.title ? { filename: candidate.title } : {}),
      };
    }
    const hoster = candidate.hoster;
    if (hoster) {
      const resolved = await resolveHoster(pageUrl, {
        http: ctx.http,
        config,
        logger: ctx.logger,
        baseUrl: ctx.baseUrl,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      if (resolved) {
        return {
          url: resolved.url,
          ...(resolved.hls ? { hls: true } : {}),
          // Host-specific headers (a GoFile account cookie) stay server-side in the sealed proxy token.
          headers: { ...webHeaders(resolved.url), ...(resolved.headers ?? {}) },
          filename: resolved.filename ?? candidate.title,
        };
      }
      // A premium host with a working login or debrid never reaches here; falling through to
      // yt-dlp on the hoster's HTML page only adds a slow failure. Say what to fix instead.
      if (hosterNeedsDebrid(hoster)) {
        const label = hosterLabel(hoster);
        throw new Error(
          hosterHasLogin(hoster, config)
            ? `The ${label} account could not open this file — check the login${hoster === "filejoker" ? " or paste a browser session cookie (server logins can hit a captcha)" : ""} on the addon's Configure page and reinstall the updated link.`
            : `${label} links need a ${label} login or a debrid account that lists this host — see Configure in the addon.`,
        );
      }
    }
    const resolved = await resolveWebUrl(pageUrl);
    return {
      url: resolved.url,
      hls: resolved.hls,
      headers: webHeaders(pageUrl),
      ...(candidate.title ? { filename: candidate.title } : {}),
    };
  }

  // NZB Atlas / Newznab releases: use the visitor's Easynews account when one is configured,
  // matching the release's file name instead of requiring a Usenet-capable debrid plan.
  if (candidate.protocol === "nzb" && config.easynews) {
    const easy = await findEasynewsRelease(config, candidate, query, {
      http: ctx.http,
      logger: ctx.logger,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    if (easy?.webUrl && isEasynewsUrl(easy.webUrl)) {
      return {
        url: easy.webUrl,
        headers: easynewsAuth(config.easynews),
        filename: candidate.title,
        ...(easy.size ? { size: easy.size } : {}),
      };
    }
    // The release is not in Easynews' web search index, but its Usenet articles may still be
    // available over the account's NNTP access. Stream them through a local Range endpoint.
    if (!candidate.adult && candidate.nzbUrl) {
      return {
        url: easynewsNntpUrl(ctx.baseUrl, config, candidate, query),
        filename: candidate.title,
      };
    }
  }

  const providers = createDebridProviders(config);
  if (!providers.length) throw new Error("No debrid provider is configured for this account");
  // Cache status can be missing or stale here (fixed catalog rows, a check that timed out during
  // search, a torrent added since). Ask the attached providers once before choosing the order so a
  // provider that already has the release cached is tried first instead of waiting on another.
  if (candidate.protocol === "torrent" && candidate.infoHash && !candidate.cachedBy?.length) {
    await checkCachedForCandidates(
      [candidate],
      providers,
      config,
      {
        http: ctx.http,
        logger: ctx.logger,
        key: "",
        baseUrl: ctx.baseUrl,
        ...(ctx.clientIp ? { clientIp: ctx.clientIp } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
      Math.min(resolveFilters(config).cacheCheckTimeoutMs, 3_500),
    );
  }
  const chain = providerChain(candidate, providers);
  if (!chain.length) {
    throw new Error(
      candidate.protocol === "nzb"
        ? "No Usenet-capable debrid provider is configured (TorBox or Offcloud required)"
        : "No debrid provider supports this result",
    );
  }
  const playback = resolvePlayback(config);
  try {
    return await resolveWithFallback(
      config,
      candidate,
      query,
      chain,
      {
        http: ctx.http,
        logger: ctx.logger,
        key: "",
        baseUrl: ctx.baseUrl,
        ...(ctx.clientIp ? { clientIp: ctx.clientIp } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
      playback.resolveTimeoutMs,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (candidate.protocol === "nzb" && config.easynews && /usenet downloads|upgrade your plan/i.test(message)) {
      throw new Error(
        "This NZB is not available through Easynews, and your TorBox plan does not include Usenet downloads. Enable Usenet on TorBox or pick a release that Easynews can stream.",
      );
    }
    throw error;
  }
}
