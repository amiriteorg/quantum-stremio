import assert from "node:assert/strict";
import { setImageHostResolverForTests } from "../src/core/images.js";
import { beforeEach, test } from "node:test";
import type { HttpClient, HttpOptions } from "../src/core/http.js";
import { createLogger } from "../src/core/logger.js";
import { normalizeConfig } from "../src/core/config.js";
import { packReleaseMeta, unpackReleaseMeta } from "../src/addon/ids.js";
import {
  hosterHasLogin,
  hosterIdForUrl,
  hosterPlayable,
  hosterUnlockers,
  extractHosterLinks,
  resolveHoster,
  resetHosterCachesForTests,
} from "../src/sources/hosters/index.js";
import { refreshDebridHosts, resetDebridHosts } from "../src/sources/hosters/debrid-hosts.js";
import { resetHosterDebridStateForTests, unrestrictWithDebrid } from "../src/debrid/index.js";
import { itemCandidates, parseFeed } from "../src/sources/files/rss.js";
import { parseSearchPage, pornddSource } from "../src/sources/files/porndd.js";
import { bestMediaUrl, mediaUrlsFromHtml } from "../src/sources/hosters/scrape.js";
import { queryMatches } from "../src/core/title.js";
import { extractPageEntries } from "../src/sources/files/indexer.js";
import { DEFAULT_DORKS, DORK_POOL, extractHosterUrls, runDork } from "../src/sources/files/discovery.js";
import {
  isIndexableFileUrl,
  mergeFileIndex,
  normalizeFileUrl,
  parseFileIndex,
  searchFileIndex,
} from "../src/sources/files/index-store.js";
import type { SourceContext } from "../src/sources/types.js";

const logger = createLogger({ module: "test" });

beforeEach(() => {
  resetHosterCachesForTests();
  resetHosterDebridStateForTests();
});

// Image fetches never touch real DNS in tests: every host resolves to a public documentation address.
setImageHostResolverForTests(async () => ["203.0.113.10"]);

function fakeHttp(handler: (url: string) => { json?: unknown; text?: string }): HttpClient {
  const text = async (url: string) => ({
    status: 200,
    headers: new Headers(),
    body: handler(url).text ?? JSON.stringify(handler(url).json ?? {}),
    url,
  });
  return {
    json: async <T>(url: string, _opts?: HttpOptions): Promise<T> => {
      const result = handler(url);
      if (result.json === undefined) throw new Error(`unexpected json: ${url}`);
      return result.json as T;
    },
    text,
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string) => new Response(handler(url).text ?? "{}", { status: 200 }),
  };
}

const ctx = (http: HttpClient): SourceContext => ({
  config: normalizeConfig({}),
  http,
  logger,
  baseUrl: "https://qntm.sh",
});

test("recognises the supported file hosters", () => {
  assert.equal(hosterIdForUrl("https://filejoker.net/abc123xyz/video.mp4"), "filejoker");
  assert.equal(hosterIdForUrl("https://k2s.cc/file/abc123"), "keep2share");
  assert.equal(hosterIdForUrl("https://tezfiles.com/file/abc123"), "tezfiles");
  assert.equal(hosterIdForUrl("https://gofile.io/d/AbC123"), "gofile");
  assert.equal(hosterIdForUrl("https://bunkr.si/v/abc"), "bunkr");
  assert.equal(hosterIdForUrl("https://turbo.cr/abc123"), "turbo");
  assert.equal(hosterIdForUrl("https://porndd.com/video/1/abc/"), "porndd");
  assert.equal(hosterIdForUrl("https://example.com/video"), undefined);
  // The wider host set Real-Debrid / TorBox / AllDebrid unlock, plus their common aliases.
  assert.equal(hosterIdForUrl("https://mega.nz/file/AbC#key"), "mega");
  assert.equal(hosterIdForUrl("https://mega.io/file/AbC"), "mega");
  assert.equal(hosterIdForUrl("https://clicknupload.me/abcdef123456"), "clicknupload");
  assert.equal(hosterIdForUrl("https://filer.net/file/abc"), "filer");
  assert.equal(hosterIdForUrl("https://dropbox.com/s/abc/Scene.mp4"), "dropbox");
  assert.equal(hosterIdForUrl("https://drive.google.com/file/d/abc/view"), "gdrive");
  assert.equal(hosterIdForUrl("https://isra.cloud/abc"), "isracloud");
  assert.equal(hosterIdForUrl("https://rapidgator.asia/file/abc"), "rapidgator");
  assert.equal(hosterIdForUrl("https://dfichiers.com/abc"), "1fichier");
  assert.equal(hosterIdForUrl("https://hitf.cc/abc"), "hitfile");
  assert.equal(hosterIdForUrl("https://turbobit.cloud/abc"), "turbobit");
  assert.equal(hosterIdForUrl("https://torbobit.net/abc"), "turbobit");
  assert.equal(hosterIdForUrl("https://worldbytez.xyz/abc"), "worldbytez");
  assert.equal(hosterIdForUrl("https://pixeldrain.dev/u/AbCd1234"), "pixeldrain");
  assert.equal(hosterIdForUrl("https://bunkr.pk/v/abc"), "bunkr");
  assert.equal(hosterIdForUrl("https://strcloud.in/abc"), "streamtape");
  assert.equal(hosterIdForUrl("https://mixdrop.ag/abc"), "mixdrop");
  assert.equal(hosterIdForUrl("https://4shared.com/video/abc"), "4shared");
});

test("extracts and dedupes hoster links from forum text", () => {
  const text = `
    <div>Download: <a href="https://filejoker.net/abc123xyz/Scene.1080p.mp4">FileJoker</a></div>
    <div>Mirror <a href="https://k2s.cc/file/xyz789">K2S</a> and https://gofile.io/d/AbC123</div>
    <div>Same: https://gofile.io/d/AbC123</div>
    <a href="https://bunkr.si/v/abc">Bunkr</a>
  `;
  const links = extractHosterLinks(text);
  assert.deepEqual(
    links.map((link) => link.hoster),
    ["filejoker", "keep2share", "gofile", "bunkr"],
  );
  assert.equal(links[0]?.url, "https://filejoker.net/abc123xyz/Scene.1080p.mp4");
});

test("extracts the wider debrid host set and keeps Mega's key fragment", () => {
  const text = `
    <a href="https://mega.nz/file/AbCdEf123#SecretKey456">MEGA</a>
    <a href="https://clicknupload.me/abc123def456/Scene.1080p.mkv">ClicknUpload</a>
    <a href="https://filer.net/file/xyz789/Scene.mp4">Filer</a>
    <a href="https://dropbox.com/s/abc123/Scene.1080p.mkv?dl=0">Dropbox</a>
  `;
  const links = extractHosterLinks(text);
  assert.deepEqual(
    links.map((link) => link.hoster),
    ["mega", "clicknupload", "filer", "dropbox"],
  );
  assert.equal(links[0]?.url, "https://mega.nz/file/AbCdEf123#SecretKey456");
  // Mega needs the fragment to decrypt; other hosts drop tracking fragments.
  assert.equal(
    normalizeFileUrl("https://mega.nz/file/AbCdEf123#SecretKey456"),
    "https://mega.nz/file/AbCdEf123#SecretKey456",
  );
  assert.equal(normalizeFileUrl("https://filer.net/file/xyz789#top"), "https://filer.net/file/xyz789");
  assert.equal(isIndexableFileUrl("https://mega.nz/file/AbCdEf123#SecretKey456"), true);
  assert.equal(isIndexableFileUrl("https://mega.nz/"), false);
  assert.equal(isIndexableFileUrl("https://drive.google.com/file/d/AbCdEf123/view"), true);
  assert.equal(isIndexableFileUrl("https://docs.google.com/document/d/abc/edit"), false);
  assert.equal(isIndexableFileUrl("https://dropbox.com/s/abc123/Scene.mkv"), true);
  assert.equal(isIndexableFileUrl("https://filer.net/file/xyz789/Scene.mp4"), true);
  assert.equal(isIndexableFileUrl("https://clicknupload.me/abc123def456/Scene.1080p.mkv"), true);
});

test("parses RSS items into direct and hoster candidates", () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
    <item>
      <title>Lena Paul - Scene Name</title>
      <link>https://example.com/post/1</link>
      <pubDate>Fri, 11 Dec 2026 23:02:03 +0200</pubDate>
      <description><![CDATA[<p>1080p <a href="https://filejoker.net/abcdef12345/Lena.Paul.1080p.mp4">FileJoker</a></p>]]></description>
      <enclosure url="https://cdn.example.com/Lena.Paul.1080p.mp4" type="video/mp4"/>
    </item>
  </channel></rss>`;
  const items = parseFeed(xml);
  assert.equal(items.length, 1);
  const feed = { name: "Test feed", url: "https://example.com/rss", adult: true };
  const candidates = itemCandidates(items[0]!, feed, { type: "movie", title: "Lena Paul", adult: true });
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0]?.direct, true);
  assert.equal(candidates[0]?.webUrl, "https://cdn.example.com/Lena.Paul.1080p.mp4");
  assert.equal(candidates[1]?.hoster, "filejoker");
  assert.equal(candidates[1]?.adult, true);
});

test("packed leak releases keep the hoster", () => {
  const candidate = {
    key: "web:https://gofile.io/d/AbC123",
    title: "Test Scene",
    parsed: { title: "Test Scene", cleanTitle: "Test Scene", adult: true },
    protocol: "web" as const,
    sourceId: "smg",
    sourceLabel: "GoFile · SMG",
    webUrl: "https://gofile.io/d/AbC123",
    webExtractor: "gofile",
    hoster: "gofile",
    adult: true,
    performers: ["Alex"],
    site: "Studio",
    tags: ["Tag One"],
  };
  const unpacked = unpackReleaseMeta(packReleaseMeta(candidate));
  assert.equal(unpacked?.hoster, "gofile");
  assert.equal(unpacked?.webUrl, "https://gofile.io/d/AbC123");
  assert.equal(unpacked?.protocol, "web");
  assert.deepEqual(unpacked?.performers, ["Alex"]);
  assert.equal(unpacked?.site, "Studio");
  assert.deepEqual(unpacked?.tags, ["Tag One"]);
});

test("porndd search parses KVS result cards", async () => {
  const html = `<div class="list-videos"><div class="item">
    <a href="https://porndd.com/video/2194/little-clover-naughty-test/" title="Little Clover - Naughty Test">
      <div class="img"><img data-original="https://porndd.com/contents/1.jpg"/></div>
    </a></div></div>`;
  const items = parseSearchPage(html);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, "Little Clover - Naughty Test");
  assert.equal(items[0]?.poster, "https://porndd.com/contents/1.jpg");

  const http = fakeHttp(() => ({ text: html }));
  const candidates = await pornddSource.search({ type: "movie", title: "Little Clover", adult: true }, ctx(http), 10);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.hoster, "porndd");
});

test("PornDD catalog rows carry the PornDD site tag", async () => {
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const html = `<div class="list-videos"><div class="item"><a href="https://porndd.com/video/1/lena-paul-scene/" title="Lena Paul - Scene"><div class="duration">10:00</div></a></div></div>`;
  const config = normalizeConfig({ adult: { enabled: true, web: { enabled: false } }, files: { enabled: true } });
  const result = await handleCatalog(
    config,
    "movie",
    "quantum-adult",
    { search: "Lena Paul" },
    {
      http: fakeHttp((url) => (url.includes("porndd.com") ? { text: html } : { json: {}, text: "" })),
      logger,
      baseUrl: "https://qntm.sh",
    },
  );
  const row = result.metas.find((meta) => meta.name === "Lena Paul - Scene");
  assert.ok(row, "the PornDD result is listed");
  assert.ok(row?.genres?.includes("PornDD"), "its card is tagged with the tube site");
});

test("porndd search drops loose results that do not mention the requested actress", async () => {
  const html = `<div class="list-videos">
    <div class="item"><a href="https://porndd.com/video/1/lena-paul-scene/" title="Lena Paul - Scene"><div class="duration">10:00</div></a></div>
    <div class="item"><a href="https://porndd.com/video/2/compilation-asmr/" title="Compilation - ASMR &amp; ASS"><div class="duration">1:03:21</div></a></div>
    <div class="item"><a href="https://porndd.com/video/3/lena-love-other/" title="Lena Love - Something Else"><div class="duration">5:00</div></a></div>
  </div>`;
  const http = fakeHttp(() => ({ text: html }));
  const candidates = await pornddSource.search({ type: "movie", title: "Lena Paul", adult: true }, ctx(http), 10);
  assert.deepEqual(
    candidates.map((candidate) => candidate.title),
    ["Lena Paul - Scene"],
  );
  assert.equal(candidates[0]?.durationMinutes, 10);
  assert.equal(
    parseSearchPage('<a href="https://porndd.com/video/9/x/" title="Long"></a><div class="duration">1:03:21</div>')[0]
      ?.durationMinutes,
    63,
  );
});

test("queryMatches requires the whole short query, not one shared word", () => {
  assert.equal(queryMatches("Lena Paul", ["Lena Paul - Scene"]), true);
  assert.equal(queryMatches("Lena Paul", ["Lena Love - Scene"]), false);
  assert.equal(queryMatches("Lena Paul", ["Compilation - ASMR"]), false);
  assert.equal(queryMatches("Lena Paul", ["Some Title", "Lena Paul"]), true, "performers/tags count");
  assert.equal(queryMatches("Big Tits", ["Anal Scene", "Big Tits"]), true);
  assert.equal(queryMatches("Lena Paul anal", ["Lena Paul - Anal Fun"]), true);
});

test("KVS flashvars pick the highest quality video and keep its access token", () => {
  const html = `<script>
    var flashvars = {
      event_reporting2: 'https://porndd.com/get_file/0/stats.mp4/?v-acctoken=BAD',
      video_url: 'https://porndd.com/get_file/0/v480.mp4/?v-acctoken=TOKEN480',
      video_url_text: '480p',
      video_alt_url: 'https://porndd.com/get_file/0/v720.mp4/?v-acctoken=TOKEN720',
      video_alt_url_text: '720p',
      video_alt_url2: 'https://porndd.com/get_file/0/v1080.mp4/?v-acctoken=TOKEN1080',
      video_alt_url2_text: '1080p',
      preview_url1: 'https://porndd.com/contents/preview.mp4.jpg'
    };
  </script>`;
  const best = bestMediaUrl(html);
  assert.equal(best?.url, "https://porndd.com/get_file/0/v1080.mp4/?v-acctoken=TOKEN1080");
  assert.equal(best?.hls, false);
  const urls = mediaUrlsFromHtml(html);
  assert.ok(!urls.some((url) => url.includes("preview.mp4.jpg")), "mp4-named thumbnails are not videos");
  assert.ok(best?.url.includes("TOKEN1080"), "the KVS video wins over other media in the markup");
});

test("config normalizes file search and hoster credentials", () => {
  const config = normalizeConfig({
    files: {
      porndd: false,
      smgCookie: "xf_session=abc",
      smgForums: [155, 20],
      feeds: [{ name: "Feed", url: "https://example.com/rss", adult: true }],
      hosters: {
        filejoker: { apiKey: "fj-key", user: "me@example.com", password: "fj-pass" },
        keep2share: { user: "me", password: "secret" },
        gofile: { token: "gf" },
      },
    },
  });
  assert.equal(config.files?.porndd, false);
  assert.equal(config.files?.smgCookie, "xf_session=abc");
  assert.deepEqual(config.files?.smgForums, [155, 20]);
  assert.equal(config.files?.feeds?.[0]?.adult, true);
  assert.equal(config.files?.hosters?.filejoker?.apiKey, "fj-key");
  assert.equal(config.files?.hosters?.filejoker?.user, "me@example.com");
  assert.equal(config.files?.hosters?.filejoker?.password, "fj-pass");
  assert.equal(config.files?.hosters?.keep2share?.password, "secret");
});

test("debrid unrestricts premium file-host links", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("/unrestrict/link")) {
      return {
        json: {
          download: "https://cdn.real-debrid.example/Lena.Paul.1080p.mp4",
          filename: "Lena.Paul.1080p.mp4",
          filesize: 1234,
        },
      };
    }
    return {};
  });
  const config = normalizeConfig({ debrid: { realdebrid: "rd-key" } });
  const resolved = await unrestrictWithDebrid("https://filejoker.net/abcdefgh/Lena.Paul.1080p.mp4", config, {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.equal(resolved?.url, "https://cdn.real-debrid.example/Lena.Paul.1080p.mp4");
  assert.equal(resolved?.filename, "Lena.Paul.1080p.mp4");
  assert.equal(resolved?.size, 1234);
  assert.equal(resolved?.provider, "realdebrid");
});

test("a debrid that fails a host is tried last for the next link on that host", async () => {
  let torboxCalls = 0;
  let realDebridCalls = 0;
  const http = {
    json: async (url: string) => {
      if (url.includes("torbox.app")) {
        torboxCalls += 1;
        throw new Error("TorBox web download unavailable");
      }
      if (url.includes("real-debrid.com")) {
        realDebridCalls += 1;
        return { download: `https://cdn.rd.example/Scene-${realDebridCalls}.mp4`, filename: "Scene.mp4" };
      }
      return {};
    },
  } as never;
  const config = normalizeConfig({
    debrid: { torbox: "TB", realdebrid: "RD" },
    debridOrder: ["torbox", "realdebrid"],
  });
  const ctx = { http, logger, baseUrl: "https://qntm.sh" };
  const first = await unrestrictWithDebrid("https://filer.net/file/one/Scene.mp4", config, ctx);
  const second = await unrestrictWithDebrid("https://filer.net/file/two/Scene.mp4", config, ctx);
  assert.equal(first?.provider, "realdebrid");
  assert.equal(second?.provider, "realdebrid");
  assert.equal(torboxCalls, 1, "the failed provider is not retried first on the same host");
  assert.equal(realDebridCalls, 2);
});

test("TorBox web downloads unlock the wider hosts, including GoFile without a token", async () => {
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    seen.push(url);
    if (url.includes("/webdl/createwebdownload")) return { json: { success: true, data: { webdownload_id: 9 } } };
    if (url.includes("/webdl/mylist")) {
      return {
        json: {
          success: true,
          data: {
            download_state: "completed",
            download_present: true,
            files: [{ id: 3, name: "Scene.1080p.mp4", size: 4321 }],
          },
        },
      };
    }
    if (url.includes("/webdl/requestdl"))
      return { json: { success: true, data: "https://cdn.torbox.example/Scene.mp4" } };
    return { text: "<html></html>" };
  });
  const config = normalizeConfig({ v: 1, debrid: { torbox: "tb-key" } });

  const gofile = await resolveHoster("https://gofile.io/d/NoToken1", { http, config, logger });
  assert.equal(gofile?.url, "https://cdn.torbox.example/Scene.mp4", "TorBox lists GoFile and needs no GoFile token");
  assert.ok(seen.some((url) => url.includes("/webdl/createwebdownload")));

  // The same path opens a wider host such as Filer.net or Mega through TorBox.
  const filer = await unrestrictWithDebrid("https://filer.net/file/xyz789/Scene.mp4", config, {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.equal(filer?.provider, "torbox");
  assert.equal(filer?.url, "https://cdn.torbox.example/Scene.mp4");
});

test("resolveHoster opens a host through the debrid that lists it", async () => {
  let rdCalls = 0;
  const http = fakeHttp((url) => {
    if (url.includes("/unrestrict/link")) {
      rdCalls += 1;
      return { json: { download: "https://cdn.real-debrid.example/Scene.mp4", filename: "Scene.mp4" } };
    }
    return { text: "<html><title>Keep2Share</title></html>" };
  });
  const config = normalizeConfig({ debrid: { realdebrid: "rd-key" } });
  const resolved = await resolveHoster("https://keep2share.cc/file/abcdefgh/Scene.mp4", {
    http,
    config,
    logger,
  });
  assert.equal(resolved?.url, "https://cdn.real-debrid.example/Scene.mp4");
  assert.equal(resolved?.filename, "Scene.mp4");
  assert.equal(rdCalls, 1);
});

test("FileJoker opens through the account login first and never asks debrids that do not list it", async () => {
  let rdCalls = 0;
  let filejokerPageFetches = 0;
  const http = fakeHttp((url) => {
    if (url.includes("/unrestrict/link")) {
      rdCalls += 1;
      return { json: { download: "https://cdn.real-debrid.example/wrong.mp4" } };
    }
    if (url === "https://filejoker.net/login") {
      return {
        text: `<form action="/login" method="post"><input name="op" value="login"><input name="email"><input name="password"></form>`,
      };
    }
    if (url.includes("filejoker.net/abcdefgh/Scene.mp4")) {
      filejokerPageFetches += 1;
      return {
        text: `<html><body><a href="https://s12.filejoker.net/x1/Scene.mp4" id="downloadbtn">Download</a></body></html>`,
      };
    }
    return { text: "" };
  });
  const config = normalizeConfig({
    debrid: { realdebrid: "rd-key" },
    files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
  });
  const resolved = await resolveHoster("https://filejoker.net/abcdefgh/Scene.mp4", { http, config, logger });
  assert.equal(resolved?.url, "https://s12.filejoker.net/x1/Scene.mp4", "the account login wins over debrid fallbacks");
  assert.equal(rdCalls, 0, "Real-Debrid does not list FileJoker: it is never even called");
  assert.ok(filejokerPageFetches >= 1);
});

