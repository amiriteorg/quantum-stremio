import assert from "node:assert/strict";
import { setImageHostResolverForTests } from "../src/core/images.js";
import { test } from "node:test";
import { buildServer } from "../src/server/app.js";
import { normalizeConfig } from "../src/core/config.js";
import { createLogger } from "../src/core/logger.js";
import type { HttpClient, HttpOptions } from "../src/core/http.js";

const logger = createLogger({ module: "test" });

// Image fetches never touch real DNS in tests: every host resolves to a public documentation address.
setImageHostResolverForTests(async () => ["203.0.113.10"]);

function fakeHttp(handler: (url: string, opts?: HttpOptions) => unknown): HttpClient {
  const make = (url: string, opts?: HttpOptions) => handler(url, opts);
  return {
    json: async <T>(url: string, opts?: HttpOptions): Promise<T> => make(url, opts) as T,
    text: async (url: string) => ({
      status: 200,
      headers: new Headers(),
      body: JSON.stringify(make(url)),
      url,
    }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string) => new Response(JSON.stringify(make(url)), { status: 200 }),
  };
}

test("manifest, health, catalog and stream routes respond", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("cinemeta")) {
      if (url.includes("/meta/")) {
        return {
          meta: {
            id: "tt0133093",
            type: "movie",
            name: "The Matrix",
            year: "1999",
            poster: "https://example.com/poster.jpg",
          },
        };
      }
      return {
        metas: [{ id: "tt0133093", type: "movie", name: "The Matrix", year: "1999" }],
      };
    }
    if (url.includes("apibay.org")) {
      return [
        {
          id: "1",
          name: "The.Matrix.1999.1080p.BluRay.x264-GROUP",
          info_hash: "f".repeat(40),
          seeders: "500",
          size: "2000000000",
          category: "207",
        },
      ];
    }
    return {};
  });

  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const health = await app.inject({ method: "GET", url: "/health" });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().ok, true);

    const manifest = await app.inject({ method: "GET", url: "/manifest.json" });
    assert.equal(manifest.statusCode, 200);
    const body = manifest.json();
    assert.equal(body.id, "community.quantum");
    assert.ok(body.resources.some((r: { name: string }) => r.name === "stream"));

    const catalog = await app.inject({ method: "GET", url: "/catalog/movie/quantum-movies/search=matrix.json" });
    assert.equal(catalog.statusCode, 200);
    assert.equal(catalog.json().metas[0].id, "tt0133093");

    const stream = await app.inject({ method: "GET", url: "/stream/movie/tt0133093.json" });
    assert.equal(stream.statusCode, 200);
    const streams = stream.json().streams;
    assert.ok(streams.length >= 1);
    assert.equal(streams[0].infoHash, "f".repeat(40));
  } finally {
    await app.close();
  }
});

test("a trailer is offered when no source is playable", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("cinemeta") && url.includes("/meta/")) {
      return {
        meta: {
          id: "tt0133093",
          type: "movie",
          name: "The Matrix",
          year: "1999",
          trailerStreams: [{ title: "The Matrix", ytId: "m8e-FF8MsqU", url: "https://youtu.be/m8e-FF8MsqU" }],
        },
      };
    }
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const res = await app.inject({ url: "/stream/movie/tt0133093.json" });
    assert.equal(res.statusCode, 200);
    const streams = res.json().streams as Array<{ ytId?: string; name?: string; externalUrl?: string }>;
    assert.equal(streams.length, 1);
    assert.equal(streams[0]?.ytId, "m8e-FF8MsqU");
    assert.equal(streams[0]?.externalUrl, undefined, "one stream source, as the protocol asks");
    assert.match(String(streams[0]?.name), /Trailer/);
  } finally {
    await app.close();
  }
});

test("a config-prefixed manifest round-trips the config name", async () => {
  const config = normalizeConfig({ name: "My Quantum" });
  const encoded = Buffer.from(JSON.stringify({ name: "My Quantum", v: 1 })).toString("base64url");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const res = await app.inject({ method: "GET", url: `/${encoded}/manifest.json` });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().name, "My Quantum");
    assert.equal(config.name, "My Quantum");
  } finally {
    await app.close();
  }
});

test("adult and file catalogs stay out of the default manifest", async () => {
  const http = fakeHttp(() => ({}));
  const plain = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  const optedIn = buildServer({ http, logger, envConfig: normalizeConfig({ adult: { enabled: true } }) });
  try {
    const manifesto = (await plain.inject({ url: "/manifest.json" })).json();
    assert.ok(!manifesto.catalogs.some((catalog: { id: string }) => catalog.id.startsWith("quantum-adult")));
    assert.ok(!manifesto.catalogs.some((catalog: { id: string }) => catalog.id.startsWith("quantum-files")));
    assert.equal(manifesto.behaviorHints.adult, undefined);

    const withAdult = (await optedIn.inject({ url: "/manifest.json" })).json();
    assert.ok(withAdult.catalogs.some((catalog: { id: string }) => catalog.id === "quantum-adult"));
    assert.equal(withAdult.behaviorHints.adult, true);

    assert.equal((await plain.inject({ url: "/leaks" })).statusCode, 404);
    assert.equal((await plain.inject({ url: "/api/leaks" })).statusCode, 404);

    const status = await plain.inject({ url: "/api/files/status" });
    assert.equal(status.statusCode, 200);
    assert.equal(typeof status.json().entries, "number");

    const icon = await plain.inject({ url: "/assets/icon.png" });
    assert.equal(icon.statusCode, 200);
    assert.equal(icon.headers["content-type"], "image/png");
  } finally {
    await plain.close();
    await optedIn.close();
  }
});

test("posters are rewritten through the image proxy", async () => {
  const base = fakeHttp((url) => {
    if (url.includes("cinemeta")) {
      return {
        metas: [
          {
            id: "tt0133093",
            type: "movie",
            name: "The Matrix",
            year: "1999",
            poster: "https://example.com/poster.jpg",
          },
        ],
      };
    }
    return {};
  });
  const http: HttpClient = {
    ...base,
    raw: async () =>
      new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const { seal } = await import("../src/core/tokens.js");
    const token = seal({ u: "https://example.com/poster.jpg" });
    const image = await app.inject({ url: `/img/${token}` });
    assert.equal(image.statusCode, 200);
    assert.equal(image.headers["content-type"], "image/png");
    assert.equal((await app.inject({ url: "/img/broken" })).statusCode, 400);

    const catalog = await app.inject({ url: "/catalog/movie/quantum-movies/search=matrix.json" });
    assert.equal(catalog.statusCode, 200);
    assert.match(catalog.json().metas[0].poster, /\/img\//);
  } finally {
    await app.close();
  }
});

test("subtitles, install panel and configurator surfaces are wired", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("opensubtitles-v3")) {
      return { subtitles: [{ id: "sub-1", lang: "en", url: "https://example.com/sub.srt" }] };
    }
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  const off = buildServer({ http, logger, envConfig: normalizeConfig({ subtitles: false }) });
  try {
    const subs = await app.inject({ url: "/subtitles/movie/tt0133093.json" });
    assert.equal(subs.statusCode, 200);
    assert.equal(subs.json().subtitles.length, 1);

    const manifest = (await off.inject({ url: "/manifest.json" })).json();
    assert.ok(!manifest.resources.some((resource: { name: string }) => resource.name === "subtitles"));
    const none = await off.inject({ url: "/subtitles/movie/tt0133093.json" });
    assert.deepEqual(none.json(), { subtitles: [] });

    const landing = await app.inject({ url: "/" });
    assert.ok(landing.body.includes('href="stremio://'), "landing offers a Stremio deep link");
    assert.ok(landing.body.includes("/manifest.json"), "landing shows the manifest URL");
    const configure = await app.inject({ url: "/configure" });
    for (const needle of ['id="debridOrder"', 'id="torznab"', 'id="srcApibay"', 'id="download"']) {
      assert.ok(configure.body.includes(needle), needle);
    }
  } finally {
    await app.close();
    await off.close();
  }
});

test("SEO, assets and footer surfaces are served", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const robots = await app.inject({ url: "/robots.txt" });
    assert.equal(robots.statusCode, 200);
    assert.match(robots.body, /Disallow: \/files/);
    assert.match(robots.body, /Sitemap: .*\/sitemap\.xml/);

    const sitemap = await app.inject({ url: "/sitemap.xml" });
    assert.equal(sitemap.statusCode, 200);
    assert.match(sitemap.body, /<urlset/);

    const webp = await app.inject({ url: "/assets/icon.webp" });
    assert.equal(webp.statusCode, 200);
    assert.equal(webp.headers["content-type"], "image/webp");

    const home = await app.inject({ url: "/" });
    assert.ok(home.body.includes("site-footer"));
    // Pages use the small icon, never the 512 px originals (kept only for old links).
    assert.ok(home.body.includes("assets/icon-64.webp"));
    assert.ok(!/assets\/icon\.(?:png|webp)/.test(home.body), "no 512 px icon on pages");
    for (const name of ["icon-64.png", "icon-64.webp", "icon-180.png", "icon-256.png"]) {
      assert.equal((await app.inject({ url: `/assets/${name}` })).statusCode, 200, name);
    }
    const manifest = (await app.inject({ url: "/manifest.json" })).json();
    assert.match(manifest.logo, /\/assets\/icon-256\.png$/);
    assert.ok(home.body.includes("Skip to content"));
    assert.ok(home.body.includes("files indexed") || home.body.includes("Index warming up"));
  } finally {
    await app.close();
  }
});

