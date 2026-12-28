import { VERSION } from "../version.js";
import { timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import { Readable, pipeline } from "node:stream";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  ConfigError,
  configFromEnv,
  configuredDebrids,
  decodeConfig,
  effectiveConfig,
  normalizeConfig,
  removeServerCredentials,
  resolveFilters,
  resolvePlayback,
  shareServerKeysFromEnv,
  withoutCredentials,
} from "../core/config.js";
import { createHttp, type HttpClient } from "../core/http.js";
import { createLogger } from "../core/logger.js";
import { type Candidate, type Config, DEBRID_IDS, type DebridId, type Logger, type MediaType } from "../core/types.js";
import { buildManifest } from "../addon/manifest.js";
import { handleCatalog, type CatalogExtra } from "../addon/catalog.js";
import { handleMeta } from "../addon/meta.js";
import { handleStream, type PlayToken } from "../addon/stream.js";
import { handleSubtitles } from "../addon/subtitles.js";
import { resolveCandidate } from "../pipeline/resolve.js";
import { prefetchNextEpisode } from "../pipeline/prefetch.js";
import { sourceHealth } from "../pipeline/source-stats.js";
import { open, seal } from "../core/tokens.js";
import {
  fetchProxiedImage,
  imageProxyUrl,
  imageSourceFromToken,
  previewFromToken,
  previewProxyUrl,
  thumbnailVariant,
} from "../core/images.js";
import { hasHostPreview, hostPreview } from "../sources/hosters/previews.js";
import { findPoster, findTitle, posterQueryFor } from "./posters.js";
import { handleProxy, proxyUrl } from "./proxy.js";
import {
  adultConfirmPage,
  configurePage,
  errorPage,
  filesPage,
  landingPage,
  privacyPage,
  statusPage,
  type FileResultView,
} from "./pages.js";
import {
  type ContentMode,
  entriesForMode,
  isSafeCandidate,
  isAdultText,
  isSafeIndexEntry,
  looksMainstream,
  MODE_COOKIE,
  modeFromCookie,
} from "../sources/files/safety.js";
import { ASSETS } from "./assets.js";
import { isSealedSegment, maskSecrets, openSealedConfig, restoreSecrets, sealConfig } from "../core/sealed-config.js";
import { deleteProfile, isProfileSegment, newProfileSegment, profileSealed, saveProfile } from "../core/profiles.js";
import { checkDebridKeys, checkOtherAccounts } from "../debrid/account.js";
import { providerBadge, providerLabel } from "../debrid/types.js";
import { unrestrictWithDebrid } from "../debrid/index.js";
import { resolveWebUrl } from "../sources/adult/web.js";
import { openEasynewsNntpToken, startEasynewsNntpStream } from "../sources/easynews-nntp.js";
import { recordRoute, routeHealth, routeKind } from "./route-stats.js";
import {
  type AlertEvent,
  alertWebhookFromEnv,
  ChangeTracker,
  createAlerter,
  failingIndexSources,
  failingSources,
  indexEvents,
  sourceEvents,
} from "./alerts.js";
import { type PrivateUrlPolicy, privateUrlPolicyFromEnv, setPrivateUrlPolicy, setTrustedHosts } from "../core/net.js";
import { RateLimiter, type RateGroup, rateGroupFor, rateLimitsFromEnv } from "./rate-limit.js";
import { PAGE_CSP } from "./ui/layout.js";
import { registerCompanionApi } from "./companion.js";
import { APP_CSP, companionManifest, companionPage, companionServiceWorker } from "./companion-page.js";
import { indexEntryTitle, isArchive, recentTitleKey, searchEntryTitle, searchFiles } from "../sources/files/index.js";
import {
  browseFileIndex,
  fileIndexOverview,
  filterFileIndex,
  fileIndexPath,
  loadFileIndex,
  searchFileIndex,
  type FileIndexState,
} from "../sources/files/index-store.js";
import { hasIndexSources, refreshFileIndex } from "../sources/files/indexer.js";
import { selectPresets } from "../sources/files/presets.js";
import {
  hosterHasLogin,
  hosterIdForUrl,
  hosterLabel,
  hosterNeedsDebrid,
  hosterUnlockers,
  resolveHoster,
} from "../sources/hosters/index.js";
import { isLanguageCode, languageBadge } from "../core/languages.js";
import { formatBytes } from "../core/util.js";
import { parseReleaseName } from "../core/title.js";

export interface ServerOptions {
  http?: HttpClient;
  logger?: Logger;
  envConfig?: Config;
  /** Let every user of this instance use the operator's credentials. Default: SHARE_SERVER_KEYS. */
  shareServerKeys?: boolean;
  /** Proxy hops to trust for the client address. Default: TRUST_PROXY, else 1 (one reverse proxy). */
  trustProxy?: boolean | number;
  /** Per-minute request limits; `null` turns limiting off. Default: RATE_LIMIT. */
  rateLimits?: Record<RateGroup, number> | null;
  /** Prepare the next episode when one starts playing (default on; tests turn it off). */
  prefetch?: boolean;
  /** Refresh the local hoster index on a timer (production entry point). */
  scheduleIndexRefresh?: boolean;
  /** `block` refuses private destinations for user-supplied addresses. Default: PRIVATE_URLS. */
  privateUrls?: PrivateUrlPolicy;
  /** Webhook for operator alerts; `null` turns them off. Default: ALERT_WEBHOOK_URL. */
  alertWebhook?: string | null;
  /** How often public sources are checked for alerts (default 5 minutes). */
  alertCheckMs?: number;
}

/** Hosts of the indexers and feeds the operator configured in env: trusted under PRIVATE_URLS=block. */
function operatorHosts(config: Config): string[] {
  const urls = [
    ...(config.newznab ?? []).map((n) => n.url),
    ...(config.torznab ?? []).map((n) => n.url),
    config.prowlarr?.url,
    ...(config.files?.feeds ?? []).map((f) => f.url),
  ];
  const hosts: string[] = [];
  for (const url of urls) {
    try {
      if (url) hosts.push(new URL(url).host);
    } catch {
      // Ignore malformed operator URLs; normalisation already dropped most.
    }
  }
  return hosts;
}

/** TRUST_PROXY: `true`/`false`, or the number of proxy hops in front of the server (default 1). */
function trustProxyFromEnv(value = process.env.TRUST_PROXY): boolean | number {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  const hops = Number(raw);
  return raw !== "" && Number.isInteger(hops) && hops >= 0 ? hops : 1;
}

/** Fastify's typings take hop counts as a function: trust the first `hops` proxies. */
function trustProxySetting(value: boolean | number): boolean | ((address: string, hop: number) => boolean) {
  return typeof value === "number" ? (_address, hop) => hop < value : value;
}

function requestBaseUrl(config: Config, req: FastifyRequest): string {
  if (config.publicUrl) return config.publicUrl.replace(/\/+$/, "");
  const forwardedProto = req.headers["x-forwarded-proto"];
  const forwardedHost = req.headers["x-forwarded-host"];
  const proto =
    (typeof forwardedProto === "string" ? forwardedProto.split(",")[0]?.trim() : undefined) ?? (req.protocol || "http");
  const host =
    (typeof forwardedHost === "string" ? forwardedHost.split(",")[0]?.trim() : undefined) ??
    req.headers.host ??
    "localhost";
  return `${proto}://${host}`;
}

function configParam(req: FastifyRequest): string | undefined {
  return (req.params as { cfg?: string }).cfg;
}

function resolveConfig(encoded: string | undefined, env: Config): Config {
  if (!encoded || encoded === "default") return env;
  const user = decodeConfig(encoded);
  return effectiveConfig(user, env);
}

/**
 * Some clients send an addon id percent-encoded (once, or twice when an already-encoded id was
 * placed into the request path): "quantum%253Aw%253A...". Fastify decodes the path once; decode
 * the rest so prefix matching and payload parsing see the real id.
 */
function normalizeAddonId(raw: string | undefined): string {
  let id = raw ?? "";
  for (let round = 0; round < 2 && /%[0-9a-fA-F]{2}/.test(id); round++) {
    try {
      const decoded = decodeURIComponent(id);
      if (decoded === id) break;
      id = decoded;
    } catch {
      break;
    }
  }
  return id;
}

function parseExtra(req: FastifyRequest): CatalogExtra {
  const raw = (req.params as { extra?: string }).extra ?? "";
  const params = new URLSearchParams(raw);
  const query = req.query as Record<string, string | undefined>;
  const search = params.get("search") ?? query.search ?? undefined;
  const genre = params.get("genre") ?? query.genre ?? undefined;
  const skipRaw = params.get("skip") ?? query.skip;
  const skip = skipRaw !== undefined ? Number(skipRaw) : undefined;
  return {
    ...(search ? { search } : {}),
    ...(genre ? { genre } : {}),
    ...(skip !== undefined && Number.isFinite(skip) ? { skip: Math.max(0, Math.round(skip)) } : {}),
  };
}

function asMediaType(value: string): MediaType | undefined {
  const lower = value.trim().toLowerCase();
  if (lower === "movie" || lower === "series") return lower;
  // Adult addons (e.g. TPB Porn) use `Porn` as their catalog type; Quantum treats its entries
  // as films so their ids can be resolved like any other movie catalog item.
  if (lower === "porn" || lower === "adult" || lower === "xxx" || lower === "other") return "movie";
  if (lower === "tv" || lower === "anime") return "series";
  return undefined;
}

function sendJson(reply: FastifyReply, body: unknown): void {
  reply.header("access-control-allow-origin", "*").header("cache-control", "no-store").send(body);
}