test("a failed hoster resolve is not cached", async () => {
  let calls = 0;
  const http = fakeHttp((url) => {
    calls += 1;
    if (url === "https://filejoker.net/login") {
      return { text: `<form action="/login" method="post"><input name="op" value="login"></form>` };
    }
    if (url.includes("filejoker.net/abcdefgh/Scene.mp4")) return { text: "<html>no download button here</html>" };
    return { text: "" };
  });
  const config = normalizeConfig({ files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } } });
  const page = "https://filejoker.net/abcdefgh/Scene.mp4";
  assert.equal(await resolveHoster(page, { http, config, logger }), undefined);
  const first = calls;
  assert.equal(await resolveHoster(page, { http, config, logger }), undefined);
  assert.ok(calls > first, "the second attempt runs again instead of replaying the cached failure");
});

test("K2S/TezFiles reuse account auth tokens and retry once after expiry", async () => {
  resetHosterCachesForTests();
  let logins = 0;
  let getLinks = 0;
  const http = {
    json: async (url: string, opts?: { body?: string }) => {
      if (url !== "https://keep2share.cc/api/v2") return {};
      const body = JSON.parse(String(opts?.body ?? "{}")) as {
        method?: string;
        auth_token?: string;
        params?: { file_id?: string };
      };
      if (body.method === "login") {
        logins += 1;
        return { status: "success", auth_token: `tok-${logins}` };
      }
      if (body.method === "getLink") {
        getLinks += 1;
        if (body.auth_token === "tok-1" && body.params?.file_id === "expiredfile") {
          return { status: "error", message: "Authorization failed" };
        }
        return { status: "success", link: `https://cdn.k2s.example/${body.params?.file_id}?token=${body.auth_token}` };
      }
      return {};
    },
  } as unknown as HttpClient;
  const config = normalizeConfig({ files: { hosters: { keep2share: { user: "k2s-user", password: "pw" } } } });
  const first = await resolveHoster("https://keep2share.cc/file/firstfile/One.mp4", { http, config, logger });
  const second = await resolveHoster("https://keep2share.cc/file/secondfile/Two.mp4", { http, config, logger });
  assert.equal(first?.url, "https://cdn.k2s.example/firstfile?token=tok-1");
  assert.equal(second?.url, "https://cdn.k2s.example/secondfile?token=tok-1");
  assert.equal(logins, 1, "the second link reuses the cached login token");
  assert.equal(getLinks, 2);

  const expired = await resolveHoster("https://keep2share.cc/file/expiredfile/Three.mp4", { http, config, logger });
  assert.equal(expired?.url, "https://cdn.k2s.example/expiredfile?token=tok-2");
  assert.equal(logins, 2, "an expired token triggers exactly one fresh login");
  assert.equal(getLinks, 4);
});

test("FileJoker reuses a successful login session across file links", async () => {
  resetHosterCachesForTests();
  let loginGets = 0;
  let loginPosts = 0;
  let pageFetches = 0;
  const http = {
    json: async () => ({}),
    text: async (url: string) => {
      pageFetches += 1;
      const leaf = url.includes("firstfile") ? "first" : "second";
      return {
        status: 200,
        headers: new Headers(),
        body: `<html><body><a href="https://s1.filejoker.net/${leaf}/Scene.mp4" id="downloadbtn">Download</a></body></html>`,
        url,
      };
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string, opts?: { method?: string }) => {
      if (url.endsWith("/login")) {
        if ((opts?.method ?? "GET").toUpperCase() === "POST") {
          loginPosts += 1;
          return new Response('<div data-status="ok"></div>', {
            status: 200,
            headers: { "set-cookie": "xfss=session123; path=/" },
          });
        }
        loginGets += 1;
        return new Response(
          '<form action="/login" method="post"><input name="op" value="login"><input name="email"><input name="password"></form>',
          { status: 200 },
        );
      }
      return new Response("", { status: 200 });
    },
  } as unknown as HttpClient;
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "fj-user@example.com", password: "pw" } } },
  });
  const first = await resolveHoster("https://filejoker.net/firstfile/One.mp4", { http, config, logger });
  const second = await resolveHoster("https://filejoker.net/secondfile/Two.mp4", { http, config, logger });
  assert.equal(first?.url, "https://s1.filejoker.net/first/Scene.mp4");
  assert.equal(second?.url, "https://s1.filejoker.net/second/Scene.mp4");
  assert.equal(loginGets, 1, "login page fetched once");
  assert.equal(loginPosts, 1, "login POST sent once");
  assert.equal(pageFetches, 2);
});

test("file index normalises, merges and searches FileJoker links", () => {
  const a = normalizeFileUrl("https://FileJoker.net/abc1234/Scene.1080p.mp4?utm_source=x#top");
  assert.equal(a, "https://filejoker.net/abc1234/Scene.1080p.mp4");
  assert.equal(normalizeFileUrl("javascript:alert(1)"), undefined);
  assert.equal(isIndexableFileUrl("https://filejoker.net/pages/jppromo24.html"), false);
  assert.equal(isIndexableFileUrl("https://filejoker.net/"), false);
  assert.equal(isIndexableFileUrl("https://filejoker.net/abc1234/Scene.1080p.mp4"), true);
  assert.equal(isIndexableFileUrl("https://k2s.cc/file/xyz/Other.720p.mkv"), true);

  const entries = mergeFileIndex(
    [
      {
        url: "https://filejoker.net/abc1234/Scene.1080p.mp4",
        title: "Scene",
        hoster: "filejoker",
        source: "feed",
        addedAt: 1,
      },
    ],
    [
      {
        url: "https://filejoker.net/abc1234/Scene.1080p.mp4",
        title: "Lena Paul - Scene 1080p",
        hoster: "filejoker",
        source: "page",
        addedAt: 2,
      },
      {
        url: "https://k2s.cc/file/xyz/Other.720p.mkv",
        title: "Other",
        hoster: "keep2share",
        source: "feed",
        addedAt: 3,
      },
    ],
  );
  assert.equal(entries.length, 2);
  const merged = entries.find((entry) => entry.hoster === "filejoker");
  assert.equal(merged?.title, "Lena Paul - Scene 1080p");
  assert.equal(merged?.addedAt, 1);

  assert.equal(searchFileIndex(entries, "lena paul 1080p", { limit: 5 }).length, 1);
  assert.equal(searchFileIndex(entries, "lena paul", { hoster: "keep2share" }).length, 0);
  assert.equal(searchFileIndex(entries, "other 720p", { hoster: "keep2share" }).length, 1);

  const urlTitled = mergeFileIndex(
    [
      {
        url: "https://filejoker.net/ffffffffffff/File.720p.mkv",
        title: "https://filejoker.net/ffffffffffff/File.720p.mkv",
        hoster: "filejoker",
        source: "dork",
        addedAt: 4,
      },
    ],
    [],
  );
  assert.equal(urlTitled[0]?.title, "File.720p.mkv");

  const parsed = parseFileIndex(JSON.stringify({ v: 1, updatedAt: 42, entries: [{ ...merged }] }));
  assert.equal(parsed.updatedAt, 42);
  assert.equal(parsed.entries.length, 1);
});

test("index pages expose only hoster links with usable titles", () => {
  const html = `<html><head><title>Latest releases</title></head><body>
    <a href="https://filejoker.net/abc1234/Lena.Paul.OnlyFans.1080p.mp4">Lena.Paul.OnlyFans.1080p.mp4</a>
    <a href="https://example.com/not-a-hoster">Ignore me</a>
    <a href="/relative">Download</a>
    <script>fetch("https://k2s.cc/file/xyz/Other.720p.mkv")</script>
  </body></html>`;
  const entries = extractPageEntries(html, "https://example.com/list", "Example");
  const filejoker = entries.find((entry) => entry.hoster === "filejoker");
  assert.ok(filejoker);
  assert.match(filejoker.title, /Lena/);
  assert.ok(entries.some((entry) => entry.hoster === "keep2share"));
  assert.ok(entries.every((entry) => entry.url.startsWith("https://")));
});

test("file search is safe by default and shows adult results only in 18+ mode", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");

  const path = join(tmpdir(), `quantum-index-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/abc123/Lena.Paul.1080p.mp4",
          title: "Lena Paul 1080p",
          hoster: "filejoker",
          source: "feed",
          addedAt: now,
        },
        {
          url: "https://filejoker.net/def456/Big.Buck.Bunny.2008.1080p.BluRay.x264.mkv",
          title: "Big.Buck.Bunny.2008.1080p.BluRay.x264-GRP",
          hoster: "filejoker",
          source: "feed",
          addedAt: now,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  const app = buildServer({
    http: fakeHttp(() => ({ text: "<html><title>no results</title></html>" })),
    logger,
    envConfig: normalizeConfig({}),
  });
  try {
    // Safe by default: the mainstream release is found, the adult title is withheld.
    const safeApi = (await app.inject({ url: "/api/files?q=1080p" })).json();
    assert.equal(safeApi.mode, "safe");
    const safeTitles = safeApi.results.map((r: { title: string }) => r.title);
    assert.ok(safeTitles.includes("Big.Buck.Bunny.2008.1080p.BluRay.x264-GRP"));
    assert.ok(!safeTitles.includes("Lena Paul 1080p"));

    const safePage = await app.inject({ url: "/files?q=1080p" });
    assert.equal(safePage.statusCode, 200);
    assert.match(safePage.body, /Big\.Buck\.Bunny/);
    assert.ok(!safePage.body.includes("Lena Paul"));
    assert.ok(safePage.body.includes("Safe search on"));
    assert.ok(safePage.body.includes("1 more match hidden by safe search"));
    assert.ok(!safePage.body.includes(">PornDD<"), "adult-only host chip is hidden in safe mode");

    // 18+ mode via the API flag or the cookie set by the toggle.
    const adultApi = (await app.inject({ url: "/api/files?q=lena%20paul&nsfw=1" })).json();
    assert.equal(adultApi.mode, "adult");
    assert.ok(
      adultApi.results.some((r: { indexed?: boolean; title: string }) => r.indexed && r.title === "Lena Paul 1080p"),
    );

    const adultPage = await app.inject({ url: "/files?q=lena%20paul", headers: { cookie: "qntm_mode=adult" } });
    assert.match(adultPage.body, /Lena Paul 1080p/);
    assert.ok(adultPage.body.includes("18+ mode on"));
    assert.ok(!adultPage.body.includes('style="background-image'));
    assert.ok(!adultPage.body.includes('class="thumb"'));
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
  }
});

test("the 18+ toggle needs explicit confirmation, same-origin posts and safe redirects", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  const form = (body: Record<string, string>) => ({
    method: "POST" as const,
    url: "/files/mode",
    headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost:80" },
    payload: new URLSearchParams(body).toString(),
  });
  try {
    const confirm = await app.inject({ url: "/files/adult?next=%2Ffiles%3Fq%3Dx" });
    assert.equal(confirm.statusCode, 200);
    assert.ok(confirm.body.includes("I am 18 or older"));
    assert.ok(confirm.body.includes('value="/files?q=x"'));

    const on = await app.inject(form({ mode: "adult", confirm: "yes", next: "/files?q=x" }));
    assert.equal(on.statusCode, 303);
    assert.equal(on.headers.location, "/files?q=x");
    assert.match(String(on.headers["set-cookie"]), /qntm_mode=adult;.*HttpOnly; SameSite=Lax/);

    const unconfirmed = await app.inject(form({ mode: "adult", next: "/files" }));
    assert.match(String(unconfirmed.headers["set-cookie"]), /qntm_mode=; .*Max-Age=0/);

    const off = await app.inject(form({ mode: "safe", next: "https://evil.example/" }));
    assert.equal(off.headers.location, "/files", "open redirects are refused");

    const crossSite = await app.inject({
      ...form({ mode: "adult", confirm: "yes" }),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        host: "localhost:80",
        origin: "https://evil.example",
      },
    });
    assert.equal(crossSite.statusCode, 403);
    assert.equal(crossSite.headers["set-cookie"], undefined);

    // Behind a proxy that sends Referrer-Policy: no-referrer, Chrome posts the same-origin form
    // with "Origin: null" plus Sec-Fetch-Site: same-origin. That must work (it broke on qntm.sh).
    const proxied = await app.inject({
      ...form({ mode: "adult", confirm: "yes", next: "/files" }),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        host: "localhost:80",
        origin: "null",
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(proxied.statusCode, 303);
    assert.match(String(proxied.headers["set-cookie"]), /qntm_mode=adult/);

    for (const headers of [
      { origin: "null", "sec-fetch-site": "cross-site" },
      { origin: "https://qntm.example", "sec-fetch-site": "same-site" },
      { origin: "null" },
    ]) {
      const refused = await app.inject({
        ...form({ mode: "adult", confirm: "yes" }),
        headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost:80", ...headers },
      });
      assert.equal(refused.statusCode, 403, JSON.stringify(headers));
    }
  } finally {
    await app.close();
  }
});

test("the safety classifier keeps safe mode clean", async () => {
  const { isSafeIndexEntry, isAdultText, modeFromCookie } = await import("../src/sources/files/safety.js");
  const entry = (title: string, source = "Dork") => ({ title, source, url: "https://filejoker.net/x" });
  for (const title of [
    "Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.H.265-FLUX",
    "The.Last.of.Us.S02E03.1080p.WEB.h264-ETHEL",
    "[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv",
    "Shogun (2024) [1080p]",
    "Breaking Bad S01 1080p BluRay",
    "Sex.Education.S04E01.1080p.NF.WEB-DL",
  ]) {
    assert.ok(isSafeIndexEntry(entry(title)), `should be safe: ${title}`);
  }
  for (const title of [
    "Lena Paul 1080p",
    "Brazzers.23.03.19.Some.Name.XXX.1080p.MP4",
    "SSIS-123 Uncensored 1080p",
    "Emma Hix And Blake Blossom Iris Episode 3 (1080p) HEVC x265",
    "Cecelia Taylor April 2025 Flavor Of The Month (720p) HEVC x265",
    "Amira_Mae_-_Fixing_Her_Pipes_28.11.2025_1080p",
    "w4b.megan.longoria.2025.11.07",
    "FileJoker Exclusive - [18+] Strange Hair Salon (2015) 720p HDRip",
    "Some.Movie.2019.1080p.WEB",
  ]) {
    const source = title === "Some.Movie.2019.1080p.WEB" ? "Akiba JAV archive" : "Dork";
    assert.ok(!isSafeIndexEntry(entry(title, source)), `should be hidden: ${title}`);
  }
  assert.ok(isAdultText("anything", "SMG forum 155"));
  assert.ok(!isAdultText("Analysis.of.Everything.2020.1080p"), "word boundaries avoid false positives");
  const longPathological = `${"A_".repeat(300)}1080p`;
  assert.equal(
    isSafeIndexEntry({ title: longPathological, source: "Dork", url: "https://filejoker.net/x/y.mkv" }),
    false,
    "long pathological titles classify without regex backtracking",
  );
  assert.equal(modeFromCookie(undefined), "safe");
  assert.equal(modeFromCookie("a=1; qntm_mode=adult"), "adult");
  assert.equal(modeFromCookie("qntm_mode=whatever"), "safe");
});

test("the indexer follows feed articles and rel=next pagination", async () => {
  const { refreshFileIndex } = await import("../src/sources/files/indexer.js");
  const { loadFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");

  const http = fakeHttp((url) => {
    if (url === "https://board.example/page1") {
      return {
        text: `<html><head><link rel="next" href="/page2"></head><body>
          <a href="https://filejoker.net/aaaaaaaaaaaa/One.1080p.mkv">One</a></body></html>`,
      };
    }
    if (url === "https://board.example/page2") {
      return { text: `<html><body><a href="https://filejoker.net/bbbbbbbbbbbb/Two.1080p.mkv">Two</a></body></html>` };
    }
    if (url === "https://feed.example/rss") {
      return {
        text: `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
          <item><title>Three</title><link>https://feed.example/article</link></item></channel></rss>`,
      };
    }
    if (url === "https://feed.example/article") {
      return {
        text: `<html><body><a href="https://filejoker.net/cccccccccccc/Three.1080p.mkv">Three</a></body></html>`,
      };
    }
    return { text: "" };
  });

  const path = join(tmpdir(), `quantum-index-crawl-${process.pid}.json`);
  try {
    const config = normalizeConfig({
      files: {
        feeds: [{ name: "Feed", url: "https://feed.example/rss" }],
        index: { pages: [{ name: "Board", url: "https://board.example/page1" }] },
      },
    });
    const report = await refreshFileIndex(config, { http, logger }, path);
    assert.equal(report.total, 3);
    const state = await loadFileIndex(path);
    assert.deepEqual(state.entries.map((entry) => entry.url).sort(), [
      "https://filejoker.net/aaaaaaaaaaaa/One.1080p.mkv",
      "https://filejoker.net/bbbbbbbbbbbb/Two.1080p.mkv",
      "https://filejoker.net/cccccccccccc/Three.1080p.mkv",
    ]);
  } finally {
    await rm(path, { force: true });
  }
});

test("dork extraction finds hoster links in search HTML", () => {
  const html = `
    <div>https://filejoker.net/abc123/Scene.1080p.mp4\\u003C/strong></div>
    <a href="https://k2s.cc/file/xyz/Other.720p.mkv">Other</a>
    <a href="https://example.com/not-a-hoster">nope</a>`;
  const urls = extractHosterUrls(html);
  assert.deepEqual(urls.sort(), [
    "https://filejoker.net/abc123/Scene.1080p.mp4",
    "https://k2s.cc/file/xyz/Other.720p.mkv",
  ]);
  assert.ok(DEFAULT_DORKS.some((dork) => dork.startsWith("site:filejoker.net")));
});

test("the google dork backend reads Custom Search results", async () => {
  const http = fakeHttp(() => ({
    json: {
      items: [
        { link: "https://filejoker.net/aaa/One.1080p.mkv", title: "One" },
        { link: "https://k2s.cc/file/bbb/Two.mkv", title: "Two" },
      ],
    },
  }));
  process.env.GOOGLE_CSE_KEY = "test-key";
  process.env.GOOGLE_CSE_CX = "test-cx";
  try {
    const hits = await runDork("site:filejoker.net 1080p", "google", { http, logger }, 5);
    assert.equal(hits.length, 2);
    assert.equal(hits[0]?.title, "One");
  } finally {
    delete process.env.GOOGLE_CSE_KEY;
    delete process.env.GOOGLE_CSE_CX;
  }
});

test("the searx backend recovers direct links from /go/ results", async () => {
  const http = fakeHttp(() => ({
    json: {
      results: [
        {
          url: "https://search.qntm.sh/go/v1/token",
          title: "https://filejoker.net/aaa/One.1080p.mkv",
          content: "FileJoker",
        },
        { url: "https://forum.example/thread", title: "A forum thread" },
      ],
    },
  }));
  process.env.SEARX_URL = "https://search.qntm.sh";
  try {
    const hits = await runDork("site:filejoker.net 1080p", "searx", { http, logger }, 5);
    assert.equal(hits[0]?.url, "https://filejoker.net/aaa/One.1080p.mkv");
    assert.equal(hits[1]?.url, "https://forum.example/thread");
  } finally {
    delete process.env.SEARX_URL;
  }
});

