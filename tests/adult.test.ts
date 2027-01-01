import assert from "node:assert/strict";
import { test } from "node:test";
import { setImageHostResolverForTests } from "../src/core/images.js";
import { normalizeConfig, adultEnabled } from "../src/core/config.js";
import type { HttpClient, HttpOptions } from "../src/core/http.js";
import { createLogger } from "../src/core/logger.js";
import { handleCatalog, sceneToMeta } from "../src/addon/catalog.js";
import { handleMeta } from "../src/addon/meta.js";
import { handleStream } from "../src/addon/stream.js";
import { createFansdbProvider } from "../src/sources/adult/stashdb.js";
import { createTpdbProvider } from "../src/sources/adult/tpdb.js";
import { buildAdultProviders, metadataProviders } from "../src/sources/index.js";

const logger = createLogger({ module: "test" });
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

const tpdbScene = {
  id: "scene-1",
  uuid: "scene-uuid",
  title: "Studio Scene",
  date: "2026-01-02",
  duration: 1200,
  trailer: "https://cdn.example/trailer.mp4",
  rating: 8.4,
  url: "https://tpdb.example/scene-1",
  image: "https://img.example/poster.jpg",
  performers: [{ name: "Alex" }, { name: "Sam" }],
  site: { name: "Studio" },
  tags: [{ name: "Tag One" }, { name: "Tag Two" }],
};

test("TPDB scenes carry cast, studio, date and a trailer into the meta", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("/scenes")) return { data: [tpdbScene] };
    return {};
  });
  const config = normalizeConfig({ adult: { tpdb: "KEY" } });
  const ctx = { config, http, logger, baseUrl: "https://qntm.sh" };
  const provider = createTpdbProvider("KEY");
  const scenes = await provider.search("studio scene", ctx, 5);
  assert.equal(scenes.length, 1);
  const scene = scenes[0];
  assert.ok(scene);
  assert.equal(scene.trailer, "https://cdn.example/trailer.mp4");
  assert.deepEqual(scene.performers, ["Alex", "Sam"]);
  assert.equal(scene.site, "Studio");
  const meta = sceneToMeta(scene);
  assert.deepEqual(meta.cast, ["Alex", "Sam"]);
  assert.equal(meta.released, "2026-01-02T00:00:00.000Z");
  assert.equal(meta.trailerStreams?.[0]?.url, "https://cdn.example/trailer.mp4");
  assert.equal(meta.links?.[0]?.name, "Studio");
  assert.equal(meta.imdbRating, "8.4");
});

test("TPDB recent pages by the page the catalog asks for", async () => {
  let requested = "";
  const http = fakeHttp((url) => {
    requested = url;
    return { data: [] };
  });
  const config = normalizeConfig({ adult: { tpdb: "KEY" } });
  const provider = createTpdbProvider("KEY");
  await provider.recent?.({ config, http, logger, baseUrl: "https://qntm.sh" }, 25, undefined, 3);
  assert.match(requested, /[?&]page=3(?:&|$)/);
});

test("FansDB uses the stash-box protocol with its own scene ids", async () => {
  const seen: Array<{ url: string; body: string }> = [];
  const scene = {
    id: "fan-1",
    title: "Creator Scene",
    date: "2026-02-03",
    details: "Details",
    duration: 900,
    images: [{ url: "https://img.example/fan.jpg" }],
    studio: { name: "Creator Studio" },
    performers: [{ performer: { name: "Alex" } }],
    tags: [{ name: "Creator" }],
    urls: [{ url: "https://fansdb.example/fan-1" }],
  };
  const http = fakeHttp((url, opts) => {
    seen.push({ url, body: String(opts?.body ?? "") });
    if (String(opts?.body ?? "").includes("findScene")) return { data: { findScene: scene } };
    return { data: { searchScenes: { count: 1, scenes: [scene] } } };
  });
  const config = normalizeConfig({ adult: { fansdb: "FANS" } });
  const ctx = { config, http, logger, baseUrl: "https://qntm.sh" };
  const provider = createFansdbProvider("FANS");
  const scenes = await provider.search("creator", ctx, 5);
  assert.equal(scenes[0]?.provider, "fansdb");
  assert.equal(scenes[0]?.id, "quantum:f:fan-1");
  assert.equal(seen[0]?.url, "https://fansdb.cc/graphql");
  const found = await provider.find?.(scenes[0]!.id, ctx);
  assert.equal(found?.title, "Creator Scene");
  const built = buildAdultProviders(config).map((entry) => entry.id);
  assert.ok(built.includes("fansdb"));
  assert.deepEqual(
    metadataProviders(config).map((entry) => entry.id),
    ["fansdb"],
  );
  assert.equal(adultEnabled(config), true);
});

test("discreet mode hides catalog art but not the detail page", async () => {
  const http = fakeHttp((url) => {
    if (/\/scenes\/[^/?]+(?:\?.*)?$/.test(url)) return { data: tpdbScene };
    if (url.includes("/scenes")) return { data: [tpdbScene] };
    return {};
  });
  const config = normalizeConfig({ adult: { enabled: true, tpdb: "KEY", discreet: true, web: { enabled: false } } });
  const deps = { http, logger, baseUrl: "https://qntm.sh" };
  const catalog = await handleCatalog(config, "movie", "quantum-adult-recent", {}, deps);
  assert.equal(catalog.metas[0]?.poster, "https://qntm.sh/assets/adult-cover.png");
  assert.equal(catalog.metas[0]?.background, undefined);
  const meta = await handleMeta(config, "movie", catalog.metas[0]!.id, deps);
  assert.ok(meta.meta?.poster);
  assert.notEqual(meta.meta?.poster, "https://qntm.sh/assets/adult-cover.png");
  assert.deepEqual(meta.meta?.cast, ["Alex", "Sam"]);
});

