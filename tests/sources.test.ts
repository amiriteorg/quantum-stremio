import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReleaseName } from "../src/core/title.js";
import { createHttp, type HttpClient, type HttpOptions } from "../src/core/http.js";
import { createLogger } from "../src/core/logger.js";
import { normalizeConfig } from "../src/core/config.js";
import { apibaySource } from "../src/sources/torrent/apibay.js";
import { knabenSource } from "../src/sources/torrent/knaben.js";
import { createNewznabSource } from "../src/sources/nzb/newznab.js";
import { buildSources } from "../src/sources/index.js";
import { runSearch } from "../src/pipeline/search.js";
import type { SourceContext } from "../src/sources/types.js";

const logger = createLogger({ module: "test" });

function fakeHttp(handler: (url: string, opts?: HttpOptions) => { json?: unknown; text?: string }): HttpClient {
  const json = async <T>(url: string, opts?: HttpOptions): Promise<T> => {
    const result = handler(url, opts);
    if (result.json === undefined) throw new Error(`unexpected json request: ${url}`);
    return result.json as T;
  };
  const text = async (url: string, opts?: HttpOptions) => {
    const result = handler(url, opts);
    return {
      status: 200,
      headers: new Headers(),
      body: result.text ?? JSON.stringify(result.json ?? {}),
      url,
    };
  };
  return {
    json,
    text,
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string) => {
      const result = handler(url);
      return new Response(result.text ?? JSON.stringify(result.json ?? {}), { status: 200 });
    },
  };
}

const ctx = (http: HttpClient, config = normalizeConfig({})): SourceContext => ({
  config,
  http,
  logger,
  baseUrl: "http://localhost:7000",
});

test("apibay source maps rows and filters adult", async () => {
  const http = fakeHttp(() => ({
    json: [
      {
        id: "1",
        name: "The.Matrix.1999.1080p.BluRay.x264-GROUP",
        info_hash: "a".repeat(40),
        seeders: "120",
        leechers: "4",
        size: "2000000000",
        category: "207",
        num_files: "3",
        added: "1700000000",
      },
      {
        id: "2",
        name: "Some.Adult.Scene.XXX.2160p",
        info_hash: "b".repeat(40),
        seeders: "10",
        size: "5000000000",
        category: "505",
      },
    ],
  }));
  const rows = await apibaySource.search({ type: "movie", title: "The Matrix", year: 1999 }, ctx(http), 10);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.infoHash, "a".repeat(40));
  assert.equal(rows[0]?.seeders, 120);
  assert.equal(rows[0]?.parsed.quality, "1080p");
});

test("apibay searches movies by title without the year and does not double-timeout", async () => {
  const queries: string[] = [];
  const timeouts: number[] = [];
  const retries: Array<number | undefined> = [];
  const http = fakeHttp((url, opts) => {
    queries.push(new URL(url).searchParams.get("q") ?? "");
    timeouts.push(opts?.timeoutMs ?? 0);
    retries.push(opts?.retries);
    return { json: [] };
  });
  await apibaySource.search({ type: "movie", title: "The Matrix", year: 1999 }, ctx(http), 5);
  assert.equal(queries[0], "The Matrix", "the year token is not sent to apibay");
  assert.equal(timeouts[0], 6_000);
  assert.equal(retries[0], 0, "a stalled apibay attempt is not retried inside the search");
  await apibaySource.search({ type: "series", title: "Breaking Bad", season: 1, episode: 2 }, ctx(http), 5);
  assert.equal(queries[1], "Breaking Bad S01E02", "series keep the episode marker");
});

test("knaben source builds candidates from its POST response", async () => {
  let body: unknown;
  const http = fakeHttp((_url, opts) => {
    body = opts?.body ? JSON.parse(String(opts.body)) : undefined;
    return {
      json: {
        hits: [
          {
            hash: "c".repeat(40),
            title: "The.Matrix.1999.2160p.UHD.BluRay.x265",
            bytes: 12_000_000_000,
            seeders: 44,
            peers: 3,
            tracker: "Example",
            categoryId: [2000000],
            date: "2024-01-01",
          },
        ],
      },
    };
  });
  const rows = await knabenSource.search({ type: "movie", title: "The Matrix", year: 1999 }, ctx(http), 5);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.parsed.quality, "2160p");
  assert.equal((body as { query?: string }).query, "The Matrix 1999");
});

test("newznab source parses RSS items into NZB candidates", async () => {
  const xml = `<?xml version="1.0"?>
<rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/" version="2.0">
  <channel>
    <item>
      <title>Breaking.Bad.S01E02.720p.WEB-DL.x264-GRP</title>
      <guid>nzb-123</guid>
      <link>https://nzb.life/get/nzb-123</link>
      <pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate>
      <category>5000</category>
      <size>1500000000</size>
      <newznab:attr name="size" value="1500000000"/>
    </item>
  </channel>
</rss>`;
  const http = fakeHttp(() => ({ text: xml }));
  const source = createNewznabSource({ name: "nzb.life", url: "https://nzb.life/api", key: "KEY" });
  const rows = await source.search({ type: "series", title: "Breaking Bad", season: 1, episode: 2 }, ctx(http), 10);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.protocol, "nzb");
  assert.equal(rows[0]?.nzbUrl, "https://nzb.life/get/nzb-123");
  assert.equal(rows[0]?.size, 1_500_000_000);
  assert.equal(rows[0]?.parsed.quality, "720p");
});

test("NZB aggregators are only queried when a Usenet-capable debrid account exists", () => {
  const indexer = { name: "nzb.life", url: "https://nzb.life/api", key: "NZBKEY", categories: [2000, 5000] };
  const torrentOnly = buildSources(normalizeConfig({ debrid: { realdebrid: "RD" }, newznab: [indexer] }));
  assert.ok(!torrentOnly.some((source) => source.id === "newznab:nzb.life"));
  const usenet = buildSources(normalizeConfig({ debrid: { torbox: "TB" }, newznab: [indexer] }));
  assert.ok(usenet.some((source) => source.id === "newznab:nzb.life"));
});

test("torrent sources keep mainstream titles with ambiguous words out of the adult filter", async () => {
  const { torrentsCsvSource } = await import("../src/sources/torrent/torrentscsv.js");
  const http = fakeHttp(() => ({
    json: {
      torrents: [
        { infohash: "f".repeat(40), name: "Happy.Feet.2006.1080p.BluRay.x264-GRP", size_bytes: 2e9, seeders: 50 },
        { infohash: "1".repeat(40), name: "Teen.Wolf.1985.1080p.BluRay.x264-GRP", size_bytes: 2e9, seeders: 20 },
        {
          infohash: "2".repeat(40),
          name: "Brazzers.Exxtra.25.02.11.Scene.1080p.mp4",
          size_bytes: 2e9,
          seeders: 10,
        },
      ],
    },
  }));
  const rows = await torrentsCsvSource.search({ type: "movie", title: "Happy Feet", year: 2006 }, ctx(http), 10);
  assert.deepEqual(
    rows.map((row) => row.title),
    ["Happy.Feet.2006.1080p.BluRay.x264-GRP", "Teen.Wolf.1985.1080p.BluRay.x264-GRP"],
  );
  assert.ok(rows.every((row) => row.adult !== true));
});