test("listing pages follow same-site threads and use page titles", async () => {
  const { refreshFileIndex } = await import("../src/sources/files/indexer.js");
  const { loadFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");

  const http = fakeHttp((url) => {
    if (url === "https://forum.example/latest") {
      return {
        text: `<html><body><a href="/threads/one.1/">Thread one</a>
          <a href="/threads/two.2/">Thread two</a></body></html>`,
      };
    }
    if (url === "https://forum.example/threads/one.1/") {
      return {
        text: `<html><head><title>Thread one title</title></head><body>
          <a href="https://filejoker.net/dddddddddddd/File.720p.mkv">Download</a></body></html>`,
      };
    }
    return { text: "" };
  });
  const path = join(tmpdir(), `quantum-index-thread-${process.pid}.json`);
  try {
    const config = normalizeConfig({
      files: { index: { pages: [{ name: "Forum", url: "https://forum.example/latest" }] } },
    });
    const report = await refreshFileIndex(config, { http, logger }, path);
    assert.equal(report.total, 1);
    const state = await loadFileIndex(path);
    assert.equal(state.entries[0]?.title, "Thread one title");
    assert.equal(state.entries[0]?.url, "https://filejoker.net/dddddddddddd/File.720p.mkv");
  } finally {
    await rm(path, { force: true });
  }
});

test("the brave api backend reads web results", async () => {
  const http = fakeHttp(() => ({
    json: { web: { results: [{ url: "https://filejoker.net/eeeeeeeeeeee/One.mkv", title: "One" }] } },
  }));
  process.env.BRAVE_SEARCH_KEY = "test-key";
  try {
    const hits = await runDork("filejoker 1080p", "brave_api", { http, logger }, 5);
    assert.equal(hits[0]?.url, "https://filejoker.net/eeeeeeeeeeee/One.mkv");
  } finally {
    delete process.env.BRAVE_SEARCH_KEY;
  }
});

function keyAwareHttp(): HttpClient {
  // Answers RD unrestrict calls with a link that names the account that asked.
  const answer = (url: string, opts?: HttpOptions) => {
    const auth = new Headers(opts?.headers as HeadersInit | undefined).get("authorization") ?? "";
    if (url.includes("/unrestrict/link")) {
      const account = auth.replace(/^Bearer\s+/i, "") || "anonymous";
      return { download: `https://cdn.real-debrid.example/${account}/Scene.mp4`, filename: "Scene.mp4" };
    }
    return undefined;
  };
  return {
    json: async <T>(url: string, opts?: HttpOptions): Promise<T> => {
      const result = answer(url, opts);
      if (result === undefined) throw new Error(`unexpected json: ${url}`);
      return result as T;
    },
    text: async (url: string) => ({ status: 200, headers: new Headers(), body: "<html></html>", url }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("<html></html>", { status: 200 }),
  };
}

test("unlocked hoster links are cached per account, never shared between users", async () => {
  const http = keyAwareHttp();
  const page = "https://keep2share.cc/file/percache1/Scene.mp4";
  const alice = await resolveHoster(page, {
    http,
    logger,
    config: normalizeConfig({ debrid: { realdebrid: "alice" } }),
  });
  const bob = await resolveHoster(page, { http, logger, config: normalizeConfig({ debrid: { realdebrid: "bob" } }) });
  assert.equal(alice?.url, "https://cdn.real-debrid.example/alice/Scene.mp4");
  assert.equal(bob?.url, "https://cdn.real-debrid.example/bob/Scene.mp4");
});

test("file search opens links through the visitor's own keys and stays browsable for everyone", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { seal } = await import("../src/core/tokens.js");
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");

  const path = join(tmpdir(), `quantum-index-browse-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: Array.from({ length: 60 }, (_, i) => ({
        url: `https://k2s.cc/file/brw${String(i).padStart(4, "0")}/Show.S01E${String(i + 1).padStart(2, "0")}.1080p.mkv`,
        title: `Show.S01E${String(i + 1).padStart(2, "0")}.1080p.WEB.x264-GRP`,
        hoster: "keep2share" as const,
        source: "Feed",
        addedAt: now - i * 1000,
      })),
      updatedAt: now,
    },
    path,
  );
  const app = buildServer({
    http: keyAwareHttp(),
    logger,
    envConfig: normalizeConfig({ debrid: { realdebrid: "operator" } }),
  });
  try {
    // Browsing without a query: newest first, paginated, with a public overview.
    const page1 = await app.inject({ url: "/files" });
    assert.equal(page1.statusCode, 200);
    assert.ok(page1.body.includes("Newest in the index"));
    assert.ok(page1.body.includes("Show.S01E01.1080p"));
    assert.ok(page1.body.includes('rel="next"'));
    assert.ok(page1.body.includes("About this index"));
    assert.ok(page1.body.includes("files.js"));
    const page2 = await app.inject({ url: "/files?p=2" });
    assert.ok(page2.body.includes("Show.S01E60.1080p"));
    assert.ok(!page2.body.includes("Show.S01E01.1080p.WEB"));

    const api = (await app.inject({ url: "/api/files?limit=5" })).json();
    assert.equal(api.results.length, 5);
    const status = (await app.inject({ url: "/api/files/status" })).json();
    assert.equal(status.hosts.keep2share, 60);
    assert.equal(status.sourceCount, 1);

    // Without settings, the operator's account is not used: the hoster page opens instead.
    const token = seal({ u: "https://k2s.cc/file/brw0000/Scene.mp4", h: "keep2share" });
    const anonymous = await app.inject({ url: `/l/${token}` });
    assert.equal(anonymous.statusCode, 302);
    assert.equal(anonymous.headers.location, "https://k2s.cc/file/brw0000/Scene.mp4");

    // The visitor's own settings in the query make the cards say what can open the link.
    const visitorCfg = Buffer.from(JSON.stringify({ v: 1, debrid: { realdebrid: "visitor" } })).toString("base64url");
    const paired = await app.inject({ url: `/files?cfg=${visitorCfg}` });
    assert.equal(paired.statusCode, 200);
    assert.ok(paired.body.includes("⇄ RD"), "a configured debrid account is named on the card");
    const unpaired = await app.inject({ url: "/files" });
    assert.ok(unpaired.body.includes("Needs debrid"), "without settings the premium host is labelled");
    assert.ok(paired.body.includes(`cfg=${visitorCfg}`), "filters and pages keep the visitor's settings");

    // With the visitor's own settings in the path, their own account unlocks it.
    const cfg = Buffer.from(JSON.stringify({ v: 1, debrid: { realdebrid: "visitor" } })).toString("base64url");
    const mine = await app.inject({ url: `/${cfg}/l/${token}` });
    assert.equal(mine.statusCode, 302);
    assert.equal(mine.headers.location, "https://cdn.real-debrid.example/visitor/Scene.mp4");
    assert.equal(mine.headers["referrer-policy"], "no-referrer");
    assert.equal(mine.headers["cache-control"], "no-store");

    assert.equal((await app.inject({ url: `/not-a-config/l/${token}` })).statusCode, 400);
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
  }
});