test("configurator prefills the visitor's own config and never renders server secrets", async () => {
  const envConfig = normalizeConfig({
    debrid: { realdebrid: "SERVER-RD-SECRET-KEY" },
    newznab: [{ name: "private", url: "https://private-indexer.example/api", key: "SERVER-NZB-SECRET" }],
  });
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig });
  try {
    const plain = await app.inject({ url: "/configure", headers: { accept: "text/html" } });
    assert.equal(plain.statusCode, 200);
    for (const secret of ["SERVER-RD-SECRET-KEY", "SERVER-NZB-SECRET", "private-indexer.example"]) {
      assert.ok(!plain.body.includes(secret), `server value leaked: ${secret}`);
    }
    assert.ok(!plain.body.includes("Shared by this server"), "unshared keys are not advertised");
    assert.ok(plain.body.includes("Bring your own keys"));
    assert.ok(!plain.body.includes('id="useServerKeys"'));
    assert.match(plain.body, /"user":null/);

    const user = Buffer.from(
      JSON.stringify({ v: 1, name: "Mine", debrid: { torbox: "user-tb-key" }, filters: { maxResults: 20 } }),
    ).toString("base64url");
    const mine = await app.inject({ url: `/${user}/configure` });
    assert.equal(mine.statusCode, 200);
    assert.equal(mine.headers["cache-control"], "no-store");
    assert.equal(mine.headers["referrer-policy"], "no-referrer");
    assert.ok(mine.body.includes("Edit your addon"));
    assert.ok(mine.body.includes('"torbox":"user-tb-key"'), "own key is prefilled");
    assert.ok(mine.body.includes('"maxResults":20'));
    assert.ok(!mine.body.includes("SERVER-RD-SECRET-KEY"));

    const broken = await app.inject({ url: "/not-base64!/configure" });
    assert.equal(broken.statusCode, 200);
    assert.ok(broken.body.includes("Starting from defaults instead"));
    assert.match(broken.body, /"user":null/);
  } finally {
    await app.close();
  }
});

test("embedded configurator data cannot break out of its script element", async () => {
  const hostile = Buffer.from(
    JSON.stringify({ v: 1, name: "</script><script>alert(1)</script>", debrid: {} }),
  ).toString("base64url");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const page = await app.inject({ url: `/${hostile}/configure` });
    assert.equal(page.statusCode, 200);
    assert.ok(!page.body.includes("</script><script>alert(1)"));
    assert.ok(page.body.includes("\\u003c/script\\u003e"));
  } finally {
    await app.close();
  }
});

test("HTML pages ship a strict CSP and load versioned, cacheable assets", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    for (const url of ["/", "/configure", "/files?q=test"]) {
      const res = await app.inject({ url });
      assert.equal(res.statusCode, 200, url);
      if (url.startsWith("/files")) {
        assert.match(res.body, /id="file-suggestions"/, "file search has a typeahead datalist");
        assert.match(res.body, /file-search\.js/, "file search loads its typeahead script");
      }
      const csp = String(res.headers["content-security-policy"]);
      assert.match(csp, /script-src 'self'/, url);
      assert.match(csp, /frame-ancestors 'none'/, url);
      assert.ok(
        !/<script>(?!<\/script>)/.test(res.body.replace(/<script type="application\/json"[^>]*>/g, "")),
        `${url} has no inline script`,
      );
      assert.ok(!/ style="/.test(res.body), `${url} has no inline style attributes`);
      assert.ok(!/ on[a-z]+="/.test(res.body), `${url} has no inline event handlers`);
    }
    const page = (await app.inject({ url: "/" })).body;
    const css = page.match(/\/assets\/site\.css\?v=([a-f0-9]+)/);
    assert.ok(css, "stylesheet is versioned");
    const asset = await app.inject({ url: `/assets/site.css?v=${css[1]}` });
    assert.equal(asset.statusCode, 200);
    assert.match(String(asset.headers["content-type"]), /text\/css/);
    assert.match(String(asset.headers["cache-control"]), /immutable/);
    assert.match(asset.body, /\.nav a:not\(\.nav-ext\)/, "mobile header styles every visible nav link");
    assert.match(asset.body, /\.chips \{[^}]*flex-wrap: nowrap/, "mobile filter chips stay on one swipeable row");
    const js = await app.inject({ url: "/assets/configure.js" });
    assert.equal(js.statusCode, 200);
    assert.match(String(js.headers["content-type"]), /javascript/);
    assert.equal((await app.inject({ url: "/assets/../package.json" })).statusCode, 404);
    assert.equal((await app.inject({ url: "/assets/nope.css" })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test("unknown routes and bad configs answer with friendly errors", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const html = await app.inject({ url: "/definitely-missing", headers: { accept: "text/html" } });
    assert.equal(html.statusCode, 404);
    assert.match(String(html.headers["content-type"]), /text\/html/);
    assert.ok(html.body.includes("Page not found"));

    const json = await app.inject({ url: "/definitely-missing.json" });
    assert.equal(json.statusCode, 404);
    assert.deepEqual(json.json(), { error: "Not found" });

    const bad = await app.inject({ url: "/not-a-config/manifest.json" });
    assert.equal(bad.statusCode, 400);
    assert.ok(typeof bad.json().error === "string");
  } finally {
    await app.close();
  }
});

test("manifests use the spec-level configurable hint so Stremio opens /<cfg>/configure", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const manifest = (await app.inject({ url: "/manifest.json" })).json();
    assert.equal(manifest.behaviorHints.configurable, true);
  } finally {
    await app.close();
  }
});

test("operator credentials are never lent to users unless sharing is switched on", async () => {
  const { withoutCredentials, removeServerCredentials, effectiveConfig, shareServerKeysFromEnv } = await import(
    "../src/core/config.js"
  );
  const envConfig = normalizeConfig({
    debrid: { realdebrid: "SERVER-RD" },
    newznab: [{ name: "n", url: "https://nzb.example/api", key: "SERVER-NZB" }],
    adult: { tpdb: "SERVER-TPDB", fansdb: "SERVER-FANSDB" },
    files: { smgCookie: "xf_session=SERVER", hosters: { filejoker: { apiKey: "SERVER-FJ" } } },
  });

  const stripped = withoutCredentials(envConfig);
  assert.deepEqual(stripped.debrid, {});
  assert.equal(stripped.newznab, undefined);
  assert.equal(stripped.adult?.tpdb, undefined);
  assert.equal(stripped.adult?.fansdb, undefined);
  assert.equal(stripped.files?.smgCookie, undefined);
  assert.equal(stripped.files?.hosters, undefined);
  assert.ok(!JSON.stringify(stripped).includes("SERVER-"));

  const user = normalizeConfig({ debrid: { torbox: "USER-TB" } });
  const merged = effectiveConfig(user, stripped);
  assert.deepEqual(merged.debrid, { torbox: "USER-TB" });

  // Play tokens minted while keys were shared lose the server's keys but keep the user's own.
  const legacy = normalizeConfig({
    debrid: { realdebrid: "SERVER-RD", torbox: "USER-TB" },
    newznab: [
      { name: "n", url: "https://nzb.example/api", key: "SERVER-NZB" },
      { name: "mine", url: "https://mine.example/api", key: "USER-NZB" },
    ],
  });
  const cleaned = removeServerCredentials(legacy, envConfig);
  assert.deepEqual(cleaned.debrid, { torbox: "USER-TB" });
  assert.deepEqual(
    cleaned.newznab?.map((i) => i.key),
    ["USER-NZB"],
  );

  assert.equal(shareServerKeysFromEnv({}), false);
  assert.equal(shareServerKeysFromEnv({ SHARE_SERVER_KEYS: "true" }), true);

  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig });
  const shared = buildServer({ http: fakeHttp(() => ({})), logger, envConfig, shareServerKeys: true });
  try {
    const health = (await app.inject({ url: "/health" })).json();
    assert.equal(health.serverKeysShared, false);
    assert.deepEqual(health.providers, []);
    // A server-side ThePornDB key no longer switches adult catalogs on for everyone.
    const manifest = (await app.inject({ url: "/manifest.json" })).json();
    assert.equal(manifest.behaviorHints.adult, undefined);
    assert.ok(!manifest.catalogs.some((c: { id: string }) => c.id === "quantum-adult"));

    const sharedHealth = (await shared.inject({ url: "/health" })).json();
    assert.equal(sharedHealth.serverKeysShared, true);
    assert.deepEqual(sharedHealth.providers, ["realdebrid"]);
    const sharedPage = (await shared.inject({ url: "/configure" })).body;
    assert.ok(sharedPage.includes('id="useServerKeys"'));
    assert.ok(sharedPage.includes("Shared by this server: Real-Debrid, 1 Newznab"));
    assert.ok(!sharedPage.includes("SERVER-RD"));
  } finally {
    await app.close();
    await shared.close();
  }
});