test("an adult scene offers its trailer as a preview stream", async () => {
  const http = fakeHttp((url) => {
    if (/\/scenes\/scene-1$/.test(url)) return { data: tpdbScene };
    return {};
  });
  const config = normalizeConfig({
    adult: { enabled: true, tpdb: "KEY", web: { enabled: false } },
    torrent: { apibay: false, knaben: false, torrentscsv: false, yts: false, eztv: false, nyaa: false, archive: false },
  });
  const result = await handleStream(config, "movie", "quantum:a:tpdb:scenes:scene-1", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  const preview = result.streams.find((stream) => stream.name === "Quantum · Preview");
  assert.equal(preview?.url, "https://cdn.example/trailer.mp4");
});

test("a locked file catalog item still offers other providers", async () => {
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const { handleStream } = await import("../src/addon/stream.js");
  const http = fakeHttp((url) => {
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
  const config = normalizeConfig({ files: { enabled: true }, torrent: { apibay: true } });
  const id = packReleaseMeta({
    key: "web:https://filejoker.net/abcdef123456/The.Matrix.1999.1080p.mkv",
    title: "The.Matrix.1999.1080p.mkv",
    parsed: { title: "The.Matrix.1999.1080p.mkv", cleanTitle: "The Matrix", year: 1999, quality: "1080p" },
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: "https://filejoker.net/abcdef123456/The.Matrix.1999.1080p.mkv",
    hoster: "filejoker",
  });
  const result = await handleStream(config, "movie", id, {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(
    result.streams.some((stream) => stream.infoHash === "f".repeat(40)),
    "the P2P provider is offered even when the file host is locked",
  );
  assert.ok(
    result.streams.some((stream) => /FileJoker|needs debrid/.test(String(stream.title))),
    "the file link remains visible with its lock label",
  );
});

test("a locked host says so honestly when the visitor's debrids do not list it", async () => {
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const { handleStream: stream } = await import("../src/addon/stream.js");
  const http = fakeHttp(() => ({}));
  const config = normalizeConfig({ files: { enabled: true }, debrid: { realdebrid: "KEY" } });
  const id = packReleaseMeta({
    key: "web:https://filejoker.net/abcdef123456/Scene.mp4",
    title: "Scene.1080p.mp4",
    parsed: { title: "Scene.1080p.mp4", cleanTitle: "Scene" },
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: "https://filejoker.net/abcdef123456/Scene.mp4",
    hoster: "filejoker",
  });
  const result = await stream(config, "movie", id, { http, logger, baseUrl: "https://qntm.sh" });
  const hostPage = result.streams.find((stream) => stream.name === "Quantum · Host page");
  assert.ok(hostPage, "the locked link stays reachable through its host page");
  assert.match(String(hostPage?.title), /not unlocked by your debrids/);
});

test("an adult film from Cinemeta searches the adult pool for visitors who opted in", async () => {
  const { handleStream: stream } = await import("../src/addon/stream.js");
  // Keep the tube search out of this test: a failing binary skips it instantly without network.
  const realYtdlp = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false";
  try {
    const cinemeta = {
      meta: { id: "tt0000001", type: "movie", name: "Sea Adventures", year: "2001", genres: ["Adult"] },
    };
    const http = fakeHttp((url) => {
      if (url.includes("cinemeta")) return cinemeta;
      if (url.includes("apibay.org")) {
        return [
          {
            id: "1",
            name: "Sea.Adventures.2001.XXX.720p.WEB-GROUP",
            info_hash: "a".repeat(40),
            seeders: "9",
            size: "700000000",
            category: "500",
          },
        ];
      }
      return {};
    });
    const adultOn = normalizeConfig({ adult: { enabled: true }, torrent: { apibay: true } });
    const withAdult = await stream(adultOn, "movie", "tt0000001", { http, logger, baseUrl: "https://qntm.sh" });
    assert.ok(
      withAdult.streams.some((s) => s.infoHash === "a".repeat(40)),
      "the adult copy is offered to visitors who enabled adult catalogs",
    );

    const adultOff = normalizeConfig({ torrent: { apibay: true } });
    const withoutAdult = await stream(adultOff, "movie", "tt0000001", { http, logger, baseUrl: "https://qntm.sh" });
    assert.ok(
      !withoutAdult.streams.some((s) => s.infoHash === "a".repeat(40)),
      "visitors without adult catalogs never see the adult copy",
    );
  } finally {
    if (realYtdlp === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = realYtdlp;
  }
});

test("tube scenes and PornDD rows are tagged with their site", async () => {
  const meta = sceneToMeta({
    provider: "web",
    id: "quantum:w:test",
    title: "Scene",
    performers: [],
    site: "PornHub",
    tags: ["Anal"],
    protocol: "web",
  });
  assert.deepEqual(meta.genres?.slice(0, 3), ["Adult", "PornHub", "Anal"]);
  const { sceneToCandidate } = await import("../src/pipeline/search.js");
  const cand = sceneToCandidate(
    {
      provider: "web",
      id: "quantum:w:test",
      title: "Scene",
      performers: [],
      site: "PornHub",
      extractor: "PornHub",
      tags: [],
      protocol: "web",
      webUrl: "https://www.pornhub.com/view_video.php?viewkey=abc",
    } as never,
    "Stream",
  );
  assert.equal(cand?.sourceLabel, "PornHub");
  assert.equal(cand?.site, "PornHub");
});

test("adult catalog search includes playable tube scenes beside file rows", async () => {
  const { writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const script = join(tmpdir(), `fake-ytdlp-${process.pid}.sh`);
  await writeFile(
    script,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo 2026.12.12; exit 0; fi',
      'echo \'{"entries":[{"title":"Tube Scene One","url":"https://www.pornhub.com/view_video.php?viewkey=abc","webpage_url":"https://www.pornhub.com/view_video.php?viewkey=abc","thumbnail":"https://ci.example/t.jpg","duration":120,"extractor_key":"PornHub"}]}\'',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  process.env.YTDLP_PATH = script;
  try {
    const config = normalizeConfig({ adult: { enabled: true } });
    const result = await handleCatalog(
      config,
      "movie",
      "quantum-adult",
      { search: "tube scene" },
      {
        http: fakeHttp(() => ({})),
        logger,
        baseUrl: "https://qntm.sh",
      },
    );
    const tube = result.metas.filter((meta) => meta.id.startsWith("quantum:w:"));
    assert.ok(tube.length >= 1, "tube scenes join the adult search results");
    assert.equal(tube[0]?.name, "Tube Scene One");
    assert.deepEqual(tube[0]?.behaviorHints, { adult: true });
  } finally {
    delete process.env.YTDLP_PATH;
    await rm(script, { force: true });
  }
});

test("tube scenes are found through the RedTube API without yt-dlp", async () => {
  const { handleCatalog: catalog } = await import("../src/addon/catalog.js");
  const realYtdlp = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false"; // binary unavailable: API sites must still answer
  try {
    const http = fakeHttp((url) => {
      if (url.includes("api.redtube.com")) {
        return {
          videos: [
            {
              video: {
                title: "RedTube Scene One",
                url: "https://www.redtube.com/12345",
                thumb: "https://img.example/red.jpg",
                duration: "30:00",
              },
            },
          ],
        };
      }
      return {};
    });
    const config = normalizeConfig({ adult: { enabled: true } });
    const result = await catalog(
      config,
      "movie",
      "quantum-adult",
      { search: "scene" },
      {
        http,
        logger,
        baseUrl: "https://qntm.sh",
      },
    );
    const byName = new Map(result.metas.map((meta) => [meta.name, meta]));
    const red = byName.get("RedTube Scene One");
    assert.ok(red, "the RedTube API scene joins the search results");
    assert.ok(red?.id.startsWith("quantum:w:"));
    assert.equal(red?.runtime, "30 min");
    const packed = red ? JSON.parse(Buffer.from(red.id.slice("quantum:w:".length), "base64url").toString()) : {};
    assert.equal(packed.x, "RedTube", "the scene id carries its site for playback");
  } finally {
    if (realYtdlp === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = realYtdlp;
  }
});

test("adult scene matching rejects another scene by the same performer", async () => {
  const { scoreCandidate } = await import("../src/core/scoring.js");
  const query = {
    type: "movie" as const,
    title: "Lena Paul - Bang the Babysitter!",
    adult: true,
  };
  const candidate = (title: string) => ({
    key: title,
    title,
    parsed: { adult: true },
    protocol: "web" as const,
    sourceId: "web",
    sourceLabel: "Stream",
    webUrl: `https://example.com/${encodeURIComponent(title)}`,
    adult: true,
  });
  const same = scoreCandidate(candidate("Lena Paul - Bang the Babysitter 1080p"), query);
  assert.equal(same.rejected, false, "the same scene matches");
  const other = scoreCandidate(candidate("Lena Paul - Huge Tits MILF"), query);
  assert.equal(other.rejected, true, "another scene with only the performer name is rejected");
});

test("a PornDD scene offers the save-to-cloud card when Offcloud or TorBox is attached", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const id = packReleaseMeta({
    key: "web:https://porndd.com/video/5035/lena-paul-bang-the-babysitter/",
    title: "Lena Paul - Bang the Babysitter!",
    parsed: { cleanTitle: "Lena Paul - Bang the Babysitter!", adult: true },
    protocol: "web",
    sourceId: "porndd",
    sourceLabel: "PornDD",
    webUrl: "https://porndd.com/video/5035/lena-paul-bang-the-babysitter/",
    webExtractor: "porndd",
    hoster: "porndd",
    adult: true,
  });
  const config = normalizeConfig({ adult: { enabled: true }, debrid: { offcloud: "OC" } });
  const result = await handleStream(config, "movie", id, {
    http: fakeHttp(() => ({})),
    logger,
    baseUrl: "https://qntm.sh",
  });
  const cloud = result.streams.find((stream) => stream.name === "Quantum ☁");
  assert.ok(cloud, "the cloud card is offered for a PornDD scene");
  assert.match(String(cloud?.title), /OC · save to cloud/);
});

test("a PornDD scene row plays itself directly, not a pool of other scenes", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const id = packReleaseMeta({
    key: "web:https://porndd.com/video/5035/lena-paul-bang-the-babysitter/",
    title: "Lena Paul - Bang the Babysitter!",
    parsed: { cleanTitle: "Lena Paul - Bang the Babysitter!", adult: true },
    protocol: "web",
    sourceId: "porndd",
    sourceLabel: "PornDD",
    webUrl: "https://porndd.com/video/5035/lena-paul-bang-the-babysitter/",
    webExtractor: "porndd",
    hoster: "porndd",
    adult: true,
  });
  const http = fakeHttp(() => {
    throw new Error("no search expected for a PornDD scene row");
  });
  const config = normalizeConfig({ adult: { enabled: true } });
  const result = await handleStream(config, "movie", id, { http, logger, baseUrl: "https://qntm.sh" });
  assert.equal(result.streams.length, 2, "only the direct scene and its download");
  assert.match(String(result.streams[0]?.title), /PornDD/);
});

test("tube search keeps scenes that name the query and drops unrelated keyword hits", async () => {
  const { createWebAdultProvider } = await import("../src/sources/adult/web.js");
  const realYtdlp = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false";
  try {
    const http = fakeHttp((url) => {
      if (url.includes("api.redtube.com")) {
        return {
          videos: [
            { video: { title: "Lena Paul - Real Scene", url: "https://www.redtube.com/1", duration: "10:00" } },
            { video: { title: "Compilation - ASMR", url: "https://www.redtube.com/2", duration: "10:00" } },
            { video: { title: "Lena Love - Other", url: "https://www.redtube.com/3", duration: "10:00" } },
          ],
        };
      }
      return { videos: [] };
    });
    const config = normalizeConfig({ adult: { enabled: true } });
    const scenes = await createWebAdultProvider().search(
      "Lena Paul",
      { config, http, logger, baseUrl: "https://qntm.sh" },
      10,
    );
    assert.deepEqual(
      scenes.map((scene) => scene.title),
      ["Lena Paul - Real Scene"],
    );
  } finally {
    if (realYtdlp === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = realYtdlp;
  }
});

test("a tube scene plays directly with its site on the card, no title search", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packId } = await import("../src/core/tokens.js");
  const sceneId = `quantum:w:${packId({
    u: "https://www.redtube.com/video-abc123/scene-two/",
    t: "Scene Two",
    p: "https://img.example/epo.jpg",
    d: 10,
    x: "RedTube",
  })}`;
  // Any search or metadata request would be a bug: the fake throws on everything.
  const http = fakeHttp(() => {
    throw new Error("no network expected for a direct tube scene");
  });
  const config = normalizeConfig({ adult: { enabled: true } });
  const result = await handleStream(config, "movie", sceneId, { http, logger, baseUrl: "https://qntm.sh" });
  assert.equal(result.streams.length, 2, "the direct stream and its download; no torrent search");
  const card = result.streams[0];
  assert.match(String(card?.title), /RedTube/, "the card names the tube site");
  assert.ok(card?.url?.startsWith("https://qntm.sh/p/"), "the play URL is a sealed proxy token");
  assert.ok(result.streams[1]?.url?.startsWith("https://qntm.sh/d/"), "the download entry is sealed too");
});

test("the adult file catalog pages the index and has its own manifest row", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { buildManifest } = await import("../src/addon/manifest.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-adult-files-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  const entries = Array.from({ length: 120 }, (_, index) => ({
    url: `https://filejoker.net/abcdef${String(index).padStart(6, "0")}/Amira_Mae_${index}.mp4`,
    title: `Amira_Mae_${index}_28.11.2025_1080p.mp4`,
    hoster: "filejoker" as const,
    source: "PornBB HD Videos",
    addedAt: now - index,
  }));
  await saveFileIndex({ entries, updatedAt: now }, path);
  resetIndexEntriesCache();
  const config = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
  const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  try {
    const manifest = buildManifest("https://qntm.sh", config);
    assert.ok(manifest.catalogs.some((catalog) => catalog.id === "quantum-adult-files"));
    const first = await handleCatalog(config, "movie", "quantum-adult-files", { skip: 0 }, deps);
    const second = await handleCatalog(config, "movie", "quantum-adult-files", { skip: 60 }, deps);
    assert.equal(first.metas.length, 60);
    assert.equal(second.metas.length, 60);
    assert.notEqual(first.metas[0]?.name, second.metas[0]?.name);
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("a tube scene offers a save-to-cloud card when Offcloud or TorBox is configured", async () => {
  const { packId, seal, open } = await import("../src/core/tokens.js");
  const { handleStream } = await import("../src/addon/stream.js");
  const sceneId = `quantum:w:${packId({
    u: "https://www.redtube.com/video-abc123/scene-two/",
    t: "Scene Two",
    x: "RedTube",
  })}`;
  const http = fakeHttp(() => ({}));
  const cloud = normalizeConfig({ adult: { enabled: true }, debrid: { offcloud: "OC" } });
  const result = await handleStream(cloud, "movie", sceneId, { http, logger, baseUrl: "https://qntm.sh" });
  const card = result.streams.find((stream) => stream.name === "Quantum ☁");
  assert.ok(card, "the cloud action is offered");
  assert.match(String(card?.title), /OC · save to cloud/);
  assert.ok(card?.externalUrl?.startsWith("https://qntm.sh/c/"), "the action opens the save route");
  const token = card?.externalUrl?.split("/c/")[1] ?? "";
  const payload = open<{ m?: string }>(token);
  assert.equal(payload.m, "c");

  const noCloud = normalizeConfig({ adult: { enabled: true } });
  const plain = await handleStream(noCloud, "movie", sceneId, { http, logger, baseUrl: "https://qntm.sh" });
  assert.ok(!plain.streams.some((stream) => stream.name === "Quantum ☁"), "no cloud action without a cloud account");
});

test("the save route hands the scene to Offcloud and redirects to the cloud copy", async () => {
  const { seal } = await import("../src/core/tokens.js");
  const { buildServer } = await import("../src/server/app.js");
  const config = normalizeConfig({ adult: { enabled: true }, debrid: { offcloud: "OC" } });
  const http = fakeHttp((url, opts) => {
    if (!url.includes("offcloud.com")) return {};
    if (url.includes("/cloud/status")) {
      return { status: "downloaded", files: [{ name: "scene.mp4", url: "https://oc.example/scene.mp4" }] };
    }
    if (url.includes("/cloud")) {
      return { requestId: "r1", status: "created" };
    }
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const token = seal({
      c: config,
      k: {
        key: "web:https://www.redtube.com/video-abc123/",
        title: "Scene Two",
        parsed: { title: "Scene Two", adult: true },
        protocol: "web",
        sourceId: "web",
        sourceLabel: "Stream",
        webUrl: "https://www.redtube.com/video-abc123/",
        direct: true,
        adult: true,
      },
      q: { type: "movie", title: "Scene Two", adult: true },
      m: "c",
    });
    const saved = await app.inject({ url: `/c/${token}` });
    assert.equal(saved.statusCode, 302);
    assert.equal(saved.headers.location, "https://oc.example/scene.mp4");
  } finally {
    await app.close();
  }
});

test("the save route explains a failed cloud download and never leaves the user stuck", async () => {
  const { seal } = await import("../src/core/tokens.js");
  const { buildServer } = await import("../src/server/app.js");
  const config = normalizeConfig({ adult: { enabled: true }, debrid: { offcloud: "OC" } });
  const http = fakeHttp((url) => {
    if (url.includes("offcloud.com")) throw new Error("plan does not cover this host");
    return {};
  });
  const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
  try {
    const token = seal({
      c: config,
      k: {
        key: "web:https://example.com/clip.mp4",
        title: "clip.mp4",
        parsed: { title: "clip.mp4" },
        protocol: "web",
        sourceId: "web",
        sourceLabel: "Stream",
        webUrl: "https://example.com/clip.mp4",
        direct: true,
      },
      q: { type: "movie", title: "clip" },
      m: "c",
    });
    const page = await app.inject({ url: `/c/${token}` });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Cloud save started/);
    assert.match(page.body, /Offcloud/);
  } finally {
    await app.close();
  }
});

test("the adult file catalog hides rows nothing can open when an account is configured", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-adult-filter-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        // FileJoker is on no major debrid anymore: a dead end without a FileJoker login.
        ...Array.from({ length: 30 }, (_, index) => ({
          url: `https://filejoker.net/fj${String(index).padStart(6, "0")}/Scene_${index}_1080p.mp4`,
          title: `Scene_${index}_FJ_1080p.mp4`,
          hoster: "filejoker" as const,
          source: "Index",
          addedAt: now - index,
        })),
        // Keep2Share is listed by Real-Debrid.
        ...Array.from({ length: 30 }, (_, index) => ({
          url: `https://k2s.cc/file/k2s${String(index).padStart(6, "0")}/Scene_${index}_2160p.mp4`,
          title: `Scene_K2S_${index}_2160p.mp4`,
          hoster: "keep2share" as const,
          source: "Index",
          addedAt: now - 100 - index,
        })),
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  try {
    const withDebrid = normalizeConfig({
      adult: { enabled: true },
      files: { enabled: true },
      debrid: { realdebrid: "RD" },
    });
    const supported = await handleCatalog(withDebrid, "movie", "quantum-adult-files", { skip: 0 }, deps);
    assert.equal(supported.metas.length, 30, "only the Real-Debrid-supported hosts remain");
    assert.ok(
      supported.metas.every((meta) => !meta.name.includes("_FJ_")),
      "dead FileJoker rows are gone",
    );

    // A FileJoker login makes those rows playable again.
    const withLogin = normalizeConfig({
      adult: { enabled: true },
      files: { enabled: true, hosters: { filejoker: { user: "me@example.com", password: "pw" } } },
      debrid: { realdebrid: "RD" },
    });
    const withFilejoker = await handleCatalog(withLogin, "movie", "quantum-adult-files", { skip: 0 }, deps);
    assert.equal(withFilejoker.metas.length, 60, "the login brings the FileJoker rows back");
    assert.ok(withFilejoker.metas.some((meta) => meta.name.includes("_FJ_")));

    // Without any account, every row stays browsable (host page), as before.
    const anonymous = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
    const all = await handleCatalog(anonymous, "movie", "quantum-adult-files", { skip: 0 }, deps);
    assert.equal(all.metas.length, 60);
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("adult file rows without art get a neutral 18+ cover poster", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-adult-cover-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/cover000001/Amira_Mae_1080p.mp4",
          title: "Amira_Mae_1080p.mp4",
          hoster: "filejoker" as const,
          source: "PornBB HD Videos",
          addedAt: now,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const config = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
  const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  try {
    const page = await handleCatalog(config, "movie", "quantum-adult-files", { skip: 0 }, deps);
    assert.equal(page.metas.length, 1);
    assert.equal(page.metas[0]?.poster, "https://qntm.sh/assets/adult-cover.png");
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("adult catalogs expose Tube, Studios and Tags pickers alongside files", async () => {
  const { buildManifest } = await import("../src/addon/manifest.js");
  const adult = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
  const manifest = buildManifest("https://qntm.sh", adult);
  const ids = manifest.catalogs.map((catalog) => catalog.id);
  assert.ok(ids.includes("quantum-adult-tube"), "the Tube row is advertised");
  assert.ok(ids.includes("quantum-adult-studios"), "the Studios picker is advertised");
  assert.ok(ids.includes("quantum-adult-tags"), "the Tags picker is advertised");
  const studios = manifest.catalogs.find((catalog) => catalog.id === "quantum-adult-studios");
  const studioOptions = studios?.extra?.find((entry) => entry.name === "genre")?.options ?? [];
  assert.ok(studioOptions.includes("Brazzers") && studioOptions.includes("Reality Kings"));
  const tags = manifest.catalogs.find((catalog) => catalog.id === "quantum-adult-tags");
  const tagOptions = tags?.extra?.find((entry) => entry.name === "genre")?.options ?? [];
  assert.ok(tagOptions.includes("Big Tits") && tagOptions.includes("Anal"));
  const files = manifest.catalogs.find((catalog) => catalog.id === "quantum-adult-files");
  const fileOptions = files?.extra?.find((entry) => entry.name === "genre")?.options ?? [];
  assert.ok(fileOptions.includes("Rapidgator") && fileOptions.includes("Nitroflare"));
  const safe = buildManifest("https://qntm.sh", normalizeConfig({}));
  assert.ok(!safe.catalogs.some((catalog) => catalog.id.startsWith("quantum-adult")));
});

test("the Tube catalog lists browse scenes from PornHub via yt-dlp", async () => {
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const script = join(tmpdir(), `fake-ytdlp-browse-${process.pid}.sh`);
  const countFile = join(tmpdir(), `fake-ytdlp-browse-count-${process.pid}.txt`);
  await writeFile(
    script,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo 2026.12.12; exit 0; fi',
      'echo x >> "$YTDLP_COUNT_FILE"',
      `echo '{"entries":[{"title":"Top Scene One","url":"https://www.pornhub.com/view_video.php?viewkey=one","webpage_url":"https://www.pornhub.com/view_video.php?viewkey=one","thumbnail":"https://img.example/one.jpg","duration":900,"extractor_key":"PornHub"},{"title":"Top Scene Two","url":"https://www.pornhub.com/view_video.php?viewkey=two","webpage_url":"https://www.pornhub.com/view_video.php?viewkey=two","thumbnail":"https://img.example/two.jpg","duration":600,"extractor_key":"PornHub"}]}'`,
    ].join("\n"),
    { mode: 0o755 },
  );
  process.env.YTDLP_PATH = script;
  process.env.YTDLP_COUNT_FILE = countFile;
  try {
    const config = normalizeConfig({ adult: { enabled: true, web: { sites: ["pornhub"] } } });
    const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
    const page = await handleCatalog(config, "movie", "quantum-adult-tube", {}, deps);
    assert.equal(page.metas.length, 2);
    assert.equal(page.metas[0]?.name, "Top Scene One");
    assert.ok(page.metas[0]?.id.startsWith("quantum:w:"));
    assert.match(String(page.metas[0]?.poster), /^https:\/\/qntm\.sh\/img\//, "thumbnails go through the image proxy");
    assert.deepEqual(page.metas[0]?.behaviorHints, { adult: true });
    const again = await handleCatalog(config, "movie", "quantum-adult-tube", {}, deps);
    assert.equal(again.metas.length, 2);
    assert.equal((await readFile(countFile, "utf8")).trim().split("\n").length, 1, "the browse listing is cached");
  } finally {
    delete process.env.YTDLP_PATH;
    delete process.env.YTDLP_COUNT_FILE;
    await rm(script, { force: true });
    await rm(countFile, { force: true });
  }
});

test("the Vlogs & BTS feed mixes tube results and adult index rows by category", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { buildManifest } = await import("../src/addon/manifest.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-adult-vlogs-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://rapidgator.net/file/11111111/Amateur.Vlog.2024.1080p.mp4",
          title: "Amateur.Vlog.2024.1080p.mp4",
          hoster: "rapidgator",
          source: "PornBB Videos",
          addedAt: now,
        },
        {
          url: "https://rapidgator.net/file/22222222/Tender.Moments.OnlyFans.1080p.mp4",
          title: "Tender.Moments.OnlyFans.1080p.mp4",
          hoster: "rapidgator",
          source: "OnlyFans",
          addedAt: now - 1,
        },
        {
          url: "https://rapidgator.net/file/33333333/Behind.The.Scenes.1080p.mp4",
          title: "Behind.The.Scenes.1080p.mp4",
          hoster: "rapidgator",
          source: "PornBB Videos",
          addedAt: now - 2,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  try {
    const config = normalizeConfig({
      adult: { enabled: true, web: { sites: ["redtube"] } },
      files: { enabled: true },
    });
    const http = fakeHttp((url) => {
      if (url.includes("api.redtube.com")) {
        const q = new URL(url).searchParams.get("search") ?? "";
        return {
          videos: [
            {
              video: {
                title: `${q} Tube Scene`,
                url: `https://www.redtube.com/${encodeURIComponent(q)}`,
                duration: "10:00",
              },
            },
          ],
        };
      }
      return {};
    });
    const deps = { http, logger, baseUrl: "https://qntm.sh" };
    const manifest = buildManifest("https://qntm.sh", config);
    assert.ok(
      manifest.catalogs.some((c) => c.id === "quantum-adult-vlogs"),
      "feed row in manifest",
    );
    const all = await handleCatalog(config, "movie", "quantum-adult-vlogs", {}, deps);
    const names = all.metas.map((meta) => meta.name);
    assert.ok(
      names.some((name) => /Amateur[ .]Vlog/i.test(name)),
      "vlog file row",
    );
    assert.ok(
      names.some((name) => /Tender[ .]Moments/i.test(name)),
      "tender file row",
    );
    assert.ok(
      names.some((name) => /Behind[ .]The[ .]Scenes/i.test(name)),
      "behind-the-scenes file row",
    );
    assert.ok(
      names.some((name) => /vlog Tube Scene/i.test(name)),
      "tube scenes join the feed",
    );
    const tender = await handleCatalog(config, "movie", "quantum-adult-vlogs", { genre: "Tender" }, deps);
    const tenderNames = tender.metas.map((meta) => meta.name);
    assert.ok(tenderNames.some((name) => /Tender[ .]Moments/i.test(name)));
    assert.ok(!tenderNames.some((name) => /Amateur[ .]Vlog/i.test(name)), "genre filter narrows the feed");
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("Studios and Tags filter the adult index by release name with separator-insensitive matching", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-adult-pickers-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/rk00000001/rk.mp4",
          title: "RealityKings.Sizzling.Summer.1080p.mp4",
          hoster: "filejoker" as const,
          source: "PornBB HD Videos",
          addedAt: now,
        },
        {
          url: "https://filejoker.net/bt00000001/bt.mp4",
          title: "Big.Tits.College.Girls.720p.mp4",
          hoster: "filejoker" as const,
          source: "PornBB HD Videos",
          addedAt: now - 10,
        },
        {
          url: "https://filejoker.net/cn00000001/cn.mp4",
          title: "Canal.Boat.Analysis.1080p.mp4",
          hoster: "filejoker" as const,
          source: "PornBB HD Videos",
          addedAt: now - 20,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const config = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
  const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  try {
    const studio = await handleCatalog(config, "movie", "quantum-adult-studios", { genre: "Reality Kings" }, deps);
    assert.deepEqual(
      studio.metas.map((meta) => meta.name),
      ["RealityKings.Sizzling.Summer.1080p.mp4"],
      '"Reality Kings" matches "RealityKings" in the release name',
    );
    const tag = await handleCatalog(config, "movie", "quantum-adult-tags", { genre: "Big Tits" }, deps);
    assert.deepEqual(
      tag.metas.map((meta) => meta.name),
      ["Big.Tits.College.Girls.720p.mp4"],
      '"Big Tits" matches "Big.Tits" across the dot separator',
    );
    const anal = await handleCatalog(config, "movie", "quantum-adult-tags", { genre: "Anal" }, deps);
    assert.deepEqual(
      anal.metas.map((meta) => meta.name),
      [],
      '"Anal" does not match "Canal" or "Analysis"',
    );
    assert.equal(studio.metas[0]?.poster, "https://qntm.sh/assets/adult-cover.png", "missing art gets the 18+ cover");
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("addon routes accept percent-encoded and double-encoded scene ids", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { packId } = await import("../src/core/tokens.js");
  const sceneId = `quantum:w:${packId({
    u: "https://www.redtube.com/video-abc/one/",
    t: "Encoded Scene",
    x: "RedTube",
  })}`;
  const config = normalizeConfig({ adult: { enabled: true } });
  const cfg = Buffer.from(JSON.stringify(config)).toString("base64url");
  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const single = encodeURIComponent(sceneId);
    const double = encodeURIComponent(single);
    for (const variant of [single, double]) {
      const res = await app.inject({ url: `/${cfg}/stream/movie/${variant}.json` });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { streams: unknown[] };
      assert.ok(
        body.streams.length >= 1,
        `stream request with ${variant === double ? "double" : "single"}-encoded id answers`,
      );
    }
    const meta = await app.inject({ url: `/${cfg}/meta/movie/${double}.json` });
    const body = meta.json() as { meta?: { name?: string } };
    assert.equal(body.meta?.name, "Encoded Scene");
  } finally {
    await app.close();
  }
});

test("stream entries carry title only, never title plus description (serde alias collision)", async () => {
  const { handleStream } = await import("../src/addon/stream.js");
  const { packId } = await import("../src/core/tokens.js");
  const { packReleaseMeta } = await import("../src/addon/ids.js");
  const http = fakeHttp(() => ({}));
  const sceneId = `quantum:w:${packId({
    u: "https://www.redtube.com/video-abc/one/",
    t: "Scene One",
    x: "RedTube",
  })}`;
  const config = normalizeConfig({ adult: { enabled: true }, debrid: { torbox: "TB" } });
  const tube = await handleStream(config, "movie", sceneId, { http, logger, baseUrl: "https://qntm.sh" });
  assert.ok(tube.streams.length >= 3, "stream + download + cloud cards");
  for (const stream of tube.streams) {
    assert.equal("description" in stream, false, `${stream.name} must not send description beside title`);
    assert.ok(typeof stream.title === "string" && stream.title.length > 0);
  }

  const lockedId = packReleaseMeta({
    key: "web:https://filejoker.net/abc/Scene.1080p.mp4",
    title: "Scene.1080p.mp4",
    parsed: { title: "Scene.1080p.mp4" },
    protocol: "web",
    sourceId: "index",
    sourceLabel: "Index",
    webUrl: "https://filejoker.net/abc/Scene.1080p.mp4",
    hoster: "filejoker",
  });
  const locked = await handleStream(normalizeConfig({}), "movie", lockedId, {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(locked.streams.length >= 1, "locked host page card");
  for (const stream of locked.streams) assert.equal("description" in stream, false);
});

test("tube site selection filters tube sites out of adult streams", async () => {
  const { adultSites } = await import("../src/core/config.js");
  const { buildServer } = await import("../src/server/app.js");
  // Subset keeps only the chosen sites; an all-sites config keeps the full default list.
  const subset = normalizeConfig({ adult: { enabled: true, web: { sites: ["pornhub", "redtube"] } } });
  assert.deepEqual(adultSites(subset), ["pornhub", "redtube"]);
  assert.equal(adultSites(normalizeConfig({ adult: { enabled: true } })).length, 10);
  const all = normalizeConfig({
    adult: {
      web: {
        sites: [
          "pornhub",
          "xvideos",
          "xhamster",
          "spankbang",
          "xnxx",
          "hqporner",
          "motherless",
          "redtube",
          "youporn",
          "txxx",
        ],
      },
    },
  });
  assert.equal(adultSites(all).length, 10);
  // Unknown names (including the removed Eporner) are ignored; explicit empty list disables tubes.
  assert.deepEqual(adultSites(normalizeConfig({ adult: { web: { sites: ["redtube", "nope", "eporner"] } } })), [
    "redtube",
  ]);
  assert.deepEqual(adultSites(normalizeConfig({ adult: { web: { sites: [] } } })), []);

  const app = buildServer({ http: fakeHttp(() => ({})), logger, envConfig: normalizeConfig({}) });
  try {
    const page = await app.inject({ url: "/configure" });
    assert.ok(page.body.includes('id="tubeSite_redtube"'));
    assert.ok(page.body.includes('id="tubeSite_pornhub"'));
    assert.ok(!page.body.includes('id="tubeSite_eporner"'), "Eporner is gone from the site toggles");
    const script = await app.inject({ url: "/assets/configure.js" });
    assert.ok(script.body.includes("tubeSite_"));
    assert.ok(script.body.includes("adult.web.sites = chosen"));
  } finally {
    await app.close();
  }
});

test("the Tube row is empty when PornHub is filtered out or yt-dlp is unavailable", async () => {
  const { browseTubeScenes } = await import("../src/sources/adult/web.js");
  const realYtdlp = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false";
  try {
    const asked: string[] = [];
    const http = fakeHttp((url) => {
      asked.push(url);
      return { videos: [] };
    });
    const config = normalizeConfig({ adult: { enabled: true, web: { sites: ["redtube"] } } });
    const scenes = await browseTubeScenes(config, { config, http, logger, baseUrl: "https://qntm.sh" }, 1, 30);
    assert.equal(scenes.length, 0);
    assert.equal(asked.length, 0);
  } finally {
    if (realYtdlp === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = realYtdlp;
  }
});

test("cached-only filtering keeps web links but drops uncached torrents", async () => {
  const { rankCandidates } = await import("../src/core/scoring.js");
  const { parseReleaseName } = await import("../src/core/title.js");
  const query = { type: "movie" as const, title: "The Matrix", year: 1999 };
  const config = normalizeConfig({ filters: { requireCached: true } });
  const base = { parsed: parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GRP") };
  const web = {
    ...base,
    key: "web:https://www.redtube.com/video-abc/",
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    protocol: "web" as const,
    sourceId: "web",
    sourceLabel: "Stream",
    webUrl: "https://www.redtube.com/video-abc/",
    direct: true,
  };
  const uncachedTorrent = {
    ...base,
    key: "t:uncached",
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    protocol: "torrent" as const,
    sourceId: "apibay",
    sourceLabel: "TPB",
    infoHash: "a".repeat(40),
    seeders: 50,
    size: 2_000_000_000,
  };
  const cachedTorrent = {
    ...uncachedTorrent,
    key: "t:cached",
    infoHash: "b".repeat(40),
    cachedBy: ["realdebrid" as const],
  };
  const ranked = rankCandidates([web, uncachedTorrent, cachedTorrent], query, config);
  assert.deepEqual(
    ranked.map((candidate) => candidate.key).sort(),
    ["t:cached", "web:https://www.redtube.com/video-abc/"].sort(),
    "web links survive cached-only; uncached torrents are hidden",
  );
});

test("adult release detection finds studio and tags with separator-insensitive matching", async () => {
  const { detectAdultRelease, titleHasPhrase } = await import("../src/core/adult-detect.js");
  const a = detectAdultRelease("Brazzers.Exxtra.25.02.11.Melissa.Stratton.Big.Tits.Anal.1080p.mp4");
  assert.equal(a.studio, "Brazzers");
  assert.ok(a.tags.includes("Big Tits") && a.tags.includes("Anal"));
  const rk = detectAdultRelease("RealityKings.Sizzling.Summer.MILF.1080p.mp4");
  assert.equal(rk.studio, "Reality Kings", "spaces and joined studio names match the same brand");
  assert.ok(rk.tags.includes("MILF"));
  const of = detectAdultRelease("Only.Fans.Megapack.1080p.mp4");
  assert.equal(of.studio, "OnlyFans");
  const canal = detectAdultRelease("Canal.Boat.Analysis.1080p.mp4");
  assert.ok(!canal.tags.includes("Anal"), "no false positive on Canal or Analysis");
  assert.equal(titleHasPhrase("RealityKings.Summer", "Reality Kings"), true);
});

test("adult rows get studio/tag genres, a readable description and the cover fallback", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { handleMeta } = await import("../src/addon/meta.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-adult-art-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const now = Date.now();
  await saveFileIndex(
    {
      entries: [
        {
          url: "https://filejoker.net/art0000001/art.mp4",
          title: "Brazzers.Exxtra.25.02.11.Melissa.Stratton.Big.Tits.Anal.1080p.mp4",
          hoster: "filejoker" as const,
          source: "PornBB HD Videos",
          addedAt: now,
        },
      ],
      updatedAt: now,
    },
    path,
  );
  resetIndexEntriesCache();
  const config = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
  const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
  try {
    const page = await handleCatalog(config, "movie", "quantum-adult-files", { skip: 0 }, deps);
    const meta = page.metas[0];
    assert.ok(meta?.genres?.includes("Adult"));
    assert.ok(meta?.genres?.includes("Brazzers"), `studio in genres: ${meta?.genres}`);
    assert.ok(meta?.genres?.includes("Big Tits") && meta?.genres?.includes("Anal"));
    assert.match(String(meta?.description), /Brazzers/);
    assert.match(String(meta?.description), /Anal/);
    assert.match(String(meta?.description), /Big Tits/);
    assert.match(String(meta?.description), /1080p/);
    assert.equal(meta?.poster, "https://qntm.sh/assets/adult-cover.png");

    // The detail page carries the same readable line plus size and hoster.
    const detail = await handleMeta(config, "movie", meta!.id, deps);
    assert.match(String(detail.meta?.description), /Brazzers/);
    assert.match(String(detail.meta?.description), /Big Tits/);
    assert.match(String(detail.meta?.description), /FileJoker/);
    assert.ok(detail.meta?.genres?.includes("Brazzers"));
  } finally {
    delete process.env.FILE_INDEX_FILE;
    await rm(path, { force: true });
  }
});

test("tube scenes carry tags/rating into the id and detail page, with preview fallback", async () => {
  const { createWebAdultProvider } = await import("../src/sources/adult/web.js");
  const { handleMeta } = await import("../src/addon/meta.js");
  const { unpackWebScene } = await import("../src/sources/adult/tpdb.js");
  const { previewProxyUrl } = await import("../src/core/images.js");
  const { buildServer } = await import("../src/server/app.js");
  const realYtdlp = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false";
  try {
    const http = fakeHttp((url) => {
      if (url.includes("api.redtube.com")) {
        return {
          videos: [
            {
              video: {
                title: "Brazzers Scene",
                url: "https://www.redtube.com/12345",
                thumb: "https://img.example/rt.jpg",
                duration: "10:00",
                rating: "96.3",
                tags: [{ tag_name: "brazzers" }, { tag_name: "big tits" }],
              },
            },
          ],
        };
      }
      return {};
    });
    const config = normalizeConfig({ adult: { enabled: true } });
    const provider = createWebAdultProvider();
    const scenes = await provider.search("big tits", { config, http, logger, baseUrl: "https://qntm.sh" }, 10);
    const rt = scenes.find((scene) => scene.extractor === "RedTube");
    assert.ok(rt, "the RedTube API scene is found");
    assert.equal(rt?.site, "RedTube", "tube scenes carry their site label");
    assert.ok(rt?.tags.includes("Brazzers") && rt?.tags.includes("Big Tits"));
    assert.equal(rt?.rating, 9.6);

    const packed = unpackWebScene(rt!.id);
    assert.deepEqual(packed?.tags?.slice(0, 2), ["Brazzers", "Big Tits"]);
    assert.equal(packed?.rating, 9.6);
    const meta = await handleMeta(config, "movie", rt!.id, { http, logger, baseUrl: "https://qntm.sh" });
    assert.match(String(meta.meta?.description), /Tags: Brazzers, Big Tits/);
    assert.ok(meta.meta?.genres?.includes("Brazzers"));
    assert.ok(meta.meta?.genres?.includes("RedTube"), "detail rows tag the tube site");
    assert.equal(meta.meta?.imdbRating, "9.6");

    // A dead preview image on an adult row redirects to the neutral cover instead of a 404 tile.
    const app = buildServer({ http, logger, envConfig: normalizeConfig({}) });
    try {
      const token =
        previewProxyUrl(
          "https://qntm.sh",
          "https://filejoker.net/x/y.mp4",
          "https://img.example/dead.jpg",
          "adult",
        ).split("/files/preview/")[1] ?? "";
      const res = await app.inject({ url: `/files/preview/${token}` });
      assert.equal(res.statusCode, 302);
      assert.match(String(res.headers.location), /\/assets\/adult-cover\.png$/);
      const plainToken =
        previewProxyUrl("https://qntm.sh", "https://rapidgator.net/file/x/y.mp4", "https://img.example/dead.jpg").split(
          "/files/preview/",
        )[1] ?? "";
      const plain = await app.inject({ url: `/files/preview/${plainToken}` });
      assert.notEqual(plain.statusCode, 302, "non-adult previews keep the 404 behaviour");
    } finally {
      await app.close();
    }
  } finally {
    if (realYtdlp === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = realYtdlp;
  }
});

test("creator platforms and more studios are detected and offered in the pickers", async () => {
  const { detectAdultRelease } = await import("../src/core/adult-detect.js");
  const { looksAdult } = await import("../src/core/title.js");
  const { buildManifest } = await import("../src/addon/manifest.js");
  const studioOf = (title: string) => detectAdultRelease(title).studio;
  assert.equal(studioOf("Fansly.Megapack.1080p.mp4"), "Fansly");
  assert.equal(studioOf("FanCentro.Leak.1080p.mp4"), "FanCentro");
  assert.equal(studioOf("Fan.Centro.Leak.1080p.mp4"), "FanCentro");
  assert.equal(studioOf("LoyalFans.Model.1080p.mp4"), "LoyalFans");
  assert.equal(studioOf("JustForFans.Scene.1080p.mp4"), "JustForFans");
  assert.equal(studioOf("Clips4Sale.Fetish.1080p.mp4"), "Clips4Sale");
  assert.equal(studioOf("Chaturbate.Show.1080p.mp4"), "Chaturbate");
  assert.equal(studioOf("Stripchat.Recording.1080p.mp4"), "Stripchat");
  assert.equal(studioOf("WowGirls.Solo.1080p.mp4"), "Wow Girls");
  assert.equal(studioOf("PassionHD.Scene.1080p.mp4"), "Passion HD");
  assert.equal(studioOf("FamilyStrokes.Taboo.1080p.mp4"), "Family Strokes");
  assert.ok(looksAdult("FanCentro leak"), "platform names count as adult detection");
  assert.ok(looksAdult("LoyalFans pack"));

  const manifest = buildManifest(
    "https://qntm.sh",
    normalizeConfig({ adult: { enabled: true }, files: { enabled: true } }),
  );
  const studios =
    manifest.catalogs.find((catalog) => catalog.id === "quantum-adult-studios")?.extra?.find((e) => e.name === "genre")
      ?.options ?? [];
  for (const name of [
    "Fansly",
    "FanCentro",
    "LoyalFans",
    "ManyVids",
    "Chaturbate",
    "Stripchat",
    "Clips4Sale",
    "Passion HD",
    "Private",
  ]) {
    assert.ok(studios.includes(name), `studio picker offers ${name}`);
  }
});

function artHttp(handler: (url: string, opts?: HttpOptions) => unknown): HttpClient {
  return {
    json: async <T>(url: string, opts?: HttpOptions): Promise<T> => {
      const result = handler(url, opts);
      if (typeof result === "string") throw new Error(`unexpected text JSON request: ${url}`);
      return result as T;
    },
    text: async (url: string) => ({
      status: 200,
      headers: new Headers(),
      body: typeof handler(url) === "string" ? (handler(url) as string) : JSON.stringify(handler(url) ?? {}),
      url,
    }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string) => {
      const result = handler(url);
      return new Response(typeof result === "string" ? result : JSON.stringify(result ?? {}), { status: 200 });
    },
  };
}

test("adult torrents and NZBs get Scene cover art from metadata providers", async () => {
  const { handleCatalog } = await import("../src/addon/catalog.js");
  const { handleMeta } = await import("../src/addon/meta.js");
  const { resetAdultArtCache } = await import("../src/server/adult-art.js");
  resetAdultArtCache();
  const scene = { ...tpdbScene, title: "Brazzers Exxtra Melissa", image: "https://img.example/poster.jpg" };
  const xml = `<?xml version="1.0"?>
<rss version="2.0"><channel><item>
  <title>Brazzers.Exxtra.Melissa.XXX.1080p.WEB-DL.x264-GRP</title>
  <guid>nzb-adult-1</guid>
  <link>https://nzb.life/get/nzb-adult-1</link>
  <category>5000</category>
  <size>1500000000</size>
</item></channel></rss>`;
  const http = artHttp((url) => {
    if (url.includes("apibay.org")) {
      return [
        {
          id: "1",
          name: "Brazzers.Exxtra.Melissa.1080p.WEB-DL.x264-GRP",
          info_hash: "a".repeat(40),
          seeders: "50",
          size: "1500000000",
          category: "505",
        },
      ];
    }
    if (url.includes("nzb.life")) return xml;
    if (url.includes("torbox.app")) return { success: true, data: [] };
    if (url.includes("api.theporndb.net")) return { data: [scene] };
    return {};
  });
  const config = normalizeConfig({
    adult: { enabled: true, tpdb: "KEY", web: { enabled: false } },
    debrid: { torbox: "TB" },
    newznab: [{ name: "nzb.life", url: "https://nzb.life/api", key: "NZB", categories: [2000, 5000] }],
    torrent: {
      apibay: true,
      knaben: false,
      torrentscsv: false,
      bitsearch: false,
      yts: false,
      eztv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
  });
  const deps = { http, logger, baseUrl: "https://qntm.sh" };
  const page = await handleCatalog(config, "movie", "quantum-adult-torrents", { search: "Brazzers" }, deps);
  assert.ok(page.metas.length >= 2, "both the torrent and the NZB row are listed");
  for (const meta of page.metas) {
    assert.equal(meta.behaviorHints?.adult, true);
    assert.match(String(meta.poster), /^https:\/\/qntm\.sh\/img\//, "scene poster is proxied");
    assert.ok(!String(meta.poster).endsWith("/assets/adult-cover.png"));
    assert.match(String(meta.background), /^https:\/\/qntm\.sh\/img\//);
  }
  assert.ok(page.metas.some((meta) => meta.name.includes("Exxtra") && meta.id));
  const torrentMeta = page.metas.find((meta) => meta.name.includes("1080p.WEB-DL.x264")) ?? page.metas[0]!;
  const detail = await handleMeta(config, "movie", torrentMeta.id, deps);
  assert.match(String(detail.meta?.poster), /^https:\/\/qntm\.sh\/img\//);
  assert.match(String(detail.meta?.background), /^https:\/\/qntm\.sh\/img\//);
  assert.deepEqual(detail.meta?.cast, ["Alex", "Sam"]);
});

test("adult art falls back to PornDD covers and lazily redirects through the proxy", async () => {
  const { buildServer } = await import("../src/server/app.js");
  const { resetAdultArtCache } = await import("../src/server/adult-art.js");
  resetAdultArtCache();
  const html = `<html><body>
    <a href="https://porndd.com/video/12345/brazzers-scene" title="Brazzers Scene 1080p">
    <div class="item"><img data-original="https://cdn.porndd.example/cover.jpg"></div></a>
  </body></html>`;
  const http = artHttp((url) => {
    if (url.includes("porndd.com/search/")) return html;
    return {};
  });
  const envConfig = normalizeConfig({ adult: { enabled: true, web: { enabled: false } }, files: { porndd: true } });
  const app = buildServer({ http, logger, envConfig });
  try {
    const res = await app.inject({ url: "/files/adult-poster?t=Brazzers.Scene.1080p.mp4" });
    assert.equal(res.statusCode, 302);
    assert.match(String(res.headers.location), /\/img\//, "resolved PornDD cover is proxied");
    const miss = await app.inject({ url: "/files/adult-poster?t=No.Such.Scene.1080p" });
    assert.equal(miss.statusCode, 302);
    assert.match(String(miss.headers.location), /\/assets\/adult-cover\.png$/);
  } finally {
    await app.close();
  }
});

test("release-only catalogs skip web sources in both modes and load keyless artwork on demand", async () => {
  const calls: string[] = [];
  const http = fakeHttp((url) => {
    calls.push(url);
    if (url.includes("apibay.org")) {
      return [
        {
          id: "1",
          name: "Harbor.2024.1080p.WEB-DL",
          info_hash: "b".repeat(40),
          seeders: "10",
          size: "1500000000",
          category: "201",
        },
        {
          id: "2",
          name: "Harbor.XXX.1080p.WEB-DL",
          info_hash: "c".repeat(40),
          seeders: "10",
          size: "1500000000",
          category: "505",
        },
      ];
    }
    return {};
  });
  const deps = { http, logger, baseUrl: "https://qntm.sh" };
  const config = normalizeConfig({
    adult: { enabled: true, web: { enabled: false } },
    torrent: { apibay: true, archive: true, knaben: false, torrentscsv: false, bitsearch: false, yts: false },
    files: { enabled: true, porndd: true, smg: false },
  });
  const safe = await handleCatalog(config, "movie", "quantum-torrents", { search: "Harbor" }, deps);
  assert.ok(safe.metas.length);
  assert.ok(!calls.some((url) => url.includes("archive.org")));
  const adult = await handleCatalog(config, "movie", "quantum-adult-torrents", { search: "Harbor" }, deps);
  assert.ok(adult.metas.length);
  assert.ok(!calls.some((url) => url.includes("porndd.com")));
  assert.ok(adult.metas[0]?.poster?.includes("/files/adult-poster"));
});

test("direct adult catalog requests with adult mode disabled perform no searches", async () => {
  const calls: string[] = [];
  const deps = { http: fakeHttp((url) => calls.push(url)), logger, baseUrl: "https://qntm.sh" };
  const config = normalizeConfig({ adult: { enabled: false, web: { enabled: false } } });
  for (const id of ["quantum-adult", "quantum-adult-recent", "quantum-adult-torrents"]) {
    assert.deepEqual(await handleCatalog(config, "movie", id, { search: "Harbor" }, deps), { metas: [] });
  }
  assert.deepEqual(calls, []);
});

test("Tube uses the listing image paired with the same video and ignores unrelated anchors", async () => {
  const { parseTubeListing } = await import("../src/sources/adult/web.js");
  const html = `<a href="/view_video.php?viewkey=first" title="First &amp; Last"><img data-image="https://images.example/first.jpg?a=1&amp;b=2" src="data:image/gif;base64,abc"></a>
 <a href="https://bad.example/view_video.php?viewkey=bad"><img alt="External" src="https://images.example/bad.jpg"></a>
 <a href="/view_video.php?viewkey=second" data-poster="https://images.example/second.jpg"><img alt="Second" src="https://images.example/logo.jpg"></a>
 <a href="/view_video.php?viewkey=first"><img alt="Duplicate" src="https://images.example/other.jpg"></a>`;
  const rows = parseTubeListing(html);
  assert.deepEqual(
    rows.map((x) => [x.title, x.poster]),
    [
      ["First & Last", "https://images.example/first.jpg?a=1&b=2"],
      ["Second", "https://images.example/second.jpg"],
    ],
  );
  assert.ok(rows.every((x) => x.webUrl?.startsWith("https://www.pornhub.com/view_video.php?viewkey=")));
});

test("main adult rows use host thumbnails and skip collections and stills before paging", async () => {
  const { saveFileIndex } = await import("../src/sources/files/index-store.js");
  const { resetIndexEntriesCache } = await import("../src/sources/files/index.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { rm } = await import("node:fs/promises");
  const path = join(tmpdir(), `quantum-cards-${process.pid}.json`);
  process.env.FILE_INDEX_FILE = path;
  const entries = Array.from({ length: 24 }, (_, i) => ({
    url: "https://bunkr.si/" + (i === 0 ? "a" : i === 1 ? "i" : "v") + "/item" + i,
    title: "Example Scene " + i + ".mp4",
    hoster: "bunkr" as const,
    source: "PornBB HD Videos",
    addedAt: 100 - i,
  }));
  try {
    await saveFileIndex({ entries, updatedAt: Date.now() }, path);
    resetIndexEntriesCache();
    const deps = { http: fakeHttp(() => ({})), logger, baseUrl: "https://qntm.sh" };
    const config = normalizeConfig({ adult: { enabled: true }, files: { enabled: true } });
    for (const id of ["quantum-adult", "quantum-adult-recent", "quantum-adult-files"]) {
      const rows = (await handleCatalog(config, "movie", id, {}, deps)).metas;
      assert.equal(rows.length, 22);
      assert.ok(rows.every((x) => x.poster?.startsWith("https://qntm.sh/files/preview/")));
    }
  } finally {
    delete process.env.FILE_INDEX_FILE;
    resetIndexEntriesCache();
    await rm(path, { force: true });
  }
});