test("K2S API and file search page collapse duplicate titles and tuck extra links into details", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-k2s-group-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  const spamTitle = "Porn Video Teen MILF Hardcore Solo - Newly Released 1080p 4k";
  await saveFileIndex(
    {
      entries: [
        ...Array.from({ length: 3 }, (_, i) => ({
          url: `https://k2s.cc/file/group${String(i).padStart(7, "0")}`,
          title: spamTitle,
          hoster: "keep2share" as const,
          source: "PornBB HD Videos",
          addedAt: now - i,
        })),
        {
          url: "https://k2s.cc/file/real00000001/Mature.MILF.Teen.Hot.Moms.1080p.mp4",
          title: "Mature MILF Teen Hot Moms Action 4K 1080p",
          hoster: "keep2share" as const,
          source: "PornBB HD Videos",
          addedAt: now - 10,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  const app = buildServer({ http: fakeHttp(() => ({ json: {}, text: "" })), logger, envConfig: normalizeConfig({}) });
  const adultCookie = { cookie: "qntm_mode=adult" };
  try {
    const api = await app.inject({ url: "/api/files?q=porn+video&h=keep2share&limit=10&nsfw=1" });
    assert.equal(api.statusCode, 200);
    assert.equal(api.json().results.length, 1, "the API reports the duplicate K2S title once");
    const ranked = await app.inject({ url: "/api/files?q=mature+milf+1080p&h=keep2share&limit=10&nsfw=1" });
    assert.equal(ranked.json().results.length, 1);
    assert.match(ranked.json().results[0].title, /^Mature MILF/);

    const page = await app.inject({ url: "/files?q=porn+video&h=keep2share", headers: adultCookie });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /class="more-hosts"/, "extra same-host links collapse into details");
    assert.match(page.body, /\+2 more links/);
    assert.match(page.body, /<span class="tag">3 files<\/span>/);
    assert.equal(page.body.match(/aria-label="Open on K2S/g)?.length, 3);
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
  }
});

test("privacy page and adult age confirmation are served", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const privacy = await app.inject({ url: "/privacy" });
    assert.equal(privacy.statusCode, 200);
    assert.ok(privacy.body.includes("qntm_mode=adult"));
    assert.ok(privacy.body.includes("18 years old"));
    const configure = await app.inject({ url: "/configure" });
    assert.ok(configure.body.includes('id="adultAge"'));
    assert.ok(configure.body.includes("I confirm I am 18 or older"));
    const home = await app.inject({ url: "/" });
    assert.ok(home.body.includes("/privacy"));
  } finally {
    await app.close();
  }
});

test("robots.txt rules are parsed per RFC 9309 and enforced by the indexer", async () => {
  const { parseRobots, rulesAllow, indexerMayFetch, clearRobotsCache } = await import("../src/sources/files/robots.js");
  const rlsbbStyle = parseRobots("User-agent: *\nAllow: /\n\nUser-agent: ClaudeBot\nUser-agent: CCBot\nDisallow: /\n");
  assert.ok(rulesAllow(rlsbbStyle, new URL("https://rlsbb.example/feed/")), "bot-specific blocks do not apply to us");

  const strict = parseRobots(
    "User-agent: *\nDisallow: /search\nAllow: /search?conversation=\nDisallow: /*.php$\nDisallow:\n",
  );
  assert.equal(rulesAllow(strict, new URL("https://x.example/search?q=a")), false);
  assert.equal(rulesAllow(strict, new URL("https://x.example/search?conversation=1")), true, "longest rule wins");
  assert.equal(rulesAllow(strict, new URL("https://x.example/index.php")), false, "$ anchors");
  assert.equal(rulesAllow(strict, new URL("https://x.example/index.php?x=1")), true);
  assert.equal(rulesAllow(strict, new URL("https://x.example/feed/")), true);

  const ours = parseRobots("User-agent: *\nAllow: /\n\nUser-agent: QuantumStremio\nDisallow: /private\n");
  assert.equal(rulesAllow(ours, new URL("https://x.example/private/a")), false, "our own group takes precedence");

  const http: HttpClient = {
    json: async <T>() => ({}) as T,
    text: async (url: string) => {
      if (url === "https://blocked.example/robots.txt") {
        return { status: 200, headers: new Headers(), body: "User-agent: *\nDisallow: /\n", url };
      }
      if (url === "https://down.example/robots.txt") return { status: 503, headers: new Headers(), body: "", url };
      if (url.endsWith("/robots.txt")) return { status: 404, headers: new Headers(), body: "", url };
      return { status: 200, headers: new Headers(), body: "", url };
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response(""),
  };
  clearRobotsCache();
  assert.equal(await indexerMayFetch("https://blocked.example/feed", http), false);
  assert.equal(await indexerMayFetch("https://down.example/feed", http), false, "unreachable robots disallows");
  assert.equal(await indexerMayFetch("https://open.example/feed", http), true, "missing robots allows");
  assert.equal(await indexerMayFetch("https://filejoker.net/abc123def/x.mp4", http), false, "file hosts never");
  assert.equal(await indexerMayFetch("https://rapidgator.net/file/abc", http), false);

  const { refreshFileIndex } = await import("../src/sources/files/indexer.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-robots-${process.pid}.json`);
  try {
    const report = await refreshFileIndex(
      normalizeConfig({ files: { feeds: [{ name: "Blocked", url: "https://blocked.example/feed" }] } }),
      { http, logger },
      path,
    );
    const blocked = report.sources.find((s) => s.name === "Blocked");
    assert.match(String(blocked?.error), /robots\.txt disallows/);
  } finally {
    await rm(path, { force: true });
    clearRobotsCache();
  }
});

test("debrid-supported premium hosts from release blogs are recognised and indexable", () => {
  const html = `
    <a href="https://rapidgator.net/file/0123456789abcdef0123456789abcdef/Dune.Part.Two.2024.2160p.mkv.html">RG</a>
    <a href="https://nitroflare.com/view/ABCDEF1234567/Dune.Part.Two.2024.2160p.mkv">NF</a>
    https://ddownload.com/abcdef123456/Show.S01E01.1080p.mkv
    https://1fichier.com/?abcdefghij1234567890
    <a href="https://www.mediafire.com/file/abc123xyz/Show.S01E02.mkv/file">MF</a>
    <a href="https://rapidgator.net/article/premium">promo</a>
  `;
  const links = extractHosterLinks(html);
  const hosts = links.map((l) => l.hoster).sort();
  assert.deepEqual(hosts, ["1fichier", "ddownload", "mediafire", "nitroflare", "rapidgator", "rapidgator"]);
  assert.equal(isIndexableFileUrl("https://rapidgator.net/file/0123456789abcdef/x.html"), true);
  assert.equal(isIndexableFileUrl("https://rapidgator.net/article/premium"), false);
  assert.equal(isIndexableFileUrl("https://1fichier.com/?abcdefghij1234567890"), true);
  assert.equal(isIndexableFileUrl("https://1fichier.com/"), false);
  assert.equal(isIndexableFileUrl("https://nitroflare.com/view/ABCDEF1234567/x.mkv"), true);
  assert.equal(isIndexableFileUrl("https://ddownload.com/abcdef123456/x.mkv"), true);
  assert.equal(hosterIdForUrl("https://rg.to/file/abc"), "rapidgator");

  // Release-blog listings label links with the host name; the filename is the real title.
  const entries = extractPageEntries(
    `<a href="https://rapidgator.net/file/0123456789abcdef/Dune.Part.Two.2024.2160p.WEB.mkv.html">RAPiDGATOR</a>
     <a href="https://nitroflare.com/view/ABCDEF1234567/Dune.Part.Two.2024.2160p.WEB.mkv">NiTROFLARE</a>
     <a href="https://rapidgator.net/file/68a079d6c8798ca92a2f1a2ba70d4320">RG</a>`,
    "https://blog.example/category/movies/page/2/",
    "Blog",
  );
  assert.deepEqual(
    entries.map((e) => e.title),
    ["Dune.Part.Two.2024.2160p.WEB.mkv", "Dune.Part.Two.2024.2160p.WEB.mkv"],
    "host-name anchors use the filename; id-only links are skipped",
  );
});

test("abbreviated filenames are expanded from the post title, keeping each version distinct", async () => {
  const { expandInitials, titleForLink } = await import("../src/sources/files/indexer.js");
  assert.equal(
    expandInitials("T.E.S.T.2026.720p.WEB.H264-JFF.mkv", "The Eternal Sunshine Tour 2026 1080p WEB H264-GRACE"),
    "The.Eternal.Sunshine.Tour.2026.720p.WEB.H264-JFF.mkv",
  );
  assert.equal(expandInitials("T.E.S.T.2026.720p.mkv", "Something Else 2026 1080p"), "", "initials must match");
  assert.equal(expandInitials("Full.Name.2026.1080p.mkv", "Full Name 2026"), "", "only abbreviated names");
  assert.equal(
    titleForLink("https://nitroflare.com/view/ABC/Show.S01E02.1080p.WEB.mkv", "Show S01 Pack"),
    "Show.S01E02.1080p.WEB.mkv",
    "a full release filename is more precise than the post title",
  );
  assert.equal(titleForLink("https://rapidgator.net/file/abc", "Post Title 2024 1080p"), "Post Title 2024 1080p");

  const html = `<h1 class="page-title">Category: Movies</h1>
    <h1 class="entry-title"><a rel="bookmark" href="/p/1/">The Eternal Sunshine Tour 2026 1080p WEB H264-GRACE</a></h1>
    <a href="https://nitroflare.com/view/AAA111/T.E.S.T.2026.720p.WEB.H264-JFF.mkv">NiTROFLARE</a>
    <h1 class="entry-title"><a rel="bookmark" href="/p/2/">Bot Love 2026 1080p WEBRip x264-CBFM</a></h1>
    <a href="https://rapidgator.net/file/0123456789abcdef/B.L.2026.1080p.WEBRip.x264-CBFM.mkv.html">RAPiDGATOR</a>`;
  const titles = extractPageEntries(html, "https://blog.example/category/movies/page/2/", "Blog").map((e) => e.title);
  assert.deepEqual(titles, [
    "The.Eternal.Sunshine.Tour.2026.720p.WEB.H264-JFF.mkv",
    "Bot.Love.2026.1080p.WEBRip.x264-CBFM.mkv",
  ]);
});

test("dork rotation walks every query and deeper result pages a few at a time", async () => {
  const { scheduleDorks, DORK_POOL } = await import("../src/sources/files/discovery.js");
  const pool = ["a", "b", "c", "d", "e"];
  const seen = new Set<string>();
  for (let slot = 0; slot < 4; slot++) {
    const run = scheduleDorks(pool, 4, slot, 3);
    assert.equal(run.length, 4);
    for (const d of run) seen.add(`${d.query}@${d.page}`);
  }
  assert.equal(seen.size, 15, "4 runs of 4 cover all 15 (query, page) pairs");
  assert.deepEqual(scheduleDorks(pool, 4, 7, 3), scheduleDorks(pool, 4, 7, 3), "deterministic per slot");
  assert.ok(DORK_POOL.length >= 40, "the auto pool has adult and mainstream dorks");
  assert.ok(DORK_POOL.some((d) => d.includes("rapidgator")) && DORK_POOL.some((d) => d.includes("k2s.cc")));
  assert.ok(
    DORK_POOL.some((d) => d.includes("site:planetsuzy.org")) && DORK_POOL.some((d) => d.includes("site:vintage")),
    "forums with no crawlable listing are reached through a search engine",
  );
});

test("paged sources: offset listings, phpBB threads, paged feeds and a fair thread budget", async () => {
  const { refreshFileIndex } = await import("../src/sources/files/indexer.js");
  const { presetFeeds, presetPages, INDEX_PRESETS } = await import("../src/sources/files/presets.js");
  const { loadFileIndex } = await import("../src/sources/files/index-store.js");
  const { clearRobotsCache } = await import("../src/sources/files/robots.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");

  const xxx = INDEX_PRESETS.find((p) => p.id === "scnlog-xxx");
  assert.ok(xxx?.adult);
  const feeds = presetFeeds([xxx as NonNullable<typeof xxx>]);
  assert.equal(feeds.length, 5);
  assert.equal(feeds[1]?.url, "https://scnlog.me/xxx/feed/?paged=2");
  assert.ok(!INDEX_PRESETS.some((p) => /jav|akiba|idol/i.test(`${p.id} ${p.name} ${p.url}`)), "no JAV or idol sources");
  assert.ok(!INDEX_PRESETS.some((p) => p.id === "hdencode"), "no CAPTCHA-gated feed preset that can never yield links");
  const pornbb = presetPages(INDEX_PRESETS.filter((p) => p.id === "pornbb-hd"));
  assert.equal(pornbb[0]?.url, "https://www.pornbb.org/xxx-high-definition-videos-f42-{offset}.html");
  assert.equal(pornbb[0]?.step, 50);
  assert.ok((pornbb[0]?.pages ?? 0) >= 16, "K2S-rich PornBB HD walks a deeper archive");
  assert.ok(
    DORK_POOL.some((d) => /"k2s\.cc\/file\/" 2160p/.test(d)) &&
      DORK_POOL.some((d) => /"keep2share" complete series/.test(d)),
    "K2S-focused adult and mainstream dorks are in the pool",
  );

  const fetched: string[] = [];
  const http: HttpClient = {
    json: async <T>() => ({}) as T,
    text: async (url: string) => {
      fetched.push(url);
      let body = "";
      if (url.endsWith("/robots.txt")) body = "User-agent: *\nDisallow:\n";
      else if (/forum-f3-\d+\.html$/.test(url))
        body = Array.from(
          { length: 30 },
          (_, i) => `<a href="/topic-${url.match(/f3-(\d+)/)?.[1]}-${i}-t${i + 1}.html">t</a>`,
        ).join("");
      else if (/\/(?:a|b)-list\/\d+$/.test(url))
        body = Array.from({ length: 30 }, (_, i) => `<a href="/threads/x.${url.at(-1)}${i}/">t</a>`).join("");
      else if (/-t\d+\.html$|\/threads\//.test(url))
        body = `<title>Studio Scene ${url.length}</title><a href="https://filejoker.net/${url.replace(/\W/g, "").slice(-12).padStart(12, "a")}/scene.mp4">Download</a>`;
      return { status: 200, headers: new Headers(), body, url };
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response(""),
  };
  const path = join(tmpdir(), `quantum-paged-${process.pid}.json`);
  const prevBudget = process.env.FILE_INDEX_THREAD_BUDGET;
  process.env.FILE_INDEX_THREAD_BUDGET = "60";
  clearRobotsCache();
  try {
    const config = normalizeConfig({
      files: {
        index: {
          pages: [
            { name: "A", url: "https://a.example/a-list/{page}", pages: 2 },
            { name: "Forum", url: "https://forum.example/forum-f3-{offset}.html", pages: 2, step: 50 },
          ],
        },
      },
    });
    // The URL template survives config normalisation (braces would otherwise be percent-encoded).
    assert.equal(config.files?.index?.pages?.[1]?.url, "https://forum.example/forum-f3-{offset}.html");
    await refreshFileIndex(config, { http, logger }, path);
    assert.ok(fetched.includes("https://forum.example/forum-f3-0.html"));
    assert.ok(fetched.includes("https://forum.example/forum-f3-50.html"));
    const threadsA = fetched.filter((u) => u.includes("/threads/")).length;
    const threadsForum = fetched.filter((u) => /-t\d+\.html$/.test(u)).length;
    assert.ok(threadsForum > 0, "phpBB -t123.html threads are followed");
    assert.ok(threadsA <= 30 && threadsForum >= 20, `budget is shared fairly (A=${threadsA}, forum=${threadsForum})`);
    const state = await loadFileIndex(path);
    assert.ok(state.entries.some((e) => e.title.startsWith("Studio Scene")));
  } finally {
    if (prevBudget === undefined) delete process.env.FILE_INDEX_THREAD_BUDGET;
    else process.env.FILE_INDEX_THREAD_BUDGET = prevBudget;
    await rm(path, { force: true });
    clearRobotsCache();
  }
});

test("site-name suffixes are stripped from page titles", async () => {
  const { stripSiteSuffix } = await import("../src/sources/files/indexer.js");
  assert.equal(
    stripSiteSuffix("Daisy Stone - Professional Extractor 12/12/26 - pornBB", "https://www.pornbb.org/x-t1.html"),
    "Daisy Stone - Professional Extractor 12/12/26",
  );
  assert.equal(stripSiteSuffix("Scene | Akiba-Online", "https://www.akiba-online.com/threads/x.1/"), "Scene");
  assert.equal(stripSiteSuffix("Movie - Director's Cut", "https://blog.example/post"), "Movie - Director's Cut");
});

test("already-harvested threads are not fetched again on the next refresh", async () => {
  const { refreshFileIndex, clearFollowedMemory } = await import("../src/sources/files/indexer.js");
  const { clearRobotsCache } = await import("../src/sources/files/robots.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const fetched: string[] = [];
  const http: HttpClient = {
    json: async <T>() => ({}) as T,
    text: async (url: string) => {
      fetched.push(url);
      const body = url.endsWith("/robots.txt")
        ? ""
        : url.includes("/threads/")
          ? `<title>Thread</title><a href="https://filejoker.net/memo${url.length}abcdef/x.mp4">Download</a>`
          : `<a href="/threads/one.1/">1</a><a href="/threads/two.2/">2</a>`;
      return { status: url.endsWith("/robots.txt") ? 404 : 200, headers: new Headers(), body, url };
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response(""),
  };
  const path = join(tmpdir(), `quantum-memory-${process.pid}.json`);
  clearFollowedMemory();
  clearRobotsCache();
  try {
    const config = normalizeConfig({
      files: { index: { pages: [{ name: "F", url: "https://memo.example/forum/" }] } },
    });
    await refreshFileIndex(config, { http, logger }, path);
    const first = fetched.filter((u) => u.includes("/threads/")).length;
    fetched.length = 0;
    await refreshFileIndex(config, { http, logger }, path);
    assert.equal(first, 2);
    assert.equal(fetched.filter((u) => u.includes("/threads/")).length, 0, "second run skips known threads");
  } finally {
    await rm(path, { force: true });
    clearFollowedMemory();
    clearRobotsCache();
  }
});

test("thread crawl skips rules/fragment duplicates and advances to new threads on later runs", async () => {
  const { refreshFileIndex, clearFollowedMemory } = await import("../src/sources/files/indexer.js");
  const { clearRobotsCache } = await import("../src/sources/files/robots.js");
  const { loadFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const fetched: string[] = [];
  const http: HttpClient = {
    json: async <T>() => ({}) as T,
    text: async (url: string) => {
      fetched.push(url);
      let body = "";
      if (url.endsWith("/robots.txt")) body = "User-agent: *\nDisallow:\n";
      else if (url === "https://forum.example/forum") {
        body = [
          '<a href="/xxx-movies-section-special-rules-t1.html">Section special rules</a>',
          ...Array.from(
            { length: 30 },
            (_, i) =>
              `<a href="/scene-${i}-t${100 + i}.html#post${i}">Scene ${i}</a><a href="/scene-${i}-t${100 + i}.html#new">quote</a>`,
          ),
        ].join("");
      } else if (/-t\d+\.html$/.test(url)) {
        const id = url.match(/-t(\d+)\.html$/)?.[1] ?? "0";
        const fileId = `abc${id.padStart(9, "0")}`;
        body = `<title>Scene ${id}</title><a href="https://filejoker.net/${fileId}/Scene.${id}.2024.1080p.WEB-DL.mkv">Download</a>`;
      }
      return { status: url.endsWith("/robots.txt") ? 200 : 200, headers: new Headers(), body, url };
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response(""),
  };
  const path = join(tmpdir(), `quantum-threads-${process.pid}.json`);
  const prevBudget = process.env.FILE_INDEX_THREAD_BUDGET;
  process.env.FILE_INDEX_THREAD_BUDGET = "10";
  clearFollowedMemory();
  clearRobotsCache();
  try {
    const config = normalizeConfig({
      files: { index: { pages: [{ name: "Forum", url: "https://forum.example/forum/", follow: true }] } },
    });
    const threadFetches = () => fetched.filter((u) => /-t\d+\.html$/.test(u));
    await refreshFileIndex(config, { http, logger }, path);
    assert.equal(threadFetches().length, 10, "the first run spends its budget on ten distinct threads");
    assert.ok(
      threadFetches().every((u) => !u.includes("#")),
      "fragment quote links are canonicalised",
    );
    assert.ok(!fetched.some((u) => u.includes("special-rules")), "sticky rules threads are skipped");
    assert.equal(new Set(threadFetches()).size, 10);
    fetched.length = 0;
    await refreshFileIndex(config, { http, logger }, path);
    assert.equal(threadFetches().length, 10, "the next run advances past already-harvested threads");
    fetched.length = 0;
    await refreshFileIndex(config, { http, logger }, path);
    assert.equal(threadFetches().length, 10, "and reaches the third batch");
    fetched.length = 0;
    await refreshFileIndex(config, { http, logger }, path);
    assert.equal(threadFetches().length, 0, "all thirty threads are now tracked");
    const state = await loadFileIndex(path);
    assert.equal(state.entries.length, 30);
  } finally {
    if (prevBudget === undefined) delete process.env.FILE_INDEX_THREAD_BUDGET;
    else process.env.FILE_INDEX_THREAD_BUDGET = prevBudget;
    await rm(path, { force: true });
    clearFollowedMemory();
    clearRobotsCache();
  }
});

test("Google dork backend honours the scheduled result page", async () => {
  const previousKey = process.env.GOOGLE_CSE_KEY;
  const previousCx = process.env.GOOGLE_CSE_CX;
  process.env.GOOGLE_CSE_KEY = "test-key";
  process.env.GOOGLE_CSE_CX = "test-cx";
  const starts: string[] = [];
  const http = fakeHttp((url) => {
    const target = new URL(url);
    const start = target.searchParams.get("start") ?? "";
    starts.push(start);
    return {
      json: {
        items: Array.from({ length: 10 }, (_, i) => ({
          link: `https://example.com/${start}-${i}`,
          title: `Result ${start}-${i}`,
        })),
      },
    };
  });
  try {
    await runDork("movie 1080p", "google", { http, logger }, 10, 2);
    assert.deepEqual(starts, ["21"]);
    starts.length = 0;
    await runDork("movie 1080p", "google", { http, logger }, 20, 1);
    assert.deepEqual(starts, ["11", "21"]);
  } finally {
    if (previousKey === undefined) delete process.env.GOOGLE_CSE_KEY;
    else process.env.GOOGLE_CSE_KEY = previousKey;
    if (previousCx === undefined) delete process.env.GOOGLE_CSE_CX;
    else process.env.GOOGLE_CSE_CX = previousCx;
  }
});

test("index search: prefixes, typo tolerance, phrase ranking and filters", async () => {
  const { searchFileIndex, filterFileIndex } = await import("../src/sources/files/index-store.js");
  const now = Date.now();
  const e = (title: string, i: number) => ({
    url: `https://rapidgator.net/file/${String(i).padStart(12, "0")}/x.mkv`,
    title,
    hoster: "rapidgator" as const,
    source: "RlsBB",
    addedAt: now - i,
  });
  const entries = [
    e("Boston.Blue.S02E07.1080p.WEB.h264-GRP.mkv", 1),
    e("Boston.Blue.S02E08.720p.WEB.h264-GRP.mkv", 2),
    e("Interstellar.2014.2160p.UHD.BluRay.mkv", 3),
    e("The.Blue.Boston.Marathon.2024.1080p.mkv", 4),
    e("Interstellar.Documentary.2015.720p.mkv", 5),
  ];
  assert.equal(searchFileIndex(entries, "S02").length, 2, "S02 prefix-matches S02E07/S02E08");
  assert.equal(searchFileIndex(entries, "interstelar")[0]?.title, "Interstellar.2014.2160p.UHD.BluRay.mkv", "typo");
  assert.equal(searchFileIndex(entries, "boston blue")[0]?.title.startsWith("Boston.Blue"), true, "phrase first");
  assert.deepEqual(
    searchFileIndex(entries, "boston", { quality: "720p" }).map((x) => x.title),
    ["Boston.Blue.S02E08.720p.WEB.h264-GRP.mkv"],
  );
  assert.equal(searchFileIndex(entries, "interstellar", { kind: "series" }).length, 0);
  assert.equal(
    searchFileIndex(entries, "boston interstellar").length,
    0,
    "one word of two is not a match (50% coverage)",
  );
  assert.equal(filterFileIndex(entries, { kind: "series" }).length, 2);
  assert.equal(filterFileIndex(entries, { quality: "2160p" }).length, 1);
  // Paging: the first result of page 2 must not repeat the last result of page 1.
  const firstPage = searchFileIndex(entries, "boston", { limit: 1 }).map((x) => x.title);
  const secondPage = searchFileIndex(entries, "boston", { limit: 1, offset: 1 }).map((x) => x.title);
  assert.equal(firstPage.length, 1);
  assert.equal(secondPage.length, 1);
  assert.notEqual(secondPage[0], firstPage[0]);
  // One-edit typos still match, but "inception" must not match the release group "iNTENTiON".
  const falseFriends = [e("Bookish.S02E01.German.DL.1080p.BluRay.x264-iNTENTiON.mkv", 6)];
  assert.equal(searchFileIndex(falseFriends, "inception").length, 0);
  assert.equal(searchFileIndex([e("Inception.2010.1080p.mkv", 7)], "inception").length, 1);
});

test("K2S search ranks real releases over generic spam, collapses duplicates and ignores technical filler", () => {
  const now = Date.now();
  const spamTitle = "Porn Video Teen MILF Hardcore Solo - Newly Released 1080p 4k";
  const entry = (i: number, title: string, hoster = "keep2share" as const) => ({
    url:
      hoster === "keep2share"
        ? `https://k2s.cc/file/a${String(i).padStart(11, "0")}`
        : `https://rapidgator.net/file/${String(i).padStart(12, "0")}/x.mkv`,
    title,
    hoster,
    source: "PornBB HD Videos",
    addedAt: now - i,
  });
  const entries = [
    ...Array.from({ length: 6 }, (_, i) => entry(i, spamTitle)),
    entry(10, "Mature MILF Teen Hot Moms Action 4K 1080p"),
    entry(11, "K2S-Release HD Porn Videos-720p 1080p 4k - Page 1"),
    entry(12, "K2S-Release HD Porn Videos-720p 1080p 4k - Page 2"),
    entry(13, "Mature MILF Teen Hot Moms Action 4K 1080p", "rapidgator"),
  ];
  // A technical word like 1080p must not turn a one-word match ("MILF" + "1080p") into a hit.
  const ranked = searchFileIndex(entries, "mature milf 1080p", { limit: 10, dedupe: true });
  assert.deepEqual(
    ranked.map((hit) => hit.hoster).sort(),
    ["keep2share", "rapidgator"],
    "real releases match and same-host duplicates collapse across hosters",
  );
  assert.ok(ranked.every((hit) => /Mature MILF Teen Hot Moms/.test(hit.title)));
  assert.equal(
    searchFileIndex(entries, "mature milf", { limit: 10 }).every((hit) => /Mature MILF/.test(hit.title)),
    true,
    "spam sharing only MILF is below the coverage threshold",
  );
  // Identical K2S spam titles collapse to one; pagination suffixes collapse too.
  assert.equal(searchFileIndex(entries, "porn video teen milf", { limit: 20 }).length, 6);
  assert.equal(searchFileIndex(entries, "porn video teen milf", { limit: 20, dedupe: true }).length, 1);
  assert.equal(searchFileIndex(entries, "k2s release", { limit: 20, dedupe: true }).length, 1);
  // A query made only of technical words still searches (quality-only queries remain valid).
  assert.ok(searchFileIndex(entries, "1080p", { limit: 20 }).length >= 1);
});

test("the index cap reserves space for safe/mainstream entries", () => {
  const now = Date.now();
  const adult = Array.from({ length: 10 }, (_, i) => ({
    url: `https://rapidgator.net/file/${String(100 + i).padStart(12, "0")}/PornBB.Scene.${i}.1080p.mp4`,
    title: `PornBB XXX Scene ${i} 1080p.mp4`,
    hoster: "rapidgator" as const,
    source: "PornBB Videos",
    addedAt: now - i,
  }));
  const safe = Array.from({ length: 4 }, (_, i) => ({
    url: `https://rapidgator.net/file/${String(200 + i).padStart(12, "0")}/The.Matrix.1999.1080p.mkv`,
    title: `The.Matrix.${1999 + i}.1080p.BluRay.x264-GRP.mkv`,
    hoster: "rapidgator" as const,
    source: "RlsBB Movies",
    addedAt: now - 100 - i,
  }));
  const merged = mergeFileIndex([...adult, ...safe], [], 10);
  assert.equal(merged.length, 10);
  const keptSafe = merged.filter((entry) => entry.source === "RlsBB Movies");
  assert.equal(keptSafe.length, 3, "30% of the cap stays available for mainstream releases");
  assert.equal(merged.filter((entry) => entry.source === "PornBB Videos").length, 7);
});

test("index search returns defensive copies and computes language filters lazily", () => {
  const entries = [
    {
      url: "https://rapidgator.net/file/eeeeeeee/Harbor.2024.FRENCH.1080p.mkv",
      title: "Harbor.2024.FRENCH.1080p.mkv",
      hoster: "rapidgator" as const,
      source: "RlsBB Movies",
      addedAt: 1,
    },
  ];
  const first = searchFileIndex(entries, "harbor");
  assert.equal(first.length, 1);
  first.length = 0;
  assert.equal(searchFileIndex(entries, "harbor").length, 1, "cached results are returned as copies");
  assert.equal(searchFileIndex(entries, "harbor", { lang: "fr" }).length, 1, "French filter matches");
  assert.equal(searchFileIndex(entries, "harbor", { lang: "de" }).length, 0);
  const genericTitle = [
    {
      url: "https://rapidgator.net/file/ffffffff/Harbor.2024.FRENCH.1080p.mkv",
      title: "Generic forum thread heading",
      hoster: "rapidgator" as const,
      source: "Forum",
      addedAt: 2,
    },
  ];
  assert.equal(
    searchFileIndex(genericTitle, "harbor", { lang: "fr" }).length,
    1,
    "language filters read the file name when the title is generic",
  );
  assert.equal(searchFileIndex(genericTitle, "harbor", { lang: "en" }).length, 0);
});

test("Atom feeds prefer alternate links over self and enclosure entries", () => {
  const atom = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Show.S01E01.1080p.WEB-DL</title>
    <link rel="self" href="https://example.com/feed/self"/>
    <link rel="enclosure" href="https://cdn.example/episode.mp4"/>
    <link rel="alternate" href="https://example.com/post/episode-1"/>
    <id>tag:example.com,2026:1</id>
  </entry>
</feed>`;
  const items = parseFeed(atom);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.link, "https://example.com/post/episode-1");
});

test("search titles show the file name when only it names the query", async () => {
  const { searchEntryTitle } = await import("../src/sources/files/index.js");
  const entry = {
    title: "FileJokers Teenagers Collection - Page 1284",
    url: "https://filejoker.net/khsgzw7egaet/Lena-Paul-and-Bailey-Brooke-lesbian-blonde-ass-lic.mp4",
  };
  assert.match(searchEntryTitle(entry, "Lena Paul"), /^Lena Paul and Bailey Brooke/);
  assert.equal(searchEntryTitle(entry, "FileJokers Teenagers"), "FileJokers Teenagers Collection - Page 1284");
});

test("/api/files hides split archives that cannot stream", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-api-archive-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://rapidgator.net/file/aaaaaaaa/Quiet.Harbor.2024.1080p.part1.rar",
          title: "Quiet.Harbor.2024.1080p.part1.rar",
          hoster: "rapidgator",
          source: "Index",
          addedAt: now,
        },
        {
          url: "https://rapidgator.net/file/bbbbbbbb/Quiet.Harbor.2024.1080p.mkv",
          title: "Quiet.Harbor.2024.1080p.mkv",
          hoster: "rapidgator",
          source: "Index",
          addedAt: now - 1,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const res = await app.inject({ url: "/api/files?q=quiet+harbor&nsfw=1" });
    assert.equal(res.statusCode, 200);
    const results = (res.json() as { results: Array<{ title: string; url: string }> }).results;
    assert.ok(results.some((item) => item.title === "Quiet.Harbor.2024.1080p.mkv"));
    assert.ok(!results.some((item) => item.url.endsWith(".rar")), "split archive rows are filtered out");
  } finally {
    await app.close();
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("posters, RSS, OpenSearch and source health are served safely", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { clearPosterCache } = await import("../src/server/posters.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-posters-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://rapidgator.net/file/000000000001/x.mkv",
          title: "Boston.Blue.S02E07.1080p.WEB.h264-GRP.mkv",
          hoster: "rapidgator",
          source: "RlsBB TV",
          addedAt: now,
        },
        {
          url: "https://filejoker.net/abcdefabcdef/y.mp4",
          title: "Lena Paul 1080p",
          hoster: "filejoker",
          source: "PornBB XXX Videos",
          addedAt: now,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  clearPosterCache();
  const lookups: string[] = [];
  const http = fakeHttp((url) => {
    if (url.includes("cinemeta")) {
      lookups.push(url);
      return {
        json: {
          metas: [
            {
              id: "tt1",
              type: "series",
              name: "Boston Blue",
              poster: "https://images.metahub.space/poster/medium/tt1/img",
              releaseInfo: "2025-",
            },
          ],
        },
      };
    }
    return { text: "" };
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const page = await app.inject({ url: "/files" });
    assert.match(page.body, /\/files\/poster\?t=Boston\+Blue&amp;k=series/, "mainstream result gets a poster");
    const adultPage = await app.inject({ url: "/files", headers: { cookie: "qntm_mode=adult" } });
    assert.ok(adultPage.body.includes("Lena Paul"));
    assert.ok(!/poster\?t=Lena/.test(adultPage.body), "adult results never get a poster lookup");

    const poster = await app.inject({ url: "/files/poster?t=Boston%20Blue&k=series" });
    assert.equal(poster.statusCode, 302);
    assert.match(String(poster.headers.location), /\/img\//);
    const none = await app.inject({ url: "/files/poster?t=Nothing%20Here&k=movie" });
    assert.equal(none.statusCode, 404);

    const feed = await app.inject({ url: "/files/feed.xml?type=series" });
    assert.equal(feed.statusCode, 200);
    assert.match(String(feed.headers["content-type"]), /rss/);
    assert.ok(feed.body.includes("Boston.Blue.S02E07"));
    const adultFeed = await app.inject({ url: "/files/feed.xml", headers: { cookie: "qntm_mode=adult" } });
    assert.ok(!adultFeed.body.includes("Lena Paul"), "feeds are always safe mode");

    const open = await app.inject({ url: "/opensearch.xml" });
    assert.match(open.body, /files\?q=\{searchTerms\}/);
    assert.ok((await app.inject({ url: "/" })).body.includes('rel="search"'));

    const configure = await app.inject({ url: "/configure" });
    assert.ok(configure.body.includes("https://api.nzb.life/api"), "nzb.life quick add");
  } finally {
    await app.close();
    await rm(path, { force: true });
    delete process.env.FILE_INDEX_FILE;
    clearPosterCache();
  }
});

test("preview pictures: each link keeps the first content image of its own post", async () => {
  const { cleanImageUrl, firstImage, pageImages } = await import("../src/sources/files/post-images.js");
  const html = `
    <img src="/styles/logo.png"/>
    <div class="post" id="p1">
      <img src="https://forum.example/download/file.php?avatar=12.jpg" width="90" height="90"/>
      <div class="postbody"><h3>Show S01E01 1080p WEB</h3>
        <img data-src="https://picimg.net/cover-one.jpg" src="data:image/gif;base64,R0lGOD"/>
        <img src="https://picimg.net/screens-one.png"/>
        <a href="https://rapidgator.net/file/aaaaaaaaaaaa1/Show.S01E01.1080p.mkv.html">RAPiDGATOR</a>
      </div>
    </div>
    <div class="post" id="p2">
      <div class="postbody"><h3>Show S01E02 1080p WEB</h3>
        <img src="https://img.example/smilies/wink.gif"/>
        <img src="https://picimg.net/cover-two.jpg"/>
        <a href="https://nitroflare.com/view/BBBBBBBBBBBB2/Show.S01E02.1080p.mkv">NF</a>
      </div>
    </div>
    <div class="post" id="p3"><div class="postbody"><p>No picture here</p>
      <a href="https://ddownload.com/abcdefabcdef/Show.S01E03.1080p.mkv">DDownload</a></div></div>`;
  const entries = extractPageEntries(html, "https://forum.example/viewtopic.php?t=1", "Forum");
  const byFile = Object.fromEntries(entries.map((e) => [e.url.split("/").pop(), e.image]));
  assert.equal(byFile["Show.S01E01.1080p.mkv.html"], "https://picimg.net/cover-one.jpg");
  assert.equal(byFile["Show.S01E02.1080p.mkv"], "https://picimg.net/cover-two.jpg");
  assert.equal(byFile["Show.S01E03.1080p.mkv"], undefined, "no picture is borrowed from another post");

  // A link whose text is the hoster URL takes the post or page title instead of a file id.
  const urlAnchor = extractPageEntries(
    `<html><head><title>Collection Films Feature Vignettes</title></head><body>
      <a href="https://filejoker.net/84dxqdorou33">https://filejoker.net/84dxqdorou33</a></body></html>`,
    "https://forum.example/183980-collection-films.html",
    "Forum",
  );
  assert.equal(urlAnchor[0]?.title, "Collection Films Feature Vignettes");

  // Chrome is skipped: logos, avatars, smilies, tiny images, file-host branding, private hosts.
  assert.deepEqual(
    pageImages(html, "https://forum.example/").map((i) => i.url),
    ["https://picimg.net/cover-one.jpg", "https://picimg.net/screens-one.png", "https://picimg.net/cover-two.jpg"],
  );
  assert.equal(cleanImageUrl("https://rapidgator.net/images/file.jpg", "https://x.example/"), undefined);
  assert.equal(
    cleanImageUrl("https://img3.pixhost.cc/images/7482/a.jpg", "https://x.example/"),
    undefined,
    "no pixhost",
  );
  assert.equal(cleanImageUrl("https://t1.pixhost.to/thumbs/1/a.jpg", "https://x.example/"), undefined, "no pixhost");
  assert.equal(cleanImageUrl("http://192.168.1.10/a.jpg", "https://x.example/"), undefined);
  assert.equal(cleanImageUrl("https://cdn.example/page.html", "https://x.example/"), undefined);
  // An image repeated across the page is a banner, not a release picture.
  const repeated = '<img src="https://cdn.example/ad.jpg"/>'.repeat(3);
  assert.deepEqual(pageImages(repeated, "https://x.example/"), []);
  assert.equal(
    firstImage('<p><img src="https://picimg.net/feed-cover.png"/></p>', "https://blog.example/"),
    "https://picimg.net/feed-cover.png",
  );

  // Articles that only carry their cover in the social-card tags, and thumbnails that put the
  // full picture in `srcset`, still yield a preview for every link in the post.
  const article = `<!doctype html><html><head>
    <meta property="og:type" content="article"/>
    <meta property="og:image" content="https://picimg.net/featured.jpg"/>
    </head><body><article><h1>Movie.2024.1080p.WEB</h1>
    <img src="data:image/gif;base64,R0lGOD" srcset="https://picimg.net/small.jpg 320w, https://picimg.net/large.jpg 1200w"/>
    <p><a href="https://rapidgator.net/file/aaaaaaaaaaaa1/Movie.2024.1080p.mkv">RAPiDGATOR</a>
    <a href="https://nitroflare.com/view/BBBBBBBBBBBB2/Movie.2024.1080p.mkv">NF</a></p>
    </article></body></html>`;
  const articleImages = extractPageEntries(article, "https://blog.example/movie", "Blog").map((e) => e.image);
  assert.deepEqual(articleImages, ["https://picimg.net/large.jpg", "https://picimg.net/large.jpg"]);
  const metaOnly = article.replace(/<img[^>]+>/, "");
  assert.deepEqual(
    extractPageEntries(metaOnly, "https://blog.example/movie", "Blog").map((e) => e.image),
    ["https://picimg.net/featured.jpg", "https://picimg.net/featured.jpg"],
    "the article's social-card cover stands in when the body has no picture",
  );
  const listing = metaOnly.replace(/<article>|<\/article>/g, "").replace(/<meta property="og:type"[^>]*>/, "");
  assert.deepEqual(
    extractPageEntries(listing, "https://blog.example/", "Blog").map((e) => e.image),
    [undefined, undefined],
    "a listing page does not copy one cover onto every post",
  );
});

test("index entries store only a valid preview address and keep the first one found", () => {
  const state = parseFileIndex(
    JSON.stringify({
      v: 1,
      updatedAt: 1,
      entries: [
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa1/a.mkv",
          title: "A",
          hoster: "rapidgator",
          source: "S",
          addedAt: 1,
          image: "https://picimg.net/a.jpg",
        },
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa2/b.mkv",
          title: "B",
          hoster: "rapidgator",
          source: "S",
          addedAt: 1,
          image: "http://127.0.0.1/b.jpg",
        },
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa3/c.mkv",
          title: "C",
          hoster: "rapidgator",
          source: "S",
          addedAt: 1,
          image: 42,
        },
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa4/d.mkv",
          title: "D",
          hoster: "rapidgator",
          source: "S",
          addedAt: 1,
          image: "https://img1.pixhost.cc/images/1/d.jpg",
        },
      ],
    }),
  );
  assert.deepEqual(
    state.entries.map((e) => e.image),
    ["https://picimg.net/a.jpg", undefined, undefined, undefined],
  );
  const merged = mergeFileIndex(state.entries, [
    {
      url: "https://rapidgator.net/file/aaaaaaaaaaaa1/a.mkv",
      title: "A",
      hoster: "rapidgator",
      source: "T",
      addedAt: 2,
      image: "https://picimg.net/new.jpg",
    },
    {
      url: "https://rapidgator.net/file/aaaaaaaaaaaa2/b.mkv",
      title: "B",
      hoster: "rapidgator",
      source: "T",
      addedAt: 2,
      image: "https://picimg.net/b.jpg",
    },
  ]);
  const images = Object.fromEntries(merged.map((e) => [e.title, e.image]));
  assert.equal(images.A, "https://picimg.net/a.jpg", "existing preview kept");
  assert.equal(images.B, "https://picimg.net/b.jpg", "older entries pick one up when seen again");
});

test("Pixeldrain links are recognised, indexed and play through the public API", async () => {
  assert.equal(hosterIdForUrl("https://pixeldrain.com/u/AbCd1234"), "pixeldrain");
  assert.equal(isIndexableFileUrl("https://pixeldrain.com/u/AbCd1234"), true);
  assert.equal(isIndexableFileUrl("https://pixeldrain.com/l/List5678"), true);
  assert.equal(isIndexableFileUrl("https://pixeldrain.com/about"), false);
  assert.equal(isIndexableFileUrl("https://bunkr.cr/a/AlbumId1"), true);
  assert.equal(isIndexableFileUrl("https://bunkr.cr/faq"), false);
  assert.deepEqual(
    extractHosterLinks("see https://pixeldrain.com/u/AbCd1234 now").map((l) => l.hoster),
    ["pixeldrain"],
  );
  const config = normalizeConfig({});
  const http = fakeHttp((url) => {
    if (url === "https://pixeldrain.com/api/list/List5678") {
      return {
        json: {
          files: [
            { id: "small111", name: "sample.mp4", size: 10, mime_type: "video/mp4" },
            { id: "big22222", name: "Movie.2024.1080p.mkv", size: 9_000, mime_type: "video/x-matroska" },
            { id: "cover333", name: "cover.jpg", size: 99_999, mime_type: "image/jpeg" },
          ],
        },
      };
    }
    return {};
  });
  const file = await resolveHoster("https://pixeldrain.com/u/AbCd1234", { http, config });
  assert.equal(file?.url, "https://pixeldrain.com/api/file/AbCd1234");
  const list = await resolveHoster("https://pixeldrain.com/l/List5678", { http, config });
  assert.equal(list?.url, "https://pixeldrain.com/api/file/big22222", "largest video in the list");
});

test("host previews come from Pixeldrain and Bunkr on demand, never from GoFile, FileJoker or K2S", async () => {
  const { hostPreview, hasHostPreview, resetHostPreviewsForTests } = await import("../src/sources/hosters/previews.js");
  resetHostPreviewsForTests();
  const calls: string[] = [];
  const http: HttpClient = {
    json: async <T>(url: string): Promise<T> => {
      calls.push(url);
      throw new Error(`unexpected ${url}`);
    },
    text: async (url: string) => {
      calls.push(url);
      return {
        status: 200,
        headers: new Headers(),
        url,
        body: '<meta property="og:image" content="https://bunkr.cr/images/logo.png"/><div><img src="https://i-pizza.bunkr.ru/thumbs/clip-1.png"/></div>',
      };
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("", { status: 404 }),
  };
  const ctx = { http, logger };
  assert.equal(
    await hostPreview("https://pixeldrain.com/u/AbCd1234", ctx),
    "https://pixeldrain.com/api/file/AbCd1234/thumbnail",
  );
  assert.equal(calls.length, 0, "Pixeldrain needs no lookup");
  assert.equal(await hostPreview("https://bunkr.cr/a/AlbumId1", ctx), "https://i-pizza.bunkr.ru/thumbs/clip-1.png");
  const before = calls.length;
  await hostPreview("https://bunkr.cr/a/AlbumId1", ctx);
  assert.equal(calls.length, before, "the address is remembered for a while");
  for (const link of [
    "https://gofile.io/d/Go1234",
    "https://filejoker.net/abcdef123456",
    "https://k2s.cc/file/62e79580a551c",
  ]) {
    assert.equal(hasHostPreview(link), false);
    assert.equal(await hostPreview(link, ctx), undefined);
  }
  assert.equal(calls.length, before, "GoFile, FileJoker and K2S are never contacted");
});

test("GoFile links play with the user's premium account token and stay quiet without one", async () => {
  const seen: Array<{ url: string; auth?: string }> = [];
  const http: HttpClient = {
    json: async <T>(url: string, opts?: HttpOptions): Promise<T> => {
      seen.push({ url, auth: (opts?.headers as Record<string, string> | undefined)?.authorization });
      return {
        status: "ok",
        data: {
          children: {
            a: { type: "file", name: "small.nfo", size: 10, link: "https://store9.gofile.io/download/a/small.nfo" },
            b: {
              type: "file",
              name: "Movie.2024.1080p.mkv",
              size: 9_000,
              link: "https://store9.gofile.io/download/b/Movie.mkv",
            },
          },
        },
      } as T;
    },
    text: async (url: string) => ({ status: 200, headers: new Headers(), body: "", url }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("", { status: 404 }),
  };
  assert.equal(await resolveHoster("https://gofile.io/d/NoTok1", { http, config: normalizeConfig({}) }), undefined);
  assert.equal(seen.length, 0, "no token, no request");
  const config = normalizeConfig({ v: 1, files: { hosters: { gofile: { token: "acct-token" } } } });
  const resolved = await resolveHoster("https://gofile.io/d/WithTok1", { http, config });
  assert.equal(seen[0]?.url, "https://api.gofile.io/contents/WithTok1");
  assert.equal(seen[0]?.auth, "Bearer acct-token");
  assert.equal(resolved?.url, "https://store9.gofile.io/download/b/Movie.mkv");
  assert.equal(resolved?.headers?.cookie, "accountToken=acct-token");
});

test("minor-coded, JAV and idol material is never indexed or shown", async () => {
  const { isBlockedContent } = await import("../src/sources/files/blocklist.js");
  for (const [title, source] of [
    ["Some lolita video", "PornBB HD Videos"],
    ["Preteen model set", "Dork"],
    ["[MMR-AA314] Karin Maeda - I Really Like TEEN やっぱり10代（TEEN）が好き", "Search"],
    ["JK uniform clip", "Search"],
    ["Madi Collins - Sweet Redhead Schoolgirl.mp4", "PornBB HD Videos"],
    ["Liloo - liloo school girl 4k backstage", "Dork"],
    ["Brazzers.2024.Schoolgirl.Special.1080p.XXX", "Dork"],
    ["YAKO-103 The Girl I Found. 143 cm", "Search"],
    ["SSIS-123 Uncensored 1080p", "Dork"],
    ["FC2-PPV-1234567 amateur", "Dork"],
    ["Hidden cam dressing room", "PornBB HD Videos"],
    ["OnlyFans leaked scene", "Dork"],
    ["Deepfake celebrity clip", "Search"],
    ["Upskirt in the street", "Dork"],
    ["花井美理 – Empress Rose", "Search"],
    ["Any title at all", "Akiba-Online latest posts"],
    ["Any title at all", "JAV-Load"],
    ["Any title at all", "Akiba idol DVD/BluRay"],
    ["Posts by momsjav2 - JAVLibrary", "Dork"],
  ] as const) {
    assert.equal(isBlockedContent(title, source), true, `${title} (${source})`);
  }
  assert.equal(
    isBlockedContent("FileJoker - 1.07 GB", "Dork", "https://filejoker.net/abcdef123456/Cute_Schoolgirl_Scene.mp4"),
    true,
    "the link's file name counts too",
  );
  assert.equal(isBlockedContent("Java.Heat.2013.1080p.BluRay.x264", "RlsBB Movies"), false);
  for (const [title, source] of [
    ["Abbott.Elementary.S06E08.720p.WEB.H264-JFF.mkv", "RlsBB TV"],
    ["High.School.Musical.2006.1080p.BluRay.x264-GRP", "RlsBB Movies"],
    ["The.Karate.Kid.1984.2160p.UHD.BluRay.REMUX", "RlsBB Movies"],
    ["Children.of.Men.2006.1080p.BluRay.x264", "SCNLOG Movies"],
    ["Godzilla.Minus.One.2023.JAPANESE.1080p.WEB-DL", "RlsBB Movies"],
    ["The.Leak.2024.1080p.WEB-DL", "RlsBB Movies"],
    ["Brazzers.23.03.19.Some.Name.XXX.1080p.MP4", "Dork"],
    ["LetsDoeIt-2024 Some Scene 1080p", "Dork"],
  ] as const) {
    assert.equal(isBlockedContent(title, source), false, `${title} (${source})`);
  }
  // Blocked entries vanish from an existing index on read and never come back on merge.
  const state = parseFileIndex(
    JSON.stringify({
      v: 1,
      updatedAt: 1,
      entries: [
        {
          url: "https://k2s.cc/file/62e79580a551c",
          title: "SSIS-123 Uncensored",
          hoster: "keep2share",
          source: "Dork",
          addedAt: 1,
        },
        {
          url: "https://k2s.cc/file/62e79580a551d",
          title: "Studio scene XXX 1080p",
          hoster: "keep2share",
          source: "Dork",
          addedAt: 1,
        },
      ],
    }),
  );
  assert.deepEqual(
    state.entries.map((e) => e.title),
    ["Studio scene XXX 1080p"],
  );
  const merged = mergeFileIndex(state.entries, [
    {
      url: "https://rapidgator.net/file/aaaaaaaaaaaa9/x.mkv",
      title: "Anything",
      hoster: "rapidgator",
      source: "JAV-Load",
      addedAt: 2,
    },
  ]);
  assert.equal(merged.length, 1);
});

test("FileJoker opens with a normal account login, because website accounts have no API key", async () => {
  const http = fakeHttp((url) => {
    if (url === "https://filejoker.net/login") {
      return { text: '<form method="post" action="/login"><input name="op" value="login"></form>' };
    }
    if (url.includes("login-test-")) {
      return {
        text: '<div><a id="downloadbtn" href="https://s12.filejoker.net/a1/Scene.1080p.mp4">Download File</a></div>',
      };
    }
    return { text: "<html></html>" };
  });
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
  });
  const resolved = await resolveHoster("https://filejoker.net/login-test-1/Scene.1080p.mp4", {
    http,
    config,
    logger,
  });
  assert.equal(resolved?.url, "https://s12.filejoker.net/a1/Scene.1080p.mp4");
});

test("FileJoker login posts the AJAX form with X-Requested-With and accepts data-status ok", async () => {
  const fixturePassword = ["fixture", "password"].join("-");
  let loginPost: { headers?: Record<string, string>; body?: string } | undefined;
  const http = {
    raw: async (url: string, opts?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      if (url !== "https://filejoker.net/login") return new Response("", { status: 200 });
      if (opts?.method === "POST") {
        loginPost = { headers: opts.headers, body: opts.body };
        return new Response('<div data-status="ok"></div>', { status: 200 });
      }
      return new Response(
        '<form method="post" action="/login"><input name="op" value="login"><input name="rand" value="abc"></form>',
        { status: 200 },
      );
    },
    text: async (url: string) => ({
      status: 200,
      headers: new Headers(),
      body: url.includes("filejoker.net")
        ? '<html><body><a id="downloadbtn" href="https://s12.filejoker.net/a1/Scene.1080p.mp4">Download File</a></body></html>'
        : "",
      url,
    }),
    json: async () => ({}),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
  } as unknown as HttpClient;
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: fixturePassword } } },
  });
  const resolved = await resolveHoster("https://filejoker.net/login-test-ajax/Scene.1080p.mp4", {
    http,
    config,
    logger,
  });
  assert.equal(resolved?.url, "https://s12.filejoker.net/a1/Scene.1080p.mp4");
  assert.equal(loginPost?.headers?.["x-requested-with"], "XMLHttpRequest");
  assert.match(loginPost?.body ?? "", /email=me%40example\.com/);
  assert.match(loginPost?.body ?? "", /rand=abc/);
});