test("mainstream index releases appear as Stremio streams for users with a debrid key", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexSourceCache } = await import("../src/sources/files/index-source.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-index-streams-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  const entry = (url: string, title: string, hoster: string) => ({
    url,
    title,
    hoster,
    source: "RlsBB TV",
    addedAt: now,
  });
  await saveFileIndex(
    {
      entries: [
        entry(
          "https://rapidgator.net/file/aaaaaaaaaaaa1/Boston.Blue.S02E07.1080p.mkv.html",
          "Boston.Blue.S02E07.1080p.WEB.h264-GRP.mkv",
          "rapidgator",
        ),
        entry(
          "https://nitroflare.com/view/BBBBBBBBBBBB2/Boston.Blue.S02E08.1080p.mkv",
          "Boston.Blue.S02E08.1080p.WEB.h264-GRP.mkv",
          "nitroflare",
        ),
        entry(
          "https://filejoker.net/cccccccccccc/Boston.Blue.S02E07.XXX.mp4",
          "Boston Blue S02E07 XXX parody",
          "filejoker",
        ),
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexSourceCache();
  const { isArchive } = await import("../src/sources/files/index-source.js");
  assert.equal(
    isArchive({
      title: "Show.S01E11.1080p.WEB.h264-EDITH part1 rar",
      url: "https://nitroflare.com/view/X/a.part1.rar",
    }),
    true,
  );
  assert.equal(
    isArchive({ title: "Show.S01E11.1080p.WEB.h264-EDITH.mkv", url: "https://nitroflare.com/view/X/a.mkv" }),
    false,
  );
  const http = fakeHttp((url) => {
    if (url.includes("cinemeta") && url.includes("/meta/")) {
      return { meta: { id: "tt9999999", type: "series", name: "Boston Blue", year: "2025-" } };
    }
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const withKey = Buffer.from(JSON.stringify({ v: 1, debrid: { realdebrid: "user-key" } })).toString("base64url");
    const res = await app.inject({ url: `/${withKey}/stream/series/tt9999999:2:7.json` });
    assert.equal(res.statusCode, 200);
    const titles = res
      .json()
      .streams.map((s: { title: string }) => s.title)
      .join("\n");
    assert.match(titles, /Rapidgator/, "S02E07 from the index is offered");
    assert.ok(
      !/S02E08/.test(
        res
          .json()
          .streams.map((s: { behaviorHints?: { filename?: string } }) => s.behaviorHints?.filename)
          .join(" "),
      ),
      "other episodes are not",
    );
    assert.ok(!titles.includes("XXX") && !titles.includes("parody"), "adult index entries never appear");

    const noKey = await app.inject({ url: "/stream/series/tt9999999:2:7.json" });
    assert.ok(!noKey.json().streams.some((s: { title: string }) => /Rapidgator/.test(s.title)), "needs a debrid key");

    const optedOut = Buffer.from(
      JSON.stringify({ v: 1, debrid: { realdebrid: "user-key" }, files: { streams: false } }),
    ).toString("base64url");
    const off = await app.inject({ url: `/${optedOut}/stream/series/tt9999999:2:7.json` });
    assert.ok(!off.json().streams.some((s: { title: string }) => /Rapidgator/.test(s.title)), "can be switched off");
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
    resetIndexSourceCache();
  }
});

test("the Android APK is served for download", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const res = await app.inject({ url: "/download/android" });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-type"]), /android\.package-archive/);
    assert.match(String(res.headers["content-disposition"]), /quantum-discover\.apk/);
    assert.ok(res.rawPayload.length > 50_000, "a real APK is bundled");
    const landing = await app.inject({ url: "/" });
    assert.match(landing.body, /\/download\/android/, "the landing page links to the app");
  } finally {
    await app.close();
  }
});

test("every page starts with the same header and page-head structure", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    for (const url of ["/configure", "/files", "/privacy", "/files/adult", "/missing-page"]) {
      const res = await app.inject({ url, headers: { accept: "text/html" } });
      assert.ok(res.body.includes('<header class="site-header">'), `${url} has the site header`);
      const main = res.body.slice(res.body.indexOf('<main id="main"><div class="container">'));
      assert.match(
        main,
        /^<main id="main"><div class="container">\s*<div class="page-head">/,
        `${url} opens with .page-head`,
      );
    }
  } finally {
    await app.close();
  }
});

test("rate limits group routes per client and answer 429 with Retry-After", async () => {
  const limits = { addon: 3, play: 1, search: 2, image: 5, page: 2 };
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}), rateLimits: limits });
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++)
      statuses.push((await app.inject({ method: "GET", url: "/api/files/status" })).statusCode);
    assert.deepEqual(statuses, [200, 200, 429]);
    const limited = await app.inject({ method: "GET", url: "/api/files/status" });
    assert.equal(limited.json().error, "rate_limited");
    assert.ok(Number(limited.headers["retry-after"]) > 0);
    // Another client and other groups are unaffected; health and assets are never limited.
    const other = await app.inject({ method: "GET", url: "/api/files/status", remoteAddress: "10.9.9.9" });
    assert.equal(other.statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/manifest.json" })).statusCode, 200);
    for (let i = 0; i < 5; i++) assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
    // Pages get a friendly HTML 429.
    await app.inject({ method: "GET", url: "/privacy" });
    await app.inject({ method: "GET", url: "/privacy" });
    const page = await app.inject({ method: "GET", url: "/privacy", headers: { accept: "text/html" } });
    assert.equal(page.statusCode, 429);
    assert.match(page.body, /Slow down/);
  } finally {
    await app.close();
  }
});

test("only the nearest proxy is trusted for the client address", async () => {
  const app = buildServer({
    http: fakeHttp(() => ({})),
    logger,
    envConfig: normalizeConfig({}),
    rateLimits: { addon: 1, play: 1, search: 1, image: 1, page: 1 },
  });
  try {
    // A client that forges X-Forwarded-For still shares the address the proxy appended.
    const first = await app.inject({
      method: "GET",
      url: "/api/files/status",
      headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.7" },
    });
    const forged = await app.inject({
      method: "GET",
      url: "/api/files/status",
      headers: { "x-forwarded-for": "8.8.8.8, 203.0.113.7" },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(forged.statusCode, 429);
  } finally {
    await app.close();
  }
});

test("the configurator's QR encoder builds valid-looking codes and refuses oversized text", async () => {
  await import("../assets/qr.js");
  const qr = (globalThis as { QuantumQR?: QuantumQR }).QuantumQR;
  assert.ok(qr);
  const code = qr.encode("https://qntm.sh/eyJ2IjoxfQ/configure");
  assert.ok(code);
  assert.equal(code.size, code.version * 4 + 17);
  // Finder pattern corners: dark ring, light separator ring, dark 3x3 centre.
  for (const [x, y] of [
    [0, 0],
    [code.size - 7, 0],
    [0, code.size - 7],
  ]) {
    assert.equal(code.modules[y]?.[x], true);
    assert.equal(code.modules[y + 1]?.[x + 1], false);
    assert.equal(code.modules[y + 3]?.[x + 3], true);
  }
  assert.match(qr.pathData(code), /^M4 4h1v1h-1z/);
  assert.equal(qr.encode("x".repeat(3000)), null);
  // Long links pick a bigger version; a 1,500-character config still fits.
  assert.ok((qr.encode("y".repeat(1500))?.version ?? 0) > 20);

  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const page = await app.inject({ method: "GET", url: "/configure" });
    assert.match(page.body, /\/assets\/qr\.js\?v=/);
    assert.match(page.body, /id="qr-toggle"/);
    assert.equal((await app.inject({ method: "GET", url: "/assets/qr.js" })).statusCode, 200);
  } finally {
    await app.close();
  }
});

interface QuantumQR {
  encode(text: string): { version: number; size: number; modules: boolean[][] } | null;
  pathData(code: { size: number; modules: boolean[][] }): string;
}

test("the stream proxy keeps a login across same-site redirects and drops it cross-site", async () => {
  const { proxyUrl } = await import("../src/server/proxy.js");
  const calls: Array<{ url: string; auth?: string }> = [];
  const http: HttpClient = {
    ...fakeHttp(() => ({})),
    raw: async (url: string, opts?: HttpOptions) => {
      const auth = (opts?.headers as Record<string, string> | undefined)?.authorization;
      calls.push({ url, ...(auth ? { auth } : {}) });
      if (url.startsWith("https://members.easynews.com/"))
        return new Response(null, { status: 302, headers: { location: "https://iad-dl.easynews.com/file.mkv" } });
      if (url.startsWith("https://iad-dl.easynews.com/"))
        return new Response(null, { status: 302, headers: { location: "https://cdn.other.example/file.mkv" } });
      return new Response("video", { status: 200, headers: { "content-type": "video/x-matroska" } });
    },
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const link = proxyUrl("http://localhost", "https://members.easynews.com/dl/auto/443/h.mkv/f.mkv", {
      authorization: "Basic abc",
    });
    const res = await app.inject({ method: "GET", url: new URL(link).pathname });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls, [
      { url: "https://members.easynews.com/dl/auto/443/h.mkv/f.mkv", auth: "Basic abc" },
      { url: "https://iad-dl.easynews.com/file.mkv", auth: "Basic abc" },
      { url: "https://cdn.other.example/file.mkv" },
    ]);
  } finally {
    await app.close();
  }
});

