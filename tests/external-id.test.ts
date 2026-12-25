import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeConfig } from "../src/core/config.js";
import type { HttpClient, HttpOptions } from "../src/core/http.js";
import { createLogger } from "../src/core/logger.js";
import { handleStream } from "../src/addon/stream.js";
import { buildManifest } from "../src/addon/manifest.js";
import { parseStremioId } from "../src/addon/ids.js";
import { buildServer } from "../src/server/app.js";
import {
  candidatesFromPackedAddonId,
  candidatesFromPornrips,
  parseMalId,
  parseTmdbTarget,
  resolveExternalId,
  titleFromCustomId,
  titleFromPackedAddonId,
} from "../src/meta/external-id.js";
import { resetElcinemaCache } from "../src/meta/elcinema.js";
import { resetElcinemaIndexCache } from "../src/meta/elcinema-index.js";
import { resetTmdbCache } from "../src/meta/tmdb.js";

const logger = createLogger({ module: "test" });

type FakeResponse = { json?: unknown; text?: string; status?: number };

function fakeHttp(handler: (url: string, opts?: HttpOptions) => FakeResponse): HttpClient {
  const json = async <T>(url: string, opts?: HttpOptions): Promise<T> => {
    const result = handler(url, opts);
    if (result.json === undefined) throw new Error(`unexpected json request: ${url}`);
    return result.json as T;
  };
  const text = async (url: string, opts?: HttpOptions) => {
    const result = handler(url, opts);
    return {
      status: result.status ?? 200,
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
      return new Response(result.text ?? JSON.stringify(result.json ?? {}), {
        status: result.status ?? 200,
      });
    },
  };
}

test("manifest accepts streams/meta for ids from other addon catalogs", () => {
  const manifest = buildManifest("https://qntm.sh", normalizeConfig({}));
  const stream = manifest.resources.find((resource) => typeof resource === "object" && resource.name === "stream");
  const meta = manifest.resources.find((resource) => typeof resource === "object" && resource.name === "meta");
  assert.ok(stream && typeof stream === "object");
  assert.ok(meta && typeof meta === "object");
  assert.equal(stream.idPrefixes, undefined);
  assert.equal(meta.idPrefixes, undefined);
  assert.equal(manifest.idPrefixes, undefined);
});

test("custom catalog ids keep their base id and parse standard episode suffixes", () => {
  assert.deepEqual(parseStremioId("tmdb:307825"), { baseId: "tmdb:307825" });
  assert.deepEqual(parseStremioId("tmdb:307825:1:2"), {
    baseId: "tmdb:307825",
    season: 1,
    episode: 2,
  });
  assert.deepEqual(parseStremioId("tarboosh3939-d252791:1:1"), {
    baseId: "tarboosh3939-d252791",
    season: 1,
    episode: 1,
  });
  assert.deepEqual(parseStremioId("tarboosh3939-d68569_s1e2"), {
    baseId: "tarboosh3939-d68569",
    season: 1,
    episode: 2,
  });
  assert.deepEqual(parseStremioId("arabcity:akoam:movie:the-punisher-one-last-kill"), {
    baseId: "arabcity:akoam:movie:the-punisher-one-last-kill",
  });
  assert.deepEqual(parseStremioId("quantum:a:tpdb:scenes:scene-1"), {
    baseId: "quantum:a:tpdb:scenes:scene-1",
  });
});