test("the account checker explains FileJoker login/captcha and that website accounts have no API key", async () => {
  const { checkOtherAccounts } = await import("../src/debrid/account.js");
  const fixturePassword = ["fixture", "password"].join("-");
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: fixturePassword } } },
  });
  const ajaxHttp = (postBody: string) =>
    ({
      raw: async (url: string, opts?: { method?: string }) =>
        url === "https://filejoker.net/login"
          ? opts?.method === "POST"
            ? new Response(postBody, { status: 200 })
            : new Response('<form method="post" action="/login"><input name="op" value="login"></form>', {
                status: 200,
              })
          : new Response("", { status: 200 }),
    }) as unknown as HttpClient;
  const good = await checkOtherAccounts(config, ajaxHttp('<div data-status="ok"></div>'));
  assert.equal(good.find((check) => check.label === "FileJoker")?.ok, true);
  const captcha = await checkOtherAccounts(config, ajaxHttp('<div data-status="bad" data-captcha="yes"></div>'));
  const captchaCheck = captcha.find((check) => check.label === "FileJoker");
  assert.equal(captchaCheck?.ok, false);
  assert.match(captchaCheck?.error ?? "", /captcha/i);

  const resellerKey = ["fixture", "reseller", "key"].join("-");
  const keyOnly = normalizeConfig({ files: { hosters: { filejoker: { apiKey: resellerKey } } } });
  const keyChecks = await checkOtherAccounts(keyOnly, ajaxHttp(""));
  const keyCheck = keyChecks.find((check) => check.label === "FileJoker");
  assert.equal(keyCheck?.ok, false);
  assert.match(keyCheck?.error ?? "", /no API key/i);
});

test("premium host links are paired with the account that can open them", () => {
  const none = normalizeConfig({});
  const withDebrid = normalizeConfig({ debrid: { realdebrid: "RD" } });
  const withLogin = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
  });
  assert.equal(hosterPlayable("rapidgator", none), false, "no account behind a premium host");
  assert.equal(hosterPlayable("rapidgator", withDebrid), true);
  assert.equal(hosterPlayable("filejoker", none), false);
  assert.equal(hosterPlayable("filejoker", withLogin), true, "a FileJoker login is enough");
  assert.equal(hosterPlayable("gofile", none), true, "free hosts need nothing");
  assert.equal(hosterHasLogin("filejoker", withLogin), true);
  assert.equal(hosterHasLogin("filejoker", withDebrid), false);
  // The fallback map is verified against the providers' published host lists: none of
  // these debrids still lists FileJoker, but Real-Debrid still unlocks keep2share.
  assert.deepEqual(hosterUnlockers("filejoker", ["realdebrid", "torbox", "alldebrid", "offcloud"]), []);
  assert.deepEqual(hosterUnlockers("keep2share", ["torbox", "realdebrid", "alldebrid"]), ["realdebrid"]);
  assert.deepEqual(hosterUnlockers("gofile", ["torbox"]), ["torbox"], "TorBox web downloads include GoFile");
  // The wider host set from the live lists (Real-Debrid / TorBox / AllDebrid).
  assert.deepEqual(hosterUnlockers("mega", ["realdebrid", "torbox", "alldebrid"]), [
    "realdebrid",
    "torbox",
    "alldebrid",
  ]);
  assert.deepEqual(hosterUnlockers("filer", ["realdebrid", "torbox", "alldebrid"]), ["realdebrid", "torbox"]);
  assert.deepEqual(hosterUnlockers("filer", ["offcloud", "torbox"]), ["offcloud", "torbox"]);
  assert.deepEqual(hosterUnlockers("clicknupload", ["alldebrid", "realdebrid"]), ["realdebrid"]);
  assert.equal(hosterPlayable("mega", none), false);
  assert.equal(hosterPlayable("mega", normalizeConfig({ debrid: { torbox: "TB" } })), true);
});