test("slow sources are bounded by the search deadline", async () => {
  const { sourceBudgetMs, withSourceBudget } = await import("../src/pipeline/search.js");
  assert.equal(sourceBudgetMs("apibay"), 2_500);
  assert.equal(sourceBudgetMs("knaben"), 2_500);
  assert.equal(sourceBudgetMs("newznab:nzbatlas"), 7_500);
  assert.equal(sourceBudgetMs("easynews"), 5_000);
  const controller = new AbortController();
  const started = Date.now();
  await assert.rejects(withSourceBudget(new Promise(() => {}), controller, 30), /timed out/);
  assert.equal(controller.signal.aborted, true);
  assert.ok(Date.now() - started < 1_000, "the deadline resolves promptly");
});

test("pipeline ranks apibay results without a debrid account", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("apibay.org")) {
      return {
        json: [
          {
            id: "1",
            name: "The.Matrix.1999.1080p.BluRay.x264-GROUP",
            info_hash: "d".repeat(40),
            seeders: "500",
            size: "2000000000",
            category: "207",
          },
          {
            id: "2",
            name: "The.Matrix.Reloaded.2003.1080p.BluRay.x264-GROUP",
            info_hash: "e".repeat(40),
            seeders: "50",
            size: "2000000000",
            category: "207",
          },
        ],
      };
    }
    return { json: [] };
  });
  const config = normalizeConfig({
    torrent: { knaben: false, yts: false, eztv: false, torrentscsv: false },
  });
  const results = await runSearch(
    config,
    { type: "movie", title: "The Matrix", year: 1999 },
    { http, logger, baseUrl: "http://localhost:7000" },
  );
  assert.ok(results.length >= 1);
  assert.equal(results[0]?.infoHash, "d".repeat(40));
});

test("createHttp is importable for production wiring", () => {
  assert.equal(typeof createHttp, "function");
});

test("Premiumize checks the cache, resolves cached and uncached magnets and unlocks hoster links", async () => {
  const { premiumizeProvider, premiumizeWebLink, resetPremiumizeCachesForTests } = await import(
    "../src/debrid/premiumize.js"
  );
  resetPremiumizeCachesForTests();
  const cachedHash = "a".repeat(40);
  const newHash = "b".repeat(40);
  let finished = false;
  const seen: string[] = [];
  const http = fakeHttp((url, opts) => {
    const body = opts?.body instanceof URLSearchParams ? opts.body : new URLSearchParams();
    seen.push(`${opts?.method ?? "GET"} ${new URL(url).pathname}`);
    // The key travels in the body or query, never in a header.
    assert.ok(url.includes("apikey=PMKEY") || body.get("apikey") === "PMKEY");
    if (url.includes("/cache/check"))
      return { json: { status: "success", response: [true, false], filename: ["Movie.2020.1080p.mkv", null] } };
    if (url.endsWith("/transfer/directdl")) {
      const src = body.get("src") ?? "";
      if (src.startsWith("https://rapidgator.net/"))
        return {
          json: { status: "success", content: [{ path: "x/Show.S01E01.mkv", size: 5, link: "https://cdn/hoster" }] },
        };
      if (src.includes(cachedHash) || (src.includes(newHash) && finished))
        return {
          json: {
            status: "success",
            content: [
              { path: "Show/sample.mkv", size: 1000, link: "https://cdn/sample" },
              { path: "Show/Show.S01E02.1080p.mkv", size: 900_000_000, link: "https://cdn/e2" },
              { path: "Show/Show.S01E03.1080p.mkv", size: 900_000_000, link: "https://cdn/e3" },
            ],
          },
        };
      return { json: { status: "error", message: "not cached" } };
    }
    if (url.endsWith("/transfer/create")) return { json: { status: "success", id: "T1", type: "torrent" } };
    if (url.includes("/transfer/list")) {
      finished = true;
      return { json: { status: "success", transfers: [{ id: "T1", status: "finished" }] } };
    }
    return {};
  });
  const debridCtx = { http, logger, key: "PMKEY", baseUrl: "http://localhost" };

  const cache = await premiumizeProvider.checkCached([cachedHash, newHash], debridCtx);
  assert.equal(cache.get(cachedHash)?.cached, true);
  assert.equal(cache.get(newHash)?.cached, false);

  const query = { type: "series" as const, title: "Show", season: 1, episode: 3 };
  const base = { protocol: "torrent" as const, sourceId: "t", sourceLabel: "T", parsed: { title: "", cleanTitle: "" } };
  const hit = await premiumizeProvider.resolve(
    { ...base, key: "1", title: "Show.S01", infoHash: cachedHash },
    query,
    debridCtx,
    { timeoutMs: 10_000 },
  );
  assert.equal(hit.url, "https://cdn/e3");
  assert.equal(hit.provider, "premiumize");

  const fresh = await premiumizeProvider.resolve(
    { ...base, key: "2", title: "Show.S01", infoHash: newHash },
    { ...query, episode: 2 },
    debridCtx,
    { timeoutMs: 10_000 },
  );
  assert.equal(fresh.url, "https://cdn/e2");
  assert.ok(seen.includes("POST /api/transfer/create"));

  const web = await premiumizeWebLink(debridCtx, "https://rapidgator.net/file/abc");
  assert.equal(web?.url, "https://cdn/hoster");
});

test("Premiumize is a selectable debrid provider in config and env", () => {
  const config = normalizeConfig({ debrid: { premiumize: " key " } });
  assert.equal(config.debrid.premiumize, "key");
  assert.ok(config.debridOrder?.includes("premiumize"));
});