test("catalog id parsers extract TMDB, MAL and readable slug titles", () => {
  assert.deepEqual(parseTmdbTarget("tmdb:307825", "movie"), { kind: "movie", id: 307825 });
  assert.deepEqual(parseTmdbTarget("tmdb:tv:252791", "movie"), { kind: "tv", id: 252791 });
  assert.deepEqual(parseTmdbTarget("tarboosh3939-d252791", "series"), { kind: "tv", id: 252791 });
  assert.deepEqual(parseTmdbTarget("tmdb:movie:12345", "series"), { kind: "movie", id: 12345 });
  assert.equal(parseTmdbTarget("quantum:a:tpdb:scenes:scene-1", "movie"), undefined);
  assert.equal(parseMalId("mal:34572"), 34572);
  assert.equal(parseMalId("tmdb:307825"), undefined);

  assert.equal(
    titleFromCustomId(
      "arabcity:akoam:movie:the-punisher-one-last-kill:https%3A%2F%2Fakwam.com.co%2Fmovie%2F11087%2Fthe-punisher-one-last-kill",
    ),
    "the punisher one last kill",
  );
  assert.equal(
    titleFromCustomId("arabcity:akoam:series:حلم-أشرف-الموسم-الثاني-مدبلج:https%3A%2F%2Fakwam.it%2Fseries%2F5103"),
    "حلم أشرف",
  );
  assert.equal(
    titleFromCustomId("krmzy:series~%D9%85%D8%B3%D9%84%D8%B3%D9%84-%D8%AD%D9%83%D8%A7%D9%8A%D8%AA%D9%86%D8%A7"),
    "حكايتنا",
  );
  assert.equal(
    titleFromCustomId(
      "cnc:QWt3YW06Omh0dHBzOi8vYWt3YW0uc3Mvc2VyaWVzLzU3MjEv2KfZhNi12YfYsS3Yp9mE2LnZiNiv2Kkt2YXYr9io2YTYrCNodHRwczovL2ltZy5kb3duZXQubmV0L3RodW1iLzE3OHgyNjAvdXBsb2Fkcy94WFFSUy53ZWJw",
    ),
    "الصهر العودة",
  );
  assert.equal(titleFromCustomId("tarboosh3939-d252791"), undefined);
  assert.equal(titleFromCustomId("tmdb:307825"), undefined);
  assert.equal(titleFromCustomId("mal:34572"), undefined);
  assert.equal(titleFromCustomId("quantum:a:tpdb:scenes:scene-1"), undefined);
});