test("debrid host lists refresh from the providers and keep a bad answer from emptying the map", async () => {
  resetDebridHosts();
  const calls: string[] = [];
  const http = {
    json: async (url: string) => {
      calls.push(url);
      if (url.includes("real-debrid")) {
        return { "keep2share.cc": {}, "rapidgator.net": {}, "unknown-host.example": {} };
      }
      if (url.includes("torbox")) {
        return {
          data: [
            { domains: ["mediafire.com"], status: true },
            { domains: ["nitroflare.com"], status: false },
          ],
        };
      }
      if (url.includes("alldebrid")) {
        return { data: { hosts: { "1fichier": { domains: ["1fichier.com"], status: true } } } };
      }
      return {};
    },
  } as unknown as HttpClient;
  await refreshDebridHosts(http, logger);
  // Real-Debrid: mapped domains only; TorBox: status=false hosts dropped; AllDebrid parsed.
  assert.deepEqual(hosterUnlockers("keep2share", ["realdebrid", "torbox"]), ["realdebrid"]);
  assert.deepEqual(hosterUnlockers("rapidgator", ["realdebrid", "torbox", "alldebrid"]), ["realdebrid"]);
  assert.deepEqual(hosterUnlockers("mediafire", ["torbox"]), ["torbox"]);
  assert.deepEqual(hosterUnlockers("nitroflare", ["torbox", "realdebrid"]), []);
  assert.deepEqual(hosterUnlockers("1fichier", ["alldebrid", "torbox"]), ["alldebrid"]);
  assert.ok(calls.some((url) => url.includes("torbox.app")));

  // Aliases in the live lists map to the same host (Mega mirrors, Turbobit's many domains).
  const aliased = {
    json: async (url: string) => {
      if (url.includes("real-debrid")) return { "mega.nz": {}, "turbobit.cloud": {} };
      if (url.includes("torbox")) return { data: [{ domains: ["filer.net", "pixeldrain.dev"], status: true }] };
      if (url.includes("alldebrid")) return { data: { hosts: { isra: { domains: ["isra.cloud"], status: true } } } };
      return {};
    },
  } as unknown as HttpClient;
  await refreshDebridHosts(aliased, logger);
  assert.deepEqual(hosterUnlockers("mega", ["realdebrid", "torbox"]), ["realdebrid"]);
  assert.deepEqual(hosterUnlockers("turbobit", ["realdebrid"]), ["realdebrid"]);
  assert.deepEqual(hosterUnlockers("filer", ["torbox"]), ["torbox"]);
  assert.deepEqual(hosterUnlockers("pixeldrain", ["torbox"]), ["torbox"]);
  assert.deepEqual(hosterUnlockers("isracloud", ["alldebrid"]), ["alldebrid"]);
  resetDebridHosts();

  // A failed fetch keeps the previous list instead of wiping it.
  const failing = {
    json: async () => {
      throw new Error("network down");
    },
  } as unknown as HttpClient;
  await refreshDebridHosts(failing, logger);
  assert.deepEqual(hosterUnlockers("keep2share", ["realdebrid"]), ["realdebrid"]);
  resetDebridHosts();
});

test("Debrid-Link and Premiumize public host lists refresh their pairings", async () => {
  resetDebridHosts();
  const http = {
    json: async (url: string) => {
      if (url.includes("debrid-link")) {
        return {
          success: true,
          value: [
            { domains: ["clicknupload.link", "clickndownload.org"], status: 1 },
            { domains: ["ddownload.com"], status: 0 },
            { domains: ["u.pcloud.link"], status: 1 },
          ],
        };
      }
      if (url.includes("premiumize")) {
        return {
          status: "success",
          cache: ["mega.nz", "file.al"],
          directdl: ["filer.net"],
          queue: ["gofile.io"],
          aliases: { "mega.nz": ["mega.io"] },
        };
      }
      return {};
    },
  } as unknown as HttpClient;
  try {
    await refreshDebridHosts(http, logger);
    assert.deepEqual(hosterUnlockers("clicknupload", ["debridlink"]), ["debridlink"]);
    assert.deepEqual(hosterUnlockers("ddownload", ["debridlink"]), [], "down hosts do not count");
    assert.deepEqual(hosterUnlockers("pcloud", ["debridlink"]), ["debridlink"]);
    assert.deepEqual(hosterUnlockers("mega", ["premiumize"]), ["premiumize"]);
    assert.deepEqual(hosterUnlockers("filer", ["premiumize"]), ["premiumize"]);
    assert.deepEqual(hosterUnlockers("gofile", ["premiumize"]), ["premiumize"]);
    // A failed or empty answer keeps the previous list.
    await refreshDebridHosts({ json: async () => ({ value: [], cache: [] }) } as unknown as HttpClient, logger);
    assert.deepEqual(hosterUnlockers("pcloud", ["debridlink"]), ["debridlink"]);
    assert.deepEqual(hosterUnlockers("mega", ["premiumize"]), ["premiumize"]);
  } finally {
    resetDebridHosts();
  }
});

test("FileJoker follows its own download forms, never the payment or login form", async () => {
  const fileUrl = "https://filejoker.net/form-flow-1/Scene.mp4";
  const seen: string[] = [];
  const http = {
    text: async (url: string, opts?: { method?: string; body?: string; headers?: Record<string, string> }) => {
      seen.push(`${opts?.method ?? "GET"} ${url} ${opts?.body ?? ""}`.trim());
      let body = "<html></html>";
      const headers = new Headers();
      if (url === "https://filejoker.net/login" && (opts?.method ?? "GET") === "GET") {
        body = '<form action="/login" method="post"><input name="op" value="login"><input name="email"></form>';
      } else if (url === "https://filejoker.net/login" && opts?.method === "POST") {
        headers.set("set-cookie", "xfss=session1; path=/");
      } else if (url.startsWith("https://filejoker.net/form-flow-1") && (opts?.method ?? "GET") === "GET") {
        // The site's login form comes first: it must not be mistaken for the download form.
        body =
          '<form action="/login" method="post"><input name="op" value="login"><input name="email"></form>' +
          '<form action="/" method="post"><input name="op" value="payments"><input name="pm_id"></form>' +
          `<form action="${fileUrl}" method="post"><input name="op" value="download1"><input name="id" value="form-flow-1"></form>`;
      } else if (opts?.method === "POST" && (opts.body ?? "").includes("op=download1")) {
        body = `<form action="${fileUrl}" method="post"><input name="op" value="download2"><input name="id" value="form-flow-1"></form>`;
      } else if (opts?.method === "POST" && (opts.body ?? "").includes("op=download2")) {
        body = '<a id="downloadbtn" href="https://s3.filejoker.net/a/b/Scene.mp4">Download</a>';
      }
      return { status: 200, headers, body, url };
    },
  } as never;
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
  });
  const resolved = await resolveHoster(fileUrl, { http, config, logger });
  assert.equal(resolved?.url, "https://s3.filejoker.net/a/b/Scene.mp4");
  assert.match(String(resolved?.headers?.cookie), /xfss=session1/, "the login cookie travels to playback");
  assert.equal(resolved?.headers?.referer, "https://filejoker.net/");
  assert.ok(
    seen.some((line) => line.includes("POST") && line.includes("op=download1")),
    "the download form is submitted, not the payment one",
  );
  assert.ok(!seen.some((line) => line.includes("op=payments") && line.startsWith("POST")));
});

test("FileJoker resolves with a browser session cookie without a server login", async () => {
  const fileUrl = "https://filejoker.net/cookie123/Scene.1080p.mp4";
  let loginCalls = 0;
  const http = {
    text: async (url: string) => {
      if (url.includes("/login")) loginCalls += 1;
      return {
        status: 200,
        headers: new Headers(),
        body: '<a id="downloadbtn" href="https://s4.filejoker.net/x/Scene.1080p.mp4">Download</a>',
        url,
      };
    },
  } as never;
  const config = normalizeConfig({
    files: { hosters: { filejoker: { cookie: "xfss=browsersession" } } },
  });
  const resolved = await resolveHoster(fileUrl, { http, config, logger });
  assert.equal(resolved?.url, "https://s4.filejoker.net/x/Scene.1080p.mp4");
  assert.match(String(resolved?.headers?.cookie), /xfss=browsersession/);
  assert.equal(loginCalls, 0, "the server never posts credentials when a cookie is supplied");
});

test("FileJoker resolves relative download buttons with id before href", async () => {
  const fileUrl = "https://filejoker.net/relative123/Scene.1080p.mp4";
  const http = {
    text: async (url: string, opts?: { method?: string }) => {
      let body = "<html></html>";
      const headers = new Headers();
      if (url === "https://filejoker.net/login" && (opts?.method ?? "GET") === "GET") {
        body = '<form action="/login" method="post"><input name="op" value="login"></form>';
      } else if (url === "https://filejoker.net/login") {
        headers.set("set-cookie", "xfss=session2; path=/");
      } else if (url === fileUrl) {
        body = '<html><a id="downloadbtn" href="/download/xyz/Scene.1080p.mp4">Download File</a></html>';
      }
      return { status: 200, headers, body, url };
    },
  } as never;
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
  });
  const resolved = await resolveHoster(fileUrl, { http, config, logger });
  assert.equal(resolved?.url, "https://filejoker.net/download/xyz/Scene.1080p.mp4");
  assert.match(String(resolved?.headers?.cookie), /xfss=session2/);
});

test("index streams are offered when a host login can open them, and only for playable hosts", async () => {
  const { indexSource, indexStreamsEnabled, resetIndexSourceCache } = await import(
    "../src/sources/files/index-source.js"
  );
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const path = join(tmpdir(), `quantum-index-login-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/loginidx1/Interstellar.2024.1080p.mkv",
          title: "Interstellar.2024.1080p.WEB.x264-GRP",
          hoster: "filejoker",
          source: "Feed",
          addedAt: Date.now(),
        },
        {
          url: "https://rapidgator.net/file/loginidx2/Interstellar.2024.720p.mkv",
          title: "Interstellar.2024.720p.WEB.x264-GRP",
          hoster: "rapidgator",
          source: "Feed",
          addedAt: Date.now(),
        },
      ],
      updatedAt: Date.now(),
    },
    path,
  );
  resetIndexSourceCache();
  const loginOnly = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
  });
  assert.equal(indexStreamsEnabled(loginOnly), true);
  const ctx = { config: loginOnly, http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  const found = await indexSource.search({ type: "movie", title: "Interstellar", year: 2024 }, ctx as never, 10);
  assert.deepEqual(
    found.map((candidate) => candidate.hoster),
    ["filejoker"],
    "Rapidgator needs a debrid account this visitor does not have",
  );
});

test("new-file catalogs page the whole index, dedupe releases and drop id-only links", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { indexedRecent, resetIndexEntriesCache, cleanIndexTitle, recentTitleKey, indexEntryTitle } = await import(
    "../src/sources/files/index.js"
  );
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-recent-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/nk9upbrkbhwo",
          title: "nk9upbrkbhwo",
          hoster: "filejoker",
          source: 'Dork: "filejoker" 2160p',
          addedAt: now + 10,
        },
        {
          url: "https://filejoker.net/int/Interstellar.2014.1080p.mkv",
          title: "Interstellar.2014.1080p.mkv",
          hoster: "filejoker",
          source: "SCNLOG Movies",
          addedAt: now + 2,
        },
        {
          url: "https://rapidgator.net/file/1/Prime.Evil.1988.1080p.mkv",
          title: "Download file Prime.Evil.1988.1080p.mkv",
          hoster: "rapidgator",
          source: "RlsBB Movies",
          addedAt: now + 1,
        },
        {
          url: "https://rapidgator.net/file/2/Prime.Evil.1988.2160p.mkv",
          title: "Prime.Evil.1988.2160p.mkv",
          hoster: "rapidgator",
          source: "RlsBB Movies",
          addedAt: now,
        },
        {
          url: "https://filejoker.net/x/Sophie.Dee.2025.1080p.mkv",
          title: "Sophie.Dee.2025.1080p.mkv",
          hoster: "filejoker",
          source: "SCNLOG XXX",
          addedAt: now + 3,
        },
        {
          url: "https://rapidgator.net/file/3/The.Matrix.1999.2160p.mkv",
          title: "The.Matrix.1999.2160p.mkv",
          hoster: "rapidgator",
          source: "RlsBB Movies",
          addedAt: now + 4,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  try {
    assert.equal(cleanIndexTitle("Download file Prime.Evil.1988.mkv"), "Prime.Evil.1988.mkv");
    assert.equal(cleanIndexTitle("DOWNLOAD --->>> flexi-girls-195"), "flexi-girls-195");
    assert.equal(
      indexEntryTitle({
        title: ">>>Download from Filejoker (796.35 MB)<<<",
        url: "https://filejoker.net/wldoghyeydii",
      }),
      "",
      "a size-only anchor with an id-only link has no title worth showing",
    );
    assert.equal(
      indexEntryTitle({
        title: "Click Here To Watch-Download Video at TEZFILES",
        url: "https://tezfiles.com/file/b5c9/MY_PRIVATE_CLIPS.mp4",
      }),
      "MY_PRIVATE_CLIPS.mp4",
      "a generic anchor falls back to the file name",
    );
    assert.equal(recentTitleKey("Movie.2024.1080p.mkv"), recentTitleKey("Movie.2024.2160p.WEB-DL.mkv"));
    assert.notEqual(recentTitleKey("Show.S01E01.1080p.mkv"), recentTitleKey("Show.S01E02.1080p.mkv"));

    const safe1 = await indexedRecent(2, "safe", 0);
    assert.deepEqual(
      safe1.map((candidate) => candidate.title),
      ["The.Matrix.1999.2160p.mkv", "Interstellar.2014.1080p.mkv"],
      "newest first, one row per release",
    );
    const safe2 = await indexedRecent(2, "safe", 2);
    assert.deepEqual(
      safe2.map((candidate) => candidate.title),
      ["Prime.Evil.1988.1080p.mkv"],
      "the 2160p copy collapses into the same release",
    );
    assert.equal((await indexedRecent(2, "safe", 3)).length, 0, "the safe list ends after its last row");

    const adult = await indexedRecent(10, "adultOnly", 0);
    assert.deepEqual(
      adult.map((candidate) => candidate.title),
      ["Sophie.Dee.2025.1080p.mkv"],
      "adult rows exclude mainstream links and links titled only with a hoster id",
    );
    const mixed = await indexedRecent(10, "mixed", 0);
    assert.equal(mixed.length, 4, "mixed interleaves mainstream and adult rows");

    assert.deepEqual(
      (await indexedRecent(10, "safe", 0, { hoster: "rapidgator" })).map((candidate) => candidate.hoster),
      ["rapidgator", "rapidgator"],
    );
    assert.deepEqual(
      (await indexedRecent(10, "mixed", 0, { word: "prime" })).map((candidate) => candidate.title),
      ["Prime.Evil.1988.1080p.mkv"],
    );
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("the files API suggests titles and pages search results", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { buildServer } = await import("../src/server/app.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-api-files-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/quiet1/Quiet.Harbor.2025.1080p.mkv",
          title: "Quiet.Harbor.2025.1080p.mkv",
          hoster: "filejoker",
          source: "RlsBB Movies",
          image: "https://picimg.net/quiet.jpg",
          addedAt: now,
        },
        {
          url: "https://k2s.cc/file/quiet2/Quiet.Harbor.2025.2160p.mkv",
          title: "Quiet.Harbor.2025.2160p.mkv",
          hoster: "keep2share",
          source: "RlsBB Movies",
          addedAt: now - 1,
        },
        {
          url: "https://filejoker.net/quiet3/Quiet.Harbor.2025.720p.mkv",
          title: "Quiet.Harbor.2025.720p.mkv",
          hoster: "filejoker",
          source: "RlsBB Movies",
          addedAt: now - 2,
        },
        {
          url: "https://filejoker.net/private1/Private.Scene.2025.1080p.mkv",
          title: "Private.Scene.2025.1080p.mkv",
          hoster: "filejoker",
          source: "SCNLOG XXX",
          addedAt: now - 3,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const suggest = await app.inject({ url: "/api/files/suggest?q=quiet&limit=5" });
    assert.equal(suggest.statusCode, 200);
    const data = suggest.json();
    assert.equal(data.suggestions.length, 1, "one suggestion per release, not per quality or mirror");
    assert.ok(data.suggestions.every((item: { title: string }) => item.title.startsWith("Quiet.Harbor")));
    assert.ok(!JSON.stringify(data).includes("Private.Scene"), "safe mode keeps adult suggestions out");

    const adult = await app.inject({ url: "/api/files/suggest?q=private&nsfw=1" });
    assert.equal(adult.json().suggestions[0]?.title, "Private.Scene.2025.1080p.mkv");

    const page2 = await app.inject({ url: "/api/files?q=quiet&limit=1&page=2" });
    assert.equal(page2.statusCode, 200);
    const body = page2.json();
    assert.equal(body.page, 2);
    assert.equal(body.hasMore, true);
    assert.equal(body.results.length, 1);
    assert.ok(body.results[0]?.poster || body.results[0]?.indexed === true);

    const cfg = Buffer.from(JSON.stringify({ v: 1 })).toString("base64url");
    const withCfg = await app.inject({ url: `/api/files?q=quiet&limit=1&cfg=${cfg}` });
    const configPlay = String(withCfg.json().results[0]?.play ?? "");
    assert.ok(configPlay.includes(`/${cfg}/l/`), "a companion app can ask for links that carry its config");
    assert.equal(withCfg.json().results[0]?.playable, false, "without a debrid key the premium link is locked");
    const withDebrid = Buffer.from(JSON.stringify({ v: 1, debrid: { realdebrid: "RD-KEY" } })).toString("base64url");
    const paired = await app.inject({ url: `/api/files?q=quiet&limit=1&cfg=${withDebrid}` });
    assert.deepEqual(paired.json().results[0]?.unlockers, ["RD"]);
    assert.equal(paired.json().results[0]?.playable, true, "the provider that can unlock the host is paired");
  } finally {
    await app.close();
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("the file index reloads when the index file changes, not on every cache window", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { buildServer } = await import("../src/server/app.js");
  const { utimes } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const appPath = join(tmpdir(), `quantum-mtime-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = appPath;
  const entry = (slug: string, title: string) => ({
    url: `https://filejoker.net/${slug}/${title}.mkv`,
    title: `${title}.mkv`,
    hoster: "filejoker",
    source: "RlsBB Movies",
    addedAt: Date.now(),
  });
  await saveFileIndex({ entries: [entry("alpha1", "Quiet.Harbor.2025.1080p")], updatedAt: Date.now() }, appPath);
  resetIndexEntriesCache();
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  const realNow = Date.now;
  try {
    const first = await app.inject({ url: "/api/files?q=quiet" });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().results[0]?.title, "Quiet.Harbor.2025.1080p.mkv");

    Date.now = () => realNow() + 31_000;
    // Same mtime/content after the 30 s window: still answers from the cached state.
    const cached = await app.inject({ url: "/api/files?q=quiet" });
    assert.equal(cached.json().results[0]?.title, "Quiet.Harbor.2025.1080p.mkv");

    // A changed index file is reloaded even though the window just expired.
    await saveFileIndex({ entries: [entry("beta2", "New.Film.2026.1080p")], updatedAt: Date.now() }, appPath);
    const later = new Date(Date.now() + 5_000);
    await utimes(appPath, later, later);
    Date.now = () => realNow() + 65_000;
    const refreshed = await app.inject({ url: "/api/files?q=new" });
    assert.equal(refreshed.statusCode, 200);
    assert.equal(refreshed.json().results[0]?.title, "New.Film.2026.1080p.mkv");
  } finally {
    Date.now = realNow;
    await app.close();
    delete process.env.FILE_INDEX_FILE;
    await rm(appPath, { force: true });
  }
});