test("encrypted links: seal endpoint, masked Configure prefill and streams", async () => {
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const sealed = await app.inject({
      method: "POST",
      url: "/api/config/seal",
      payload: { config: { v: 1, debrid: { torbox: "TB-SECRET" }, name: "Mine" } },
    });
    assert.equal(sealed.statusCode, 200);
    const segment = sealed.json().segment as string;
    assert.ok(segment.includes(".") && !segment.includes("TB-SECRET"));

    const manifest = await app.inject({ method: "GET", url: `/${segment}/manifest.json` });
    assert.equal(manifest.statusCode, 200);
    assert.equal(manifest.json().name, "Mine");

    // Configure shows the settings but never the key.
    const page = await app.inject({ method: "GET", url: `/${segment}/configure`, headers: { accept: "text/html" } });
    assert.equal(page.statusCode, 200);
    assert.ok(!page.body.includes("TB-SECRET"));
    assert.match(page.body, /__quantum_saved__/);
    assert.match(page.body, /This link is encrypted/);

    // Saving the masked form again restores the key from the original link.
    const resealed = await app.inject({
      method: "POST",
      url: "/api/config/seal",
      payload: { config: { v: 1, debrid: { torbox: "__quantum_saved__" }, name: "Renamed" }, base: segment },
    });
    const again = resealed.json().segment as string;
    const after = await app.inject({ method: "GET", url: `/${again}/configure`, headers: { accept: "text/html" } });
    assert.match(after.body, /Renamed/);
    const { decodeConfig } = await import("../src/core/config.js");
    assert.equal(decodeConfig(again).debrid.torbox, "TB-SECRET");

    // Bad requests and foreign tokens are refused cleanly.
    assert.equal(
      (await app.inject({ method: "POST", url: "/api/config/seal", payload: { config: [] } })).statusCode,
      400,
    );
    const foreign = await app.inject({
      method: "POST",
      url: "/api/config/seal",
      payload: { config: { v: 1 }, base: "q1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    });
    assert.equal(foreign.statusCode, 400);
    const broken = await app.inject({ method: "GET", url: "/q1.garbage/manifest.json" });
    assert.equal(broken.statusCode, 400);
  } finally {
    await app.close();
  }
});

test("Open in Stremio redirects a release to its title page, or to a Stremio search", async () => {
  const { clearPosterCache } = await import("../src/server/posters.js");
  clearPosterCache();
  const http = fakeHttp((url) => {
    if (url.includes("cinemeta") && url.includes("Boston"))
      return { metas: [{ id: "tt0000042", type: "series", name: "Boston Blue", poster: "https://img/p.jpg" }] };
    return { metas: [] };
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const episode = await app.inject({ method: "GET", url: "/files/stremio?t=Boston+Blue&k=series&s=2&e=7" });
    assert.equal(episode.statusCode, 302);
    assert.equal(episode.headers.location, "stremio:///detail/series/tt0000042/tt0000042:2:7");
    const unknown = await app.inject({ method: "GET", url: "/files/stremio?t=Nothing+Here&k=movie" });
    assert.equal(unknown.headers.location, "https://web.stremio.com/#/search?search=Nothing%20Here");
  } finally {
    await app.close();
  }
});

test("/health reports public source timings but never private indexers", async () => {
  const { recordSource, resetSourceStats } = await import("../src/pipeline/source-stats.js");
  resetSourceStats();
  recordSource("apibay", 120, true);
  recordSource("apibay", 480, false);
  recordSource("newznab:my-private-indexer", 50, true);
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const health = (await app.inject({ method: "GET", url: "/health" })).json();
    assert.equal(health.sources.length, 1);
    assert.equal(health.sources[0].id, "apibay");
    assert.equal(health.sources[0].requests, 2);
    assert.equal(health.sources[0].errorRate, 0.5);
    assert.ok(health.sources[0].p95Ms >= 120);
    assert.ok(health.sources[0].lastErrorAt);
  } finally {
    await app.close();
    resetSourceStats();
  }
});

test("file results show previews: post pictures pass through uncached, adult ones start blurred", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { rateGroupFor } = await import("../src/server/rate-limit.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-index-previews-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa1/Quiet.Harbor.S01E01.1080p.mkv.html",
          title: "Quiet.Harbor.S01E01.1080p.WEB.h264-GRP.mkv",
          hoster: "rapidgator",
          source: "RlsBB TV",
          addedAt: now,
          image: "https://picimg.net/quiet-harbor.png",
        },
        {
          url: "https://k2s.cc/file/62e79580a551c",
          title: "Quiet Harbor Studio scene 12/12/26",
          hoster: "keep2share",
          source: "PornBB XXX Videos",
          addedAt: now,
          image: "https://picimg.net/scene.jpg",
        },
        {
          url: "https://bunkr.cr/a/AlbumId1",
          title: "Quiet.Harbor.2024.1080p.WEB",
          hoster: "bunkr",
          source: "Search",
          addedAt: now,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  let imageFetches = 0;
  const http: HttpClient = {
    json: async <T>(): Promise<T> => ({}) as T,
    text: async (url: string) => ({ status: 200, headers: new Headers(), body: "{}", url }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string) => {
      if (url === "https://picimg.net/quiet-harbor.png") {
        imageFetches += 1;
        return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("{}", { status: 404 });
    },
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const safe = await app.inject({ url: "/files?q=quiet%20harbor" });
    assert.equal(safe.statusCode, 200);
    const previews = [...safe.body.matchAll(/\/files\/preview\/([^"]+)"/g)].map((m) => m[1]);
    assert.equal(previews.length, 1, "safe search: one preview, for the TV episode");
    assert.ok(!safe.body.includes("bunkr.cr"), "Bunkr is adult-only");
    assert.ok(!safe.body.includes('class="thumb blurred"'));

    // The picture is fetched for each request and never kept on the server.
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({ url: `/files/preview/${previews[0]}` });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["content-type"], "image/png");
      assert.deepEqual(res.rawPayload, png);
    }
    assert.equal(imageFetches, 2, "not cached server-side");
    assert.equal((await app.inject({ url: "/files/preview/not-a-token" })).statusCode, 400);

    const adult = await app.inject({ url: "/files?q=quiet%20harbor", headers: { cookie: "qntm_mode=adult" } });
    assert.match(adult.body, /class="thumb blurred" type="button" data-preview/, "adult previews start blurred");
    assert.match(adult.body, /data-unblur/, "with a device-wide unblur toggle");
    assert.ok(adult.body.includes("Bunkr"), "Bunkr shows in 18+ mode");
    const { previewFromToken } = await import("../src/core/images.js");
    const missing = [...adult.body.matchAll(/\/files\/preview\/([^"]+)"/g)]
      .map((m) => m[1]!)
      .find((t) => previewFromToken(t)?.image === "https://picimg.net/scene.jpg");
    assert.ok(missing);
    const fallback = await app.inject({ url: "/files/preview/" + missing });
    assert.equal(fallback.statusCode, 200);
    assert.equal(fallback.headers["x-quantum-preview"], "fallback");
    assert.deepEqual(fallback.rawPayload, (await app.inject({ url: "/assets/adult-cover.png" })).rawPayload);
    const { previewProxyUrl } = await import("../src/core/images.js");
    const plain = previewProxyUrl("https://qntm.sh", "https://filejoker.net/abc", "https://picimg.net/scene.jpg");
    assert.equal((await app.inject({ url: new URL(plain).pathname })).statusCode, 404);

    assert.equal(rateGroupFor("GET", "/files/preview/abc"), "image");
    assert.equal(rateGroupFor("GET", "/files/poster"), "image");
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
  }
});

test("check my keys: each debrid service is asked once, masked keys come from the encrypted link", async () => {
  const { sealConfig, SECRET_MASK } = await import("../src/core/sealed-config.js");
  const asked: Array<{ url: string; auth?: string }> = [];
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const http: HttpClient = {
    json: async <T>(): Promise<T> => ({}) as T,
    text: async (url: string) => ({ status: 200, headers: new Headers(), body: "{}", url }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string, opts?: HttpOptions) => {
      const auth = (opts?.headers as Record<string, string> | undefined)?.authorization;
      asked.push({ url, ...(auth ? { auth } : {}) });
      if (url.startsWith("https://api.real-debrid.com/rest/1.0/user")) {
        return auth === "Bearer rd-good"
          ? reply(200, { username: "someone", email: "x@y.z", type: "premium", expiration: "2027-03-01T00:00:00.000Z" })
          : reply(401, { error: "bad_token" });
      }
      if (url.startsWith("https://api.torbox.app/v1/api/user/me")) {
        return reply(200, { success: true, data: { plan: 0, email: "x@y.z" } });
      }
      if (url.startsWith("https://www.premiumize.me/api/account/info")) {
        return reply(200, { status: "error", message: "not logged in" });
      }
      return reply(500, {});
    },
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/api/keys/check",
      payload: { debrid: { realdebrid: "rd-good", torbox: "tb-key", premiumize: "pm-key", alldebrid: "" } },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    const { results } = res.json();
    assert.deepEqual(results.realdebrid, { ok: true, premium: true, expires: "2027-03-01T00:00:00.000Z" });
    assert.deepEqual(results.torbox, { ok: true, premium: false });
    assert.equal(results.premiumize.ok, false);
    assert.equal(results.alldebrid, undefined, "empty keys are not checked");
    assert.ok(!res.body.includes("someone") && !res.body.includes("x@y.z"), "no user names or emails come back");

    // An encrypted link's masked key is checked with the real key inside the link.
    const sealed = sealConfig(normalizeConfig({ v: 1, debrid: { realdebrid: "rd-good" } }));
    asked.length = 0;
    const masked = await app.inject({
      method: "POST",
      url: "/api/keys/check",
      payload: { debrid: { realdebrid: SECRET_MASK }, base: sealed },
    });
    assert.equal(masked.json().results.realdebrid.ok, true);
    assert.equal(asked[0]?.auth, "Bearer rd-good");
    const bad = await app.inject({
      method: "POST",
      url: "/api/keys/check",
      payload: { debrid: { realdebrid: "nope" } },
    });
    assert.deepEqual(bad.json().results.realdebrid, { ok: false, error: "Key rejected" });

    const page = await app.inject({ url: "/configure" });
    assert.match(page.body, /id="checkKeys"/);
  } finally {
    await app.close();
  }
});

test("status page and /health report route timings without keeping request details", async () => {
  const { resetRouteStats, routeKind } = await import("../src/server/route-stats.js");
  resetRouteStats();
  assert.equal(routeKind("/abc123/stream/movie/tt0133093.json"), "stream");
  assert.equal(routeKind("/catalog/movie/quantum-movies.json"), "catalog");
  assert.equal(routeKind("/q1.x.y/manifest.json"), "manifest");
  assert.equal(routeKind("/p/q1.token"), "play");
  assert.equal(routeKind("/files/preview/q1.t"), "preview");
  assert.equal(routeKind("/files?q=x"), "files");
  assert.equal(routeKind("/api/keys/check"), "api");
  assert.equal(routeKind("/configure"), "page");
  assert.equal(routeKind("/health"), undefined);
  assert.equal(routeKind("/assets/site.css"), undefined);

  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    await app.inject({ url: "/manifest.json" });
    await app.inject({ url: "/configure" });
    const health = (await app.inject({ url: "/health" })).json();
    assert.equal(typeof health.version, "string");
    assert.ok(health.uptimeSeconds >= 0);
    const manifest = health.routes.find((r: { route: string }) => r.route === "manifest");
    assert.equal(manifest.requests, 1);
    assert.equal(manifest.serverErrors, 0);
    assert.ok(manifest.p95Ms >= manifest.p50Ms);
    assert.ok(!JSON.stringify(health.routes).includes("/"), "no paths are kept");

    const status = await app.inject({ url: "/status" });
    assert.equal(status.statusCode, 200);
    assert.equal(status.headers["cache-control"], "no-store");
    assert.match(status.body, /Response times/);
    assert.match(status.body, /Manifests/);
    assert.match(status.body, /href="[^"]*\/status">Status</, "footer links to the status page");
  } finally {
    await app.close();
  }
});

test("status headline reports failing sources and server errors", async () => {
  const { statusPage } = await import("../src/server/pages.js");
  const view = {
    version: "1.0.0",
    uptimeSeconds: 7200,
    index: { total: 100, safe: 40, updatedAt: Date.now(), refreshHours: 2 },
    sources: [{ id: "yts", requests: 5, errorRate: 1, avgMs: 100, p95Ms: 200 }],
    routes: [{ route: "stream", requests: 4, serverErrors: 0, p50Ms: 10, p95Ms: 20 }],
  };
  const degraded = statusPage("https://q.example", view);
  assert.match(degraded, /Running · 1 source down/);
  assert.match(degraded, /<strong>100<\/strong><span>file links indexed · 40 in safe search/);
  assert.match(degraded, /class="data-table"/);
  assert.match(
    statusPage("https://q.example", { ...view, sources: [{ ...view.sources[0], errorRate: 0 }] } as typeof view),
    /All systems running/,
  );
  assert.match(
    statusPage("https://q.example", {
      ...view,
      sources: [],
      routes: [{ route: "stream", requests: 20, serverErrors: 5, p50Ms: 10, p95Ms: 20 }],
    }),
    /Running, with errors/,
  );
});

test("operator TPDB/StashDB keys never reach users or a user-chosen StashDB URL", async () => {
  const { buildAdultProviders } = await import("../src/sources/index.js");
  const { configFromEnv } = await import("../src/core/config.js");
  const saved = { tpdb: process.env.TPDB_KEY, stash: process.env.STASHDB_KEY };
  process.env.TPDB_KEY = "operator-tpdb";
  process.env.STASHDB_KEY = "operator-stash";
  try {
    const userConfig = normalizeConfig({
      v: 1,
      adult: {
        enabled: true,
        confirmed: true,
        web: { enabled: false },
        torrents: false,
        stashdb: { url: "https://attacker.example/graphql" },
      },
    });
    const ids = buildAdultProviders(userConfig).map((p) => p.id);
    assert.ok(!ids.includes("tpdb") && !ids.includes("stashdb"), `providers: ${ids.join(",")}`);

    const seen: string[] = [];
    const http: HttpClient = {
      json: async <T>(url: string, opts?: HttpOptions): Promise<T> => {
        seen.push(`${url} ${JSON.stringify(opts?.headers ?? {})}`);
        return {} as T;
      },
      text: async (url: string, opts?: HttpOptions) => {
        seen.push(`${url} ${JSON.stringify(opts?.headers ?? {})}`);
        return { status: 200, headers: new Headers(), body: "", url };
      },
      buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
      raw: async (url: string, opts?: HttpOptions) => {
        seen.push(`${url} ${JSON.stringify(opts?.headers ?? {})}`);
        return new Response("{}", { status: 200 });
      },
    };
    const app = buildServer({ http, logger, envConfig: configFromEnv(), shareServerKeys: false });
    try {
      const cfg = Buffer.from(JSON.stringify(userConfig)).toString("base64url");
      await app.inject({ url: `/${cfg}/catalog/movie/quantum-adult/search=test.json` });
      const leaked = seen.filter((line) => /operator-(tpdb|stash)/.test(line));
      assert.deepEqual(leaked, [], "no request carries an operator key");
      assert.ok(
        !seen.some((line) => line.startsWith("https://attacker.example")),
        "the user URL gets no key-bearing call",
      );
    } finally {
      await app.close();
    }
  } finally {
    if (saved.tpdb === undefined) delete process.env.TPDB_KEY;
    else process.env.TPDB_KEY = saved.tpdb;
    if (saved.stash === undefined) delete process.env.STASHDB_KEY;
    else process.env.STASHDB_KEY = saved.stash;
  }
});

test("stream proxy: purpose-bound tokens, media types only, safe headers, private guard", async () => {
  const { seal } = await import("../src/core/tokens.js");
  const { proxyUrl } = await import("../src/server/proxy.js");
  const { createHttp } = await import("../src/core/http.js");
  const net = await import("../src/core/net.js");
  const bodies: Record<string, { type: string; body: string }> = {
    "https://cdn.example/movie.mp4": { type: "video/mp4", body: "MP4DATA" },
    "https://evil.example/page": { type: "text/html", body: "<script>alert(1)</script>" },
    "https://cdn.example/pack.zip": { type: "application/zip", body: "PK" },
  };
  const fetchImpl = async (input: string | URL) => {
    const url = String(input);
    if (url === "https://bounce.example/v.mp4") {
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
    }
    const hit = bodies[url];
    return hit
      ? new Response(hit.body, { status: 200, headers: { "content-type": hit.type } })
      : new Response("nope", { status: 404 });
  };
  net.setHostResolverForTests(async () => ["203.0.113.9"]);
  const app = buildServer({
    http: createHttp(fetchImpl),
    logger,
    envConfig: normalizeConfig({}),
    privateUrls: "block",
  });
  try {
    const base = "http://localhost";
    const path = (url: string) => new URL(url).pathname;
    const media = await app.inject({ url: path(proxyUrl(base, "https://cdn.example/movie.mp4")) });
    assert.equal(media.statusCode, 200);
    assert.equal(media.body, "MP4DATA");
    assert.equal(media.headers["x-content-type-options"], "nosniff");
    assert.match(String(media.headers["content-security-policy"]), /sandbox/);

    const html = await app.inject({ url: path(proxyUrl(base, "https://evil.example/page")) });
    assert.equal(html.statusCode, 415, "HTML is never relayed from this origin");
    assert.ok(!html.body.includes("<script>"));

    const download = await app.inject({
      url: path(proxyUrl(base, "https://cdn.example/pack.zip", undefined, "pack.zip")),
    });
    assert.equal(download.headers["content-type"], "application/octet-stream");
    assert.match(String(download.headers["content-disposition"]), /^attachment/);

    const bounced = await app.inject({ url: path(proxyUrl(base, "https://bounce.example/v.mp4")) });
    assert.equal(bounced.statusCode, 502, "a redirect into link-local space is refused");

    // Tokens are bound to their route.
    const imgToken = seal({ p: "img", u: "https://cdn.example/movie.mp4" });
    const legacyImg = seal({ u: "https://evil.example/page" });
    assert.equal((await app.inject({ url: `/x/${imgToken}` })).statusCode, 400);
    assert.equal((await app.inject({ url: `/x/${legacyImg}` })).statusCode, 400);
    assert.equal((await app.inject({ url: `/l/${imgToken}` })).statusCode, 400);
    assert.equal((await app.inject({ url: `/l/${legacyImg}` })).statusCode, 400, "no open redirect");
    const pxToken = new URL(proxyUrl(base, "https://cdn.example/movie.mp4")).pathname.split("/x/")[1];
    assert.equal((await app.inject({ url: `/img/${pxToken}` })).statusCode, 400);
    const link = await app.inject({ url: `/l/${seal({ p: "ln", u: "https://cdn.example/movie.mp4" })}` });
    assert.equal(link.statusCode, 302);
    const legacyHoster = await app.inject({
      url: `/l/${seal({ u: "https://rapidgator.net/file/abc123def456", h: "rapidgator" })}`,
    });
    assert.equal(legacyHoster.statusCode, 302, "older hoster links keep working");
  } finally {
    await app.close();
    net.setPrivateUrlPolicy("allow");
    net.setHostResolverForTests();
  }
});

test("image fetches stop at the size limit even without a content-length", async () => {
  const { fetchProxiedImage, setImageHostResolverForTests: setResolver } = await import("../src/core/images.js");
  setResolver(async () => ["203.0.113.10"]);
  let pulled = 0;
  const big = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled > 400) return controller.close();
      controller.enqueue(new Uint8Array(64 * 1024));
    },
  });
  const http = {
    raw: async () => new Response(big, { status: 200, headers: { "content-type": "image/jpeg" } }),
  } as unknown as HttpClient;
  const result = await fetchProxiedImage("https://pics.example/huge.jpg", {
    http,
    logger,
    store: false,
    maxBytes: 1024 * 1024,
  });
  assert.equal(result, undefined);
  assert.ok(pulled < 40, `stopped early (read ${pulled} chunks)`);
});