function sendHtml(reply: FastifyReply, body: string): FastifyReply {
  return reply
    .header("content-type", "text/html; charset=utf-8")
    .header("content-security-policy", PAGE_CSP)
    .header("x-content-type-options", "nosniff")
    .header("x-frame-options", "DENY")
    .header("referrer-policy", reply.getHeader("referrer-policy") ?? "strict-origin-when-cross-origin")
    .send(body);
}

function wantsHtml(req: FastifyRequest): boolean {
  const accept = req.headers.accept ?? "";
  return accept.includes("text/html") && !req.url.endsWith(".json") && !req.url.startsWith("/api/");
}

export function buildServer(opts: ServerOptions = {}): FastifyInstance {
  const logger = opts.logger ?? createLogger({ module: "server" });
  const http = opts.http ?? createHttp();
  const envConfig = opts.envConfig ?? configFromEnv();
  // Operator credentials stay server-side unless sharing is switched on explicitly: user-facing
  // routes resolve against this credential-free view, so every user brings their own keys.
  const shareKeys = opts.shareServerKeys ?? shareServerKeysFromEnv();
  const publicConfig = shareKeys ? envConfig : withoutCredentials(envConfig);
  setPrivateUrlPolicy(opts.privateUrls ?? privateUrlPolicyFromEnv());
  setTrustedHosts(operatorHosts(envConfig));
  const app = Fastify({
    logger: false,
    // Trust only the proxy in front of us: with `true`, a client could pick its own address via
    // X-Forwarded-For and dodge the rate limits.
    trustProxy: trustProxySetting(opts.trustProxy ?? trustProxyFromEnv()),
    routerOptions: { maxParamLength: 70_000 },
  });
  const limits = opts.rateLimits === undefined ? rateLimitsFromEnv() : (opts.rateLimits ?? undefined);
  if (limits) {
    const limiter = new RateLimiter(limits);
    app.addHook("onRequest", async (req, reply) => {
      const group = rateGroupFor(req.method, req.url);
      if (!group) return;
      const decision = limiter.check(req.ip, group);
      reply.header("ratelimit-limit", decision.limit).header("ratelimit-remaining", decision.remaining);
      if (decision.allowed) return;
      reply.code(429).header("retry-after", decision.resetSeconds);
      if (wantsHtml(req)) {
        return sendHtml(
          reply,
          errorPage(
            requestBaseUrl(envConfig, req),
            429,
            "Slow down a little",
            `Too many requests from your network. Try again in ${decision.resetSeconds} seconds.`,
          ),
        );
      }
      return reply
        .header("access-control-allow-origin", "*")
        .header("cache-control", "no-store")
        .send({ error: "rate_limited", retryAfter: decision.resetSeconds });
    });
  }
  // Small HTML forms (the 18+ toggle) post urlencoded bodies; parse them without a plugin.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 4096 },
    (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );

  const indexFile = fileIndexPath();
  const presets = selectPresets(process.env.FILE_INDEX_PRESETS);
  let indexState: FileIndexState | undefined;
  let indexLoadedAt = 0;
  let indexMtime: number | undefined;
  let indexTimer: ReturnType<typeof setInterval> | undefined;
  let initialRefresh: ReturnType<typeof setTimeout> | undefined;
  const indexMtimeOf = async (): Promise<number | undefined> => {
    try {
      return (await stat(indexFile)).mtimeMs;
    } catch {
      return undefined;
    }
  };
  const reloadIndexState = async (): Promise<FileIndexState> => {
    indexState = await loadFileIndex(indexFile);
    indexMtime = await indexMtimeOf();
    indexLoadedAt = Date.now();
    return indexState;
  };
  // Re-read periodically so an index built by `npm run index:files` in another
  // process shows up without restarting the server. Keep the existing entry objects (and the
  // per-entry search-doc cache) when the file has not changed; rebuilding 100k docs every 30 s
  // caused multi-second cold searches.
  const getIndex = async (): Promise<FileIndexState> => {
    if (indexState && Date.now() - indexLoadedAt < 30_000) return indexState;
    const mtime = await indexMtimeOf();
    if (indexState && mtime !== undefined && mtime === indexMtime) {
      indexLoadedAt = Date.now();
      return indexState;
    }
    return reloadIndexState();
  };

  // The last refresh, summarised per source, for the public index health view.
  let lastRefresh:
    | {
        at: number;
        durationMs: number;
        added: number;
        sources: Array<{ name: string; found: number; errors: number; adult: boolean; error?: string }>;
      }
    | undefined;
  // Operator alerts: only changes are sent (a source going down, or coming back).
  const webhook = opts.alertWebhook === null ? undefined : (opts.alertWebhook ?? alertWebhookFromEnv());
  const instanceName = (() => {
    try {
      return envConfig.publicUrl ? new URL(envConfig.publicUrl).host : "server";
    } catch {
      return "server";
    }
  })();
  const alerter = webhook ? createAlerter(webhook, http, logger.child({ route: "alerts" }), instanceName) : undefined;
  const sourceTracker = new ChangeTracker();
  const indexTracker = new ChangeTracker();
  let refreshBroken = false;
  const sendAll = (events: AlertEvent[]) => {
    for (const event of events) void alerter?.send(event);
  };
  let alertTimer: ReturnType<typeof setInterval> | undefined;
  if (alerter) {
    alertTimer = setInterval(
      () => sendAll(sourceEvents(sourceTracker.update(failingSources(sourceHealth())))),
      opts.alertCheckMs ?? 5 * 60_000,
    );
    alertTimer.unref?.();
  }

  const recordRefresh = (
    report: { added: number; sources: Array<{ name: string; found: number; error?: string }> },
    started: number,
  ) => {
    const byName = new Map<string, { name: string; found: number; errors: number; adult: boolean; error?: string }>();
    for (const source of report.sources) {
      const name = source.name.startsWith("Dork:") ? "Search-engine discovery" : source.name;
      const row = byName.get(name) ?? { name, found: 0, errors: 0, adult: isAdultText("", source.name) };
      row.found += source.found;
      if (source.error) {
        row.errors += 1;
        row.error = source.error.slice(0, 160);
      }
      byName.set(name, row);
    }
    lastRefresh = {
      at: Date.now(),
      durationMs: Date.now() - started,
      added: report.added,
      sources: [...byName.values()].sort((a, b) => b.found - a.found),
    };
    if (alerter) {
      if (refreshBroken) {
        refreshBroken = false;
        sendAll([{ event: "index_recovered", text: "index refresh is running again", items: [] }]);
      }
      sendAll(indexEvents(indexTracker.update(failingIndexSources(lastRefresh.sources))));
    }
  };

  app.addHook("onClose", async () => {
    if (indexTimer) clearInterval(indexTimer);
    if (alertTimer) clearInterval(alertTimer);
    if (initialRefresh) clearTimeout(initialRefresh);
  });

  registerCompanionApi(app, {
    http,
    logger: logger.child({ route: "companion" }),
    envConfig,
    publicConfig,
    shareKeys,
    getIndex,
    lastRefresh: () => lastRefresh,
  });

  // Route timings for /health and /status: route kind, duration and status class only.
  app.addHook("onResponse", async (req, reply) => {
    const kind = routeKind(req.url);
    if (kind) recordRoute(kind, reply.elapsedTime, reply.statusCode);
  });

  app.get("/status", async (req, reply) => {
    const state = await getIndex();
    const refreshHours = envConfig.files?.index?.refreshHours ?? 6;
    reply.header("cache-control", "no-store");
    sendHtml(
      reply,
      statusPage(requestBaseUrl(envConfig, req), {
        version: VERSION,
        uptimeSeconds: Math.round(process.uptime()),
        index: {
          total: state.entries.length,
          safe: entriesForMode(state.entries, "safe").length,
          updatedAt: state.updatedAt,
          refreshHours,
          ...(lastRefresh
            ? {
                lastRun: {
                  at: lastRefresh.at,
                  added: lastRefresh.added,
                  failed: lastRefresh.sources.filter((s) => s.errors && !s.found).length,
                  sources: lastRefresh.sources.length,
                },
              }
            : {}),
        },
        sources: sourceHealth(),
        routes: routeHealth(),
      }),
    );
  });

  app.get("/health", async (_req, reply) => {
    sendJson(reply, {
      ok: true,
      version: VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      serverKeysShared: shareKeys,
      // Only what users of this instance actually get; unshared credentials are not advertised.
      providers: Object.keys(publicConfig.debrid),
      newznab: publicConfig.newznab?.length ?? 0,
      prowlarr: Boolean(publicConfig.prowlarr),
      adult: {
        tpdb: Boolean(publicConfig.adult?.tpdb),
        stashdb: Boolean(publicConfig.adult?.stashdb?.key),
      },
      files: {
        porndd: publicConfig.files?.porndd !== false,
        smg: publicConfig.files?.smg !== false,
        feeds: publicConfig.files?.feeds?.length ?? 0,
        hosters: Object.keys(publicConfig.files?.hosters ?? {}),
      },
      // Response times of the public search sources since the last restart.
      sources: sourceHealth(),
      // This server's own routes: requests, server errors, median and p95 latency.
      routes: routeHealth(),
    });
  });

  app.get("/assets/:name", async (req, reply) => {
    const name = (req.params as { name?: string }).name ?? "";
    const asset = ASSETS.get(name);
    if (!asset) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    const versioned = typeof (req.query as { v?: string }).v === "string";
    return reply
      .header("content-type", asset.type)
      .header("x-content-type-options", "nosniff")
      .header("cache-control", versioned ? "public, max-age=31536000, immutable" : "public, max-age=86400")
      .header("etag", `"${asset.hash}"`)
      .send(asset.body);
  });

  app.get("/favicon.ico", async (_req, reply) => reply.redirect("/assets/icon-64.png", 301));

  // Companion PWA. The HTML shell carries no user settings; a profile/link segment can live in
  // the path (/app/<cfg>) and is only ever sent back to this server's own API.
  const companionPageHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const cfg = (req.params as { cfg?: string }).cfg;
    return reply
      .header("content-type", "text/html; charset=utf-8")
      .header("content-security-policy", APP_CSP)
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .header("referrer-policy", "no-referrer")
      .header("x-robots-tag", "noindex, nofollow")
      .header("cache-control", cfg ? "private, no-store" : "no-cache")
      .send(companionPage({ baseUrl: requestBaseUrl(envConfig, req) }));
  };
  app.get("/app/sw.js", async (_req, reply) => {
    const hashes = `${ASSETS.get("app.js")?.hash ?? "0"}-${ASSETS.get("app.css")?.hash ?? "0"}`;
    return reply
      .header("content-type", "text/javascript; charset=utf-8")
      .header("cache-control", "no-cache, no-store, must-revalidate")
      .header("service-worker-allowed", "/app")
      .header("x-content-type-options", "nosniff")
      .send(companionServiceWorker(hashes));
  });
  app.get("/app/manifest.webmanifest", async (_req, reply) => {
    return reply
      .header("content-type", "application/manifest+json; charset=utf-8")
      .header("cache-control", "public, max-age=3600")
      .send(companionManifest());
  });
  app.get("/app", companionPageHandler);
  app.get("/app/", companionPageHandler);
  app.get("/app/:cfg", companionPageHandler);
  app.get("/:cfg/app", async (req, reply) => {
    const cfg = (req.params as { cfg?: string }).cfg ?? "";
    if (!cfg || !/^[A-Za-z0-9_.-]{1,65000}$/.test(cfg)) return reply.redirect("/app", 302);
    const search = new URL(req.url, "http://local").search;
    return reply.redirect(`/app/${cfg}${search}`, 302);
  });

  app.get("/download/android", async (_req, reply) => {
    const asset = ASSETS.get("quantum-discover.apk");
    if (!asset) return reply.code(404).type("text/plain; charset=utf-8").send("APK not bundled");
    return reply
      .header("content-type", asset.type)
      .header("content-disposition", 'attachment; filename="quantum-discover.apk"')
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "public, max-age=86400")
      .header("etag", `"${asset.hash}"`)
      .send(asset.body);
  });

  app.get("/sitemap.xml", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    const urls = [`${base}/`, `${base}/configure`, `${base}/privacy`];
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((url) => `  <url><loc>${url}</loc></url>`)
      .join("\n")}\n</urlset>\n`;
    reply
      .header("content-type", "application/xml; charset=utf-8")
      .header("cache-control", "public, max-age=3600")
      .send(body);
  });

  app.get("/robots.txt", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    const body = [
      "User-agent: *",
      "Disallow: /api/",
      "Disallow: /app",
      "Disallow: /files",
      "Disallow: /l/",
      "Disallow: /p/",
      "Disallow: /d/",
      "Disallow: /x/",
      "Disallow: /img/",
      "Disallow: /manifest.json",
      "",
      `Sitemap: ${base}/sitemap.xml`,
      "",
    ].join("\n");
    return reply
      .header("content-type", "text/plain; charset=utf-8")
      .header("cache-control", "public, max-age=86400")
      .send(body);
  });

  app.get("/img/:token", async (req, reply) => {
    const source = imageSourceFromToken((req.params as { token?: string }).token ?? "");
    if (!source) return reply.code(400).send("Invalid image");
    const image = await fetchProxiedImage(source, {
      http,
      logger: logger.child({ route: "img" }),
    });
    if (!image) return reply.code(404).send("Image unavailable");
    return reply
      .header("content-type", image.type)
      .header("cache-control", "public, max-age=86400, stale-while-revalidate=604800")
      .send(image.data);
  });

  app.get("/", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    const state = await getIndex();
    sendHtml(reply, landingPage(publicConfig, base, { indexed: state.entries.length }));
  });

  const configureHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const base = requestBaseUrl(envConfig, req);
    const state = await getIndex();
    const cfg = configParam(req);
    let user: Config | undefined;
    let error: string | undefined;
    if (cfg && cfg !== "default") {
      try {
        // Prefill from the visitor's own config only; server keys are never rendered. An encrypted
        // link shows its settings but not its keys (they stay sealed until it is saved again).
        user = decodeConfig(cfg);
        if (isSealedSegment(cfg)) user = maskSecrets(user);
      } catch (err) {
        error = err instanceof ConfigError ? `${err.message}.` : "That addon link could not be read.";
      }
    }
    if (user) reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    sendHtml(
      reply,
      configurePage(publicConfig, base, {
        sourceHealth: sourceHealth(),
        indexed: state.entries.length,
        updatedAt: state.updatedAt,
        ...(user ? { user } : {}),
        ...(user && cfg && isSealedSegment(cfg) ? { sealed: cfg } : {}),
        ...(cfg && isProfileSegment(cfg) ? { profile: cfg } : {}),
        ...(error ? { error } : {}),
      }),
    );
  };

  // Encrypt a configuration into an addon-link segment. Masked secrets are restored from `base`,
  // the encrypted link being edited. Nothing is stored; the answer is never cached.
  app.post("/api/config/seal", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const body = (req.body ?? {}) as { config?: unknown; base?: unknown };
    if (!body.config || typeof body.config !== "object" || Array.isArray(body.config)) {
      reply.code(400);
      return sendJson(reply, { error: "Send { config, base? }" });
    }
    let original: unknown;
    if (typeof body.base === "string" && isSealedSegment(body.base)) {
      try {
        original = openSealedConfig(body.base);
      } catch {
        reply.code(400);
        return sendJson(reply, { error: "The link being edited could not be opened" });
      }
    }
    const config = normalizeConfig(restoreSecrets(body.config, original));
    const segment = sealConfig(config);
    if (segment.length > 16_384) {
      reply.code(400);
      return sendJson(reply, { error: "This configuration is too large for an addon link" });
    }
    reply.header("referrer-policy", "no-referrer");
    return sendJson(reply, { segment });
  });
  /**
   * Optional update-in-place profiles (ADR 0004): the addon link carries only a random `p_<id>`
   * segment and the sealed configuration is stored on the server. Saving settings here updates
   * the same link, so Stremio picks the change up without reinstalling the addon.
   */
  const profileConfig = (body: { config?: unknown; base?: unknown }): Config => {
    if (!body.config || typeof body.config !== "object" || Array.isArray(body.config)) {
      throw new ConfigError("Send { config }");
    }
    let original: unknown;
    if (typeof body.base === "string" && isSealedSegment(body.base)) {
      try {
        original = openSealedConfig(body.base);
      } catch {
        throw new ConfigError("The link being edited could not be opened");
      }
    }
    return normalizeConfig(restoreSecrets(body.config, original));
  };
  app.post("/api/profile", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    let config: Config;
    try {
      config = profileConfig((req.body ?? {}) as { config?: unknown; base?: unknown });
    } catch (error) {
      reply.code(400);
      return sendJson(reply, {
        error: error instanceof ConfigError ? error.message : "These settings could not be read",
      });
    }
    const segment = newProfileSegment();
    saveProfile(segment, sealConfig(config));
    const base = requestBaseUrl(config, req);
    return sendJson(reply, {
      segment,
      url: `${base}/${segment}/manifest.json`,
      configureUrl: `${base}/${segment}/configure`,
    });
  });
  app.post("/api/profile/:segment", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const segment = (req.params as { segment?: string }).segment ?? "";
    if (!isProfileSegment(segment) || !profileSealed(segment)) {
      reply.code(404);
      return sendJson(reply, { error: "No such saved profile" });
    }
    let config: Config;
    try {
      config = profileConfig((req.body ?? {}) as { config?: unknown; base?: unknown });
    } catch (error) {
      reply.code(400);
      return sendJson(reply, {
        error: error instanceof ConfigError ? error.message : "These settings could not be read",
      });
    }
    saveProfile(segment, sealConfig(config));
    const base = requestBaseUrl(config, req);
    return sendJson(reply, { ok: true, segment, url: `${base}/${segment}/manifest.json` });
  });
  app.delete("/api/profile/:segment", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const segment = (req.params as { segment?: string }).segment ?? "";
    if (!deleteProfile(segment)) {
      reply.code(404);
      return sendJson(reply, { error: "No such saved profile" });
    }
    return sendJson(reply, { ok: true });
  });
  // "Check my keys": each debrid key is tried against its service's account endpoint. Masked keys
  // from an encrypted link are filled in from that link. Nothing is logged or stored.
  // "Check my keys": each key is tried against its service (read-only). The browser sends the
  // form as it stands; masked values from an encrypted link are restored from that link first,
  // with the same rules as saving. Nothing is logged or stored.
  app.post("/api/keys/check", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const body = (req.body ?? {}) as { config?: unknown; debrid?: unknown; base?: unknown };
    let original: unknown;
    if (typeof body.base === "string" && isSealedSegment(body.base)) {
      try {
        original = openSealedConfig(body.base);
      } catch {
        original = undefined;
      }
    }
    const submitted =
      body.config && typeof body.config === "object" && !Array.isArray(body.config)
        ? body.config
        : { v: 1, debrid: body.debrid && typeof body.debrid === "object" ? body.debrid : {} };
    let config: Config;
    try {
      config = normalizeConfig(restoreSecrets(submitted, original));
    } catch {
      reply.code(400);
      return sendJson(reply, { error: "These settings could not be read" });
    }
    const keys: Partial<Record<DebridId, string>> = {};
    for (const id of DEBRID_IDS) {
      const value = config.debrid[id];
      if (typeof value === "string" && value.trim() && value.length <= 512) keys[id] = value.trim();
    }
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const [results, others] = await Promise.all([
      Object.keys(keys).length ? checkDebridKeys(keys, http) : Promise.resolve({}),
      checkOtherAccounts(config, http),
    ]);
    return sendJson(reply, { results, others });
  });
  app.get("/configure", configureHandler);
  app.get("/privacy", async (req, reply) => {
    sendHtml(reply, privacyPage(requestBaseUrl(envConfig, req)));
  });
  app.get("/:cfg/configure", configureHandler);

  const manifestHandler = (cfg: string | undefined) => async (req: FastifyRequest, reply: FastifyReply) => {
    const config = resolveConfig(cfg, publicConfig);
    const base = requestBaseUrl(config, req);
    // Library rows depend on the user's own debrid keys, never on keys the server shares.
    const ownDebrid = Object.keys(removeServerCredentials(config, envConfig).debrid).length > 0;
    sendJson(reply, buildManifest(base, config, config.name, { ownDebrid }));
  };

  app.get("/manifest.json", manifestHandler(undefined));
  app.get("/:cfg/manifest.json", async (req, reply) => {
    const cfg = configParam(req);
    return manifestHandler(cfg)(req, reply);
  });

  const catalogHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { cfg?: string; type?: string; id?: string };
    const type = asMediaType(params.type ?? "");
    if (!type) return reply.code(400).send({ err: "bad type" });
    const resolved = resolveConfig(params.cfg, publicConfig);
    // "Your debrid library" reads an account: only ever the user's own keys, even when the server
    // shares its keys for streaming (SHARE_SERVER_KEYS).
    const config = params.id === "quantum-library" ? removeServerCredentials(resolved, envConfig) : resolved;
    const base = requestBaseUrl(config, req);
    try {
      const result = await handleCatalog(config, type, params.id ?? "", parseExtra(req), {
        http,
        logger: logger.child({ route: "catalog", id: params.id }),
        baseUrl: base,
        clientIp: req.ip,
      });
      sendJson(reply, result);
    } catch (error) {
      logger.warn({ err: String(error), id: params.id }, "catalog failed");
      sendJson(reply, { metas: [] });
    }
  };

  app.get("/:cfg/catalog/:type/:id.json", catalogHandler);
  app.get("/:cfg/catalog/:type/:id/:extra.json", catalogHandler);
  app.get("/catalog/:type/:id.json", catalogHandler);
  app.get("/catalog/:type/:id/:extra.json", catalogHandler);

  const metaHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { cfg?: string; type?: string; id?: string };
    const type = asMediaType(params.type ?? "");
    if (!type) return reply.code(400).send({ err: "bad type" });
    const config = resolveConfig(params.cfg, publicConfig);
    const base = requestBaseUrl(config, req);
    const rawId = params.id ?? "";
    const id = normalizeAddonId(rawId);
    try {
      const result = await handleMeta(config, type, id, {
        http,
        logger: logger.child({ route: "meta", id }),
        baseUrl: base,
      });
      if (process.env.ADDON_DEBUG === "1") {
        logger.info(
          { route: "meta", type, idHead: id.slice(0, 22), reencoded: rawId !== id, ok: Boolean(result.meta) },
          "meta request",
        );
      }
      sendJson(reply, result);
    } catch (error) {
      logger.warn({ err: String(error), id }, "meta failed");
      sendJson(reply, {});
    }
  };

  app.get("/:cfg/meta/:type/:id.json", metaHandler);
  app.get("/meta/:type/:id.json", metaHandler);

  const streamHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { cfg?: string; type?: string; id?: string };
    const type = asMediaType(params.type ?? "");
    if (!type) return reply.code(400).send({ err: "bad type" });
    const config = resolveConfig(params.cfg, publicConfig);
    const base = requestBaseUrl(config, req);
    const rawId = params.id ?? "";
    const id = normalizeAddonId(rawId);
    try {
      const result = await handleStream(config, type, id, {
        http,
        logger: logger.child({ route: "stream", id }),
        baseUrl: base,
        clientIp: req.ip,
      });
      const detail = {
        route: "stream",
        type,
        idHead: id.slice(0, 22),
        idLen: id.length,
        reencoded: rawId !== id,
        streams: result.streams.length,
        ua: String(req.headers["user-agent"] ?? "").slice(0, 52),
      };
      if (process.env.ADDON_DEBUG === "1") logger.info(detail, "stream request");
      else if (result.streams.length === 0) logger.debug(detail, "stream returned no entries");
      sendJson(reply, result);
    } catch (error) {
      logger.warn({ err: String(error), id }, "stream failed");
      sendJson(reply, { streams: [] });
    }
  };

  app.get("/:cfg/stream/:type/:id.json", streamHandler);
  app.get("/stream/:type/:id.json", streamHandler);

  const subtitlesHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { cfg?: string; type?: string; id?: string };
    const type = asMediaType(params.type ?? "");
    if (!type) return reply.code(400).send({ err: "bad type" });
    const config = resolveConfig(params.cfg, publicConfig);
    if (config.subtitles === false) return sendJson(reply, { subtitles: [] });
    const id = normalizeAddonId(params.id);
    const result = await handleSubtitles(http, type, id, undefined, resolveFilters(config).languages);
    sendJson(reply, result);
  };

  app.get("/:cfg/subtitles/:type/:id.json", subtitlesHandler);
  app.get("/subtitles/:type/:id.json", subtitlesHandler);

  const playHandler = (mode: "s" | "d") => async (req: FastifyRequest, reply: FastifyReply) => {
    const token = (req.params as { token?: string }).token;
    if (!token) return reply.code(400).send("Missing token");
    let payload: PlayToken;
    try {
      payload = open<PlayToken>(token);
    } catch {
      return reply.code(400).send("Invalid or expired token");
    }
    if (!payload.c || !payload.k || !payload.q) return reply.code(400).send("Malformed token");
    // Tokens minted while server keys were shared must not keep using them.
    const config = shareKeys ? payload.c : removeServerCredentials(payload.c, envConfig);
    const base = requestBaseUrl(config, req);
    if (mode === "s" && opts.prefetch !== false) {
      // Fire and forget: get the next episode ready while this one plays.
      void prefetchNextEpisode(config, payload.q, {
        http,
        logger: logger.child({ route: "prefetch" }),
        baseUrl: base,
        clientIp: req.ip,
      }).catch((error) => logger.debug({ err: String(error) }, "next episode prefetch failed"));
    }
    try {
      const resolved = await resolveCandidate(config, payload.k, payload.q, {
        http,
        logger: logger.child({ route: "play", id: payload.k.title.slice(0, 60) }),
        baseUrl: base,
        clientIp: req.ip,
      });
      const proxyMode = resolvePlayback(config).proxy;
      const hasHeaders = Boolean(resolved.headers && Object.keys(resolved.headers).length > 0);
      const ownStream =
        resolved.url.startsWith(`${base.replace(/\/+$/, "")}/n/`) ||
        resolved.url.startsWith(`${base.replace(/\/+$/, "")}/x/`) ||
        resolved.url.startsWith(`${base.replace(/\/+$/, "")}/p/`);
      const forceProxy =
        !ownStream && (mode === "d" || payload.k.protocol === "web" || hasHeaders || proxyMode === "always");
      if (forceProxy) {
        const target = proxyUrl(
          base,
          resolved.url,
          resolved.headers,
          mode === "d" ? (resolved.filename ?? payload.k.title) : undefined,
          // The visitor's own WebDAV drive is often on a LAN or Tailscale address; the proxy must
          // reach it even when PRIVATE_URLS=block guards every other user-supplied target.
          payload.k.webdav === true,
        );
        return reply.redirect(target);
      }
      return reply.redirect(resolved.url);
    } catch (error) {
      logger.warn(
        { err: error instanceof Error ? error.message : String(error), id: payload.k.title.slice(0, 80) },
        "play failed",
      );
      reply.code(502).header("content-type", "text/plain; charset=utf-8");
      return reply.send(
        `Quantum could not resolve this stream.\n\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  app.get("/p/:token", playHandler("s"));
  app.get("/d/:token", playHandler("d"));

  /**
   * "Save to cloud": hand a tube scene (or a direct web file) to the visitor's debrid web download
   * (Offcloud, TorBox). Stremio opens this in the browser; it redirects to the debrid copy when the
   * downloader finishes quickly, and otherwise explains where the file will appear.
   */
  const cloudHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    let payload: PlayToken;
    try {
      payload = open<PlayToken>((req.params as { token?: string }).token ?? "");
    } catch {
      return reply.code(400).send("Invalid link");
    }
    if (payload.m !== "c") return reply.code(400).send("Invalid link");
    const config = payload.c;
    const candidate = payload.k;
    const base = requestBaseUrl(config, req);
    const notice = (status: number, title: string, message: string) => {
      reply.code(status);
      return sendHtml(reply, errorPage(base, status, title, message));
    };
    const cloudId = configuredDebrids(config).find((id) => id === "offcloud" || id === "torbox");
    if (!cloudId) {
      return notice(
        400,
        "No cloud account",
        "Configure Offcloud or TorBox in your addon settings to save a video to your cloud.",
      );
    }
    if (!candidate.webUrl) return notice(400, "Nothing to save", "This entry has no media page.");
    let link = candidate.webUrl;
    // A tube watch page is not a file; ask the site for the best direct URL first.
    if (!candidate.hoster && candidate.webExtractor) {
      try {
        const resolved = await resolveWebUrl(link);
        if (resolved.hls) {
          return notice(
            200,
            "Playlist stream",
            "This site serves an HLS playlist that cloud downloaders cannot archive. Use the ⬇ download entry instead — it saves the stream through Quantum.",
          );
        }
        link = resolved.url;
      } catch {
        // Some cloud downloaders understand the page itself; try that before giving up.
      }
    } else if (candidate.hoster === "porndd") {
      try {
        const resolved = await resolveHoster(link, {
          http,
          config,
          logger: logger.child({ route: "cloud", id: "porndd" }),
          baseUrl: base,
        });
        if (resolved?.url) link = resolved.url;
      } catch {
        // Let the cloud downloader try the page URL when the scrape fails.
      }
    }
    try {
      const saved = await unrestrictWithDebrid(link, config, {
        http,
        logger: logger.child({ route: "cloud", id: candidate.title.slice(0, 60) }),
        baseUrl: base,
        signal: AbortSignal.timeout(40_000),
      });
      if (saved?.url) return reply.redirect(saved.url);
    } catch {
      // Fall through to the notice below.
    }
    return notice(
      200,
      "Cloud save started",
      `Quantum asked ${providerLabel(cloudId)} to fetch this video, but it did not finish in time. Check your ${providerLabel(cloudId)} cloud in a few minutes — the download continues there.`,
    );
  };
  app.get("/c/:token", cloudHandler);

  app.get("/n/:token", async (req, reply) => {
    const token = (req.params as { token?: string }).token ?? "";
    let payload: ReturnType<typeof openEasynewsNntpToken>;
    try {
      payload = openEasynewsNntpToken(token);
    } catch {
      return reply.code(400).send("Invalid Easynews stream token");
    }
    const config = shareKeys ? payload.c : removeServerCredentials(payload.c, envConfig);
    if (!config.easynews || !payload.k.nzbUrl) {
      return reply.code(400).send("Easynews is not configured for this stream");
    }
    try {
      const job = await startEasynewsNntpStream(config, payload.k, payload.q, {
        http,
        logger: logger.child({ route: "easynews-nntp" }),
      });
      const total = job.totalSize;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let partial = false;
      if (typeof rangeHeader === "string" && rangeHeader.trim()) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          return reply.code(416).header("content-range", `bytes */${total}`).send();
        }
        if (match[1] === "" && match[2]) {
          start = Math.max(0, total - Number(match[2]));
          end = total - 1;
        } else {
          start = match[1] ? Number(match[1]) : 0;
          end = match[2] ? Number(match[2]) : total - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
          return reply.code(416).header("content-range", `bytes */${total}`).send();
        }
        end = Math.min(end, total - 1);
        partial = true;
      }
      reply.hijack();
      reply.raw.writeHead(partial ? 206 : 200, {
        "content-type": job.contentType,
        "content-length": String(end - start + 1),
        "accept-ranges": "bytes",
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        ...(partial ? { "content-range": `bytes ${start}-${end}/${total}` } : {}),
      });
      const controller = new AbortController();
      reply.raw.once("close", () => controller.abort());
      pipeline(Readable.from(job.read(start, end, controller.signal)), reply.raw, (error) => {
        if (error) reply.raw.destroy();
      });
    } catch (error) {
      logger.warn(
        {
          err: error instanceof Error ? error.message : String(error),
          id: payload.k.title.slice(0, 80),
        },
        "easynews nntp stream failed",
      );
      if (!reply.sent) {
        reply
          .code(502)
          .header("content-type", "text/plain; charset=utf-8")
          .send("Quantum could not fetch this NZB from Easynews.");
      }
    }
  });

  app.get("/x/:token", async (req, reply) => {
    const payload = (() => {
      try {
        return open<PlayToken>((req.params as { token?: string }).token ?? "");
      } catch {
        return undefined;
      }
    })();
    const base = payload?.c ? requestBaseUrl(payload.c, req) : requestBaseUrl(envConfig, req);
    await handleProxy(req, reply, { http, logger, baseUrl: base });
  });

  /** `quality` (2160p, 1080p, 720p, sd) and `type` (movie, series) filters from the query string. */
  const fileFilters = (req: FastifyRequest): { quality?: string; kind?: "movie" | "series"; lang?: string } => {
    const q = req.query as { quality?: string; type?: string; lang?: string };
    const quality = String(q.quality ?? "").toLowerCase();
    const kind = String(q.type ?? "").toLowerCase();
    const lang = String(q.lang ?? "").toLowerCase();
    return {
      ...(["2160p", "1080p", "720p", "sd"].includes(quality) ? { quality } : {}),
      ...(kind === "movie" || kind === "series" ? { kind } : {}),
      ...(lang === "multi" || isLanguageCode(lang) ? { lang } : {}),
    };
  };
  const liveMatchesFilters = (title: string, quality?: string, kind?: "movie" | "series", lang?: string): boolean => {
    if (!quality && !kind && !lang) return true;
    const parsed = parseReleaseName(title);
    if (lang) {
      const tagged = parsed.languages ?? [];
      const ok =
        lang === "multi"
          ? parsed.multi === true
          : lang === "en"
            ? tagged.includes("en") || (!tagged.length && !parsed.multi)
            : tagged.includes(lang);
      if (!ok) return false;
    }
    const series = parsed.season !== undefined || parsed.episode !== undefined;
    if (kind && (kind === "series") !== series) return false;
    if (!quality) return true;
    if (quality === "sd") return !parsed.quality || !/^(2160p|1080p|720p)$/.test(parsed.quality);
    return parsed.quality === quality;
  };

  /**
   * Preview for a result: the picture from the post that published the link, else the host's own
   * thumbnail where the host offers one. Adult previews are blurred until tapped.
   */
  const previewFor = (base: string, link: string, image: string | undefined, safe: boolean) =>
    image || hasHostPreview(link) ? { thumb: previewProxyUrl(base, link, image), ...(safe ? {} : { blur: true }) } : {};

  /** Language flags and codes for a release tagged with languages. */
  const langFields = (parsed: { languages?: string[]; multi?: boolean }) => {
    const badge = languageBadge(parsed);
    return badge
      ? { languages: badge, langCodes: [...(parsed.languages ?? []), ...(parsed.multi ? ["multi"] : [])] }
      : {};
  };

  /** Cinemeta poster lookup URL for mainstream film/TV results only. */
  const posterFor = (base: string, title: string, mainstream: boolean): { poster?: string; stremioUrl?: string } => {
    if (!mainstream) return {};
    const q = posterQueryFor(title);
    if (!q) return {};
    const params = new URLSearchParams({ t: q.title, k: q.type, ...(q.year ? { y: String(q.year) } : {}) });
    const parsed = parseReleaseName(title);
    const episode = new URLSearchParams(params);
    if (q.type === "series" && parsed.season !== undefined) episode.set("s", String(parsed.season));
    if (q.type === "series" && parsed.season !== undefined && parsed.episode !== undefined)
      episode.set("e", String(parsed.episode));
    return {
      poster: `${base}/files/poster?${params.toString()}`,
      stremioUrl: `${base}/files/stremio?${episode.toString()}`,
    };
  };

  /** Which of the visitor's own accounts can open this host, if any. */
  const pairingFor = (hoster: string, config: Config) => {
    const unlockers = hosterUnlockers(hoster, configuredDebrids(config)).map(providerBadge);
    const login = hosterHasLogin(hoster, config);
    return {
      ...(unlockers.length ? { unlockers } : {}),
      ...(!unlockers.length && login ? { login: hosterLabel(hoster) } : {}),
      ...(hosterNeedsDebrid(hoster) && !unlockers.length && !login ? { locked: true } : {}),
    };
  };

  /** Year and season/episode for the card, when the release name carries them. */
  const parsedMeta = (parsed: ReturnType<typeof parseReleaseName>) => ({
    ...(parsed.year ? { year: parsed.year } : {}),
    ...(parsed.season !== undefined && parsed.episode !== undefined
      ? { episode: `S${String(parsed.season).padStart(2, "0")}E${String(parsed.episode).padStart(2, "0")}` }
      : {}),
  });

  const entryToView = (
    base: string,
    entry: { url: string; title: string; hoster: string; source?: string; image?: string },
    config: Config = publicConfig,
    queryTitle?: string,
  ): FileResultView => {
    const safe = isSafeIndexEntry({ title: entry.title, source: entry.source ?? "", url: entry.url });
    const displayTitle = queryTitle ? searchEntryTitle(entry, queryTitle) : entry.title;
    const parsed = parseReleaseName(displayTitle);
    return {
      title: displayTitle,
      hoster: entry.hoster,
      hosterLabel: hosterLabel(entry.hoster),
      // The first contributing source ("RlsBB TV", "SCNLOG Movies"); dork labels read as "Search".
      source:
        (entry.source ?? "")
          .split(",")[0]
          ?.trim()
          .replace(/^Dork:.*$/, "Search") || "Index",
      ...posterFor(base, entry.title, safe),
      ...previewFor(base, entry.url, entry.image, safe),
      ...(parsed.quality ? { quality: parsed.quality } : {}),
      ...langFields(parsed),
      ...parsedMeta(parsed),
      ...pairingFor(entry.hoster, config),
      pageUrl: entry.url,
      playUrl: `${base}/l/${seal({ p: "ln", u: entry.url, h: entry.hoster })}`,
    };
  };

  const filesPageHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const base = requestBaseUrl(envConfig, req);
    const mode = modeFromCookie(req.headers.cookie);
    const adult = mode === "adult";
    const q = String((req.query as { q?: string }).q ?? "")
      .trim()
      .slice(0, 200);
    let hosterFilter = String((req.query as { h?: string }).h ?? "")
      .trim()
      .toLowerCase();
    if (!adult && hosterFilter === "porndd") hosterFilter = "";
    const sort =
      String((req.query as { sort?: string }).sort ?? "").toLowerCase() === "newest" ? "newest" : "relevance";
    const { quality, kind, lang } = fileFilters(req);
    // 18+ mode searches deeper: adult forums and tubes are queried and more results are kept.
    const limit = adult ? 120 : 60;
    const page = Math.max(1, Number((req.query as { p?: string }).p ?? 1) || 1);
    // A visitor can bring their addon config (`?cfg=`) so pairing labels reflect their own accounts.
    const cfg = String((req.query as { cfg?: string }).cfg ?? "")
      .trim()
      .slice(0, 16_000);
    let viewConfig = publicConfig;
    if (cfg) {
      try {
        viewConfig = effectiveConfig(decodeConfig(cfg), publicConfig);
      } catch {
        viewConfig = publicConfig;
      }
    }
    const ctx = { http, logger: logger.child({ route: "files" }), baseUrl: base };
    let candidates: Candidate[] = [];
    try {
      candidates = q && page === 1 ? await searchFiles(viewConfig, { type: "movie", title: q, adult }, ctx, limit) : [];
    } catch (error) {
      logger.warn({ err: String(error) }, "file search failed");
    }
    // Live sources are queried once, for the first page; later pages page the index alone.
    const filtered = (q && page > 1 ? [] : candidates).filter((candidate) => {
      if (!adult && !isSafeCandidate(candidate)) return false;
      if (!liveMatchesFilters(candidate.title, quality, kind, lang)) return false;
      const hoster = candidate.hoster ?? hosterIdForUrl(candidate.webUrl ?? "");
      if (hosterFilter) return hoster === hosterFilter;
      // Default view is file-host links; direct video sources are a chip away.
      return hoster !== "porndd";
    });
    const live: FileResultView[] = filtered
      .filter((candidate) => Boolean(candidate.webUrl))
      .map((candidate) => {
        const webUrl = candidate.webUrl as string;
        const hoster = candidate.hoster ?? hosterIdForUrl(webUrl) ?? "generic";
        const parsed = candidate.parsed;
        return {
          title: candidate.title,
          hoster,
          hosterLabel: hosterLabel(hoster),
          source: candidate.sourceLabel,
          ...(parsed.quality ? { quality: parsed.quality } : {}),
          ...langFields(parsed),
          ...parsedMeta(parsed),
          ...pairingFor(hoster, viewConfig),
          ...(candidate.size ? { size: formatBytes(candidate.size) } : {}),
          ...(candidate.description ? { description: candidate.description } : {}),
          ...(candidate.direct ? {} : { pageUrl: webUrl }),
          playUrl: `${base}/l/${seal({ p: "ln", u: webUrl, ...(candidate.direct ? {} : { h: hoster }) })}`,
          ...posterFor(base, candidate.title, isSafeCandidate(candidate) && looksMainstream(candidate.title)),
          ...previewFor(base, webUrl, candidate.poster, isSafeCandidate(candidate)),
        } satisfies FileResultView;
      });

    const state = await getIndex();
    // One page of matches at a time: the index is paged for both browsing and searching.
    const pageSize = adult ? 90 : 60;
    const searchOpts = {
      limit: pageSize + 1,
      offset: (page - 1) * pageSize,
      ...(hosterFilter ? { hoster: hosterFilter } : {}),
      ...(quality ? { quality } : {}),
      ...(kind ? { kind } : {}),
      ...(lang ? { lang } : {}),
    };
    // Split archives cannot stream; hide them from search and browse like the catalogs do.
    const visible = entriesForMode(state.entries, mode).filter((entry) => !isArchive(entry));
    const browse = q
      ? undefined
      : browseFileIndex(
          filterFileIndex(visible, {
            ...(quality ? { quality } : {}),
            ...(kind ? { kind } : {}),
            ...(lang ? { lang } : {}),
          }),
          {
            ...(hosterFilter ? { hoster: hosterFilter } : {}),
            page,
          },
        );
    const searched = q ? searchFileIndex(visible, q, searchOpts) : [];
    const indexedEntries = q ? searched.slice(0, pageSize) : (browse?.entries ?? []);
    // Tell safe-mode visitors that more exists, without showing any of it.
    const hidden =
      q && !adult
        ? Math.max(
            0,
            searchFileIndex(state.entries, q, { ...searchOpts, offset: 0, limit: 200 }).length -
              searchFileIndex(visible, q, { ...searchOpts, offset: 0, limit: 200 }).length,
          )
        : 0;
    if (sort === "newest") indexedEntries.sort((a, b) => b.addedAt - a.addedAt);
    const indexed = indexedEntries.map((entry) => entryToView(base, entry, viewConfig, q || undefined));
    const seen = new Set(live.map((view) => view.pageUrl).filter(Boolean));
    const firstPage = !q || page === 1;
    const results = [...indexed.filter((view) => !seen.has(view.pageUrl)), ...live].slice(
      0,
      firstPage ? (adult ? 150 : 80) : pageSize,
    );
    const paged = q
      ? { page, hasMore: searched.length > pageSize }
      : browse
        ? { page: browse.page, hasMore: browse.hasMore }
        : undefined;

    reply.header("x-robots-tag", "noindex, nofollow").header("cache-control", "private, no-store");
    sendHtml(
      reply,
      filesPage(base, q, results, {
        hoster: hosterFilter,
        sort,
        mode,
        ...(quality ? { quality } : {}),
        ...(kind ? { kind } : {}),
        ...(lang ? { lang } : {}),
        hidden,
        ...(paged ? { browse: paged } : {}),
        ...(lastRefresh ? { health: lastRefresh } : {}),
        overview: {
          ...fileIndexOverview(visible),
          refreshHours: envConfig.files?.index?.refreshHours ?? 6,
          all: state.entries.length,
        },
        index: { total: state.entries.length, updatedAt: state.updatedAt },
        ...(cfg ? { cfg } : {}),
      }),
    );
  };
  app.get("/files", filesPageHandler);

  // Only same-site relative paths under /files may be used as a post-toggle destination.
  const safeNext = (raw: unknown): string => {
    const value = typeof raw === "string" ? raw : "";
    return /^\/files(?:[/?#]|$)/.test(value) && !value.startsWith("//") && !/[\\\r\n]/.test(value) ? value : "/files";
  };

  const xml = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  // Lets browsers add Quantum file search as a search engine.
  app.get("/opensearch.xml", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Quantum files</ShortName>
  <Description>Search the Quantum file-host index</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Image width="64" height="64" type="image/png">${xml(base)}/assets/icon-64.png</Image>
  <Url type="text/html" method="get" template="${xml(base)}/files?q={searchTerms}"/>
  <Url type="application/rss+xml" template="${xml(base)}/files/feed.xml?q={searchTerms}"/>
</OpenSearchDescription>
`;
    return reply
      .header("content-type", "application/opensearchdescription+xml; charset=utf-8")
      .header("cache-control", "public, max-age=86400")
      .send(body);
  });

  // RSS for any search or filter. Always safe mode: feed readers have no age gate.
  app.get("/files/feed.xml", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    const q = String((req.query as { q?: string }).q ?? "")
      .trim()
      .slice(0, 200);
    const hosterFilter = String((req.query as { h?: string }).h ?? "")
      .trim()
      .toLowerCase();
    const { quality, kind, lang } = fileFilters(req);
    const state = await getIndex();
    const safe = filterFileIndex(
      entriesForMode(state.entries, "safe").filter((entry) => !isArchive(entry)),
      {
        ...(quality ? { quality } : {}),
        ...(kind ? { kind } : {}),
        ...(lang ? { lang } : {}),
      },
    );
    const items = (
      q
        ? searchFileIndex(safe, q, { limit: 100, ...(hosterFilter ? { hoster: hosterFilter } : {}) })
        : browseFileIndex(safe, { ...(hosterFilter ? { hoster: hosterFilter } : {}), perPage: 50 }).entries
    )
      .slice()
      .sort((a, b) => b.addedAt - a.addedAt)
      .slice(0, 50);
    const pageParams = new URLSearchParams({
      ...(q ? { q } : {}),
      ...(hosterFilter ? { h: hosterFilter } : {}),
      ...(quality ? { quality } : {}),
      ...(kind ? { type: kind } : {}),
    }).toString();
    const title = `Quantum files${q ? `: ${q}` : ""}${quality ? ` · ${quality}` : ""}${kind ? ` · ${kind === "series" ? "TV" : "Films"}` : ""}`;
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>${xml(title)}</title>
  <link>${xml(`${base}/files${pageParams ? `?${pageParams}` : ""}`)}</link>
  <description>Newest matching links in the Quantum file-host index (safe search).</description>
  <ttl>120</ttl>
${items
  .map(
    (entry) => `  <item>
    <title>${xml(entry.title)}</title>
    <link>${xml(entry.url)}</link>
    <guid isPermaLink="true">${xml(entry.url)}</guid>
    <category>${xml(hosterLabel(entry.hoster))}</category>
    <pubDate>${new Date(entry.addedAt || state.updatedAt || Date.now()).toUTCString()}</pubDate>
  </item>`,
  )
  .join("\n")}
</channel>
</rss>
`;
    return reply
      .header("content-type", "application/rss+xml; charset=utf-8")
      .header("cache-control", "public, max-age=600")
      .header("x-robots-tag", "noindex")
      .send(body);
  });

  // File previews: the publishing post's picture or the host's own thumbnail. Fetched on request
  // and passed straight through; nothing is cached or stored on the server.
  /** Previews are small cards; a picture larger than this is skipped rather than relayed. */
  const PREVIEW_MAX_BYTES = 3 * 1024 * 1024;
  app.get("/files/preview/:token", async (req, reply) => {
    reply.header("x-robots-tag", "noindex");
    const preview = previewFromToken((req.params as { token?: string }).token ?? "");
    if (!preview) return reply.code(400).send("Invalid preview");
    const ctx = { http, logger: logger.child({ route: "preview" }) };
    const source = preview.image ?? (await hostPreview(preview.link, ctx));
    // Prefer the host's thumbnail size when it has a predictable one; fall back to the original.
    const smaller = source ? thumbnailVariant(source) : undefined;
    const image =
      (smaller ? await fetchProxiedImage(smaller, { ...ctx, store: false, maxBytes: PREVIEW_MAX_BYTES }) : undefined) ??
      (source ? await fetchProxiedImage(source, { ...ctx, store: false, maxBytes: PREVIEW_MAX_BYTES }) : undefined);
    if (!image) {
      // Adult rows fall back to the neutral 18+ cover instead of a broken poster tile.
      if (preview.fallback === "adult") {
        return reply
          .code(302)
          .header("cache-control", "public, max-age=3600")
          .redirect(`${requestBaseUrl(envConfig, req)}/assets/adult-cover.png`);
      }
      return reply.code(404).header("cache-control", "public, max-age=3600").send("No preview");
    }
    return reply.header("content-type", image.type).header("cache-control", "public, max-age=86400").send(image.data);
  });

  app.get("/files/poster", async (req, reply) => {
    const query = req.query as { t?: string; y?: string; k?: string };
    const title = String(query.t ?? "")
      .trim()
      .slice(0, 120);
    const type = query.k === "series" ? "series" : "movie";
    const year = Number(query.y);
    reply.header("cache-control", "public, max-age=86400").header("x-robots-tag", "noindex");
    if (title.length < 2) return reply.code(404).send("No poster");
    const url = await findPoster(http, { title, type, ...(Number.isInteger(year) && year > 1900 ? { year } : {}) });
    const proxied = url ? imageProxyUrl(requestBaseUrl(envConfig, req), url) : undefined;
    if (!proxied) return reply.code(404).send("No poster");
    return reply.redirect(proxied, 302);
  });

  // "Open in Stremio": the title's page in the Stremio app, where Quantum lists its streams. Falls
  // back to a Stremio Web search when the release cannot be matched to a title.
  app.get("/files/stremio", async (req, reply) => {
    const query = req.query as { t?: string; y?: string; k?: string; s?: string; e?: string };
    const title = String(query.t ?? "")
      .trim()
      .slice(0, 120);
    const type = query.k === "series" ? "series" : "movie";
    const year = Number(query.y);
    const season = Number(query.s);
    const episode = Number(query.e);
    reply.header("cache-control", "no-store").header("x-robots-tag", "noindex");
    if (title.length < 2) return reply.redirect("https://web.stremio.com/", 302);
    const match = await findTitle(http, { title, type, ...(Number.isInteger(year) && year > 1900 ? { year } : {}) });
    const id = match.id && /^tt\d+$/.test(match.id) ? match.id : undefined;
    if (!id) return reply.redirect(`https://web.stremio.com/#/search?search=${encodeURIComponent(title)}`, 302);
    const video =
      type === "series" && Number.isInteger(season) && Number.isInteger(episode) ? `/${id}:${season}:${episode}` : "";
    return reply.redirect(`stremio:///detail/${type}/${id}${video}`, 302);
  });

  app.get("/files/adult", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    reply.header("x-robots-tag", "noindex, nofollow").header("cache-control", "private, no-store");
    sendHtml(reply, adultConfirmPage(base, safeNext((req.query as { next?: string }).next)));
  });

  app.post("/files/mode", async (req, reply) => {
    const base = requestBaseUrl(envConfig, req);
    // Same-origin only: a cross-site form must not be able to switch a visitor into 18+ mode.
    // Browsers send Sec-Fetch-Site on every request; prefer it, because a strict Referrer-Policy
    // (our proxy sends no-referrer) makes Chrome send "Origin: null" on same-origin form posts.
    const site = req.headers["sec-fetch-site"];
    const origin = req.headers.origin;
    const sameSite =
      typeof site === "string" ? site === "same-origin" : typeof origin !== "string" || origin === new URL(base).origin;
    if (!sameSite) {
      return reply.code(403).send({ error: "Cross-site request refused" });
    }
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const mode: ContentMode = body.mode === "adult" && body.confirm === "yes" ? "adult" : "safe";
    const secure = base.startsWith("https://") ? "; Secure" : "";
    const cookie =
      mode === "adult"
        ? `${MODE_COOKIE}=adult; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`
        : `${MODE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
    return reply.header("set-cookie", cookie).header("cache-control", "no-store").redirect(safeNext(body.next), 303);
  });

  const filesApiHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const base = requestBaseUrl(envConfig, req);
    const q = String((req.query as { q?: string }).q ?? "")
      .trim()
      .slice(0, 200);
    const limitRaw = Number((req.query as { limit?: string }).limit ?? 30);
    const limit = Number.isFinite(limitRaw) ? Math.min(60, Math.max(1, Math.round(limitRaw))) : 30;
    const hosterFilter = String((req.query as { h?: string }).h ?? "")
      .trim()
      .toLowerCase();
    const sort =
      String((req.query as { sort?: string }).sort ?? "").toLowerCase() === "newest" ? "newest" : "relevance";
    const nsfw = String((req.query as { nsfw?: string }).nsfw ?? "").toLowerCase();
    const mode: ContentMode =
      nsfw === "1" || nsfw === "true"
        ? "adult"
        : nsfw === "0" || nsfw === "false"
          ? "safe"
          : modeFromCookie(req.headers.cookie);
    const adult = mode === "adult";
    const ctx = { http, logger: logger.child({ route: "api-files" }), baseUrl: base };
    const { quality, kind, lang } = fileFilters(req);
    const apiPage = Math.max(1, Number((req.query as { page?: string }).page ?? 1) || 1);
    // A companion app can pass the user's config segment so play links unlock file hosts through
    // the accounts in that link. Keep it to the URL-safe alphabet used by base64url/sealed links.
    const cfgRaw = String((req.query as { cfg?: string }).cfg ?? "").trim();
    const cfg = /^[A-Za-z0-9_.-]{1,65000}$/.test(cfgRaw) ? cfgRaw : "";
    let viewConfig = publicConfig;
    let cfgValid = false;
    if (cfg) {
      try {
        viewConfig = effectiveConfig(decodeConfig(cfg), publicConfig);
        cfgValid = true;
      } catch {
        // A broken/foreign config should not break search; just omit unlocked links.
      }
    }
    const linkBase = cfgValid ? `${base}/${cfg}/l` : `${base}/l`;
    try {
      // Live sources only answer the first page; the index is stable and pageable.
      const found =
        q && apiPage === 1 ? await searchFiles(viewConfig, { type: "movie", title: q, adult }, ctx, limit) : [];
      const candidates = found.filter((candidate) => {
        if (!adult && !isSafeCandidate(candidate)) return false;
        if (!liveMatchesFilters(candidate.title, quality, kind, lang)) return false;
        const hoster = candidate.hoster ?? hosterIdForUrl(candidate.webUrl ?? "");
        if (hosterFilter) return hoster === hosterFilter;
        return hoster !== "porndd";
      });
      const live = candidates.map((candidate) => {
        const hoster = candidate.hoster ?? hosterIdForUrl(candidate.webUrl ?? "") ?? "generic";
        const pairing = pairingFor(hoster, viewConfig);
        return {
          title: candidate.title,
          hoster,
          hosterLabel: hosterLabel(hoster),
          source: candidate.sourceLabel,
          url: candidate.webUrl ?? null,
          play: candidate.webUrl
            ? `${linkBase}/${seal({ p: "ln", u: candidate.webUrl, ...(candidate.direct ? {} : { h: candidate.hoster }) })}`
            : null,
          direct: candidate.direct === true,
          adult: !isSafeCandidate(candidate),
          ...pairing,
          playable: pairing.locked !== true,
          ...(candidate.webUrl && candidate.poster
            ? { poster: previewProxyUrl(base, candidate.webUrl, candidate.poster) }
            : {}),
          ...(parseReleaseName(candidate.title).quality ? { quality: parseReleaseName(candidate.title).quality } : {}),
          ...(candidate.size ? { size: candidate.size } : {}),
        };
      });
      const state = await getIndex();
      const seen = new Set(live.map((item) => item.url).filter(Boolean));
      const visible = entriesForMode(state.entries, mode).filter((entry) => !isArchive(entry));
      const filtered = filterFileIndex(visible, {
        ...(quality ? { quality } : {}),
        ...(kind ? { kind } : {}),
        ...(lang ? { lang } : {}),
      });
      const searchOpts = {
        limit: limit + 1,
        offset: sort === "newest" ? 0 : (apiPage - 1) * limit,
        ...(hosterFilter ? { hoster: hosterFilter } : {}),
        ...(quality ? { quality } : {}),
        ...(kind ? { kind } : {}),
        ...(lang ? { lang } : {}),
      };
      // Newest is a global order: rank the recent window, sort it, then take this page.
      const searched = q
        ? searchFileIndex(
            visible,
            q,
            sort === "newest" ? { ...searchOpts, limit: 200, dedupe: true } : { ...searchOpts, dedupe: true },
          )
        : [];
      if (sort === "newest") searched.sort((a, b) => b.addedAt - a.addedAt);
      const browse = q
        ? undefined
        : browseFileIndex(filtered, {
            ...(hosterFilter ? { hoster: hosterFilter } : {}),
            page: apiPage,
            perPage: limit,
          });
      const indexedEntries = q
        ? sort === "newest"
          ? searched.slice((apiPage - 1) * limit, apiPage * limit)
          : searched.slice(0, limit)
        : (browse?.entries ?? []);
      const indexed = indexedEntries
        .filter((entry) => !seen.has(entry.url))
        .map((entry) => {
          const pairing = pairingFor(entry.hoster, viewConfig);
          const title = q ? searchEntryTitle(entry, q) : entry.title;
          return {
            title,
            hoster: entry.hoster,
            hosterLabel: hosterLabel(entry.hoster),
            source: "Index",
            url: entry.url,
            play: `${linkBase}/${seal({ p: "ln", u: entry.url, h: entry.hoster })}`,
            direct: false,
            indexed: true,
            adult: !isSafeIndexEntry(entry),
            ...pairing,
            playable: pairing.locked !== true,
            ...(entry.image ? { poster: previewProxyUrl(base, entry.url, entry.image) } : {}),
            ...(parseReleaseName(title).quality ? { quality: parseReleaseName(title).quality } : {}),
            addedAt: entry.addedAt,
          };
        });
      sendJson(reply, {
        query: q || null,
        mode,
        hoster: hosterFilter || null,
        count: indexed.length + live.length,
        page: apiPage,
        hasMore: q
          ? sort === "newest"
            ? searched.length > apiPage * limit
            : searched.length > limit
          : (browse?.hasMore ?? false),
        sort,
        index: { entries: state.entries.length, updatedAt: state.updatedAt },
        results: [...indexed, ...live],
      });
    } catch (error) {
      reply.code(500);
      sendJson(reply, { error: String(error) });
    }
  };
  app.get("/api/files", filesApiHandler);

  /** Fast typeahead: local index only, so it answers while the full search is still running. */
  app.get("/api/files/suggest", async (req, reply) => {
    const q = String((req.query as { q?: string }).q ?? "")
      .trim()
      .slice(0, 200);
    const limitRaw = Number((req.query as { limit?: string }).limit ?? 8);
    const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.round(limitRaw))) : 8;
    const nsfw = String((req.query as { nsfw?: string }).nsfw ?? "").toLowerCase();
    const mode: ContentMode =
      nsfw === "1" || nsfw === "true"
        ? "adult"
        : nsfw === "0" || nsfw === "false"
          ? "safe"
          : modeFromCookie(req.headers.cookie);
    if (!q) return sendJson(reply, { query: null, mode, suggestions: [] });
    const state = await getIndex();
    const hits = searchFileIndex(entriesForMode(state.entries, mode), q, { limit: limit * 3, minCoverage: 0.6 });
    const seen = new Set<string>();
    const suggestions: Array<{ title: string; hoster: string; quality?: string }> = [];
    for (const entry of hits) {
      if (isArchive(entry)) continue;
      const title = indexEntryTitle(entry) || entry.title;
      const key = recentTitleKey(title) || title.toLowerCase().replace(/\s+/g, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const quality = parseReleaseName(title).quality;
      suggestions.push({ title, hoster: entry.hoster, ...(quality ? { quality } : {}) });
      if (suggestions.length >= limit) break;
    }
    reply.header("cache-control", "private, max-age=15");
    sendJson(reply, { query: q, mode, suggestions });
  });

  app.get("/api/files/status", async (_req, reply) => {
    const state = await getIndex();
    sendJson(reply, {
      entries: state.entries.length,
      updatedAt: state.updatedAt,
      hosts: fileIndexOverview(state.entries).hosts,
      ...(lastRefresh ? { lastRefresh } : {}),
      sourceCount: fileIndexOverview(state.entries).sources,
      sources: {
        feeds: envConfig.files?.feeds?.map((feed) => feed.name) ?? [],
        pages: envConfig.files?.index?.pages?.map((page) => page.name) ?? [],
      },
      refreshHours: envConfig.files?.index?.refreshHours ?? 6,
    });
  });

  const indexAuthorized = (req: FastifyRequest): boolean => {
    const expected = process.env.FILE_INDEX_TOKEN;
    if (!expected) return false;
    const provided = req.headers["x-index-token"];
    if (typeof provided !== "string") return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  app.post("/api/files/refresh", async (req, reply) => {
    if (!process.env.FILE_INDEX_TOKEN) {
      return reply.code(404).send({ error: "File index refresh is disabled" });
    }
    if (!indexAuthorized(req)) {
      return reply.code(401).send({ error: "Invalid index token" });
    }
    if (!hasIndexSources(envConfig, presets)) {
      return reply.code(400).send({ error: "No feeds, index pages or dorks configured" });
    }
    try {
      const started = Date.now();
      const report = await refreshFileIndex(
        envConfig,
        {
          http,
          logger: logger.child({ route: "file-index" }),
          ...(envConfig.files?.smgCookie ? { cookie: envConfig.files.smgCookie } : {}),
        },
        indexFile,
        { presets },
      );
      await reloadIndexState();
      recordRefresh(report, started);
      sendJson(reply, report);
    } catch (error) {
      reply.code(500);
      sendJson(reply, { error: String(error) });
    }
  });

  // Hoster links from file search. `/l/<token>` uses no credentials (keyless hosts open directly,
  // others open the hoster page); `/<cfg>/l/<token>` unlocks through the visitor's own accounts.
  const hosterLinkHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const params = req.params as { token?: string; cfg?: string };
    let config = publicConfig;
    if (params.cfg) {
      try {
        config = effectiveConfig(decodeConfig(params.cfg), publicConfig);
      } catch {
        return reply.code(400).send("Invalid addon settings in link");
      }
    }
    let payload: { p?: string; u?: string; h?: string };
    try {
      payload = open<{ p?: string; u?: string; h?: string }>(params.token ?? "");
    } catch {
      return reply.code(400).send("Invalid link");
    }
    const target = payload.u;
    if (!target || !/^https?:\/\//i.test(target)) return reply.code(400).send("Invalid target");
    // Only link tokens open here. Links made before tokens carried a purpose are accepted when they
    // point at a known file host, so an image or stream token can't become an open redirect.
    const legacyHosterLink = payload.p === undefined && Boolean(payload.h) && Boolean(hosterIdForUrl(target));
    if (payload.p !== "ln" && !legacyHosterLink) return reply.code(400).send("Invalid link");
    if (payload.h) {
      try {
        const resolved = await resolveHoster(target, {
          http,
          config,
          logger: logger.child({ route: "hoster" }),
        });
        if (resolved?.url) {
          // A link that needs a login header or cookie (a GoFile account cookie) can't be handed to
          // the browser: stream it through the proxy, where the header stays server-side.
          if (resolved.headers && Object.keys(resolved.headers).length) {
            return reply.redirect(
              proxyUrl(requestBaseUrl(config, req), resolved.url, resolved.headers, resolved.filename),
            );
          }
          return reply.redirect(resolved.url);
        }
      } catch (error) {
        logger.debug({ err: String(error), hoster: payload.h }, "hoster redirect failed");
      }
    }
    return reply.redirect(target);
  };
  app.get("/l/:token", hosterLinkHandler);
  app.get("/:cfg/l/:token", hosterLinkHandler);

  app.setNotFoundHandler((req, reply) => {
    reply.code(404);
    if (wantsHtml(req)) {
      return sendHtml(
        reply,
        errorPage(
          requestBaseUrl(envConfig, req),
          404,
          "Page not found",
          "That page doesn't exist. Check the link, or head back to the overview.",
        ),
      );
    }
    return reply.send({ error: "Not found" });
  });

  app.setErrorHandler((error, req, reply) => {
    const isConfig = error instanceof ConfigError;
    const status = isConfig ? 400 : ((error as { statusCode?: number }).statusCode ?? 500);
    // Log the route pattern, never the raw URL: it can carry an encoded config with keys.
    if (status >= 500)
      logger.error({ err: String(error), route: req.routeOptions?.url ?? "unknown" }, "request failed");
    reply.code(status);
    const raw = error instanceof Error ? error.message : String(error);
    const message = status >= 500 && !isConfig ? "Something went wrong on our side." : raw;
    if (wantsHtml(req)) {
      return sendHtml(
        reply,
        errorPage(
          requestBaseUrl(envConfig, req),
          status,
          isConfig ? "Invalid addon link" : "Something went wrong",
          message,
        ),
      );
    }
    return reply.send({ error: message });
  });

  if (opts.scheduleIndexRefresh && envConfig.files?.index?.enabled !== false && hasIndexSources(envConfig, presets)) {
    const hours = envConfig.files?.index?.refreshHours ?? 6;
    const refresh = async (): Promise<void> => {
      try {
        const started = Date.now();
        const report = await refreshFileIndex(
          envConfig,
          {
            http,
            logger: logger.child({ route: "file-index" }),
            ...(envConfig.files?.smgCookie ? { cookie: envConfig.files.smgCookie } : {}),
          },
          indexFile,
          { presets },
        );
        await reloadIndexState();
        recordRefresh(report, started);
        logger.info(
          { total: report.total, added: report.added, sources: report.sources.length },
          "file index refreshed",
        );
      } catch (error) {
        logger.warn({ err: String(error) }, "file index refresh failed");
        if (alerter && !refreshBroken) {
          refreshBroken = true;
          sendAll([{ event: "index_error", text: "index refresh failed; the index is not updating", items: [] }]);
        }
      }
    };
    // Refresh on startup only when the stored index is missing or stale. Deploy restarts used to
    // start a full 2-minute crawl five seconds after boot, competing with the first requests.
    const intervalMs = Math.max(1, hours) * 3_600_000;
    const schedule = (delayMs: number): void => {
      initialRefresh = setTimeout(() => {
        void refresh().finally(() => {
          if (hours > 0) schedule(intervalMs);
        });
      }, delayMs);
      initialRefresh.unref?.();
    };
    void loadFileIndex(indexFile)
      .then((state) => {
        indexState = state;
        indexLoadedAt = Date.now();
        const age = state.updatedAt ? Date.now() - state.updatedAt : Number.POSITIVE_INFINITY;
        schedule(state.entries.length && age < intervalMs ? Math.max(5_000, intervalMs - age) : 5_000);
      })
      .catch(() => {
        if (hours > 0) schedule(5_000);
      });
    void indexTimer;
  }

  return app;
}

export { ConfigError };