test("browse rows filter by resolution and by film/TV", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { indexedRecent, resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-filters-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  const entry = (title: string, i: number) => ({
    url: `https://rapidgator.net/file/${String(i).padStart(12, "0")}/${title}`,
    title,
    hoster: "rapidgator" as const,
    source: "RlsBB",
    addedAt: now - i,
  });
  await saveFileIndex(
    {
      entries: [
        entry("Show.S01E01.1080p.WEB.mkv", 1),
        entry("Show.S01E02.2160p.WEB.mkv", 2),
        entry("Film.2024.2160p.BluRay.mkv", 3),
        entry("Film.2025.720p.WEB.mkv", 4),
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  try {
    assert.deepEqual((await indexedRecent(10, "safe", 0, { quality: "2160p" })).map((c) => c.title).sort(), [
      "Film.2024.2160p.BluRay.mkv",
      "Show.S01E02.2160p.WEB.mkv",
    ]);
    assert.deepEqual((await indexedRecent(10, "safe", 0, { kind: "series" })).map((c) => c.title).sort(), [
      "Show.S01E01.1080p.WEB.mkv",
      "Show.S01E02.2160p.WEB.mkv",
    ]);
    assert.deepEqual((await indexedRecent(10, "safe", 0, { kind: "movie" })).map((c) => c.title).sort(), [
      "Film.2024.2160p.BluRay.mkv",
      "Film.2025.720p.WEB.mkv",
    ]);
    assert.deepEqual(
      (await indexedRecent(10, "safe", 0, { quality: "2160p", kind: "series" })).map((c) => c.title),
      ["Show.S01E02.2160p.WEB.mkv"],
    );
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("file catalogs: quality genres and a poster for mainstream releases", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { buildManifest } = await import("../src/addon/manifest.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-catalog-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa1/Interstellar.2014.2160p.mkv",
          title: "Interstellar.2014.2160p.mkv",
          hoster: "rapidgator",
          source: "RlsBB Movies",
          addedAt: now,
        },
        {
          url: "https://rapidgator.net/file/aaaaaaaaaaaa2/Interstellar.2014.1080p.mkv",
          title: "Interstellar.2014.1080p.mkv",
          hoster: "rapidgator",
          source: "RlsBB Movies",
          addedAt: now - 1,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const config = normalizeConfig({ files: { enabled: true } });
  const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  try {
    const manifest = buildManifest("https://qntm.sh", config);
    const catalog = manifest.catalogs.find((c) => c.id === "quantum-files-recent");
    assert.ok(catalog?.genres?.includes("4K"), "resolution is a browse genre");
    assert.ok(catalog?.genres?.includes("TV"), "film/TV is a browse genre");
    const page = await handleCatalog(config, "movie", "quantum-files-recent", { genre: "4K", skip: 0 }, deps);
    assert.deepEqual(
      page.metas.map((m) => m.name),
      ["Interstellar.2014.2160p.mkv"],
    );
    assert.ok(
      page.metas[0]?.poster?.startsWith("https://qntm.sh/files/poster?t=Interstellar"),
      `mainstream rows get a lazy Cinemeta poster, got ${page.metas[0]?.poster}`,
    );
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("a Nextcloud/WebDAV folder is searched live and its files play with the visitor's auth", async () => {
  const { createWebdavSource } = await import("../src/sources/files/webdav.js");
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const { buildSources } = await import("../src/sources/index.js");
  const config = normalizeConfig({
    files: {
      webdav: {
        url: "https://cloud.example.com/remote.php/dav/files/me/Videos/",
        user: "me",
        password: "s3cret",
      },
    },
  });
  assert.equal(
    config.files?.webdav?.url,
    "https://cloud.example.com/remote.php/dav/files/me/Videos",
    "the folder URL is normalised",
  );
  const sources = buildSources(config);
  assert.ok(
    sources.some((source) => source.id === "webdav"),
    "the configured WebDAV folder joins ordinary searches",
  );

  const requests: Array<{ url: string; headers?: Record<string, string>; method?: string }> = [];
  const multistatus = (blocks: string) =>
    `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${blocks}</d:multistatus>`;
  const folderResponse = (href: string, name: string) =>
    multistatus(
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:displayname>${name}</d:displayname></d:prop></d:propstat></d:response>`,
    );
  const fileResponse = (href: string, name: string, size: number) =>
    multistatus(
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>${name}</d:displayname><d:getcontentlength>${size}</d:getcontentlength><d:getlastmodified>Sat, 13 Dec 2026 10:00:00 GMT</d:getlastmodified></d:prop></d:propstat></d:response>`,
    );
  const http = {
    text: async (url: string, opts?: HttpOptions) => {
      requests.push({ url, headers: opts?.headers, method: opts?.method });
      let body: string;
      if (url.replace(/\/+$/, "").endsWith("/2025")) {
        body = multistatus(
          `<d:response><d:href>/remote.php/dav/files/me/Videos/2025/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:displayname>2025</d:displayname></d:prop></d:propstat></d:response>` +
            `<d:response><d:href>/remote.php/dav/files/me/Videos/2025/Beach.Day.2025.1080p.mkv</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>Beach.Day.2025.1080p.mkv</d:displayname><d:getcontentlength>1500000000</d:getcontentlength></d:prop></d:propstat></d:response>`,
        );
      } else {
        body = multistatus(
          `<d:response><d:href>/remote.php/dav/files/me/Videos/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:displayname>Videos</d:displayname></d:prop></d:propstat></d:response>` +
            `<d:response><d:href>/remote.php/dav/files/me/Videos/2025/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:displayname>2025</d:displayname></d:prop></d:propstat></d:response>` +
            `<d:response><d:href>/remote.php/dav/files/me/Videos/Holiday%202026.mp4</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>Holiday 2026.mp4</d:displayname><d:getcontentlength>734003200</d:getcontentlength><d:getlastmodified>Sat, 13 Dec 2026 10:00:00 GMT</d:getlastmodified></d:prop></d:propstat></d:response>` +
            `<d:response><d:href>/remote.php/dav/files/me/Videos/notes.txt</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>notes.txt</d:displayname></d:prop></d:propstat></d:response>` +
            `<d:response><d:href>/remote.php/dav/files/me/Videos/Split.Part1.rar</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>Split.Part1.rar</d:displayname></d:prop></d:propstat></d:response>`,
        );
      }
      return { status: 207, headers: new Headers(), body, url };
    },
  } as unknown as HttpClient;
  const source = createWebdavSource(config.files?.webdav ?? { url: "", user: "", password: "" });
  const candidates = await source.search(
    { type: "movie", title: "Holiday 2026" },
    { config, http, logger, baseUrl: "https://qntm.sh" },
    10,
  );
  assert.equal(candidates.length, 1, "only the video matching the search is kept");
  const candidate = candidates[0];
  assert.equal(candidate.title, "Holiday 2026.mp4");
  assert.equal(candidate.webUrl, "https://cloud.example.com/remote.php/dav/files/me/Videos/Holiday%202026.mp4");
  assert.equal(candidate.direct, true);
  assert.equal(candidate.webdav, true);
  assert.equal(candidate.size, 734003200);
  assert.ok(
    requests.every((request) => request.method === "PROPFIND"),
    "listings use PROPFIND",
  );
  assert.equal(
    requests[0]?.headers?.authorization,
    `Basic ${Buffer.from("me:s3cret").toString("base64")}`,
    "the visitor's Basic auth goes to their own server",
  );
  assert.ok(
    requests.some((request) => request.url.replace(/\/+$/, "").endsWith("/2025")),
    "a subfolder is walked one level down",
  );

  // Playback: the direct link carries the same Basic auth inside the sealed proxy token.
  const resolved = await resolveCandidate(
    config,
    candidate,
    { type: "movie", title: "Holiday 2026" },
    {
      http,
      logger,
      baseUrl: "https://qntm.sh",
    },
  );
  assert.equal(
    resolved.headers?.authorization,
    `Basic ${Buffer.from("me:s3cret").toString("base64")}`,
    "the play URL authenticates against the visitor's WebDAV",
  );
  // A URL outside the configured folder never gets the credentials attached.
  const outside = await resolveCandidate(
    config,
    { ...candidate, webUrl: "https://elsewhere.example.com/movie.mp4" },
    { type: "movie", title: "Holiday 2026" },
    { http, logger, baseUrl: "https://qntm.sh" },
  );
  assert.equal(outside.headers?.authorization, undefined);
});

test("partial WebDAV settings are ignored instead of half-configured", () => {
  const config = normalizeConfig({ files: { webdav: { url: "https://cloud.example.com/dav", user: "me" } } });
  assert.equal(config.files?.webdav, undefined);
  assert.throws(
    () => normalizeConfig({ files: { webdav: { url: "ftp://cloud.example.com/dav", user: "u", password: "p" } } }),
    /WebDAV folder URL must use http or https/,
  );
});

test("the configure page offers the Nextcloud/WebDAV fields", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const page = await app.inject({ url: "/configure" });
    assert.ok(page.body.includes('id="webdavUrl"'));
    assert.ok(page.body.includes('id="webdavUser"'));
    assert.ok(page.body.includes('id="webdavPass"'));
    assert.ok(page.body.includes('id="srcBitsearch"'), "BitSearch is a toggleable torrent source");
    const script = await app.inject({ url: "/assets/configure.js" });
    assert.ok(script.body.includes('bitsearch: "srcBitsearch"'));
    assert.ok(script.body.includes('val("webdavUrl")'), "the page assembles the WebDAV config");
  } finally {
    await app.close();
  }
});

test("a small file on the visitor's own drive is not dropped as a sample", async () => {
  const { rankCandidates } = await import("../src/core/scoring.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const candidate = {
    key: "webdav:https://cloud.example.com/dav/Holiday.2026.1080p.mp4",
    title: "Holiday.2026.1080p.mp4",
    parsed: parseReleaseName("Holiday.2026.1080p.mp4"),
    protocol: "web" as const,
    sourceId: "webdav",
    sourceLabel: "My cloud",
    webUrl: "https://cloud.example.com/dav/Holiday.2026.1080p.mp4",
    direct: true,
    webdav: true,
    size: 5_000_000,
  };
  const query = { type: "movie" as const, title: "Holiday 2026", year: 2026 };
  const config = normalizeConfig({});
  assert.equal(rankCandidates([candidate], query, config).length, 1, "own-drive files skip the release-size filters");
  const scraped = { ...candidate, webdav: undefined, sourceId: "index", sourceLabel: "Index" };
  assert.equal(rankCandidates([scraped], query, config).length, 0, "a scraped 5 MB movie is still treated as a sample");
});

test("a mainstream index item gets a real detail page from Cinemeta", async () => {
  const { handleMeta } = await import("../src/addon/meta.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const http = fakeHttp((url) => {
    if (url.includes("/meta/")) {
      return {
        json: {
          meta: {
            id: "tt0133093",
            type: "movie",
            name: "The Matrix",
            year: "1999",
            description: "A hacker learns the truth about his reality.",
            background: "https://images.metahub.space/background/tt0133093/medium",
            genres: ["Action", "Sci-Fi"],
            cast: ["Keanu Reeves", "Laurence Fishburne"],
            imdbRating: "8.7",
          },
        },
      };
    }
    return {
      json: {
        metas: [
          {
            id: "tt0133093",
            type: "movie",
            name: "The Matrix",
            year: "1999",
            poster: "https://images.metahub.space/poster/tt0133093/medium",
          },
        ],
      },
    };
  });
  const id = packReleaseMeta({
    key: "web:https://k2s.cc/file/abc/The.Matrix.1999.1080p.mkv",
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv",
    parsed: { title: "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv", cleanTitle: "The Matrix", year: 1999 },
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: "https://k2s.cc/file/abc/The.Matrix.1999.1080p.mkv",
    hoster: "keep2share",
  });
  const config = normalizeConfig({});
  const result = await handleMeta(config, "movie", id, { http, logger, baseUrl: "https://qntm.sh" });
  const meta = result.meta;
  assert.equal(meta?.name, "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv");
  assert.equal(meta?.description, "A hacker learns the truth about his reality.");
  assert.deepEqual(meta?.genres, ["Action", "Sci-Fi"]);
  assert.ok(meta?.background?.startsWith("https://qntm.sh/img/"), "art is proxied, never hotlinked");
  assert.equal(meta?.imdbRating, "8.7");
  assert.equal(meta?.year, "1999");
  assert.equal(meta?.releaseInfo, "1080p");
  assert.ok(meta?.website?.startsWith("https://k2s.cc/"), "the host page stays one click away");
});

test("playable providers rank before the premium file link on a file row", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const http = fakeHttp((url) => {
    if (url.includes("apibay.org")) {
      return {
        json: [
          {
            id: "1",
            name: "The.Matrix.1999.1080p.BluRay.x264-GRP",
            info_hash: "f".repeat(40),
            seeders: "500",
            size: "2000000000",
            category: "207",
          },
        ],
      };
    }
    return { json: {} };
  });
  const config = normalizeConfig({ debrid: { realdebrid: "RD" }, torrent: { apibay: true } });
  const id = packReleaseMeta({
    key: "web:https://k2s.cc/file/abc/Matrix.mkv",
    title: "The.Matrix.1999.1080p.WEB-DL.mkv",
    parsed: { title: "The.Matrix.1999.1080p.WEB-DL.mkv", cleanTitle: "The Matrix", year: 1999 },
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: "https://k2s.cc/file/abc/Matrix.mkv",
    hoster: "keep2share",
  });
  const result = await handleStream(config, "movie", id, { http, logger, baseUrl: "https://qntm.sh" });
  const cards = result.streams.map((stream) => `${stream.name} ${stream.title}`);
  const torrentIndex = result.streams.findIndex((stream) => String(stream.title).includes("seeders"));
  const fileIndex = result.streams.findIndex((stream) => String(stream.title).includes("K2S"));
  assert.ok(torrentIndex >= 0, `the torrent is offered: ${cards.join(" | ")}`);
  assert.ok(fileIndex >= 0, `the file link is still offered: ${cards.join(" | ")}`);
  assert.ok(torrentIndex < fileIndex, "the playable torrent leads the premium file link");
});

test("the account checker validates a FileJoker login and reports a rejected one", async () => {
  const { checkOtherAccounts } = await import("../src/debrid/account.js");
  const config = normalizeConfig({ files: { hosters: { filejoker: { user: "me@example.com", password: "pw" } } } });
  const good = {
    raw: async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://filejoker.net/", "set-cookie": "xfss=abc123; path=/" },
      }),
  } as unknown as HttpClient;
  const checks = await checkOtherAccounts(config, good);
  assert.equal(checks.find((check) => check.label === "FileJoker")?.ok, true);

  const bad = { raw: async () => new Response("<html>login</html>", { status: 200 }) } as unknown as HttpClient;
  const denied = await checkOtherAccounts(config, bad);
  assert.equal(denied.find((check) => check.label === "FileJoker")?.ok, false);
});

test("the indexer skips a failing page and reports a source that found nothing because of errors", async () => {
  const { refreshFileIndex } = await import("../src/sources/files/indexer.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const http = {
    text: async (url: string) => {
      if (url.includes("forum-0.html")) throw new Error("HTTP 429 for board.example");
      if (url.includes("forum-50.html")) {
        return {
          status: 200,
          headers: new Headers(),
          body: `<html><body><a href="https://keep2share.cc/file/aaaaaaaa/Skip.One.1080p.mkv">One</a></body></html>`,
          url,
        };
      }
      if (url.includes("dead-0.html")) throw new Error("HTTP 503 for dead.example");
      if (url.includes("dead-50.html")) throw new Error("HTTP 503 for dead.example");
      return { status: 200, headers: new Headers(), body: "", url };
    },
  } as unknown as HttpClient;
  const path = join(tmpdir(), `quantum-index-resilience-${process.pid}.json`);
  try {
    const config = normalizeConfig({ files: { index: { dorks: [] } } });
    const presets = [
      {
        id: "flaky",
        name: "Flaky board",
        kind: "page" as const,
        url: "https://board.example/forum-{offset}.html",
        pages: 2,
        step: 50,
        follow: false,
      },
      {
        id: "dead",
        name: "Dead board",
        kind: "page" as const,
        url: "https://dead.example/dead-{offset}.html",
        pages: 2,
        step: 50,
        follow: false,
      },
    ];
    const report = await refreshFileIndex(config, { http, logger }, path, { presets });
    const flaky = report.sources.find((source) => source.name === "Flaky board");
    const dead = report.sources.find((source) => source.name === "Dead board");
    assert.equal(flaky?.found, 1, "page two is still read after page one fails");
    assert.equal(dead?.found, 0);
    assert.match(String(dead?.error), /503/, "an all-failed source reports why");
  } finally {
    await rm(path, { force: true });
  }
});

test("the seeded pool covers debrid-playable hosts and deeper listings", async () => {
  const { DORK_POOL } = await import("../src/sources/files/discovery.js");
  const { INDEX_PRESETS } = await import("../src/sources/files/presets.js");
  for (const host of ["k2s.cc", "keep2share", "tezfiles", "rapidgator", "nitroflare", "ddownload"]) {
    assert.ok(
      DORK_POOL.some((dork) => dork.includes(host)),
      `the rotating dorks look directly for ${host}`,
    );
  }
  const hd = INDEX_PRESETS.find((preset) => preset.id === "pornbb-hd");
  assert.ok((hd?.pages ?? 0) >= 8, "PornBB HD walks a deeper archive");
  const rlsbbTv = INDEX_PRESETS.find((preset) => preset.id === "rlsbb-tv-archive");
  assert.ok((rlsbbTv?.pages ?? 0) >= 20, "the RlsBB TV archive goes deeper");
});

test("a WebDAV file keeps its auth flag through a catalog round trip and gets its own row", async () => {
  const { packReleaseMeta, unpackReleaseMeta } = await import("../src/addon/ids.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { buildManifest } = await import("../src/addon/manifest.js");
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const { handleStream } = await import("../src/addon/stream.js");
  const config = normalizeConfig({
    files: {
      enabled: true,
      webdav: {
        url: "https://cloud.example.com/remote.php/dav/files/me/Videos2",
        user: "me",
        password: "pw",
        name: "Home",
      },
    },
  });
  const packed = packReleaseMeta({
    key: "webdav:https://cloud.example.com/remote.php/dav/files/me/Videos2/Holiday%202026.mp4",
    title: "Holiday 2026.mp4",
    parsed: { title: "Holiday 2026.mp4" },
    protocol: "web",
    sourceId: "webdav",
    sourceLabel: "Home",
    webUrl: "https://cloud.example.com/remote.php/dav/files/me/Videos2/Holiday%202026.mp4",
    direct: true,
    webdav: true,
    size: 5_000_000,
  });
  const unpacked = unpackReleaseMeta(packed);
  assert.equal(unpacked?.webdav, true, "the WebDAV flag survives packing");
  assert.equal(unpacked?.direct, true);
  const resolved = await resolveCandidate(
    config,
    unpacked!,
    { type: "movie", title: "Holiday 2026" },
    {
      http: fakeHttp(() => ({})),
      logger,
      baseUrl: "https://qntm.sh",
    },
  );
  assert.equal(
    resolved.headers?.authorization,
    `Basic ${Buffer.from("me:pw").toString("base64")}`,
    "a packed WebDAV row still authenticates on play",
  );

  const manifest = buildManifest("https://qntm.sh", config);
  const row = manifest.catalogs.find((catalog) => catalog.id === "quantum-webdav");
  assert.ok(row, "the cloud folder is a browsable catalog row");
  assert.match(String(row?.name), /Home/);

  const multistatus = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
    <d:response><d:href>/remote.php/dav/files/me/Videos2/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:displayname>Videos2</d:displayname></d:prop></d:propstat></d:response>
    <d:response><d:href>/remote.php/dav/files/me/Videos2/Holiday%202026.mp4</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>Holiday 2026.mp4</d:displayname><d:getcontentlength>5000000</d:getcontentlength><d:getlastmodified>Sat, 13 Dec 2026 10:00:00 GMT</d:getlastmodified></d:prop></d:propstat></d:response>
  </d:multistatus>`;
  const http = {
    text: async (url: string) => ({ status: 207, headers: new Headers(), body: multistatus, url }),
    json: async () => ({}),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("{}", { status: 200 }),
  } as unknown as HttpClient;
  const deps = { http, logger, baseUrl: "https://qntm.sh" };
  const listed = await handleCatalog(config, "movie", "quantum-webdav", {}, deps);
  assert.equal(listed.metas.length, 1);
  assert.equal(listed.metas[0]?.name, "Holiday 2026.mp4");

  // The same file is found by the File search catalog (fileSources includes WebDAV).
  const searched = await handleCatalog(config, "movie", "quantum-files", { search: "holiday 2026" }, deps);
  assert.ok(
    searched.metas.some((meta) => meta.name === "Holiday 2026.mp4"),
    "WebDAV files join the file catalog search",
  );

  // Clicking the catalog row plays through the sealed token with the visitor's Basic auth.
  const stream = await handleStream(config, "movie", listed.metas[0]!.id, deps);
  const card = stream.streams[0];
  assert.ok(card?.url?.startsWith("https://qntm.sh/p/"));
  const token = card?.url?.split("/p/")[1] ?? "";
  const payload = (await import("../src/core/tokens.js")).open<{ k: { webdav?: boolean } }>(token);
  assert.equal(payload.k.webdav, true);
});

test("a premium host whose login and debrids fail says why instead of trying yt-dlp", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const config = normalizeConfig({
    files: { hosters: { filejoker: { user: "me@example.com", password: "wrong" } } },
    debrid: { realdebrid: "RD" },
  });
  const http = {
    json: async () => {
      throw new Error("HTTP 401");
    },
    text: async () => {
      throw new Error("HTTP 403");
    },
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("", { status: 403 }),
  } as unknown as HttpClient;
  await assert.rejects(
    resolveCandidate(
      config,
      {
        key: "web:https://filejoker.net/abc/Scene.1080p.mp4",
        title: "Scene.1080p.mp4",
        parsed: { title: "Scene.1080p.mp4" },
        protocol: "web",
        sourceId: "index",
        sourceLabel: "Index",
        webUrl: "https://filejoker.net/abc/Scene.1080p.mp4",
        hoster: "filejoker",
      },
      { type: "movie", title: "Scene" },
      { http, logger, baseUrl: "https://qntm.sh" },
    ),
    /FileJoker account could not open this file/,
  );
});

test("the Torrent & NZB search catalogs return provider release rows", async () => {
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const http = fakeHttp((url) => {
    if (url.includes("apibay.org")) {
      return {
        json: [
          {
            id: "1",
            name: "The.Matrix.1999.1080p.BluRay.x264-GRP",
            info_hash: "a".repeat(40),
            seeders: "100",
            size: "2000000000",
            category: "201",
          },
        ],
      };
    }
    return { json: {}, text: "" };
  });
  const config = normalizeConfig({
    files: { enabled: false },
    torrent: {
      apibay: true,
      knaben: false,
      bitsearch: false,
      torrentscsv: false,
      yts: false,
      eztv: false,
      nyaa: false,
      archive: false,
    },
  });
  const result = await handleCatalog(
    config,
    "movie",
    "quantum-torrents",
    { search: "The Matrix 1999" },
    { http, logger, baseUrl: "https://qntm.sh" },
  );
  assert.equal(result.metas.length, 1);
  assert.equal(result.metas[0]?.name, "The.Matrix.1999.1080p.BluRay.x264-GRP");
  assert.ok(result.metas[0]?.id.startsWith("quantum:r:"));
  assert.ok(
    !("behaviorHints" in (result.metas[0] ?? {})) || !(result.metas[0]?.behaviorHints as { adult?: boolean })?.adult,
  );
});

test("file search collapses host mirrors into one row per release", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-index-dedupe-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://k2s.cc/file/aaaaaaaa/The.Matrix.1999.1080p.BluRay.mkv",
          title: "The.Matrix.1999.1080p.BluRay.mkv",
          hoster: "keep2share",
          source: "Index",
          addedAt: now,
        },
        {
          url: "https://rapidgator.net/file/bbbbbbbb/The.Matrix.1999.1080p.BluRay.mkv",
          title: "The.Matrix.1999.1080p.BluRay.mkv",
          hoster: "rapidgator",
          source: "Index",
          addedAt: now - 10,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  try {
    const config = normalizeConfig({ files: { enabled: true } });
    const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
    const result = await handleCatalog(config, "movie", "quantum-files", { search: "the matrix 1999" }, deps);
    const copies = result.metas.filter((meta) => /Matrix\.1999/.test(meta.name));
    assert.equal(copies.length, 1, `one row per release, got: ${copies.map((m) => m.name).join(", ")}`);
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("a locked file-host row searches other providers using the file name", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const id = packReleaseMeta({
    key: "web:https://filejoker.net/abc123/Lena-Paul-Scene.2024.1080p.mp4",
    title: "FileJokers Collection - Page 1284",
    parsed: { title: "FileJokers Collection - Page 1284" },
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: "https://filejoker.net/abc123/Lena-Paul-Scene.2024.1080p.mp4",
    hoster: "filejoker",
    webExtractor: "filejoker",
  });
  const http = fakeHttp((url) => {
    if (url.includes("apibay.org")) {
      return {
        json: [
          {
            id: "1",
            name: "Lena.Paul.Scene.2024.1080p.WEB.x264-GRP",
            info_hash: "a".repeat(40),
            seeders: "100",
            size: "2000000000",
            category: "201",
          },
        ],
      };
    }
    return { json: {}, text: "" };
  });
  const config = normalizeConfig({
    files: { enabled: false },
    torrent: {
      apibay: true,
      knaben: false,
      bitsearch: false,
      torrentscsv: false,
      yts: false,
      eztv: false,
      nyaa: false,
      archive: false,
    },
  });
  const result = await handleStream(config, "movie", id, { http, logger, baseUrl: "https://qntm.sh" });
  assert.ok(
    result.streams.some((stream) => JSON.stringify(stream).includes(`"infoHash":"${"a".repeat(40)}"`)),
    "the matching torrent is found via the file name",
  );
  assert.ok(
    result.streams.some((stream) => stream.name === "Quantum · Host page"),
    "the locked host page stays as context",
  );
});

test("the main file catalog hides hosts the attached accounts cannot open", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-index-playable-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/abc123456/Quiet.Harbor.2024.1080p.mkv",
          title: "Quiet.Harbor.2024.1080p.mkv",
          hoster: "filejoker",
          source: "Index",
          addedAt: now,
        },
        {
          url: "https://rapidgator.net/file/cccccccc/Loud.River.2024.1080p.mkv",
          title: "Loud.River.2024.1080p.mkv",
          hoster: "rapidgator",
          source: "Index",
          addedAt: now - 10,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  try {
    const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
    const locked = await handleCatalog(
      normalizeConfig({ files: { enabled: true } }),
      "movie",
      "quantum-files",
      { search: "quiet harbor 2024" },
      deps,
    );
    assert.equal(locked.metas.length, 1, "anonymous search keeps the FileJoker row");
    const withDebrid = await handleCatalog(
      normalizeConfig({ files: { enabled: true }, debrid: { realdebrid: "RD-TEST" } }),
      "movie",
      "quantum-files",
      { search: "quiet harbor 2024" },
      deps,
    );
    assert.equal(withDebrid.metas.length, 0, "FileJoker rows disappear for a Real-Debrid-only account");
    const playable = await handleCatalog(
      normalizeConfig({ files: { enabled: true }, debrid: { realdebrid: "RD-TEST" } }),
      "movie",
      "quantum-files",
      { search: "loud river 2024" },
      deps,
    );
    assert.equal(playable.metas.length, 1, "the Rapidgator row stays");
    assert.equal(playable.metas[0]?.name, "Loud.River.2024.1080p.mkv");
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("index streams filter to playable hosts before the result window and match series episodes", async () => {
  const { indexSource, indexStreamsEnabled, resetIndexSourceCache } = await import(
    "../src/sources/files/index-source.js"
  );
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-index-window-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  // 260 newer FileJoker mirrors (unplayable with Real-Debrid alone) must not push the older
  // playable Rapidgator copy out of the result window.
  await saveFileIndex(
    {
      entries: [
        ...Array.from({ length: 260 }, (_, index) => ({
          url: `https://filejoker.net/window${index}/Severance.S02E03.1080p.mkv`,
          title: `Severance.S02E03.1080p.WEB.x264-GRP.r${index}`,
          hoster: "filejoker" as const,
          source: "Feed",
          addedAt: now - index,
        })),
        {
          url: "https://rapidgator.net/file/window/ok.mkv",
          title: "Severance.S01E05.1080p.WEB.x264-GRP",
          hoster: "rapidgator" as const,
          source: "Feed",
          addedAt: now - 500,
        },
        {
          url: "https://rapidgator.net/file/window/film.mkv",
          title: "Severance.Film.2024.1080p.mkv",
          hoster: "rapidgator" as const,
          source: "Feed",
          addedAt: now - 400,
        },
        {
          url: "https://rapidgator.net/file/window/s2.mkv",
          title: "Severance.S02E01.1080p.WEB.x264-GRP",
          hoster: "rapidgator" as const,
          source: "Feed",
          addedAt: now - 300,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexSourceCache();
  try {
    const rdOnly = normalizeConfig({ debrid: { realdebrid: "RD" } });
    assert.equal(indexStreamsEnabled(normalizeConfig({})), false, "no account: no index streams");
    assert.equal(indexStreamsEnabled(rdOnly), true);
    const ctx = { config: rdOnly, http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
    const episode = await indexSource.search(
      { type: "series", title: "Severance", season: 1, episode: 5 },
      ctx as never,
      10,
    );
    assert.deepEqual(
      episode.map((candidate) => candidate.webUrl),
      ["https://rapidgator.net/file/window/ok.mkv"],
      "only the playable, matching episode survives the window",
    );
    const film = await indexSource.search({ type: "movie", title: "Severance", year: 2024 }, ctx as never, 10);
    assert.deepEqual(
      film.map((candidate) => candidate.webUrl),
      ["https://rapidgator.net/file/window/film.mkv"],
      "a film request keeps the film row and rejects episode rows",
    );
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("anime detail pages come from AniList, not Cinemeta", async () => {
  const { handleMeta } = await import("../src/addon/meta.js");
  const http = fakeHttp((url) => {
    if (url.includes("graphql.anilist.co")) {
      return {
        json: {
          data: {
            Media: {
              id: 212888,
              format: "TV",
              episodes: 2,
              duration: 24,
              seasonYear: 2026,
              title: { english: "Overgeared", romaji: "Overgeared" },
              coverImage: { extraLarge: "https://img.example/anime.jpg" },
              description: "A gamer wakes up in the game.",
              genres: ["Action", "Fantasy"],
              averageScore: 82,
              studios: { nodes: [{ name: "Example Studio" }] },
              siteUrl: "https://anilist.co/anime/212888",
            },
          },
        },
      };
    }
    if (url.includes("cinemeta")) throw new Error("Cinemeta must not be asked for anilist ids");
    return {};
  });
  const config = normalizeConfig({});
  const meta = await handleMeta(config, "series", "anilist:212888", { http, logger, baseUrl: "https://qntm.sh" });
  assert.equal(meta.meta?.id, "anilist:212888");
  assert.equal(meta.meta?.name, "Overgeared");
  assert.equal(meta.meta?.runtime, "24 min");
  assert.equal(meta.meta?.videos?.length, 2);
  assert.equal(meta.meta?.videos?.[0]?.id, "anilist:212888:1:1");
  // Episode ids (anilist:<id>:s:e) resolve to the series meta as well.
  const ep = await handleMeta(config, "series", "anilist:212888:1:2", { http, logger, baseUrl: "https://qntm.sh" });
  assert.equal(ep.meta?.name, "Overgeared");
});

test("saved profiles update in place: the Stremio link stays valid across config edits", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readFile, rm } = await import("node:fs/promises");
  const { resetProfilesCache } = await import("../src/core/profiles.js");
  const file = join(tmpdir(), `quantum-profiles-${process.pid}.json`);
  process.env.PROFILE_FILE = file;
  resetProfilesCache();
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/profile",
      payload: { config: { v: 1, adult: { enabled: true }, debrid: { realdebrid: "SECRETKEY123" } } },
    });
    assert.equal(created.statusCode, 200);
    const { segment, url } = created.json() as { segment: string; url: string };
    assert.match(segment, /^p_[A-Za-z0-9_-]{16,}$/);
    assert.ok(url.endsWith(`/${segment}/manifest.json`));

    const m1 = (await app.inject({ url: `/${segment}/manifest.json` })).json() as {
      name?: string;
      catalogs: Array<{ id: string }>;
    };
    assert.ok(
      m1.catalogs.some((catalog) => catalog.id === "quantum-adult-tube"),
      "profile config is applied",
    );

    // The stored document is sealed: the debrid key never appears in plaintext on disk.
    const raw = await readFile(file, "utf8");
    assert.ok(!raw.includes("SECRETKEY123"), "keys are sealed at rest");

    // Saving again through the same profile changes the settings for the SAME link.
    const updated = await app.inject({
      method: "POST",
      url: `/api/profile/${segment}`,
      payload: { config: { v: 1, name: "Changed" } },
    });
    assert.equal(updated.statusCode, 200);
    const m2 = (await app.inject({ url: `/${segment}/manifest.json` })).json() as {
      name?: string;
      catalogs: Array<{ id: string }>;
    };
    assert.equal(m2.name, "Changed");
    assert.ok(!m2.catalogs.some((catalog) => catalog.id === "quantum-adult-tube"), "updated settings apply in place");

    // The configurator opened from the profile is prefilled and knows it edits a profile.
    const page = await app.inject({ url: `/${segment}/configure` });
    assert.equal(page.statusCode, 200);
    assert.ok(page.body.includes(`"profile":"${segment}"`));
    assert.ok((await app.inject({ url: "/configure" })).body.includes('id="profile-save"'));

    // A stream for a tt id resolves against the updated config without any reinstall step.
    const stream = await app.inject({ url: `/${segment}/stream/movie/tt0133093.json` });
    assert.equal(stream.statusCode, 200);

    // Deleting the profile removes it for good; bad ids and bad bodies are rejected.
    assert.equal((await app.inject({ method: "DELETE", url: `/api/profile/${segment}` })).statusCode, 200);
    assert.equal((await app.inject({ url: `/${segment}/manifest.json` })).statusCode, 400);
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/profile",
          payload: { config: { v: 1, filters: { maxResults: -5 } } },
        })
      ).statusCode,
      200,
      "normalizes what it can",
    );
    assert.equal(
      (await app.inject({ method: "POST", url: "/api/profile", payload: { config: "nope" } })).statusCode,
      400,
    );
    assert.equal(
      (await app.inject({ method: "POST", url: "/api/profile/p_doesnotexist000000", payload: { config: { v: 1 } } }))
        .statusCode,
      404,
    );
  } finally {
    delete process.env.PROFILE_FILE;
    resetProfilesCache();
    await rm(file, { force: true });
  }
});