test("Tarboosh series id resolves through TMDB and offers Quantum streams", async () => {
  resetTmdbCache();
  const apibayQueries: string[] = [];
  const http = fakeHttp((url) => {
    if (url.startsWith("https://api.themoviedb.org/3/tv/252791?")) {
      return {
        json: {
          id: 252791,
          name: "Lie",
          original_name: "Yalan",
          first_air_date: "2024-01-01",
          external_ids: { imdb_id: "tt32345015" },
          genres: [{ name: "Drama" }],
        },
      };
    }
    if (url.includes("/find/tt32345015?")) {
      return {
        json: { tv_results: [{ id: 252791, name: "Lie", original_name: "Yalan" }] },
      };
    }
    if (url.includes("/tv/252791/alternative_titles")) {
      return { json: { titles: [{ iso_3166_1: "TR", title: "Yalan" }] } };
    }
    if (url.includes("/tv/252791/translations")) {
      return { json: { translations: [{ iso_639_1: "ar", data: { name: "الكذبة" } }] } };
    }
    if (url.includes("v3-cinemeta.strem.io/meta/series/tt32345015.json")) {
      return {
        json: {
          meta: {
            id: "tt32345015",
            type: "series",
            name: "Lie",
            year: "2024",
            releaseInfo: "2024",
            genres: ["Drama"],
          },
        },
      };
    }
    if (url.includes("apibay.org")) {
      const q = new URL(url).searchParams.get("q") ?? "";
      apibayQueries.push(q);
      if (q.toLowerCase().includes("yalan")) {
        return {
          json: [
            {
              id: "1",
              name: "Yalan.Arabic.Dubbed.S01E01.1080p.WEB-DL",
              info_hash: "a".repeat(40),
              seeders: "30",
              size: "1200000000",
              category: "205",
            },
          ],
        };
      }
      return { json: [] };
    }
    return { json: {} };
  });
  const config = normalizeConfig({
    tmdb: { apiKey: "TMDBKEY" },
    torrent: {
      apibay: true,
      knaben: false,
      bitsearch: false,
      yts: false,
      eztv: false,
      torrentscsv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
  });
  const result = await handleStream(config, "series", "tarboosh3939-d252791:1:1", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(
    apibayQueries.some((query) => query.toLowerCase().includes("yalan")),
    JSON.stringify(apibayQueries),
  );
  assert.ok(result.streams.some((stream) => stream.infoHash === "a".repeat(40)));
});

test("an adult catalog id from another addon with a readable slug finds adult streams", async () => {
  const previous = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false";
  try {
    const apibayQueries: string[] = [];
    const http = fakeHttp((url) => {
      if (url.includes("apibay.org")) {
        const q = new URL(url).searchParams.get("q") ?? "";
        apibayQueries.push(q);
        return {
          json: [
            {
              id: "2",
              name: "Some.Scene.Title.2026.XXX.1080p.WEB-DL",
              info_hash: "b".repeat(40),
              seeders: "20",
              size: "900000000",
              category: "500",
            },
          ],
        };
      }
      return { json: {} };
    });
    const config = normalizeConfig({
      adult: { enabled: true, web: { enabled: false } },
      torrent: {
        apibay: true,
        knaben: false,
        bitsearch: false,
        yts: false,
        eztv: false,
        torrentscsv: false,
        nyaa: false,
        archive: false,
      },
      files: { enabled: false },
    });
    const result = await handleStream(config, "movie", "pornrips:Some-Scene-Title", {
      http,
      logger,
      baseUrl: "https://qntm.sh",
    });
    assert.ok(
      apibayQueries.some((query) => /some scene title/i.test(query)),
      JSON.stringify(apibayQueries),
    );
    assert.ok(result.streams.some((stream) => stream.infoHash === "b".repeat(40)));
  } finally {
    if (previous === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = previous;
  }
});

test("a readable Arabic catalog slug resolves through Cinemeta and searches releases", async () => {
  const apibayQueries: string[] = [];
  const http = fakeHttp((url) => {
    if (url.includes("v3-cinemeta.strem.io/catalog/")) {
      return {
        json: {
          metas: [
            {
              id: "tt3766354",
              type: "movie",
              name: "The Equalizer",
              year: "2014",
            },
          ],
        },
      };
    }
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt3766354.json")) {
      return {
        json: {
          meta: {
            id: "tt3766354",
            type: "movie",
            name: "The Equalizer",
            year: "2014",
            genres: ["Action"],
          },
        },
      };
    }
    if (url.includes("elcinema.com")) return { status: 404, text: "" };
    if (url.includes("apibay.org")) {
      const q = new URL(url).searchParams.get("q") ?? "";
      apibayQueries.push(q);
      if (q.toLowerCase().includes("equalizer")) {
        return {
          json: [
            {
              id: "3",
              name: "The.Equalizer.2014.1080p.BluRay.x264-GRP",
              info_hash: "c".repeat(40),
              seeders: "100",
              size: "2000000000",
              category: "207",
            },
          ],
        };
      }
      return { json: [] };
    }
    return { json: {} };
  });
  const config = normalizeConfig({
    torrent: {
      apibay: true,
      knaben: false,
      bitsearch: false,
      yts: false,
      eztv: false,
      torrentscsv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
  });
  const result = await handleStream(
    config,
    "movie",
    "arabcity:akoam:movie:the-equalizer:https%3A%2F%2Fakwam.com.co%2Fmovie%2F1%2Fthe-equalizer",
    { http, logger, baseUrl: "https://qntm.sh" },
  );
  assert.ok(
    apibayQueries.some((query) => query.toLowerCase().includes("equalizer")),
    JSON.stringify(apibayQueries),
  );
  assert.ok(result.streams.some((stream) => stream.infoHash === "c".repeat(40)));
});

test("a readable Arabic catalog slug resolves through the local elCinema index first", async () => {
  const dir = await mkdtemp(join(tmpdir(), "quantum-external-id-"));
  const file = join(dir, "elcinema-index.json");
  await writeFile(
    file,
    JSON.stringify({
      v: 1,
      updatedAt: 1,
      works: [
        {
          id: "9001",
          type: "movie",
          year: 2014,
          ar: "الفيل الأزرق",
          en: "The Blue Elephant",
          imdbId: "tt1234567",
        },
        {
          id: "9002",
          type: "series",
          year: 2026,
          ar: "طالع نازل",
          en: "Tale' Nazel",
          tvdbId: 5555,
        },
      ],
    }),
    "utf8",
  );
  const previous = process.env.ELCINEMA_INDEX_FILE;
  process.env.ELCINEMA_INDEX_FILE = file;
  resetElcinemaIndexCache();
  resetElcinemaCache();
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    seen.push(url);
    return { json: {}, text: "", status: 404 };
  });
  const config = normalizeConfig({ torrent: {}, files: { enabled: false } });
  try {
    const movie = await resolveExternalId(config, http, "movie", "someaddon:movie:الفيل-الأزرق");
    assert.equal(movie.imdbId, "tt1234567");
    assert.equal(movie.title, "The Blue Elephant");
    assert.ok(movie.altTitles?.includes("الفيل الأزرق"), JSON.stringify(movie.altTitles));
    assert.equal(
      seen.some((url) => url.includes("search=")),
      false,
      "no catalog search needed",
    );

    const series = await resolveExternalId(config, http, "series", "someaddon:series:طالع-نازل");
    assert.equal(series.title, "Tale' Nazel");
    assert.equal(series.year, 2026);
    assert.ok(series.altTitles?.includes("طالع نازل"), JSON.stringify(series.altTitles));
    assert.equal(
      seen.some((url) => url.includes("search=")),
      false,
      "no catalog search needed",
    );
  } finally {
    if (previous === undefined) delete process.env.ELCINEMA_INDEX_FILE;
    else process.env.ELCINEMA_INDEX_FILE = previous;
    resetElcinemaIndexCache();
    resetElcinemaCache();
    await rm(dir, { recursive: true, force: true });
  }
});

test("packed jstrm and pornrips adult catalog ids expose their embedded torrent hashes", async () => {
  const hash = "c".repeat(40);
  const packed = Buffer.from(
    JSON.stringify({ h: hash, t: "AnalMom.26.12.06.Hime.Marie.XXX.1080p.HEVC.x265.PRT", w: "hiddenbay" }),
    "utf8",
  ).toString("base64url");
  const embedded = candidatesFromPackedAddonId(`jstrm:${packed}`);
  assert.equal(embedded[0]?.infoHash, hash);
  assert.equal(embedded[0]?.adult, true);
  assert.equal(embedded[0]?.parsed.quality, "1080p");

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
  const info = bencode({ length: 5_000_000, name: "AnalMom.26.12.06.Hime.Marie.1080p.mkv" });
  const torrent = Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]);
  const http = {
    json: async () => {
      throw new Error("unexpected json");
    },
    text: async (url: string) => ({
      status: 200,
      headers: new Headers(),
      body: `<a href=${url.replace(/\/[^/]+\/$/, "/torrents/Test.1080p.torrent")}>download</a>`,
      url,
    }),
    buffer: async (url: string) => {
      if (!url.endsWith(".torrent")) throw new Error(`unexpected buffer ${url}`);
      return { data: torrent, headers: new Headers(), status: 200 };
    },
    raw: async () => new Response("{}", { status: 200 }),
  } as never;
  const [resolved] = await candidatesFromPornrips(http, "pornrips:analmom-26-12-06-hime-marie-xxx-1080p-hevc-x265-prt");
  assert.equal(resolved?.adult, true);
  assert.equal(resolved?.sourceLabel, "Porn/PornRips");
  assert.equal(resolved?.parsed.quality, "1080p");
  assert.match(resolved?.infoHash ?? "", /^[a-f0-9]{40}$/);
});