test("Easynews searches with Basic auth, skips samples and passworded posts, and plays through the proxy", async () => {
  const { easynewsSource } = await import("../src/sources/easynews.js");
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  let auth = "";
  let terms = "";
  const http = fakeHttp((url, opts) => {
    auth = String((opts?.headers as Record<string, string>)?.authorization ?? "");
    terms = new URL(url).searchParams.get("gps") ?? "";
    return {
      json: {
        downURL: "https://members.easynews.com/dl",
        dlFarm: "auto",
        dlPort: 443,
        data: [
          {
            "0": "h1",
            "10": "Show.S01E02.1080p.WEB.h264-GRP",
            "11": ".mkv",
            "14": "45m:10s",
            rawSize: 2e9,
            type: "VIDEO",
          },
          { "0": "h2", "10": "Show.S01E02.sample", "11": ".mkv", "14": "0m:40s", type: "VIDEO" },
          { "0": "h3", "10": "Show.S01E02.720p", "11": ".mkv", passwd: true, type: "VIDEO" },
        ],
      },
    };
  });
  const config = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const query = { type: "series" as const, title: "Show", season: 1, episode: 2 };
  const found = await easynewsSource.search(query, ctx(http, config), 10);
  assert.equal(terms, "Show S01E02");
  assert.equal(auth, `Basic ${Buffer.from("me:secret").toString("base64")}`);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.webUrl, "https://members.easynews.com/dl/auto/443/h1.mkv/Show.S01E02.1080p.WEB.h264-GRP.mkv");
  assert.equal(found[0]?.size, 2e9);
  // No account, no search.
  assert.deepEqual(await easynewsSource.search(query, ctx(http), 10), []);

  const resolved = await resolveCandidate(config, found[0] as never, query, { http, logger, baseUrl: "http://x" });
  assert.equal(resolved.headers?.authorization, auth);
  assert.ok(!resolved.url.includes("secret"));
  // A forged candidate cannot send the login anywhere else.
  await assert.rejects(
    resolveCandidate(config, { ...(found[0] as object), webUrl: "https://evil.example/x" } as never, query, {
      http,
      logger,
      baseUrl: "http://x",
    }),
  );
});

test("Easynews caches identical searches per client", async () => {
  const { easynewsSource } = await import("../src/sources/easynews.js");
  let calls = 0;
  const http = fakeHttp((url) => {
    if (!url.startsWith("https://members.easynews.com/")) return {};
    calls += 1;
    return {
      json: {
        downURL: "https://members.easynews.com/dl",
        dlFarm: "auto",
        dlPort: 443,
        data: [
          {
            "0": "cached-cairo",
            "4": "5.0 GB",
            "10": "Cairo.Station.1958.1080p.WEB-DL",
            "11": ".mkv",
            "14": "1h:17m:00s",
            type: "VIDEO",
          },
        ],
      },
    };
  });
  const config = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const query = { type: "movie" as const, title: "Cairo Station", year: 1958 };
  const first = await easynewsSource.search(query, ctx(http, config), 10);
  assert.equal(first.length, 1);
  const afterFirst = calls;
  const second = await easynewsSource.search(query, ctx(http, config), 10);
  assert.equal(calls, afterFirst, "repeat searches use the cached Easynews result");
  assert.equal(second.length, 1);
});

test("NZB Atlas releases resolve through Easynews when TorBox cannot fetch Usenet", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const title = "Cairo.Station.1958.1080p.AMZN.WEB-DL.DDP2.0.H.264-TEPES.mkv";
  const nzb = {
    key: "nzb:cairo",
    title,
    parsed: parseReleaseName(title),
    protocol: "nzb" as const,
    sourceId: "newznab",
    sourceLabel: "NZB/nzbatlas",
    nzbUrl: "https://nzbatlas.com/getnzb/example.nzb",
    size: 5_700_000_000,
  };
  const terms: string[] = [];
  const http = fakeHttp((url) => {
    if (url.startsWith("https://members.easynews.com/")) {
      terms.push(new URL(url).searchParams.get("gps") ?? "");
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-power",
              "4": "3.0 GB",
              "10": "Cairo.Station.1958.1080p.CRiT.WEB-DL.AAC2.0.H.264-POWER",
              "11": ".mkv",
              "14": "1h:17m:00s",
              type: "VIDEO",
            },
            {
              "0": "h-tapes",
              "4": "5.3 GB",
              "10": "Cairo.Station.1958.1080p.AMZN.WEB-DL.DDP2.0.H.264-TEPES",
              "11": ".mkv",
              "14": "1h:17m:00s",
              type: "VIDEO",
            },
          ],
        },
      };
    }
    if (url.includes("api.torbox.app")) throw new Error("TorBox should not be called when Easynews has the release");
    return {};
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    debrid: { torbox: "TB-NORMAL" },
  });
  const query = { type: "movie" as const, title: "Cairo Station", year: 1958 };
  const resolved = await resolveCandidate(config, nzb as never, query, {
    http,
    logger,
    baseUrl: "http://x",
  });
  assert.equal(terms[0], "Cairo Station 1958");
  assert.equal(
    resolved.url,
    "https://members.easynews.com/dl/auto/443/h-tapes.mkv/Cairo.Station.1958.1080p.AMZN.WEB-DL.DDP2.0.H.264-TEPES.mkv",
    "the matching Easynews release is preferred over a smaller different encode",
  );
  assert.equal(
    resolved.headers?.authorization,
    `Basic ${Buffer.from("me:secret").toString("base64")}`,
    "Easynews auth is attached server-side for the proxy",
  );
});

test("NZB Atlas releases resolve through Easynews by their own release title when catalogue titles differ", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const title = "El.Feel.El.Azraq.2019.1080p.WEB-DL";
  const nzb = {
    key: "nzb:feel",
    title,
    parsed: parseReleaseName(title),
    protocol: "nzb" as const,
    sourceId: "newznab",
    sourceLabel: "NZB/nzbatlas",
    nzbUrl: "https://nzbatlas.com/getnzb/feel.nzb",
    size: 2_000_000_000,
  };
  const terms: string[] = [];
  const http = fakeHttp((url) => {
    if (url.startsWith("https://members.easynews.com/")) {
      const query = new URL(url).searchParams.get("gps") ?? "";
      terms.push(query);
      if (!query.includes("El Feel El Azraq")) return { json: { data: [] } };
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-feel",
              "4": "1.8 GB",
              "10": "El.Feel.El.Azraq.2019.1080p.WEB-DL",
              "11": ".mkv",
              "14": "1h:45m:00s",
              type: "VIDEO",
            },
          ],
        },
      };
    }
    if (url.includes("api.torbox.app")) throw new Error("TorBox should not be called when Easynews has the release");
    return {};
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    debrid: { torbox: "TB-ESSENTIAL" },
  });
  const resolved = await resolveCandidate(
    config,
    nzb as never,
    { type: "movie", title: "The Blue Elephant", year: 2019 },
    { http, logger, baseUrl: "http://x" },
  );
  assert.ok(
    terms.some((term) => term.includes("El Feel El Azraq")),
    JSON.stringify(terms),
  );
  assert.match(resolved.url, /members\.easynews\.com\/dl\/auto\/443\/h-feel\.mkv\/El\.Feel\.El\.Azraq\.2019/);
});