test("encrypted link pages hide address credentials; GoFile links stream through the proxy", async () => {
  const { sealConfig } = await import("../src/core/sealed-config.js");
  const { seal } = await import("../src/core/tokens.js");
  const http: HttpClient = {
    json: async <T>(url: string): Promise<T> =>
      (url.startsWith("https://api.gofile.io/contents/")
        ? {
            status: "ok",
            data: {
              children: {
                a: { type: "file", name: "Movie.mkv", size: 9, link: "https://store1.gofile.io/download/a/Movie.mkv" },
              },
            },
          }
        : {}) as T,
    text: async (url: string) => ({ status: 200, headers: new Headers(), body: "{}", url }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("{}", { status: 200 }),
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const sealed = sealConfig(
      normalizeConfig({
        v: 1,
        torznab: [{ name: "Tracker", url: "https://tracker.example/api?passkey=abc123", key: "k1" }],
      }),
    );
    const page = await app.inject({ url: `/${sealed}/configure` });
    assert.equal(page.statusCode, 200);
    assert.ok(!page.body.includes("abc123"), "the passkey is not on the page");
    assert.ok(page.body.includes("tracker.example"), "the address itself still is");

    const cfg = Buffer.from(JSON.stringify({ v: 1, files: { hosters: { gofile: { token: "acct" } } } })).toString(
      "base64url",
    );
    const link = await app.inject({
      url: `/${cfg}/l/${seal({ p: "ln", u: "https://gofile.io/d/Abc123", h: "gofile" })}`,
    });
    assert.equal(link.statusCode, 302);
    assert.match(String(link.headers.location), /\/x\/q1\./, "redirected to the proxy, not to the bare link");
    assert.ok(!String(link.headers.location).includes("acct"), "the account cookie stays server-side");
  } finally {
    await app.close();
  }
});

test("check my keys covers file hosts, Easynews, indexers and list keys", async () => {
  const { createHttp } = await import("../src/core/http.js");
  const net = await import("../src/core/net.js");
  net.setHostResolverForTests(async (host) => (host === "lan.example" ? ["192.168.1.5"] : ["203.0.113.4"]));
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (url.startsWith("https://members.easynews.com/")) {
      return new Response("{}", { status: auth.startsWith("Basic ") ? 200 : 401 });
    }
    if (url.startsWith("https://idx.example/api")) {
      return new URL(url).searchParams.get("apikey") === "good"
        ? new Response('<?xml version="1.0"?><caps><server title="x"/></caps>', { status: 200 })
        : new Response('<error code="100" description="Incorrect user credentials"/>', { status: 200 });
    }
    if (url.startsWith("https://api.trakt.tv/")) return new Response("[]", { status: 403 });
    if (url === "https://keep2share.cc/api/v2")
      return new Response(JSON.stringify({ status: "success", auth_token: "t" }));
    return new Response("{}", { status: 404 });
  };
  const app = buildServer({
    http: createHttp(fetchImpl),
    logger,
    envConfig: normalizeConfig({}),
    privateUrls: "block",
  });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/api/keys/check",
      payload: {
        config: {
          v: 1,
          easynews: { username: "u", password: "p" },
          newznab: [
            { name: "Good", url: "https://idx.example/api", key: "good" },
            { name: "Bad", url: "https://idx.example/api", key: "bad" },
          ],
          torznab: [{ name: "Home", url: "http://lan.example:9117/api", key: "k" }],
          listKeys: { trakt: "wrong" },
          files: { hosters: { keep2share: { user: "me", password: "pw" } } },
        },
      },
    });
    assert.equal(res.statusCode, 200);
    const byLabel = Object.fromEntries(
      (res.json().others as Array<{ label: string; ok: boolean; error?: string }>).map((o) => [o.label, o]),
    );
    assert.equal(byLabel.Easynews?.ok, true);
    assert.equal(byLabel["Good (Newznab)"]?.ok, true);
    assert.deepEqual(byLabel["Bad (Newznab)"], { label: "Bad (Newznab)", ok: false, error: "Key rejected" });
    assert.equal(byLabel["Home (Torznab)"]?.error, "Private address not allowed here");
    assert.equal(byLabel.Trakt?.ok, false);
    assert.equal(byLabel.K2S?.ok, true);
    assert.ok(!res.body.includes('"pw"') && !res.body.includes("good"), "no secrets echoed back");
  } finally {
    await app.close();
    net.setPrivateUrlPolicy("allow");
    net.setHostResolverForTests();
  }
});