test("packed jstrm/jstrg and porndb ids resolve to adult searches", async () => {
  const packed =
    "eyJoIjoiODU2OTRhYTliNDMxZjRiODZjOTJhMWQ2OTI5NzRjN2M0YThjYjE3ZiIsInQiOiJCYW5nQnJvc0NsaXBzIDI2IDEyIDIyIEthbGkgUm9zZXMgWFhYIDIxNjBwIE1QNC1XUkIgW1hDXSIsInUiOiJodHRwczovL3RoZWhpZGRlbmJheS5jb20vdG9ycmVudC84NTQyNzAwMC9CYW5nQnJvc0NsaXBzXzI2XzEyXzIyX0thbGlfUm9zZXNfWFhYXzIxNjBwX01QNC1XUkJfW1hDXSIsInciOiJoaWRkZW5iYXkiLCJkIjoiaHR0cHM6Ly90aGVoaWRkZW5iYXkuY29tL3RvcnJlbnQvODU0MjcwMDAvQmFuZ0Jyb3NDbGlwc18yNl8xMl8yMl9LYWxpX1Jvc2VzX1hYWF8yMTYwcF9NUDQtV1JCX1tYQ10ifQ";
  assert.match(titleFromPackedAddonId(`jstrm:${packed}`) ?? "", /Kali Roses/);
  const packList = Buffer.from(
    JSON.stringify([
      { h: "abc", t: "MagicMirror.26.12.21.1080p" },
      { h: "def", t: "MagicMirror.26.12.21.720p" },
    ]),
    "utf8",
  ).toString("base64url");
  assert.match(titleFromPackedAddonId(`jstrg:${packList}`) ?? "", /MagicMirror/);

  const apibayQueries: string[] = [];
  const http = fakeHttp((url) => {
    if (url === "https://api.theporndb.net/scenes/11984310") {
      return {
        json: {
          data: {
            id: 11984310,
            uuid: "scene-uuid",
            title: "Test Scene",
            date: "2026-01-02",
            performers: [{ name: "Alex" }, { name: "Sam" }],
            site: { name: "Studio" },
            tags: [{ name: "Tag One" }],
          },
        },
      };
    }
    if (url.includes("apibay.org")) {
      const q = new URL(url).searchParams.get("q") ?? "";
      apibayQueries.push(q);
      return {
        json: [
          {
            id: "4",
            name: "Test.Scene.2026.XXX.1080p.WEB-DL",
            info_hash: "d".repeat(40),
            seeders: "12",
            size: "800000000",
            category: "500",
          },
        ],
      };
    }
    return { json: {} };
  });
  const config = normalizeConfig({
    adult: { enabled: true, tpdb: "TPDBKEY", web: { enabled: false } },
    torrent: {
      apibay: true,
      knaben: false,
      bitsearch: false,
      yts: false,
      eztv: false,
      torrentscsv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
  });
  const result = await handleStream(config, "movie", "porndb:11984310", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(
    apibayQueries.some((query) => /test scene/i.test(query)),
    JSON.stringify(apibayQueries),
  );
  assert.ok(result.streams.some((stream) => stream.infoHash === "d".repeat(40)));
});

test("adult catalog types like Porn are accepted by the stream route", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("api.theporndb.net/scenes/77777777")) {
      return { json: { data: { id: 77777777, title: "Route Scene", performers: [], tags: [] } } };
    }
    if (url.includes("apibay.org")) {
      return {
        json: [
          {
            id: "5",
            name: "Route.Scene.2026.XXX.1080p.WEB-DL",
            info_hash: "e".repeat(40),
            seeders: "11",
            size: "700000000",
            category: "500",
          },
        ],
      };
    }
    return { json: {} };
  });
  const app = buildServer({
    http,
    logger,
    shareServerKeys: true,
    envConfig: normalizeConfig({
      adult: { enabled: true, tpdb: "TPDBKEY", web: { enabled: false } },
      torrent: {
        apibay: true,
        knaben: false,
        bitsearch: false,
        yts: false,
        eztv: false,
        torrentscsv: false,
        nyaa: false,
        archive: false,
      },
      files: { enabled: false },
    }),
  });
  try {
    const res = await app.inject({ method: "GET", url: "/stream/Porn/porndb:77777777.json" });
    assert.equal(res.statusCode, 200);
    assert.ok(
      res.json().streams.some((stream: { infoHash?: string }) => stream.infoHash === "e".repeat(40)),
      JSON.stringify(res.json()),
    );
    const manifest = (await app.inject({ method: "GET", url: "/manifest.json" })).json();
    assert.ok(manifest.types.includes("Porn"));
    const streamResource = manifest.resources.find((resource: { name: string }) => resource.name === "stream");
    assert.ok(streamResource.types.includes("Porn"));
  } finally {
    await app.close();
  }
});