test("NZB Atlas movies fall back to a bare Easynews title when the release year differs", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const title = "El.Feel.El.Azraq.2020.1080p.WEB-DL";
  const nzb = {
    key: "nzb:feel-bare",
    title,
    parsed: parseReleaseName(title),
    protocol: "nzb" as const,
    sourceId: "newznab",
    sourceLabel: "NZB/nzbatlas",
    nzbUrl: "https://nzbatlas.com/getnzb/feel-bare.nzb",
    size: 2_000_000_000,
  };
  const terms: string[] = [];
  const http = fakeHttp((url) => {
    if (url.startsWith("https://members.easynews.com/")) {
      const query = new URL(url).searchParams.get("gps") ?? "";
      terms.push(query);
      if (query !== "El Feel El Azraq" && query !== "El Feel El Azraq 2019") return { json: { data: [] } };
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-feel-bare",
              "4": "1.8 GB",
              "10": "El.Feel.El.Azraq.2019.1080p.WEB-DL",
              "11": ".mkv",
              "14": "1h:45m:00s",
              type: "VIDEO",
            },
          ],
        },
      };
    }
    if (url.includes("api.torbox.app")) throw new Error("TorBox should not be called when Easynews has the release");
    return {};
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    debrid: { torbox: "TB-ESSENTIAL" },
  });
  const resolved = await resolveCandidate(
    config,
    nzb as never,
    { type: "movie", title: "The Blue Elephant", year: 2019, altTitles: ["El Feel El Azraq"] },
    { http, logger, baseUrl: "http://x" },
  );
  assert.ok(terms.includes("El Feel El Azraq"), `bare title fallback is attempted: ${JSON.stringify(terms)}`);
  assert.match(resolved.url, /members\.easynews\.com\/dl\/auto\/443\/h-feel-bare\.mkv/);
});

test("NZB Atlas releases fall back to Easynews NNTP when the web index has no copy", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const { openEasynewsNntpToken } = await import("../src/sources/easynews-nntp.js");
  const title = "Tale.Nazel.El.Hob.Elli.Kan.S01E03.1080p.SHAHID.WEB-DL.MULTI.AAC2.0.H.264-POWER.mkv";
  const nzb = {
    key: "nzb:talea",
    title,
    parsed: parseReleaseName(title),
    protocol: "nzb" as const,
    sourceId: "newznab",
    sourceLabel: "NZB/nzbatlas",
    nzbUrl: "https://nzbatlas.com/getnzb/9f14452186057863625fed045dcc47cd.nzb&i=8035",
    size: 1_400_000_000,
  };
  const http = fakeHttp((url) => {
    if (url.startsWith("https://members.easynews.com/")) return { json: { data: [] } };
    if (url.includes("api.torbox.app"))
      throw new Error("TorBox should not be called when Easynews NNTP is the fallback");
    return {};
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    debrid: { torbox: "TB-ESSENTIAL" },
  });
  const resolved = await resolveCandidate(
    config,
    nzb as never,
    { type: "series", title: "Up and Down", season: 1, episode: 3 },
    { http, logger, baseUrl: "https://qntm.sh" },
  );
  assert.match(resolved.url, /^https:\/\/qntm\.sh\/n\//);
  const token = resolved.url.slice("https://qntm.sh/n/".length);
  const payload = openEasynewsNntpToken(token);
  assert.equal(payload.p, "en");
  assert.equal(payload.k.nzbUrl, nzb.nzbUrl);
  assert.equal(payload.q.episode, 3);
});

test("NZB Atlas releases missing by exact name still fall back to the closest Easynews episode", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const title = "Al.Hayba.S01E01.1080p.NF.WEB-DL.DDP2.0.x264-KAiZEN.1832718548.mkv";
  const nzb = {
    key: "nzb:alhayba",
    title,
    parsed: parseReleaseName(title),
    protocol: "nzb" as const,
    sourceId: "newznab",
    sourceLabel: "NZB/nzbatlas",
    nzbUrl: "https://nzbatlas.com/getnzb/alhayba.nzb",
    size: 2_020_000_000,
  };
  const terms: string[] = [];
  const http = fakeHttp((url) => {
    if (url.startsWith("https://members.easynews.com/")) {
      terms.push(new URL(url).searchParams.get("gps") ?? "");
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-hayba",
              "4": "1.1 GB",
              "10": "Al.Hayba.S01E01.1080p.NF.WEB-DL.DD+2.0.x264-cfandora",
              "11": ".mkv",
              "14": "45m:00s",
              type: "VIDEO",
            },
          ],
        },
      };
    }
    if (url.includes("api.torbox.app")) throw new Error("TorBox should not be called when Easynews has the episode");
    return {};
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    debrid: { torbox: "TB-NORMAL" },
  });
  const query = {
    type: "series" as const,
    title: "Al Hayba",
    year: 2017,
    season: 1,
    episode: 1,
    altTitles: ["The Prestige", "الهيبة"],
    includeAdult: true,
    arabicAudio: true,
  };
  const resolved = await resolveCandidate(config, nzb as never, query, {
    http,
    logger,
    baseUrl: "http://x",
  });
  assert.ok(terms.length > 0, JSON.stringify(terms));
  assert.match(
    resolved.url,
    /members\.easynews\.com\/dl\/auto\/443\/h-hayba\.mkv\/Al\.Hayba\.S01E01/,
    `Easynews fallback URL: ${resolved.url}; terms: ${JSON.stringify(terms)}`,
  );
  assert.ok(resolved.headers?.authorization, "Easynews auth stays server-side");
});

test("NZB stream and download cards carry the Usenet badge instead of TB/RD", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const http = fakeHttp((url) => {
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt0051390.json")) {
      return {
        json: {
          meta: { id: "tt0051390", type: "movie", name: "Cairo Station", year: "1958", runtime: "1h 17min" },
        },
      };
    }
    if (url.startsWith("https://nzbatlas.com/api")) {
      return {
        text: `<?xml version="1.0"?><rss version="2.0"><channel><item>
          <title>Cairo.Station.1958.1080p.AMZN.WEB-DL.DDP2.0.H.264-TEPES.mkv</title>
          <guid>cairo-atlas</guid>
          <link>https://nzbatlas.com/getnzb/cairo.nzb</link>
          <category>2000</category>
        </item></channel></rss>`,
      };
    }
    if (url.startsWith("https://members.easynews.com/")) return { json: { data: [] } };
    return { json: {}, text: "" };
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    newznab: [{ name: "nzbatlas", url: "https://nzbatlas.com/api", key: "KEY" }],
    torrent: {
      apibay: false,
      knaben: false,
      bitsearch: false,
      torrentscsv: false,
      yts: false,
      eztv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
    playback: { autoCache: false },
  });
  const result = await handleStream(config, "movie", "tt0051390", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  const play = result.streams.find(
    (stream) => stream.url?.includes("/p/") && /🛰 (?:Easynews|Usenet)/.test(stream.name),
  );
  const download = result.streams.find((stream) => stream.name === "Quantum ⬇");
  assert.ok(play, "the stream card is present and labelled Easynews/Usenet");
  assert.match(play.name, /🛰 Easynews/, "Easynews is the Usenet backend when configured");
  assert.ok(!/🛰 (?:RD|TB|OC)/.test(play.name), "no debrid provider badge on an NZB stream card");
  assert.ok(download, "the download card is present");
  assert.match(String(download.title), /🛰 Easynews/, "the download card is labelled Easynews too");
});