test("Configure flags public sources that are down or slow", async () => {
  const { sourceNote } = await import("../src/server/pages.js");
  const health = [
    { id: "yts", requests: 5, errorRate: 1, p95Ms: 200 },
    { id: "knaben", requests: 5, errorRate: 0, p95Ms: 7400 },
    { id: "apibay", requests: 5, errorRate: 0, p95Ms: 300 },
    { id: "nyaa", requests: 1, errorRate: 1, p95Ms: 100 },
  ];
  assert.equal(sourceNote(health, "yts"), " · down right now");
  assert.equal(sourceNote(health, "knaben"), " · slow lately (7 s)");
  assert.equal(sourceNote(health, "apibay"), "");
  assert.equal(sourceNote(health, "nyaa"), "", "one failure is not enough to flag");
  assert.equal(sourceNote(undefined, "yts"), "");
});

test("file search shows language flags and filters by language", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-index-lang-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  const entry = (n: number, title: string) => ({
    url: `https://rapidgator.net/file/aaaaaaaaaaa${n}/x${n}.mkv.html`,
    title,
    hoster: "rapidgator",
    source: "RlsBB Movies",
    addedAt: now - n,
  });
  await saveFileIndex(
    {
      entries: [
        entry(1, "Quiet.Harbor.2024.FRENCH.1080p.WEB.x264-GRP"),
        entry(2, "Quiet.Harbor.2024.GERMAN.DL.1080p.WEB.x264-GRP"),
        entry(3, "Quiet.Harbor.2024.1080p.WEB.x264-GRP"),
        entry(4, "Quiet.Harbor.2024.MULTi.1080p.WEB.x264-GRP"),
      ],
      updatedAt: now,
    },
    path,
  );
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const all = await app.inject({ url: "/files?q=quiet%20harbor" });
    assert.match(all.body, /🇫🇷/);
    assert.match(all.body, /🌐 Multi/);
    assert.match(all.body, />French</, "language chips list what the results contain");
    const french = await app.inject({ url: "/files?q=quiet%20harbor&lang=fr" });
    assert.match(french.body, /FRENCH/);
    assert.ok(!french.body.includes("GERMAN"), "other languages are filtered out");
    assert.match(french.body, /name="lang" value="fr"/, "the search form keeps the filter");
    const english = (await app.inject({ url: "/api/files?q=quiet%20harbor&lang=en" })).json();
    assert.deepEqual(
      english.results.map((r: { title: string }) => r.title),
      ["Quiet.Harbor.2024.1080p.WEB.x264-GRP"],
      "untagged releases count as English",
    );
    const bogus = await app.inject({ url: "/files?q=quiet%20harbor&lang=xx" });
    assert.match(bogus.body, /GERMAN/, "an unknown language is ignored");
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
  }
});

test("operator alerts fire once when a source goes down and once when it recovers", async () => {
  const { ChangeTracker, failingIndexSources, indexEvents } = await import("../src/server/alerts.js");
  const { recordSource, resetSourceStats } = await import("../src/pipeline/source-stats.js");
  const tracker = new ChangeTracker();
  assert.deepEqual(tracker.update(["a", "b"]), { down: ["a", "b"], up: [] });
  assert.deepEqual(tracker.update(["b"]), { down: [], up: ["a"] });
  assert.deepEqual(tracker.update(["b"]), { down: [], up: [] }, "no repeats");
  assert.deepEqual(
    failingIndexSources([
      { name: "RlsBB TV", found: 0, errors: 1 },
      { name: "SCNLOG", found: 12, errors: 1 },
      { name: "PornBB HD Videos", found: 40, errors: 0 },
    ]),
    ["RlsBB TV"],
    "a source that still found links is not failing",
  );
  assert.match(indexEvents({ down: ["RlsBB TV"], up: [] })[0]?.text ?? "", /1 source failing \(RlsBB TV\)/);

  resetSourceStats();
  const posts: Array<{ url: string; body: { event: string; text: string; content: string; items: string[] } }> = [];
  const http: HttpClient = {
    json: async <T>(): Promise<T> => ({}) as T,
    text: async (url: string) => ({ status: 200, headers: new Headers(), body: "{}", url }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string, opts?: HttpOptions) => {
      if (opts?.method === "POST") posts.push({ url, body: JSON.parse(String(opts.body)) });
      return new Response("ok");
    },
  };
  const app = buildServer({
    http,
    logger,
    envConfig: normalizeConfig({ v: 1, publicUrl: "https://q.example" }),
    alertWebhook: "https://hooks.example/abc",
    alertCheckMs: 15,
  });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 60));
  try {
    for (let i = 0; i < 6; i++) recordSource("yts", 100, false);
    await tick();
    await tick();
    assert.equal(posts.length, 1, "one alert for the outage");
    assert.equal(posts[0]?.url, "https://hooks.example/abc");
    assert.equal(posts[0]?.body.event, "source_down");
    assert.match(posts[0]?.body.content ?? "", /^Quantum \(q\.example\): search source down: yts$/);
    for (let i = 0; i < 20; i++) recordSource("yts", 100, true);
    await tick();
    await tick();
    assert.equal(posts.length, 2, "one alert for the recovery, no repeats");
    assert.equal(posts[1]?.body.event, "source_recovered");
  } finally {
    await app.close();
    resetSourceStats();
  }
});