test("ordinary films only include the adult pool when showInMain is enabled", async () => {
  const previous = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = "/bin/false";
  try {
    const http = fakeHttp((url) => {
      if (url.includes("v3-cinemeta.strem.io/meta/movie/tt52967850.json")) {
        return {
          json: {
            meta: {
              id: "tt52967850",
              type: "movie",
              name: "Jugjugan With VMX Babes",
              year: "2026",
              genres: ["Comedy"],
            },
          },
        };
      }
      if (url.includes("apibay.org")) {
        return {
          json: [
            {
              id: "6",
              name: "Jugjugan.With.VMX.Babes.2026.XXX.1080p.WEB-DL",
              info_hash: "f".repeat(40),
              seeders: "15",
              size: "900000000",
              category: "500",
            },
          ],
        };
      }
      return { json: {} };
    });
    const base = {
      torrent: {
        apibay: true,
        knaben: false,
        bitsearch: false,
        yts: false,
        eztv: false,
        torrentscsv: false,
        nyaa: false,
        archive: false,
      },
      files: { enabled: false },
    };
    const hidden = await handleStream(
      normalizeConfig({ ...base, adult: { enabled: true, web: { enabled: false } } }),
      "movie",
      "tt52967850",
      { http, logger, baseUrl: "https://qntm.sh" },
    );
    assert.ok(
      !hidden.streams.some((stream) => stream.infoHash === "f".repeat(40)),
      "adult catalogs alone must not leak adult results into an ordinary film",
    );
    const shown = await handleStream(
      normalizeConfig({ ...base, adult: { enabled: true, showInMain: true, web: { enabled: false } } }),
      "movie",
      "tt52967850",
      { http, logger, baseUrl: "https://qntm.sh" },
    );
    assert.ok(
      shown.streams.some((stream) => stream.infoHash === "f".repeat(40)),
      "showInMain explicitly opts ordinary searches into the adult pool",
    );
  } finally {
    if (previous === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = previous;
  }
});

test("showInMain keeps mainstream Atlas/Easynews results for Arabic films", async () => {
  resetElcinemaCache();
  const http = fakeHttp((url) => {
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt3461252.json")) {
      return {
        json: {
          meta: {
            id: "tt3461252",
            type: "movie",
            name: "الفيل الأزرق",
            year: "2014",
            country: "EG",
            language: "ar",
          },
        },
      };
    }
    if (url.startsWith("https://nzbatlas.com/api")) {
      return {
        text: `<?xml version="1.0"?><rss version="2.0"><channel><item>
          <title>الفيل.الأزرق.2014.1080p.WEB-DL.mkv</title>
          <guid>blue-elephant-atlas</guid>
          <link>https://nzbatlas.com/getnzb/blue-elephant.nzb</link>
          <category>2000</category>
        </item></channel></rss>`,
      };
    }
    if (url.startsWith("https://members.easynews.com/")) {
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "blue-elephant-easy",
              "4": "2.0 GB",
              "10": "الفيل الأزرق 2014 1080p WEB-DL",
              "11": ".mkv",
              "14": "2h:10m:00s",
              type: "VIDEO",
            },
          ],
        },
      };
    }
    return { json: {}, text: "" };
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
    newznab: [{ name: "nzbatlas", url: "https://nzbatlas.com/api", key: "KEY" }],
    torrent: {
      apibay: false,
      knaben: false,
      bitsearch: false,
      yts: false,
      eztv: false,
      torrentscsv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
    adult: { enabled: true, showInMain: true, web: { enabled: false } },
  });
  const result = await handleStream(config, "movie", "tt3461252", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(
    result.streams.some((stream) => /Easynews/i.test(stream.name) && /NZB\/nzbatlas/i.test(stream.title ?? "")),
    `Atlas NZB stays available with showInMain: ${JSON.stringify(result.streams)}`,
  );
  assert.ok(
    result.streams.some((stream) => /Easynews/i.test(`${stream.name} ${stream.title ?? ""}`)),
    `Easynews stays available with showInMain: ${JSON.stringify(result.streams)}`,
  );
});