test("ArabP2P logs in, searches, downloads the torrent file and exposes its private tracker", async () => {
  const { createHash } = await import("node:crypto");
  const { arabp2pSource, parseTorrentFile, resetArabP2PSessionsForTests } = await import(
    "../src/sources/torrent/arabp2p.js"
  );
  const { trackersFromMagnet } = await import("../src/core/util.js");
  const bencode = (value: unknown): Buffer => {
    if (typeof value === "number") return Buffer.from(`i${value}e`);
    if (typeof value === "string") {
      const bytes = Buffer.from(value);
      return Buffer.concat([Buffer.from(`${bytes.length}:`), bytes]);
    }
    if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
    if (Array.isArray(value)) return Buffer.concat([Buffer.from("l"), ...value.map(bencode), Buffer.from("e")]);
    if (value && typeof value === "object") {
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return Buffer.concat([
        Buffer.from("d"),
        ...entries.flatMap(([key, item]) => [bencode(key), bencode(item)]),
        Buffer.from("e"),
      ]);
    }
    throw new Error("unsupported bencode value");
  };
  const info = bencode({ length: 2_000_000_000, name: "Cairo.Station.1958.1080p.mkv" });
  const hash = createHash("sha1").update(info).digest("hex");
  const tracker = "https://www.arabp2p.net/announce.php?passkey=PRIVATE123";
  const torrentBytes = Buffer.concat([
    Buffer.from("d8:announce"),
    bencode(tracker),
    Buffer.from("4:info"),
    info,
    Buffer.from("e"),
  ]);
  const parsedTorrent = parseTorrentFile(torrentBytes);
  assert.equal(parsedTorrent?.infoHash, hash);
  assert.deepEqual(parsedTorrent?.trackers, [tracker]);
  assert.equal(parsedTorrent?.size, 2_000_000_000);

  resetArabP2PSessionsForTests();
  const calls: Array<{ url: string; method: string; cookie?: string; body?: string }> = [];
  const loginPage = '<form action="index.php?page=login" method="post"><input name="uid"><input name="pwd"></form>';
  const searchHtml = `<table><tr><td><a href="index.php?page=torrent-details&amp;id=${hash}">Cairo.Station.1958.ARABIC.1080p.WEB-DL</a></td><td>2.00 GB</td></tr></table>`;
  const detailHtml = `<html><body><h1>Cairo.Station.1958.ARABIC.1080p.WEB-DL</h1><p>Seeders: 15</p><p>Leechers: 3</p><a href="download.php?id=${hash}&amp;f=cairo.torrent">تحميل التورنت</a></body></html>`;
  const http: HttpClient = {
    json: async () => {
      throw new Error("unexpected json");
    },
    text: async () => {
      throw new Error("unexpected text");
    },
    buffer: async (url, opts) => {
      calls.push({
        url,
        method: opts?.method ?? "GET",
        cookie: String((opts?.headers as Record<string, string> | undefined)?.cookie ?? ""),
      });
      if (url.includes("download.php")) return { data: torrentBytes, headers: new Headers(), status: 200 };
      throw new Error(`unexpected buffer ${url}`);
    },
    raw: async (url, opts = {}) => {
      const method = opts.method ?? "GET";
      calls.push({
        url,
        method,
        cookie: String((opts.headers as Record<string, string> | undefined)?.cookie ?? ""),
        ...(typeof opts.body === "string" ? { body: opts.body } : {}),
      });
      if (url.includes("page=login") && method === "GET") {
        const headers = new Headers();
        headers.append("set-cookie", "xbtit_sid=sid123; path=/; HttpOnly");
        return new Response(loginPage, { status: 200, headers });
      }
      if (url.includes("page=login") && method === "POST") {
        const headers = new Headers({ location: "index.php" });
        headers.append("set-cookie", "uid=42; path=/");
        headers.append("set-cookie", "pass=abc; path=/");
        return new Response("", { status: 302, headers });
      }
      if (url.includes("page=torrents")) return new Response(searchHtml, { status: 200 });
      if (url.includes("page=torrent-details")) return new Response(detailHtml, { status: 200 });
      return new Response("not found", { status: 404 });
    },
  };
  const config = normalizeConfig({ arabp2p: { username: "ap-user", password: "ap-pass" } });
  const rows = await arabp2pSource.search({ type: "movie", title: "Cairo Station", year: 1958 }, ctx(http, config), 5);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row?.infoHash, hash);
  assert.equal(row?.sourceLabel, "ArabP2P");
  assert.equal(row?.title, "Cairo.Station.1958.ARABIC.1080p.WEB-DL");
  assert.equal(row?.size, 2_000_000_000);
  assert.equal(row?.seeders, 15);
  assert.ok(
    trackersFromMagnet(row?.magnet).includes(tracker),
    "the downloaded .torrent announce URL (with passkey) is kept in the magnet",
  );
  const loginPost = calls.find((call) => call.method === "POST");
  assert.equal(loginPost?.body, "uid=ap-user&pwd=ap-pass");
  const searchCall = calls.find((call) => call.url.includes("page=torrents"));
  assert.match(searchCall?.cookie ?? "", /xbtit_sid=sid123/);
  assert.match(searchCall?.cookie ?? "", /uid=42/);
  const torrentCall = calls.find((call) => call.url.includes("download.php"));
  assert.match(torrentCall?.cookie ?? "", /pass=abc/);
});