test("your debrid library: opt-in rows with matched titles, read from the user's own account", async () => {
  const { clearLibraryCache } = await import("../src/addon/library.js");
  clearLibraryCache();
  const asked: string[] = [];
  const http = fakeHttp((url) => {
    asked.push(url);
    if (url.startsWith("https://api.real-debrid.com/rest/1.0/torrents")) {
      return [
        { id: "1", filename: "The.Matrix.1999.1080p.BluRay.x264-GRP", hash: "A".repeat(40), status: "downloaded" },
        { id: "2", filename: "Severance.S02E01.1080p.WEB.h264-GRP", hash: "B".repeat(40), status: "downloaded" },
        { id: "3", filename: "Severance.S02E02.1080p.WEB.h264-GRP", hash: "C".repeat(40), status: "downloaded" },
        { id: "4", filename: "Family.Holiday.Clips", hash: "D".repeat(40), status: "downloaded" },
        { id: "5", filename: "Still.Going.2024.1080p.WEB", hash: "E".repeat(40), status: "downloading" },
      ];
    }
    if (url.includes("cinemeta") && url.includes("/catalog/movie/") && url.includes("Matrix")) {
      return {
        metas: [{ id: "tt0133093", type: "movie", name: "The Matrix", releaseInfo: "1999", poster: "https://p/m.jpg" }],
      };
    }
    if (url.includes("cinemeta") && url.includes("/catalog/series/") && url.includes("Severance")) {
      return {
        metas: [
          { id: "tt11280740", type: "series", name: "Severance", releaseInfo: "2022-", poster: "https://p/s.jpg" },
        ],
      };
    }
    if (url.includes("cinemeta")) return { metas: [] };
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const off = Buffer.from(JSON.stringify({ v: 1, debrid: { realdebrid: "rd-key" } })).toString("base64url");
    const offManifest = (await app.inject({ url: `/${off}/manifest.json` })).json();
    assert.ok(!JSON.stringify(offManifest.catalogs).includes("quantum-library"), "off unless opted in");
    const offRows = await app.inject({ url: `/${off}/catalog/movie/quantum-library.json` });
    assert.deepEqual(offRows.json().metas, []);
    assert.ok(!asked.some((u) => u.includes("real-debrid")), "the account isn't read without opt-in");

    const on = Buffer.from(JSON.stringify({ v: 1, library: true, debrid: { realdebrid: "rd-key" } })).toString(
      "base64url",
    );
    const manifest = (await app.inject({ url: `/${on}/manifest.json` })).json();
    assert.equal(manifest.catalogs.filter((c: { id: string }) => c.id === "quantum-library").length, 2);

    const movies = (await app.inject({ url: `/${on}/catalog/movie/quantum-library.json` })).json().metas;
    assert.equal(movies[0].id, "tt0133093", "matched films open their title page");
    assert.ok(movies[0].poster, "with a poster");
    assert.ok(
      movies.some(
        (m: { name: string; id: string }) => m.name === "Family.Holiday.Clips" && m.id.startsWith("quantum:r:"),
      ),
      "unmatched releases stay playable",
    );
    assert.ok(!JSON.stringify(movies).includes("Still.Going"), "unfinished downloads are left out");
    const series = (await app.inject({ url: `/${on}/catalog/series/quantum-library.json` })).json().metas;
    assert.deepEqual(
      series.map((m: { id: string }) => m.id),
      ["tt11280740"],
      "two episodes of one show are one row item",
    );
  } finally {
    await app.close();
    clearLibraryCache();
  }
});

test("audit 2: library ignores shared server keys; key checks are capped and rate-limited", async () => {
  const { clearLibraryCache } = await import("../src/addon/library.js");
  const { rateGroupFor } = await import("../src/server/rate-limit.js");
  clearLibraryCache();
  const asked: string[] = [];
  const http = fakeHttp((url) => {
    asked.push(url);
    if (url.startsWith("https://api.real-debrid.com/")) {
      return [{ id: "1", filename: "Operator.Private.Video", hash: "A".repeat(40), status: "downloaded" }];
    }
    return {};
  });
  const app = buildServer({
    http,
    logger,
    envConfig: normalizeConfig({ v: 1, debrid: { realdebrid: "OPERATOR-RD-KEY" } }),
    shareServerKeys: true,
  });
  try {
    const cfg = Buffer.from(JSON.stringify({ v: 1, library: true })).toString("base64url");
    const manifest = (await app.inject({ url: `/${cfg}/manifest.json` })).json();
    assert.ok(!JSON.stringify(manifest.catalogs).includes("quantum-library"), "no rows from the operator's keys");
    const rows = (await app.inject({ url: `/${cfg}/catalog/movie/quantum-library.json` })).json();
    assert.deepEqual(rows.metas, []);
    assert.ok(!asked.some((u) => u.includes("real-debrid")), "the operator's account is never read");

    assert.equal(rateGroupFor("POST", "/api/keys/check"), "check");
    const many = Array.from({ length: 14 }, (_, i) => ({
      name: `Idx${i}`,
      url: `https://idx${i}.example/api`,
      key: "k",
    }));
    const res = await app.inject({
      method: "POST",
      url: "/api/keys/check",
      payload: { config: { v: 1, newznab: many } },
    });
    assert.ok(res.json().others.length <= 8, `checks capped (${res.json().others.length})`);
  } finally {
    await app.close();
    clearLibraryCache();
  }
});

test("an encrypted link edited on Configure keeps masked address credentials (page data round trip)", async () => {
  const { sealConfig, openSealedConfig } = await import("../src/core/sealed-config.js");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const original = normalizeConfig({
      v: 1,
      torznab: [
        {
          name: "Tracker",
          url: "https://tracker.example/rss/0a1b2c3d4e5f60718293a4b5c6d7e8f9/api?passkey=abc123",
          key: "k1",
        },
      ],
    });
    const sealed = sealConfig(original);
    const page = await app.inject({ url: `/${sealed}/configure` });
    const data = JSON.parse(page.body.match(/<script[^>]*id="qdata"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "{}");
    assert.ok(!JSON.stringify(data).includes("abc123"), "the page data is masked");
    // What the browser sends back: the masked settings it was given, plus an edit.
    const edited = { ...data.user, name: "Edited" };
    const res = await app.inject({
      method: "POST",
      url: "/api/config/seal",
      payload: { config: edited, base: sealed },
    });
    const reopened = openSealedConfig(res.json().segment) as typeof original;
    assert.equal(reopened.name, "Edited");
    assert.equal(reopened.torznab?.[0]?.url, original.torznab?.[0]?.url);
    assert.equal(reopened.torznab?.[0]?.key, "k1");
  } finally {
    await app.close();
  }
});

test("safe pages keep their ordering across the hidden-count window", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "quantum-pages-"));
  const previous = process.env.FILE_INDEX_FILE;
  process.env.FILE_INDEX_FILE = join(dir, "index.json");
  const app = buildServer({ logger, envConfig: normalizeConfig({ files: { enabled: false } }) });
  try {
    const entries = Array.from({ length: 242 }, (_, i) => ({
      url: `https://filejoker.net/abcdef1234${i}/clip.mkv`,
      title: `Quiet.Harbor.Release${i}.2024.1080p.mkv`,
      hoster: "filejoker" as const,
      addedAt: 1000 - i,
      source: i === 0 ? "Adult" : "Movies",
    }));
    await saveFileIndex({ entries, updatedAt: 1 });
    for (const page of [3, 4, 5]) {
      const { body, statusCode } = await app.inject({ url: `/files?q=harbor&p=${page}` });
      assert.equal(statusCode, 200);
      assert.ok(body.includes(`Release${60 * (page - 1) + 1}.`));
      assert.ok(body.includes(`Release${Math.min(241, 60 * page)}.`));
      assert.ok(!body.includes(`Release${60 * (page - 1)}.`));
      assert.ok(!body.includes("Release0."));
    }
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.FILE_INDEX_FILE;
    else process.env.FILE_INDEX_FILE = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejected TorBox accounts get repair guidance, never P2P, and a different key plays", async () => {
  const { HttpError } = await import("../src/core/http.js");
  const { seal } = await import("../src/core/tokens.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const { resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  const { encodeConfig } = await import("../src/core/config.js");
  const title = "Harbor.2024.1080p.mkv";
  const k = {
    key: "t:fixture",
    protocol: "torrent" as const,
    title,
    sourceId: "test",
    sourceLabel: "Test",
    parsed: parseReleaseName(title),
    infoHash: "e".repeat(40),
  };
  const make = (key: string) =>
    normalizeConfig({
      debrid: { torbox: key },
      files: { enabled: false },
      playback: { autoCache: false, downloads: false },
      torrent: {
        apibay: false,
        knaben: false,
        bitsearch: false,
        yts: false,
        torrentscsv: false,
        archive: false,
        nyaa: false,
        eztv: false,
      },
    });
  const bad = make("denied-account");
  let deniedCalls = 0;
  const http = fakeHttp((url, opts) => {
    if (!url.includes("api.torbox.app")) return {};
    if (opts?.headers?.authorization === "Bearer denied-account") {
      deniedCalls++;
      throw new HttpError("rejected", 401, '{"detail":"sensitive-detail"}', url);
    }
    if (url.includes("/mylist"))
      return {
        success: true,
        data: [{ id: 1, hash: k.infoHash, download_finished: true, files: [{ id: 0, name: title }] }],
      };
    if (url.includes("/requestdl")) return { success: true, data: "https://cdn.example/Harbor.mkv" };
    return { success: true, data: [] };
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}), prefetch: false });
  try {
    const token = seal({ m: "s", c: bad, q: { type: "movie", title: "Harbor" }, k });
    const failed = await app.inject({ url: "/p/" + token });
    assert.equal(failed.statusCode, 403);
    assert.match(failed.body, /TorBox.*Configure/);
    assert.doesNotMatch(failed.body, /sensitive-detail|denied-account/);
    const list = async (key: string) =>
      (
        await app.inject({ url: "/" + encodeConfig(make(key)) + "/stream/movie/" + packReleaseMeta(k) + ".json" })
      ).json().streams;
    const rejected = await list("denied-account");
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].externalUrl, /\/configure$/);
    assert.equal(rejected[0].infoHash, undefined);
    assert.equal(rejected[0].url, undefined);
    assert.equal(deniedCalls, 1);
    const mixed = make("denied-account");
    mixed.debrid.debridlink = "backup-account";
    const fallback = (
      await app.inject({ url: "/" + encodeConfig(mixed) + "/stream/movie/" + packReleaseMeta(k) + ".json" })
    ).json().streams;
    const { open } = await import("../src/core/tokens.js");
    const payload = open<{ c: typeof mixed }>(fallback[0].url.split("/p/")[1]);
    assert.deepEqual(payload.c.debrid, { debridlink: "backup-account" });
    const working = await list("working-account");
    const play = await app.inject({ url: new URL(working[0].url).pathname });
    assert.equal(play.statusCode, 302);
    assert.equal(play.headers.location, "https://cdn.example/Harbor.mkv");
  } finally {
    await app.close();
    resetTorboxCachesForTests();
  }
});