test("public TMDB titles page supplies release transliterations without an API key", async () => {
  const { tmdbPublicTitles } = await import("../src/meta/tmdb.js");
  resetTmdbCache();
  const http = fakeHttp((url, opts) => {
    if (url.includes("/tv/294897/titles")) {
      assert.match(String(opts?.headers?.["user-agent"] ?? ""), /QuantumStremio/);
      return {
        status: 200,
        text: `<table><tbody><tr><td>Tale&#39; Nazel: El Hob Elli Kan</td><td></td></tr><tr><td>طالع نازل: الحب اللي كان</td><td></td></tr></tbody></table>`,
      };
    }
    return { status: 404, text: "" };
  });
  const titles = await tmdbPublicTitles(http, { id: 294897, type: "series", language: "ar" });
  assert.ok(titles.includes("Tale' Nazel: El Hob Elli Kan"), JSON.stringify(titles));
  assert.ok(titles.includes("طالع نازل: الحب اللي كان"), JSON.stringify(titles));
});

test("TMDB ids still resolve from the public page when no API key is configured", async () => {
  resetTmdbCache();
  const html = `<!doctype html><html><head>
    <title>Lie (TV Series 2024) — The Movie Database (TMDB)</title>
    <meta property="og:title" content="Lie">
    <meta property="og:url" content="https://www.themoviedb.org/tv/252791-yalan">
    <link rel="canonical" href="https://www.themoviedb.org/tv/252791-yalan">
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"TVSeries","name":"Lie","description":"A lie.","genre":["Drama"],"startDate":"2024-04-26T00:00:00.000Z","sameAs":["https://www.imdb.com/title/tt32345015"],"image":"https://image.tmdb.org/t/p/w500/poster.jpg"}</script>
  </head><body></body></html>`;
  const apibayQueries: string[] = [];
  let pageRequest: { url: string; headers?: Record<string, string> } | undefined;
  const http = fakeHttp((url, opts) => {
    if (url.startsWith("https://www.themoviedb.org/tv/252791")) {
      pageRequest = { url, ...(opts?.headers ? { headers: opts.headers } : {}) };
      return { text: html, status: 200 };
    }
    if (url.includes("v3-cinemeta.strem.io/meta/series/tt32345015.json")) {
      return {
        json: {
          meta: {
            id: "tt32345015",
            type: "series",
            name: "Lie",
            year: "2024",
            genres: ["Drama"],
          },
        },
      };
    }
    if (url.includes("elcinema.com")) return { status: 404, text: "" };
    if (url.includes("apibay.org")) {
      const q = new URL(url).searchParams.get("q") ?? "";
      apibayQueries.push(q);
      if (q.toLowerCase().includes("yalan")) {
        return {
          json: [
            {
              id: "7",
              name: "Yalan.S01E01.1080p.WEB-DL",
              info_hash: "1".repeat(40),
              seeders: "25",
              size: "1000000000",
              category: "205",
            },
          ],
        };
      }
      return { json: [] };
    }
    return { json: {} };
  });
  const config = normalizeConfig({
    torrent: {
      apibay: true,
      knaben: false,
      bitsearch: false,
      yts: false,
      eztv: false,
      torrentscsv: false,
      nyaa: false,
      archive: false,
    },
    files: { enabled: false },
  });
  const result = await handleStream(config, "series", "tarboosh3939-d252791:1:1", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(
    apibayQueries.some((query) => query.toLowerCase().includes("yalan")),
    JSON.stringify(apibayQueries),
  );
  assert.ok(result.streams.some((stream) => stream.infoHash === "1".repeat(40)));
  assert.match(pageRequest?.url ?? "", /language=ar/, "Tarboosh ids ask TMDB for their Arabic title");
  assert.match(
    String(pageRequest?.headers?.["user-agent"] ?? ""),
    /QuantumStremio/,
    "the public page fallback avoids the browser UA that TMDB blocks",
  );
});

test("Tarboosh id uses the Arabic TMDB title to find the Arabic-dubbed episode on Easynews", async () => {
  resetTmdbCache();
  const html = `<!doctype html><html><head>
    <title>الكذبة (TV Series 2024) — The Movie Database (TMDB)</title>
    <meta property="og:title" content="الكذبة">
    <link rel="canonical" href="https://www.themoviedb.org/tv/252791-yalan">
    <script type="application/ld+json">{"@type":"TVSeries","name":"الكذبة","description":"مسلسل تركي مدبلج.","genre":["Drama"],"startDate":"2024-04-26T00:00:00.000Z","sameAs":["https://www.imdb.com/title/tt32345015"]}</script>
  </head><body></body></html>`;
  const easynewsTerms: string[] = [];
  const http = fakeHttp((url) => {
    if (url.startsWith("https://www.themoviedb.org/tv/252791")) return { text: html, status: 200 };
    if (url.includes("v3-cinemeta.strem.io/meta/series/tt32345015.json")) {
      return {
        json: {
          meta: {
            id: "tt32345015",
            type: "series",
            name: "Lie",
            year: "2024",
            releaseInfo: "2024–",
            country: "Turkey",
            language: "Turkish",
            genres: ["Drama"],
          },
        },
      };
    }
    if (url.startsWith("https://elcinema.com/")) return { status: 404, text: "" };
    if (url.startsWith("https://members.easynews.com/")) {
      const terms = new URL(url).searchParams.get("gps") ?? "";
      easynewsTerms.push(terms);
      if (terms.startsWith("الكذبة")) {
        return {
          json: {
            downURL: "https://members.easynews.com/dl",
            dlFarm: "auto",
            dlPort: 443,
            data: [
              {
                "0": "h-dub",
                "4": "1.2 GB",
                "10": "الكذبة.S01E01.1080p.WEB-DL.Arabic.Dubbed",
                "11": ".mkv",
                "14": "45m:00s",
                rawSize: 1_200_000_000,
                type: "VIDEO",
              },
            ],
          },
        };
      }
      return { json: { data: [] } };
    }
    return { json: {}, text: "" };
  });
  const config = normalizeConfig({
    easynews: { username: "me", password: "secret" },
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
  const result = await handleStream(config, "series", "tarboosh3939-d252791:1:1", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  assert.ok(
    easynewsTerms.some((terms) => terms.includes("الكذبة")),
    `Easynews is searched with the Arabic title: ${JSON.stringify(easynewsTerms)}`,
  );
  assert.ok(
    result.streams.some((stream) => stream.behaviorHints?.filename === "الكذبة.S01E01.1080p.WEB-DL.Arabic.Dubbed.mkv"),
    JSON.stringify(result.streams),
  );
});