test("index readers share concurrent reads and revalidate replacements without serving removed entries", async () => {
  const { indexSnapshot, saveFileIndex, resetIndexSnapshot } = await import("../src/sources/files/index-store.js");
  const { mkdtemp, rename, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "quantum-snapshot-"));
  const file = join(dir, "index.json");
  const other = join(dir, "updated.json");
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  try {
    assert.equal((await indexSnapshot(file)).entries.length, 0);
    const entries = [
      {
        url: "https://filejoker.net/abcdef123/Harbor.2024.1080p.mkv",
        title: "Harbor.2024.1080p.mkv",
        hoster: "filejoker" as const,
        addedAt: clock,
        source: "Movies",
      },
    ];
    await saveFileIndex({ entries, updatedAt: 1 }, file);
    const [first, concurrent] = await Promise.all([indexSnapshot(file), indexSnapshot(file)]);
    assert.equal(first.entries.length, 1);
    assert.equal(first, concurrent);
    clock += 61_000;
    assert.equal(await indexSnapshot(file), first, "unchanged file retains search caches");
    await saveFileIndex({ entries, updatedAt: 2 }, other);
    await rename(other, file);
    clock += 31_000;
    assert.equal((await indexSnapshot(file)).updatedAt, 2, "external atomic replacement");
    await saveFileIndex({ entries, updatedAt: 3 }, file);
    assert.equal((await indexSnapshot(file)).updatedAt, 3, "local save invalidates immediately");
    await rm(file);
    clock += 31_000;
    assert.equal((await indexSnapshot(file)).entries.length, 0);
  } finally {
    Date.now = now;
    resetIndexSnapshot();
    await rm(dir, { recursive: true, force: true });
  }
});

test("shared index caches isolate safe, opt-in and playable-host results before pagination", async () => {
  const { adultOnlyIndexEntries, safeIndexEntries } = await import("../src/sources/files/safety.js");
  const { withoutArchives } = await import("../src/sources/files/index.js");
  const entries = (["filejoker", "keep2share", "filejoker", "filejoker"] as const).map((hoster, i) => ({
    url: `https://example.test/${i}/Harbor.2024.1080p.mkv`,
    title: "Harbor.2024.1080p." + (i === 3 ? "zip" : "mkv"),
    source: i === 2 ? "Adult" : "Movies",
    hoster,
    addedAt: 4 - i,
  }));
  const safe = withoutArchives(safeIndexEntries(entries));
  const other = adultOnlyIndexEntries(entries);
  assert.equal(safe, withoutArchives(safeIndexEntries(entries)));
  assert.equal(other, adultOnlyIndexEntries(entries));
  assert.deepEqual(safe, entries.slice(0, 2));
  assert.deepEqual(other, [entries[2]]);
  const search = (pool: typeof entries, ...hosts: Array<"filejoker" | "keep2share">) =>
    searchFileIndex(pool, "Harbor", { limit: 1, playableHosts: new Set(hosts) });
  assert.deepEqual(search(safe, "filejoker"), [entries[0]]);
  assert.deepEqual(search(safe, "keep2share"), [entries[1]]);
  assert.deepEqual(search(safe), []);
  assert.deepEqual(search(other, "filejoker"), [entries[2]]);
  assert.deepEqual(search(safe, "filejoker"), [entries[0]]);
});

test("catalogs select playable mirrors before deduplication and paging, including FileJoker session logins", async () => {
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { saveFileIndex, resetIndexSnapshot } = await import("../src/sources/files/index-store.js");
  const { indexStreamsEnabled } = await import("../src/sources/files/index-source.js");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "quantum-mirrors-"));
  const previous = process.env.FILE_INDEX_FILE;
  process.env.FILE_INDEX_FILE = join(dir, "index.json");
  resetDebridHosts();
  try {
    const mirrors = [
      ["filejoker", "https://filejoker.net"],
      ["keep2share", "https://k2s.cc/file"],
      ["rapidgator", "https://rapidgator.net/file"],
      ["filefactory", "https://filefactory.com/file"],
    ] as const;
    const entries = mirrors.flatMap(([hoster, host], priority) =>
      Array.from({ length: 65 }, (_, i) => {
        const title = `Harbor.Studio.XXX.Episode.${i}.1080p.mp4`;
        return {
          url: `${host}/abcde${i}/${title}`,
          title,
          hoster,
          source: "Adult",
          addedAt: 1000 - priority * 100 - i,
        };
      }),
    );
    await saveFileIndex({ entries, updatedAt: 1 });
    const deps = ctx(fakeHttp(() => ({})));
    for (const [debrid, expected] of [
      ["realdebrid", "keep2share"],
      ["torbox", "filefactory"],
      ["debridlink", "rapidgator"],
      ["login", "filejoker"],
    ] as const) {
      const config = normalizeConfig({
        debrid: debrid === "login" ? {} : { [debrid]: "fixture" },
        files: {
          enabled: true,
          porndd: false,
          smg: false,
          ...(debrid === "login" ? { hosters: { filejoker: { cookie: "session=fixture" } } } : {}),
        },
        adult: { enabled: true, web: { enabled: false } },
      });
      assert.equal(indexStreamsEnabled(config), true);
      const page = await handleCatalog(config, "movie", "quantum-adult-files", { skip: 60 }, deps);
      assert.equal(page.metas.length, 5, debrid);
      const found = await handleCatalog(config, "movie", "quantum-files", { search: "Harbor Studio" }, deps);
      assert.equal(found.metas.length, 60, debrid);
      for (const meta of [...page.metas, ...found.metas]) {
        assert.equal(unpackReleaseMeta(meta.id)?.hoster, expected, debrid);
      }
    }
    const config = normalizeConfig({ files: { enabled: true, porndd: false, smg: false }, adult: { enabled: true } });
    const k2s = await handleCatalog(config, "movie", "quantum-adult-files", { genre: "K2S" }, deps);
    assert.equal(k2s.metas.length, 60);
    assert.ok(k2s.metas.every((meta) => unpackReleaseMeta(meta.id)?.hoster === "keep2share"));
  } finally {
    if (previous === undefined) delete process.env.FILE_INDEX_FILE;
    else process.env.FILE_INDEX_FILE = previous;
    resetIndexSnapshot();
    resetDebridHosts();
    await rm(dir, { recursive: true, force: true });
  }
});

test("plain and generic K2S and FileJoker links retain individual release names", () => {
  const html = `<h2>Studio collection</h2>
    https://k2s.cc/file/abc123/Studio.River.1080p.mp4
    <a href="https://filejoker.net/abc123/Studio.Forest.2160p.mp4">Download</a>`;
  const entries = extractPageEntries(html, "https://example.test/collection", "Adult");
  assert.deepEqual(entries.map((entry) => entry.title).sort(), ["Studio.Forest.2160p.mp4", "Studio.River.1080p.mp4"]);
});

test("a descriptive filename cannot erase a blocked or adult collection heading", () => {
  const page = (heading: string) =>
    extractPageEntries(
      `<h2>${heading}</h2><a href="https://k2s.cc/file/abc123/Harbor.2024.1080p.mkv">Download</a>`,
      "https://example.test/collection",
      "Forum",
    );
  assert.equal(page("XXX collection")[0]?.title, "XXX collection");
  assert.deepEqual(page("XXX hidden camera collection"), []);
});

test("prepared index search preserves word boundaries, stop words, prefixes and typo fallback", async () => {
  const { indexSnapshot, saveFileIndex, resetIndexSnapshot } = await import("../src/sources/files/index-store.js");
  const { safeIndexEntries, adultOnlyIndexEntries } = await import("../src/sources/files/safety.js");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "quantum-prepare-"));
  const path = join(dir, "index.json");
  const entries = ["Movie.Harbor.2024.1080p.mkv", "Harbor.2024.1080p.mkv", "Harbor.2024.1080p.mkv"].map((title, i) => ({
    url: `https://filejoker.net/abcdef1234${i}/${title}`,
    title,
    hoster: "filejoker" as const,
    addedAt: i,
    source: i === 2 ? "Adult" : "Movies",
  }));
  try {
    await saveFileIndex({ entries, updatedAt: 1 }, path);
    const all = (await indexSnapshot(path)).entries;
    const safe = safeIndexEntries(all);
    assert.equal(safe.length, 2);
    assert.equal(adultOnlyIndexEntries(all).length, 1);
    for (const q of ["arbo", "mov"]) assert.deepEqual(searchFileIndex(safe, q), []);
    for (const q of ["harb", "hárbor", "harrbor", "1080"]) {
      assert.deepEqual(
        searchFileIndex(safe, q).map((e) => e.addedAt),
        [1, 0],
      );
    }
  } finally {
    resetIndexSnapshot();
    await rm(dir, { recursive: true, force: true });
  }
});