test("ArabP2P caches torrent downloads and respects the daily download cap", async () => {
  const { createHash } = await import("node:crypto");
  const { arabp2pSource, resetArabP2PSessionsForTests } = await import("../src/sources/torrent/arabp2p.js");
  const bencode = (value: unknown): Buffer => {
    if (typeof value === "number") return Buffer.from(`i${value}e`);
    if (typeof value === "string") {
      const bytes = Buffer.from(value);
      return Buffer.concat([Buffer.from(`${bytes.length}:`), bytes]);
    }
    if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
    if (Array.isArray(value)) return Buffer.concat([Buffer.from("l"), ...value.map(bencode), Buffer.from("e")]);
    if (value && typeof value === "object") {
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return Buffer.concat([
        Buffer.from("d"),
        ...entries.flatMap(([key, item]) => [bencode(key), bencode(item)]),
        Buffer.from("e"),
      ]);
    }
    throw new Error("unsupported bencode value");
  };
  const info = bencode({ length: 2_000_000_000, name: "Cairo.Station.1958.1080p.mkv" });
  const hash = createHash("sha1").update(info).digest("hex");
  const torrentBytes = Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]);
  const loginPage = '<form action="index.php?page=login" method="post"><input name="uid"><input name="pwd"></form>';
  const searchHtml = `<table><tr>
    <td><a href="index.php?page=torrent-details&amp;id=12345">Cairo.Station.1958.ARABIC.1080p.WEB-DL</a></td>
    <td><a href="download.php?id=12345&amp;f=cairo.torrent">تحميل</a></td>
    <td>2.00 GB</td><td>Seeders: 15</td>
  </tr></table>`;
  const config = normalizeConfig({ arabp2p: { username: "ap-user", password: "ap-pass" } });
  resetArabP2PSessionsForTests();
  let downloads = 0;
  let downloadStatus = 200;
  const makeHttp = (): HttpClient => ({
    json: async () => {
      throw new Error("unexpected json");
    },
    text: async () => {
      throw new Error("unexpected text");
    },
    buffer: async (url) => {
      if (!url.includes("download.php")) throw new Error(`unexpected buffer ${url}`);
      downloads += 1;
      if (downloadStatus === 200) return { data: torrentBytes, headers: new Headers(), status: 200 };
      const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
      return {
        data: Buffer.from("<html><body>عفوا, وصلت للحد الاقصى لتحميل ملفات التورنت اليوم: 50 ملف.</body></html>"),
        headers,
        status: downloadStatus,
      };
    },
    raw: async (url, opts = {}) => {
      const method = opts.method ?? "GET";
      if (url.includes("page=login") && method === "GET") {
        const headers = new Headers();
        headers.append("set-cookie", "xbtit_sid=sid123; path=/; HttpOnly");
        return new Response(loginPage, { status: 200, headers });
      }
      if (url.includes("page=login") && method === "POST") {
        const headers = new Headers({ location: "index.php" });
        headers.append("set-cookie", "uid=42; path=/");
        return new Response("", { status: 302, headers });
      }
      if (url.includes("page=torrents")) return new Response(searchHtml, { status: 200 });
      return new Response("not found", { status: 404 });
    },
  });
  const query = { type: "movie" as const, title: "Cairo Station", year: 1958 };
  const first = await arabp2pSource.search(query, ctx(makeHttp(), config), 5);
  const second = await arabp2pSource.search(query, ctx(makeHttp(), config), 5);
  assert.equal(first[0]?.infoHash, hash);
  assert.equal(second[0]?.infoHash, hash);
  assert.equal(downloads, 1, "the torrent metadata is served from the cache on repeat searches");

  resetArabP2PSessionsForTests();
  downloadStatus = 429;
  downloads = 0;
  const blockedHttp = makeHttp();
  const blocked = await arabp2pSource.search(query, ctx(blockedHttp, config), 5);
  const blockedAgain = await arabp2pSource.search(query, ctx(blockedHttp, config), 5);
  assert.deepEqual(blocked, []);
  assert.deepEqual(blockedAgain, []);
  assert.equal(downloads, 1, "the daily cap is remembered instead of hammering download.php");
});