test("an NZB catalog row never emits a torrent play token without a magnet or hash", async () => {
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const { handleStream } = await import("../src/addon/stream.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const { open } = await import("../src/core/tokens.js");
  const title = "Harbor.2024.1080p.mkv";
  const id = packReleaseMeta({
    key: "nzb:x",
    protocol: "nzb",
    sourceId: "newznab",
    sourceLabel: "NZB/Test",
    title,
    parsed: parseReleaseName(title),
    nzbUrl: "https://index.example/private.nzb",
  });
  const cfg = normalizeConfig({
    debrid: { torbox: "nzb-test" },
    newznab: [{ name: "Test", url: "https://index.example/api", key: "test" }],
    files: { enabled: false },
    playback: { autoCache: false, downloads: false },
  });
  const http = fakeHttp(() => ({}));
  http.text = async (url) => ({
    status: 200,
    url,
    headers: new Headers(),
    body: url.includes("index.example")
      ? `<rss><channel><item><title>${title}</title><guid>x</guid><link>https://index.example/fresh.nzb</link><size>900000000</size></item></channel></rss>`
      : "",
  });
  const { streams } = await handleStream(cfg, "movie", id, { http, logger, baseUrl: "https://example.test" });
  const rows = streams.map((s) => open<{ k: { protocol: string; nzbUrl?: string } }>(s.url!.split("/p/")[1]!).k);
  assert.deepEqual(
    rows.map((k) => k.protocol),
    ["nzb"],
  );
  assert.equal(rows[0]?.nzbUrl, "https://index.example/fresh.nzb");
});

test("FileJoker CAPTCHA pauses only the challenged password and offers a host page", async () => {
  const { hosterHasLogin, resetHosterCachesForTests } = await import("../src/sources/hosters/index.js");
  const { seal } = await import("../src/core/tokens.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const { encodeConfig } = await import("../src/core/config.js");
  const title = "Harbor.2024.1080p.mkv";
  const k = {
    protocol: "web" as const,
    hoster: "filejoker",
    webUrl: "https://filejoker.net/abcdef123456/Harbor.mkv",
    title,
    parsed: parseReleaseName(title),
    key: "web:fixture",
    sourceId: "test",
    sourceLabel: "Test",
  };
  const make = (user: string, cookie?: string) =>
    normalizeConfig({
      files: { hosters: { filejoker: { user, password: "test", cookie } } },
      playback: { autoCache: false },
    });
  const config = make("one");
  const http = fakeHttp(() => ({}));
  let posts = 0;
  http.raw = async (url, opts) => {
    if (url.endsWith("/login") && opts?.method === "POST") posts++;
    return new Response('<div data-status="bad" data-captcha="yes"></div>');
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}), prefetch: false });
  try {
    const path = "/p/" + seal({ c: config, q: { type: "movie", title: "Harbor" }, k, m: "s" });
    for (let i = 0; i < 2; i++) {
      const reply = await app.inject({ url: path });
      assert.equal(reply.statusCode, 403);
      assert.match(reply.body, /FileJoker.*CAPTCHA/);
    }
    assert.equal(posts, 1);
    assert.equal(hosterHasLogin("filejoker", make("two")), true);
    assert.equal(hosterHasLogin("filejoker", make("one", "xfss=fixture")), true);
    const rows = (
      await app.inject({ url: "/" + encodeConfig(config) + "/stream/movie/" + packReleaseMeta(k) + ".json" })
    ).json().streams;
    assert.equal(rows[0]?.externalUrl, k.webUrl);
    assert.match(rows[0]?.title, /CAPTCHA/);
  } finally {
    await app.close();
    resetHosterCachesForTests();
  }
});

test("cached alternatives lead an uncached catalog torrent and cached-only mode excludes it", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const { open } = await import("../src/core/tokens.js");
  const title = "Quiet.Harbor.2024.1080p.mkv";
  const hash = "a".repeat(40);
  const cached = "b".repeat(40);
  const id = packReleaseMeta({
    protocol: "torrent",
    key: "t:" + hash,
    infoHash: hash,
    title,
    parsed: parseReleaseName(title),
    sourceId: "test",
    sourceLabel: "Test",
  });
  const http = fakeHttp((url) => {
    if (url.includes("apibay.org"))
      return [{ id: "1", name: title, info_hash: cached, seeders: 100, size: 900000000, category: 201 }];
    if (url.includes("/checkcached")) return { success: true, data: url.includes(cached) ? [{ hash: cached }] : [] };
    return {};
  });
  for (const requireCached of [false, true]) {
    const cfg = normalizeConfig({
      debrid: { torbox: "fixed-test" },
      files: { enabled: false },
      playback: { autoCache: false, downloads: false },
      filters: { requireCached },
    });
    const { streams } = await handleStream(cfg, "movie", id, { http, logger, baseUrl: "https://example.test" });
    const hashes = streams.map((s) => open<{ k: { infoHash: string } }>(s.url!.split("/p/")[1]!).k.infoHash);
    assert.deepEqual(hashes, requireCached ? [cached] : [cached, hash]);
  }
});

test("concurrent play probes share one resolution only for the same token and client IP", async () => {
  const { seal } = await import("../src/core/tokens.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const { resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  const title = "Harbor.2024.1080p.mkv";
  const k = {
    protocol: "torrent",
    key: "t:fixture",
    infoHash: "9".repeat(40),
    title,
    parsed: parseReleaseName(title),
    cachedBy: ["torbox"],
    sourceId: "test",
    sourceLabel: "Test",
  };
  const config = normalizeConfig({ debrid: { torbox: "probe-test" } });
  const path = "/p/" + seal({ c: config, q: { type: "movie", title: "Harbor" }, k, m: "s" });
  const issued: string[] = [];
  const http = fakeHttp((url) => {
    if (url.includes("/mylist"))
      return {
        success: true,
        data: [{ id: 7, hash: k.infoHash, download_finished: true, files: [{ id: 3, name: title }] }],
      };
    if (url.includes("/requestdl")) {
      const ip = new URL(url).searchParams.get("user_ip") ?? "server";
      issued.push(ip);
      return { success: true, data: "https://cdn.example/" + ip };
    }
    throw new Error("unexpected request");
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}), prefetch: false, trustProxy: false });
  try {
    const ips = ["192.0.2.1", "192.0.2.1", "192.0.2.2"];
    const replies = await Promise.all(
      ips.map((remoteAddress, i) => app.inject({ method: i === 0 ? "HEAD" : "GET", url: path, remoteAddress })),
    );
    for (const [i, r] of replies.entries()) {
      assert.equal(r.statusCode, 302);
      assert.equal(r.headers.location, "https://cdn.example/" + ips[i]);
    }
    assert.deepEqual(issued.sort(), ["192.0.2.1", "192.0.2.2"]);
    const download = await app.inject({ url: path.replace("/p/", "/d/"), remoteAddress: "192.0.2.1" });
    assert.equal(download.statusCode, 302);
    assert.match(download.headers.location!, /\/x\//);
    assert.equal(issued.at(-1), "server");
  } finally {
    await app.close();
    resetTorboxCachesForTests();
  }
});

test("media continues past the response deadline, while a stalled connection still times out", async () => {
  const { createHttp } = await import("../src/core/http.js");
  let signal: AbortSignal | undefined;
  const http = createHttp(async (_, init) => {
    signal = init?.signal ?? undefined;
    return new Response("media");
  });
  const result = await http.raw("https://cdn.example/video", { timeoutMs: 20, streaming: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(signal?.aborted, false);
  assert.equal(await result.text(), "media");
  const waiting = createHttp(
    (_, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
  await assert.rejects(waiting.raw("https://cdn.example/video", { timeoutMs: 20, streaming: true, retries: 0 }), {
    name: "TimeoutError",
  });
});

test("HLS segments have a separate budget and resolve relative to the final playlist URL", async () => {
  const { proxyUrl } = await import("../src/server/proxy.js");
  const { open } = await import("../src/core/tokens.js");
  const { rateGroupFor, DEFAULT_LIMITS } = await import("../src/server/rate-limit.js");
  const http = fakeHttp(() => ({}));
  http.raw = async () => {
    const r = new Response("#EXTM3U\n#EXTINF:4,\npart.ts\n", {
      headers: { "content-type": "application/vnd.apple.mpegurl" },
    });
    Object.defineProperty(r, "url", { value: "https://cdn.example/moved/list.m3u8" });
    return r;
  };
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const path = new URL(
      proxyUrl("https://qntm.sh", "https://origin.example/list.m3u8", { authorization: "secret", cookie: "private" }),
    ).pathname;
    const r = await app.inject({ url: path });
    assert.equal(r.statusCode, 200);
    const child = new URL(r.body.trim().split("\n").at(-1)!);
    const p = open<{ u: string; h?: Record<string, string> }>(child.pathname.slice(3));
    assert.equal(p.u, "https://cdn.example/moved/part.ts");
    assert.equal(p.h?.authorization, undefined);
    assert.equal(p.h?.cookie, undefined);
    assert.equal(rateGroupFor("GET", child.pathname), "media");
    assert.ok(DEFAULT_LIMITS.media > DEFAULT_LIMITS.play);
    assert.equal(rateGroupFor("GET", "/p/token"), "play");
  } finally {
    await app.close();
  }
});

test("a media HEAD probe releases the upstream body and keeps the file length", async () => {
  const { proxyUrl } = await import("../src/server/proxy.js");
  let cancelled = false;
  const http = fakeHttp(() => ({}));
  http.raw = async () =>
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { "content-type": "video/mp4", "content-length": "1234567" } },
    );
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const path = new URL(proxyUrl("https://qntm.sh", "https://cdn.example/movie.mp4")).pathname;
    const res = await app.inject({ url: path, method: "HEAD" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-length"], "1234567");
    assert.equal(res.rawPayload.length, 0);
    assert.ok(cancelled);
  } finally {
    await app.close();
  }
});

test("Usenet throttling returns a private retry response and keeps torrents accessible", async () => {
  const { resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  const { seal } = await import("../src/core/tokens.js");
  const { HttpError } = await import("../src/core/http.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  resetTorboxCachesForTests();
  const config = normalizeConfig({ debrid: { torbox: "nz-private-fixture" }, playback: { autoCache: false } });
  const title = "Harbor 2024";
  const candidate = {
    title,
    protocol: "nzb",
    sourceId: "test",
    sourceLabel: "test",
    key: "nz:test",
    nzbUrl: "https://index.example/private",
    parsed: parseReleaseName(title),
  };
  const path = (k: object) => "/p/" + seal({ c: config, q: { type: "movie", title }, k, m: "s" });
  let adds = 0;
  const http = fakeHttp((url) => {
    if (url.includes("createusenetdownload")) {
      adds++;
      throw new HttpError("private response", 429, "private provider reply", url, new Headers({ "retry-after": "77" }));
    }
    if (url.includes("/torrents/mylist"))
      return {
        data: [{ id: 1, hash: "a".repeat(40), download_present: true, files: [{ id: 0, name: "Harbor.mp4" }] }],
      };
    if (url.includes("/torrents/requestdl")) return { data: "https://cdn.example/Harbor.mp4" };
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}), prefetch: false });
  try {
    for (const n of [1, 2]) {
      const res = await app.inject({ url: path({ ...candidate, nzbUrl: candidate.nzbUrl + n }) });
      assert.equal(res.statusCode, 429);
      assert.ok(Number(res.headers["retry-after"]) >= 75);
      assert.doesNotMatch(res.body, /private|index.example/);
    }
    assert.equal(adds, 1);
    const stream = await app.inject({
      url: path({ ...candidate, protocol: "torrent", infoHash: "a".repeat(40), cachedBy: ["torbox"] }),
    });
    assert.equal(stream.statusCode, 302);
  } finally {
    await app.close();
    resetTorboxCachesForTests();
  }
});