test("ArabP2P prefers the detail-page magnet over a quota-limited torrent download", async () => {
  const { arabp2pSource, resetArabP2PSessionsForTests } = await import("../src/sources/torrent/arabp2p.js");
  const { trackersFromMagnet } = await import("../src/core/util.js");
  resetArabP2PSessionsForTests();
  const hash = "a".repeat(40);
  const tracker = "https://www.arabp2p.net/announce.php?passkey=MAGNET123";
  const loginPage = '<form action="index.php?page=login" method="post"><input name="uid"><input name="pwd"></form>';
  const searchHtml = `<table><tr>
    <td><a href="index.php?page=torrent-details&amp;id=${hash}">Cairo.Station.1958.ARABIC.1080p.WEB-DL</a></td>
    <td><a href="download.php?id=${hash}&amp;f=cairo.torrent">تحميل</a></td>
    <td>2.00 GB</td><td>Seeders: 15</td>
  </tr></table>`;
  const detailHtml = `<html><body><h1>Cairo.Station.1958.ARABIC.1080p.WEB-DL</h1>
    <a href="magnet:?xt=urn:btih:${hash}&amp;dn=cairo&amp;tr=${encodeURIComponent(tracker)}">magnet</a>
    <a href="download.php?id=${hash}&amp;f=cairo.torrent">تحميل</a></body></html>`;
  let detailRequests = 0;
  const http: HttpClient = {
    json: async () => {
      throw new Error("unexpected json");
    },
    text: async () => {
      throw new Error("unexpected text");
    },
    buffer: async (url) => {
      throw new Error(`download.php must not be requested when the magnet is complete: ${url}`);
    },
    raw: async (url, opts = {}) => {
      const method = opts.method ?? "GET";
      if (url.includes("page=login") && method === "GET") {
        const headers = new Headers();
        headers.append("set-cookie", "xbtit_sid=sid123; path=/; HttpOnly");
        return new Response(loginPage, { status: 200, headers });
      }
      if (url.includes("page=login") && method === "POST") {
        const headers = new Headers({ location: "index.php" });
        headers.append("set-cookie", "uid=42; path=/");
        return new Response("", { status: 302, headers });
      }
      if (url.includes("page=torrents")) return new Response(searchHtml, { status: 200 });
      if (url.includes("page=torrent-details")) {
        detailRequests += 1;
        return new Response(detailHtml, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  };
  const config = normalizeConfig({ arabp2p: { username: "ap-user", password: "ap-pass" } });
  const query = { type: "movie" as const, title: "Cairo Station", year: 1958 };
  const first = await arabp2pSource.search(query, ctx(http, config), 5);
  const second = await arabp2pSource.search(query, ctx(http, config), 5);
  assert.equal(first[0]?.infoHash, hash);
  assert.ok(trackersFromMagnet(first[0]?.magnet).includes(tracker));
  assert.equal(second[0]?.infoHash, hash);
  assert.equal(detailRequests, 1, "the detail magnet is cached like a downloaded torrent");
});

test("ArabP2P credentials are masked on sealed links and appear in Configure", async () => {
  const { maskSecrets, restoreSecrets } = await import("../src/core/sealed-config.js");
  const { withoutCredentials } = await import("../src/core/config.js");
  const { configurePage } = await import("../src/server/pages.js");
  const config = normalizeConfig({ arabp2p: { username: "ap-user", password: "ap-secret" } });
  const masked = maskSecrets(config);
  assert.ok(!JSON.stringify(masked).includes("ap-secret"));
  assert.equal(restoreSecrets(masked, config).arabp2p?.password, "ap-secret");
  assert.equal(withoutCredentials(config).arabp2p, undefined);
  const page = configurePage(config, "https://qntm.sh");
  assert.match(page, /id="arabp2pUser"/);
  assert.match(page, /id="arabp2pPass"/);
});

test("Easynews credentials follow the key-sharing rules", async () => {
  const { withoutCredentials } = await import("../src/core/config.js");
  const env = normalizeConfig({ easynews: { username: "op", password: "oppass" } });
  assert.equal(withoutCredentials(env).easynews, undefined);
  assert.equal(normalizeConfig({ easynews: { username: "only-user" } }).easynews, undefined);
});

test("Trakt and MDBList lists become catalogs with the user's own keys", async () => {
  const { parseListRef, clearListCache } = await import("../src/meta/lists.js");
  const { buildManifest } = await import("../src/addon/manifest.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { withoutCredentials } = await import("../src/core/config.js");
  clearListCache();
  assert.equal(
    parseListRef("trakt", "https://trakt.tv/users/sean/lists/weekend-picks?sort=rank"),
    "sean/weekend-picks",
  );
  assert.equal(parseListRef("trakt", "trakt.tv/users/sean/watchlist"), "sean/watchlist");
  assert.equal(
    parseListRef("mdblist", "https://mdblist.com/lists/linaspurinis/top-watched-movies-of-the-week"),
    "linaspurinis/top-watched-movies-of-the-week",
  );
  assert.equal(parseListRef("mdblist", "12345"), "12345");
  assert.equal(parseListRef("trakt", "not a list"), undefined);

  let traktHeaders: Record<string, string> = {};
  const http = fakeHttp((url, opts) => {
    if (url.startsWith("https://api.trakt.tv/users/sean/lists/weekend-picks/items/movie,show")) {
      traktHeaders = opts?.headers as Record<string, string>;
      return {
        json: [
          { type: "movie", movie: { title: "Dune", year: 2021, ids: { imdb: "tt1160419" } } },
          { type: "show", show: { title: "Severance", year: 2022, ids: { imdb: "tt11280740" } } },
          { type: "movie", movie: { title: "No id", ids: {} } },
        ],
      };
    }
    if (url.startsWith("https://api.mdblist.com/lists/someone/top/items")) {
      assert.ok(url.includes("apikey=MDBKEY"));
      return { json: { movies: [{ imdb_id: "tt0133093", title: "The Matrix", release_year: 1999 }], shows: [] } };
    }
    return {};
  });
  const config = normalizeConfig({
    lists: [
      { source: "trakt", id: "https://trakt.tv/users/sean/lists/weekend-picks", name: "Weekend" },
      { source: "mdblist", id: "someone/top" },
      { source: "trakt", id: "bogus" },
    ],
    listKeys: { trakt: "CLIENT", mdblist: "MDBKEY" },
  });
  assert.equal(config.lists?.length, 2);
  const manifest = buildManifest("http://x", config);
  const listCatalogs = manifest.catalogs.filter((c) => c.id.startsWith("quantum-list-"));
  assert.deepEqual(
    listCatalogs.map((c) => `${c.type}:${c.id}:${c.name}`),
    [
      "movie:quantum-list-0:Weekend",
      "series:quantum-list-0:Weekend",
      "movie:quantum-list-1:Top",
      "series:quantum-list-1:Top",
    ],
  );
  const deps = { http, logger, baseUrl: "http://x" };
  const movies = await handleCatalog(config, "movie", "quantum-list-0", {}, deps);
  assert.deepEqual(
    movies.metas.map((m) => m.id),
    ["tt1160419"],
  );
  assert.equal(traktHeaders["trakt-api-key"], "CLIENT");
  const shows = await handleCatalog(config, "series", "quantum-list-0", {}, deps);
  assert.deepEqual(
    shows.metas.map((m) => m.name),
    ["Severance"],
  );
  const mdb = await handleCatalog(config, "movie", "quantum-list-1", {}, deps);
  assert.equal(mdb.metas[0]?.id, "tt0133093");

  // Without a key the row is not offered; operator keys are never lent.
  assert.equal(
    buildManifest("http://x", normalizeConfig({ lists: config.lists })).catalogs.some((c) =>
      c.id.startsWith("quantum-list-"),
    ),
    false,
  );
  assert.equal(withoutCredentials(config).listKeys, undefined);
});

test("YTS uses its new API base and falls back when one is down", async () => {
  const { ytsSource, resetYtsBaseForTests, YTS_BASES } = await import("../src/sources/torrent/yts.js");
  resetYtsBaseForTests();
  assert.equal(YTS_BASES[0], "https://movies-api.accel.li");
  const asked: string[] = [];
  const movies = {
    status: "ok",
    data: {
      movies: [
        {
          title: "The Matrix",
          year: 1999,
          imdb_code: "tt0133093",
          torrents: [{ hash: "363BC6C5A0B7F1C0E0F3B5A5C1D2E3F4A5B6C7D8", quality: "1080p", type: "bluray", seeds: 90 }],
        },
      ],
    },
  };
  const http = fakeHttp((url) => {
    asked.push(new URL(url).host);
    if (url.startsWith("https://movies-api.accel.li/")) throw new Error("connect ECONNREFUSED");
    return { json: movies };
  });
  const ctx = { config: normalizeConfig({}), http, logger, baseUrl: "https://q.example" } as unknown as Parameters<
    typeof ytsSource.search
  >[1];
  const query = { type: "movie" as const, title: "The Matrix", year: 1999, imdbId: "tt0133093" };
  const first = await ytsSource.search(query, ctx, 10);
  assert.ok(first.length >= 1);
  assert.deepEqual(asked, ["movies-api.accel.li", "yts.pw"]);
  asked.length = 0;
  await ytsSource.search(query, ctx, 10);
  assert.deepEqual(asked, ["yts.pw"], "the working base is remembered");
  resetYtsBaseForTests();
});

test("EZTV asks its new home first and falls back to the old domain", async () => {
  const { eztvSource, resetEztvBaseForTests, EZTV_BASES } = await import("../src/sources/torrent/eztv.js");
  resetEztvBaseForTests();
  assert.equal(EZTV_BASES[0], "https://eztvx.to");
  const asked: string[] = [];
  const http = fakeHttp((url) => {
    asked.push(new URL(url).host);
    if (url.startsWith("https://eztvx.to/")) throw new Error("fetch failed");
    return {
      json: {
        torrents: [
          {
            hash: "3dfae0b4ba64205215d59168fc43e0ee738e7411",
            title: "The Office US S02E01 720p",
            season: "2",
            episode: "1",
            seeds: 9,
          },
        ],
      },
    };
  });
  const ctx = { config: normalizeConfig({}), http, logger, baseUrl: "https://q.example" } as unknown as Parameters<
    typeof eztvSource.search
  >[1];
  const found = await eztvSource.search(
    { type: "series", title: "The Office", imdbId: "tt0386676", season: 2, episode: 1 },
    ctx,
    10,
  );
  assert.equal(found.length, 1);
  assert.deepEqual(asked, ["eztvx.to", "eztv.re"]);
  resetEztvBaseForTests();
});

test("audit follow-ups: bad list escapes, bounded pacer, Offcloud key check sends the key", async () => {
  const { parseListRef } = await import("../src/meta/lists.js");
  assert.equal(parseListRef("trakt", "sean/%E0%A4%A"), undefined, "a stray % is an invalid list, not a crash");
  assert.doesNotThrow(() => normalizeConfig({ v: 1, lists: [{ source: "trakt", id: "a/%zz" }] }));

  const { pace, pacerSizeForTests, resetPacersForTests } = await import("../src/core/pacer.js");
  resetPacersForTests();
  for (let i = 0; i < 5_100; i++) await pace(`key-${i}`, 0);
  assert.ok(pacerSizeForTests() <= 5_000, `pacer holds ${pacerSizeForTests()} accounts`);
  resetPacersForTests();

  const { checkDebridKeys } = await import("../src/debrid/account.js");
  let offcloudUrl = "";
  let offcloudInit: { method?: string; body?: string } | undefined;
  const http = {
    raw: async (url: string, init?: { method?: string; body?: string }) => {
      offcloudUrl = url;
      offcloudInit = init;
      return new Response("[]", { status: 200 });
    },
  } as unknown as HttpClient;
  const result = await checkDebridKeys({ offcloud: "oc-key" }, http);
  assert.equal(result.offcloud?.ok, true);
  assert.equal(new URL(offcloudUrl).searchParams.get("key"), "oc-key");
  assert.equal(new URL(offcloudUrl).pathname, "/api/cache", "uses the documented read-only endpoint");
  assert.equal(offcloudInit?.method, "POST");
  assert.match(String(offcloudInit?.body), /hashes%5B%5D=/);
});

test("Offcloud POST calls send form variables, as its API documents", async () => {
  const { offcloudProvider } = await import("../src/debrid/offcloud.js");
  let seen: { url: string; opts: { method?: string; headers?: Record<string, string>; body?: string } } | undefined;
  const http = {
    json: async (url: string, opts: { method?: string; headers?: Record<string, string>; body?: string }) => {
      seen = { url, opts };
      return { requestId: "r1", status: "created" };
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  await offcloudProvider.warm?.(
    {
      key: "t:" + "a".repeat(40),
      title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
      parsed: parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GRP"),
      protocol: "torrent",
      sourceId: "test",
      sourceLabel: "Test",
      infoHash: "a".repeat(40),
    },
    { http, logger, key: "oc-key", baseUrl: "https://qntm.sh" } as never,
  );
  assert.ok(seen?.url.includes("/api/cloud?key=oc-key"));
  assert.equal(seen?.opts.method, "POST");
  assert.equal(seen?.opts.headers?.["content-type"], "application/x-www-form-urlencoded");
  assert.match(String(seen?.opts.body), /^url=magnet/);
});

test("Newznab and BitSearch paginate when more results are requested", async () => {
  const nzbUrl = "https://nzb.life/get/";
  const nzbSeen: string[] = [];
  const nzbHttp = fakeHttp((url) => {
    nzbSeen.push(url);
    const offset = Number(new URL(url).searchParams.get("offset") ?? "0");
    const count = offset === 0 ? 100 : 20;
    const items = Array.from({ length: count }, (_, i) => {
      const n = offset + i + 1;
      return `<item><title>Show.S01E${String(n).padStart(3, "0")}.1080p.WEB.x264-GRP</title><guid>g-${n}</guid><link>${nzbUrl}${n}</link><category>5000</category></item>`;
    }).join("");
    return {
      text: `<rss version="2.0"><channel>${items}</channel></rss>`,
    };
  });
  const source = createNewznabSource({ name: "nzb.life", url: "https://nzb.life/api", key: "KEY" });
  const rows = await source.search({ type: "series", title: "Show", season: 1 }, ctx(nzbHttp), 120);
  assert.equal(rows.length, 120);
  assert.ok(
    nzbSeen.some((url) => url.includes("offset=100")),
    "second page requested",
  );

  const { bitsearchSource } = await import("../src/sources/torrent/bitsearch.js");
  const bitSeen: string[] = [];
  const bitHttp = fakeHttp((url) => {
    bitSeen.push(url);
    const page = Number(new URL(url).searchParams.get("page") ?? "1");
    const rows =
      page <= 2
        ? [1, 2].map((n) => ({
            infohash: String(page * 2 + n).padStart(40, "a"),
            title: `The.Matrix.1999.1080p.BluRay.Part${page}${n}`,
            category: "2",
            seeders: "10",
            size: "1000000000",
          }))
        : [];
    return { json: { success: true, results: rows } };
  });
  const found = await bitsearchSource.search({ type: "movie", title: "The Matrix" }, ctx(bitHttp), 5);
  assert.equal(found.length, 4);
  assert.ok(
    bitSeen.some((url) => url.includes("page=2")),
    "next BitSearch page requested",
  );
});

test("bitsearch source maps infohashes and keeps adult categories apart", async () => {
  const { bitsearchSource } = await import("../src/sources/torrent/bitsearch.js");
  let seenUrl = "";
  const http = fakeHttp((url) => {
    seenUrl = url;
    return {
      json: {
        success: true,
        results: [
          {
            infohash: "A".repeat(40),
            title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
            size: "2000000000",
            category: "2",
            seeders: "120",
            leechers: "4",
            updatedAt: "2026-12-01T00:00:00Z",
          },
          {
            infohash: "b".repeat(40),
            title: "Brazzers Scene 1080p",
            size: "1500000000",
            category: "10",
            seeders: "50",
          },
          {
            infohash: "c".repeat(40),
            title: "Matrix Reloaded 2003",
            size: "None",
            category: "1",
            seeders: "None",
          },
        ],
      },
    };
  });
  const rows = await bitsearchSource.search({ type: "movie", title: "The Matrix", year: 1999 }, ctx(http), 5);
  assert.match(seenUrl, /bitsearch\.eu\/api\/v1\/search\?q=The%20Matrix%201999/);
  assert.match(seenUrl, /sort=seeders/);
  assert.deepEqual(
    rows.map((row) => row.infoHash),
    ["a".repeat(40), "c".repeat(40)],
    "the XXX category stays out of an ordinary query, and string numbers parse",
  );
  assert.equal(rows[0]?.parsed.quality, "1080p");
  assert.equal(rows[0]?.seeders, 120);
  assert.equal(rows[0]?.size, 2_000_000_000);
  assert.equal(rows[1]?.size, undefined, '"None" does not become zero');

  const adult = await bitsearchSource.search({ type: "movie", title: "brazzers", adult: true }, ctx(http), 5);
  assert.deepEqual(
    adult.map((row) => row.infoHash),
    ["b".repeat(40)],
    "adult queries take the XXX category and nothing else",
  );

  const off = ctx(http, normalizeConfig({ torrent: { bitsearch: false } }));
  assert.deepEqual(await bitsearchSource.search({ type: "movie", title: "The Matrix" }, off, 5), []);
});
