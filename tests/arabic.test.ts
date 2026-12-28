import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CatalogMatcher,
  arabicNormalized,
  catalogMatchScore,
  francoVariants,
  latinFolded,
  originalTitleForms,
  parseReleaseTiming,
  timingMatches,
  titleMatches,
  variants,
} from "../src/core/arabic.js";
import { normalizeConfig, encodeConfig, decodeConfig, withoutCredentials } from "../src/core/config.js";
import type { HttpClient, HttpOptions } from "../src/core/http.js";
import { createLogger } from "../src/core/logger.js";
import { maskSecrets, restoreSecrets } from "../src/core/sealed-config.js";
import { scoreCandidate } from "../src/core/scoring.js";
import { normalizeText, parseReleaseName, queryMatches } from "../src/core/title.js";
import type { Candidate, SearchQuery } from "../src/core/types.js";
import { handleStream } from "../src/addon/stream.js";
import { configurePage } from "../src/server/pages.js";
import {
  alternativeTitles,
  arabicNameOf,
  elcinemaArabicNames,
  elcinemaNames,
  englishNameOf,
  latinNamesOf,
  resetElcinemaCache,
  workIds,
  workYear,
} from "../src/meta/elcinema.js";
import { searchCinemeta } from "../src/meta/cinemeta.js";
import { collectTmdbNames, resetTmdbCache } from "../src/meta/tmdb.js";
import { collectTvdbNames, resetTvdbCache } from "../src/meta/tvdb.js";
import { createNewznabSource } from "../src/sources/nzb/newznab.js";
import { searchFileIndex, type FileIndexEntry } from "../src/sources/files/index-store.js";
import { easynewsSource } from "../src/sources/easynews.js";
import { arabP2PSearchPhrases, arabp2pSource, resetArabP2PSessionsForTests } from "../src/sources/torrent/arabp2p.js";
import { apibaySource } from "../src/sources/torrent/apibay.js";
import { knabenSource } from "../src/sources/torrent/knaben.js";
import { prioritizedQueryTitles } from "../src/sources/torrent/common.js";
import type { SourceContext } from "../src/sources/types.js";

const logger = createLogger({ module: "test" });

// These tests exercise the live elCinema mock paths; keep a local developer index out of the way.
process.env.ELCINEMA_INDEX_FILE = join(tmpdir(), `quantum-elcinema-test-${process.pid}-absent.json`);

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
      return new Response(result.text ?? JSON.stringify(result.json ?? {}), { status: result.status ?? 200 });
    },
  };
}

const ctx = (http: HttpClient, config = normalizeConfig({})): SourceContext => ({
  config,
  http,
  logger,
  baseUrl: "http://localhost:7000",
});

// ---------------------------------------------------------------- pure helpers

test("Arabic titles normalize, fold diacritics and generate Franco spellings", () => {
  assert.equal(arabicNormalized("الأَوَّلــ"), "الاول");
  assert.equal(arabicNormalized("مدرسة"), "مدرسه");
  assert.equal(arabicNormalized("  الحب   الأول "), "الحب الاول");
  assert.equal(arabicNormalized("آخر"), "اخر");
  assert.equal(arabicNormalized("مسؤول"), "مسوول");
  assert.equal(arabicNormalized("مسئول"), "مسيول");
  assert.equal(arabicNormalized("رسائل"), "رسايل");
  assert.equal(arabicNormalized("جزء"), "جز");
  assert.equal(arabicNormalized("مُسْتَشْفَى"), "مستشفي");

  const franco = francoVariants("الحب الأول");
  assert.ok(franco.includes("Al Hb alawl"), JSON.stringify(franco));
  assert.ok(franco.includes("El Hb alawl"));
  assert.ok(franco.includes("AlHbalawl"));
  assert.ok(franco.includes("Al-Hb-alawl"));
  assert.deepEqual(francoVariants("Plain English"), []);

  assert.equal(latinFolded("Amélie"), "amelie");
  assert.equal(latinFolded("Kış Uykusu"), "kis uykusu");
  assert.ok(variants("Amélie").includes("amelie"));
  assert.deepEqual(variants("Steps"), ["Steps"]);

  assert.equal(normalizeText("الأَوَّلــ"), "الاول");
  assert.equal(normalizeText("Amélie"), "amelie");
  assert.equal(normalizeText("Kış Uykusu"), "kis uykusu");
  assert.equal(normalizeText("ولاد رزق 3"), "ولاد رزق 3");
});

test("Arabic and Franco release names match the same work without matching unrelated releases", () => {
  const bases = ["Raya and Sakina"];
  assert.equal(titleMatches(bases, "Raya.And.Sakina.1982.480p.NF.WEB-DL"), true);
  assert.equal(titleMatches(bases, "Baahubali.2.The.Conclusion.Hindi.Version.2017.1080p"), false);
  assert.equal(titleMatches(bases, "The.Inside.Line.2025.2026.S01E02.1080p.STARZ"), false);
  assert.equal(titleMatches(["Mehmed Fetihler Sultani"], "Mehmed.Fetihler.Sultani.S01E01.1080p"), true);
  assert.equal(titleMatches(["Kuma"], "Kuma.S01E01.1080p.WEB-DL"), true);
  assert.equal(titleMatches(["Kuma"], "Kuma.Kuma.Kuma.Bear.S01E01.1080p.WEB-DL"), false);
  assert.equal(titleMatches(["Yalan"], "Yalan.Arabic.Dubbed.S01E01.1080p.VIU.WEB-DL"), true);
  assert.equal(titleMatches(["Bad Day"], "Ahmar.Walla.Abyad.S01E08.Finale.2160p.SHAHID.WEB-DL"), false);

  const theGame = ["The Game"];
  for (const unrelated of [
    "The.Incredible.Dr.Pol.Reindeer.Games.S01E01.1080p.STARZ.WEB-DL.AAC2.0.H.264-POWER.mkv",
    "The.Map.of.Longing.S01E01.Lucys.Game.1080p.NF.WEB-DL.DUAL.DDP5.1.Atmos.AV1-POWER.mkv",
    "The.Loyalty.Game.S01E01.Brain.1080p.AMZN.WEB-DL.DDP2.0.H.264-POWER.mkv",
    "The.Root.Of.The.Game.S01E01.The.Dream.2160p.NF.WEB-DL.DUAL.DDP5.1.Atmos.H.265-POWER.mkv",
    "The.Game.You.Never.Play.Alone.S01E01.2160p.NF.WEB-DL.DUAL.DDP5.1.H.265-POWER.mkv",
    "The.English.Game.S01E01.2160p.NF.WEB-DL.DDP5.1.H.265-POWER.mkv",
  ]) {
    assert.equal(titleMatches(theGame, unrelated), false, unrelated);
  }
  assert.equal(titleMatches(theGame, "The.Game.S01E01.720p.SHAHID.WEB-DL.AAC2.0.H.264-MZABI.539652627"), true);
  assert.equal(
    titleMatches(["Muhtemel Aşk"], "Muhtemel.Ask.S01E01.1080p.SHAHID.WEB-DL.DUAL.AAC2.0.H.264-POWER.mkv"),
    true,
  );
  assert.equal(titleMatches(["Uzak Şehir"], "Uzak.Sehir.S01E40.1080p.VOYO.WEB-DL.AAC2.0.H.264-playWEB.mkv"), true);
  assert.equal(
    titleMatches(
      ["Tale' Nazel: El Hob Elli Kan", "Tale' Nazel"],
      "[ArabP2P].Tale.Nazel.El.Hob.Elli.Kan.S01.720p.SHAHID.WEB-DL",
    ),
    true,
  );

  assert.equal(titleMatches(["الفيل الأزرق"], "فيلم.الفيل.الأزرق.2014.1080p.WEB-DL"), true);
  assert.equal(titleMatches(["ولاد رزق"], "Welad.Rizk.2015.1080p.BluRay.x264-GRP"), true);
  assert.equal(titleMatches(["الفيل الأزرق"], "El.Feel.El.Azraq.2014.1080p.WEB-DL"), true);
  assert.equal(titleMatches(["الفيل الأزرق"], "Unrelated.Movie.2014.1080p.WEB-DL"), false);
  // Arabic title words match in any order, with folded hamza spellings.
  assert.equal(titleMatches(["الفيل الأزرق"], "الأزرق.الفيل.2014.1080p.WEB-DL"), true);
  assert.equal(titleMatches(["آخر من يحبك"], "من.يحبك.اخر.2025.1080p.WEB-DL"), true);
  assert.equal(titleMatches(["رسائل"], "رسايل.2024.1080p.WEB-DL"), true);
  assert.equal(titleMatches(["طالع نازل"], "نازل.طالع.الحلقة.3.1080p"), true);
  assert.equal(titleMatches(["طالع نازل: الحب اللي كان"], "نازل.طالع.2026.1080p"), true);
  assert.equal(titleMatches(["الفيل الأزرق"], "الأزرق.2014.1080p.WEB-DL"), false);
  assert.equal(titleMatches(["الفيل"], "الفيل.الأزرق.2014.1080p.WEB-DL"), false);
});

test("original title forms, release timing and catalog matching handle Arabic and Franco names", () => {
  assert.deepEqual(originalTitleForms("Kuma - The Other Wife"), ["Kuma - The Other Wife", "Kuma"]);
  assert.deepEqual(originalTitleForms("Leyla: Hayat..."), ["Leyla: Hayat...", "Leyla"]);
  assert.deepEqual(originalTitleForms("Yalan"), ["Yalan"]);
  assert.deepEqual(originalTitleForms("  "), []);

  const spaced = parseReleaseTiming("EAR - Game of Thrones S01 E01");
  assert.equal(spaced.season, 1);
  assert.equal(spaced.episode, 1);
  const timing = parseReleaseTiming("El.Maddah.Ostouret.Al.Wadi.2022.S02E01.1080p.SHAHID.mkv");
  assert.deepEqual(timing, { season: 2, episode: 1, year: 2022 });
  assert.equal(timingMatches(timing, 1, 1), false);
  assert.equal(timingMatches(timing, 2, 1), true);
  const pack = parseReleaseTiming("Some.Show.S01.1080p.WEB-DL");
  assert.equal(pack.season, 1);
  assert.equal(pack.episode, undefined);
  assert.equal(timingMatches(pack, 1, 3), true);
  const arabicEpisode = parseReleaseTiming("الكذبة.الحلقة.١.مدبلج.1080p");
  assert.equal(arabicEpisode.episode, 1);
  assert.equal(arabicEpisode.season, undefined);
  assert.equal(timingMatches(arabicEpisode, 1, 1), true);
  assert.equal(timingMatches(arabicEpisode, 1, 2), false);
  const arabicOrdinal = parseReleaseTiming("مسلسل الكذبة الحلقة الأولى مدبلج");
  assert.equal(arabicOrdinal.episode, 1);
  const arabicSeason = parseReleaseTiming("مسلسل.الكذبة.الموسم.2.الحلقة.3.1080p");
  assert.equal(arabicSeason.season, 2);
  assert.equal(arabicSeason.episode, 3);
  assert.equal(parseReleaseTiming("Show.EP02.720p.WEB-DL").episode, 2);

  assert.notEqual(catalogMatchScore(["الفيل الأزرق 2"], "فيلم الفيل الازرق 2 مدبلج", 2024), undefined);
  const aliases = variants("ولاد رزق 3");
  assert.notEqual(catalogMatchScore(aliases, "Welad Rizk 3", 2024), undefined);
  assert.equal(catalogMatchScore(aliases, "ElFeelElAzraq2"), undefined);
  assert.notEqual(catalogMatchScore(["Le Bleu de l'Éléphant"], "Film - Le Bleu de l Elephant FRENCH 1080p"), undefined);
  assert.notEqual(catalogMatchScore(["Frozen"], "Frozen مدبلج"), undefined);
  assert.equal(catalogMatchScore(["Frozen"], "Frozen 2"), undefined);
  assert.equal(catalogMatchScore(["الفيل الأزرق"], "الفيل الأزرق 2"), undefined);
  assert.equal(catalogMatchScore(["Blade Runner"], "Blade Runner 2049", 1982), undefined);
  assert.notEqual(catalogMatchScore(["Frozen"], "Frozen (2013)", 2013), undefined);
  assert.equal(catalogMatchScore(["Frozen"], "Tangled"), undefined);
  assert.notEqual(catalogMatchScore(["الفيل الأزرق 2"], "AR| الفيل الأزرق 2 ", 2019), undefined);
  assert.notEqual(catalogMatchScore(variants("ولاد رزق 3"), "ولاد رزق AR| ٣ [HDCAM]", 2024), undefined);
  assert.notEqual(catalogMatchScore(["Inception"], "Inception 4K [MULTI-SUB]"), undefined);
  assert.notEqual(catalogMatchScore(["ولاد رزق 3"], "AR| ولاد رزق 3: القاضية", 2024), undefined);
  assert.equal(catalogMatchScore(["Frozen"], "ALB| Frozen (2010)", 2013), undefined);
  assert.equal(catalogMatchScore(["Al Hayba"], "AR| Al Hayba - الهيبة", 2017), 4);
  assert.notEqual(new CatalogMatcher(aliases, 2024).score("Welad Rizk 3"), undefined);
});

test("Arabic-origin titles keep Arabic audio and drop explicitly foreign releases", async () => {
  const http = fakeHttp((url) => {
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt0051390.json")) {
      return {
        json: {
          meta: {
            id: "tt0051390",
            type: "movie",
            name: "Cairo Station",
            year: "1958",
            country: "Egypt",
            genres: ["Drama"],
          },
        },
      };
    }
    if (url.includes("apibay.org")) {
      return {
        json: [
          {
            id: "1",
            name: "Cairo.Station.1958.ARABIC.1080p.WEB-DL",
            info_hash: "a".repeat(40),
            seeders: "15",
            size: "2000000000",
            category: "207",
          },
          {
            id: "2",
            name: "Cairo.Station.1958.FRENCH.1080p.WEB-DL",
            info_hash: "b".repeat(40),
            seeders: "90",
            size: "2000000000",
            category: "207",
          },
          {
            id: "3",
            name: "Cairo.Station.1958.FRENCH.1080p.WEB-DL.Arabic.Subbed",
            info_hash: "c".repeat(40),
            seeders: "90",
            size: "2000000000",
            category: "207",
          },
        ],
      };
    }
    return { json: {}, text: "" };
  });
  const config = normalizeConfig({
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
    files: { enabled: false },
    playback: { autoCache: false },
  });
  const result = await handleStream(config, "movie", "tt0051390", {
    http,
    logger,
    baseUrl: "https://qntm.sh",
  });
  const hashes = result.streams.map((stream) => stream.infoHash).filter(Boolean);
  assert.ok(hashes.includes("a".repeat(40)), "Arabic audio release is offered");
  assert.ok(!hashes.includes("b".repeat(40)), "French-only release is hidden");
  assert.ok(hashes.includes("c".repeat(40)), "Arabic-subtitled release stays available");
});

test("candidate scoring accepts Arabic and Franco spellings through alt titles", () => {
  const candidate = (title: string, year?: number): Candidate => ({
    key: title,
    title,
    parsed: { year },
    protocol: "torrent",
    sourceId: "knaben",
    sourceLabel: "Knaben",
    infoHash: "a".repeat(40),
  });
  const latinQuery: SearchQuery = {
    type: "movie",
    title: "The Blue Elephant",
    year: 2019,
    altTitles: ["الفيل الأزرق", "El Feel El Azraq"],
  };
  assert.equal(scoreCandidate(candidate("El.Feel.El.Azraq.2019.1080p.WEB-DL", 2019), latinQuery).rejected, false);
  assert.equal(scoreCandidate(candidate("الفيل الأزرق 2019 1080p", 2019), latinQuery).rejected, false);
  assert.equal(scoreCandidate(candidate("Unrelated.Movie.2019.1080p", 2019), latinQuery).rejected, true);

  const arabicQuery: SearchQuery = {
    type: "movie",
    title: "الفيل الأزرق",
    year: 2014,
    altTitles: ["El Feel El Azraq", "The Blue Elephant"],
  };
  assert.equal(scoreCandidate(candidate("El.Feel.El.Azraq.2014.1080p.WEB-DL", 2014), arabicQuery).rejected, false);
  assert.equal(scoreCandidate(candidate("The.Blue.Elephant.2014.1080p", 2014), arabicQuery).rejected, false);
  assert.equal(scoreCandidate(candidate("Unrelated.Movie.2014.1080p", 2014), arabicQuery).rejected, true);

  assert.equal(queryMatches("الفيل الأزرق", ["El Feel El Azraq 2014 1080p"]), true);
  assert.equal(queryMatches("الفيل الأزرق", ["Unrelated Movie 2014"]), false);
});

test("file index search finds Arabic release titles", () => {
  const entries: FileIndexEntry[] = [
    {
      url: "https://example.com/f/1",
      title: "فيلم الفيل الأزرق 2014 1080p WEB-DL",
      hoster: "filejoker",
      source: "test",
      addedAt: 1,
    },
    {
      url: "https://example.com/f/2",
      title: "Unrelated.Movie.2014.1080p",
      hoster: "filejoker",
      source: "test",
      addedAt: 2,
    },
  ];
  const hits = searchFileIndex(entries, "الفيل الأزرق", { minCoverage: 0.6 });
  assert.deepEqual(
    hits.map((entry) => entry.url),
    ["https://example.com/f/1"],
  );
});

// ---------------------------------------------------------------- elCinema bridge

const ELCINEMA_SEARCH =
  '<ul><li><a href="/en/work/2019662/">El Feel El Azraq</a></li><li><a href="/work/2054468/">other</a></li></ul>';
const ELCINEMA_AR_PAGE =
  "<html><head><title>فيلم - الفيل الأزرق - 2014 مشاهدة اونلاين، فيديو</title></head><body><h1>الفيل الأزرق (2014) El Feel El Azraq</h1></body></html>";
const ELCINEMA_EN_PAGE =
  "<html><head><title>Movie - El Feel El Azraq - 2014 Watch Online، Video، Trailer</title></head><body><h1>El Feel El Azraq (2014) The Blue Elephant</h1></body></html>";

function elcinemaHttp(seen: string[], onCinemeta?: (url: string) => FakeResponse): HttpClient {
  return fakeHttp((url) => {
    seen.push(url);
    if (url.startsWith("https://elcinema.com/search/")) return { text: ELCINEMA_SEARCH };
    if (url.startsWith("https://elcinema.com/en/search/")) return { text: ELCINEMA_SEARCH };
    if (url === "https://elcinema.com/work/2019662/") return { text: ELCINEMA_AR_PAGE };
    if (url === "https://elcinema.com/en/work/2019662/") return { text: ELCINEMA_EN_PAGE };
    if (url.startsWith("https://elcinema.com/")) return { status: 404, text: "" };
    if (onCinemeta) return onCinemeta(url);
    return { json: [] };
  });
}

test("elCinema parsers extract work ids, Arabic names, English names and years", () => {
  assert.deepEqual(workIds('<a href="/en/work/123/">x</a><a href="/en/work/123/">y</a><a href="/work/456/">'), [
    "123",
    "456",
  ]);
  assert.equal(
    englishNameOf("<html><head><title>Welad Rizk (2015) - Movie - elCinema.com</title></head></html>"),
    "Welad Rizk",
  );
  assert.equal(
    englishNameOf("<title>Movie - Welad Rizk - 2015 Watch Online، Video، Trailer، photos، Reviews، Showtimes</title>"),
    "Welad Rizk",
  );
  assert.equal(arabicNameOf(ELCINEMA_AR_PAGE), "الفيل الأزرق");
  assert.deepEqual(latinNamesOf(ELCINEMA_EN_PAGE), ["El Feel El Azraq", "The Blue Elephant"]);
  assert.equal(workYear(ELCINEMA_AR_PAGE), 2014);
});

test("elCinema bridge finds Latin names for Arabic titles and Arabic names for Latin titles, with caching", async () => {
  resetElcinemaCache();
  const seen: string[] = [];
  const http = elcinemaHttp(seen);

  const english = await elcinemaNames(http, "الفيل الأزرق");
  assert.deepEqual(english, ["El Feel El Azraq", "The Blue Elephant"]);
  const afterEnglish = seen.length;
  assert.ok(afterEnglish >= 2);
  assert.deepEqual(await elcinemaNames(http, "الفيل الأزرق"), english);
  assert.equal(seen.length, afterEnglish, "repeat lookups come from the cache");

  resetElcinemaCache();
  seen.length = 0;
  const arabic = await elcinemaArabicNames(http, "The Blue Elephant", { year: 2014 });
  assert.deepEqual(arabic, ["الفيل الأزرق", "El Feel El Azraq"]);
  const afterArabic = seen.length;
  assert.ok(afterArabic >= 2);
  assert.deepEqual(await elcinemaArabicNames(http, "The Blue Elephant", { year: 2014 }), arabic);
  assert.equal(seen.length, afterArabic, "repeat reverse lookups come from the cache");

  const alt = await alternativeTitles(http, "The Blue Elephant", { year: 2014 });
  assert.ok(alt.includes("الفيل الأزرق"));
  assert.ok(alt.includes("El Feel El Azraq"));
});

test("elCinema lookup ignores unrelated Latin search hits", async () => {
  resetElcinemaCache();
  const seen: string[] = [];
  const http = elcinemaHttp(seen);
  assert.deepEqual(await elcinemaArabicNames(http, "Completely Different Title", { year: 2014 }), []);
});

test("elCinema lookup waitMs returns early and keeps warming the cache in the background", async () => {
  resetElcinemaCache();
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pages = new Map<string, string>([
    ["https://elcinema.com/en/search/?q=The%20Blue%20Elephant", ELCINEMA_SEARCH],
    ["https://elcinema.com/work/2019662/", ELCINEMA_AR_PAGE],
    ["https://elcinema.com/en/work/2019662/", ELCINEMA_EN_PAGE],
  ]);
  const http: HttpClient = {
    async json() {
      throw new Error("unexpected json request");
    },
    async text(url: string) {
      calls.push(url);
      await gate;
      return { status: pages.has(url) ? 200 : 404, headers: new Headers(), body: pages.get(url) ?? "", url };
    },
    async buffer() {
      return { data: Buffer.from(""), headers: new Headers(), status: 200 };
    },
    async raw() {
      return new Response("", { status: 200 });
    },
  };

  const first = await elcinemaArabicNames(http, "The Blue Elephant", { year: 2014, waitMs: 5 });
  assert.deepEqual(first, [], "slow lookups do not hold up the search");
  assert.ok(calls.length >= 1);
  release();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const requestsAfterWarmup = calls.length;
  const cached = await elcinemaArabicNames(http, "The Blue Elephant", { year: 2014, waitMs: 5 });
  assert.deepEqual(cached, ["الفيل الأزرق", "El Feel El Azraq"]);
  assert.equal(calls.length, requestsAfterWarmup, "the background lookup filled the cache");
});

test("Cinemeta catalog search finds Arabic works through elCinema Latin names", async () => {
  resetElcinemaCache();
  const cinemetaSearches: string[] = [];
  const seen: string[] = [];
  const http = elcinemaHttp(seen, (url) => {
    if (url.startsWith("https://v3-cinemeta.strem.io/catalog/movie/top/search=")) {
      const q = decodeURIComponent(url.slice(url.indexOf("search=") + "search=".length, -".json".length));
      cinemetaSearches.push(q);
      if (q === "The Blue Elephant") {
        return {
          json: {
            metas: [{ id: "tt3461252", type: "movie", name: "The Blue Elephant", year: "2014" }],
          },
        };
      }
      return { json: { metas: [] } };
    }
    return { json: {} };
  });
  const metas = await searchCinemeta(http, "movie", "الفيل الأزرق");
  assert.deepEqual(
    metas.map((meta) => meta.id),
    ["tt3461252"],
  );
  assert.equal(cinemetaSearches[0], "الفيل الأزرق", "the user's own query is still asked first");
  assert.ok(cinemetaSearches.includes("The Blue Elephant"));
});

test("TMDB alternative titles come first without waiting for a slow elCinema lookup", async () => {
  const previousKey = process.env.TMDB_API_KEY;
  delete process.env.TMDB_API_KEY;
  resetTmdbCache();
  resetElcinemaCache();
  let releaseElcinema!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseElcinema = resolve;
  });
  let elcinemaCalls = 0;
  try {
    const http: HttpClient = {
      async json<T>(url: string): Promise<T> {
        if (url.startsWith("https://api.themoviedb.org/3/find/tt3461252")) {
          return {
            movie_results: [{ id: 289510, title: "The Blue Elephant", original_title: "الفيل الأزرق" }],
          } as T;
        }
        if (url.includes("/movie/289510/alternative_titles")) {
          return {
            titles: [
              { iso_3166_1: "EG", title: "El Feel El Azraq" },
              { iso_3166_1: "US", title: "The Blue Elephant" },
            ],
          } as T;
        }
        if (url.includes("/movie/289510/translations")) {
          return {
            translations: [
              { iso_639_1: "en", data: { title: "The Blue Elephant" } },
              { iso_639_1: "ar", data: { title: "الفيل الأزرق" } },
            ],
          } as T;
        }
        throw new Error(`unexpected json request: ${url}`);
      },
      async text(url: string) {
        elcinemaCalls += 1;
        await gate;
        return { status: 200, headers: new Headers(), body: "{}", url };
      },
      async buffer() {
        return { data: Buffer.from(""), headers: new Headers(), status: 200 };
      },
      async raw() {
        return new Response("{}", { status: 200 });
      },
    };
    const started = Date.now();
    const alt = await alternativeTitles(http, "The Blue Elephant", {
      type: "movie",
      imdbId: "tt3461252",
      year: 2014,
      tmdbApiKey: "tmdb-test-key",
      waitMs: 50,
    });
    assert.ok(Date.now() - started < 800, "slow elCinema does not block the TMDB-first result");
    assert.equal(elcinemaCalls, 0, "elCinema is not queried once TMDB returns a usable name");
    assert.deepEqual(alt.slice(0, 2), ["El Feel El Azraq", "الفيل الأزرق"]);
  } finally {
    releaseElcinema();
    await new Promise((resolve) => setTimeout(resolve, 10));
    resetTmdbCache();
    resetElcinemaCache();
    if (previousKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previousKey;
  }
});

test("TMDB aliases drop non-Latin/Arabic translations and query budgets keep the catalog title", () => {
  const names = collectTmdbNames(
    { id: 84299, name: "Al Hayba" },
    {
      titles: [
        { iso_3166_1: "US", title: "The Prestige" },
        { iso_3166_1: "IL", title: "אל חייבה" },
      ],
    },
    {
      translations: [
        { iso_639_1: "ar", data: { name: "الهيبة" } },
        { iso_639_1: "ja", data: { name: "アル・ハイバ" } },
        { iso_639_1: "ko", data: { name: "알 하이바" } },
        { iso_639_1: "th", data: { name: "เจ้าพ่อตระกูลเถื่อน" } },
        { iso_639_1: "zh", data: { name: "望族" } },
        { iso_639_1: "fi", data: { name: "Kairossema" } },
      ],
    },
  );
  assert.ok(names.includes("Al Hayba"));
  assert.ok(names.includes("الهيبة"));
  assert.ok(!names.includes("Kairossema"), "unrelated translations stay out of query budgets");
  assert.ok(
    !names.some((name) => /[\u0590-\u05ff\u3040-\u30ff\uac00-\ud7af\u0e00-\u0e7f\u4e00-\u9fff]/.test(name)),
    JSON.stringify(names),
  );

  const prioritized = prioritizedQueryTitles(
    {
      type: "series",
      title: "Al Hayba",
      year: 2017,
      season: 1,
      episode: 1,
      arabicAudio: true,
      altTitles: ["The Prestige", "الهيبة", "אל חייבה", "アル・ハイバ", "알 하이바"],
    },
    3,
  );
  assert.ok(prioritized.includes("Al Hayba"), JSON.stringify(prioritized));
  assert.ok(prioritized.includes("الهيبة"), JSON.stringify(prioritized));

  const mehmed = prioritizedQueryTitles(
    {
      type: "series",
      title: "Mehmed: Sultan of Conquests",
      year: 2024,
      season: 1,
      episode: 1,
      arabicAudio: true,
      altTitles: [
        "Mehmed: Fetihler Sultanı",
        "Mehmed",
        "Mehmed Fetihler Sultani",
        "Fatih: Sultan Of Conquests",
        "Fatih",
        "محمد الفاتح",
        "محمد الثاني",
        "السلطان الفاتح",
      ],
    },
    5,
  );
  assert.ok(mehmed.includes("Fatih: Sultan Of Conquests"), JSON.stringify(mehmed));
  assert.ok(mehmed.includes("Mehmed: Sultan of Conquests"), JSON.stringify(mehmed));
  assert.equal(
    mehmed.filter((title) => /fetihler sultani/i.test(title)).length,
    1,
    "folded duplicate aliases do not take budget",
  );

  const possibleLove = prioritizedQueryTitles(
    {
      type: "series",
      title: "Possible Love",
      year: 2026,
      season: 1,
      episode: 1,
      arabicAudio: true,
      altTitles: ["احتمال حب!", "Muhtemel Aşk", "Love Probably"],
    },
    5,
  );
  assert.ok(possibleLove.includes("muhtemel ask"), "ASCII spelling replaces the accented duplicate");
  assert.ok(!possibleLove.includes("Muhtemel Aşk"));

  const tvdbNames = collectTvdbNames(
    {
      name: "Al Hayba",
      aliases: ["The prestige", "אל חייבה", "アル・ハイバ"],
      translations: [
        { language: "ara", name: "الهيبة" },
        { language: "jpn", name: "アル・ハイバ" },
        { language: "fin", name: "Kairossema" },
      ],
    },
    undefined,
    undefined,
  );
  assert.ok(tvdbNames.includes("Al Hayba"));
  assert.ok(tvdbNames.includes("الهيبة"));
  assert.ok(!tvdbNames.includes("Kairossema"));
  assert.ok(!tvdbNames.some((name) => /[\u0590-\u05ff\u3040-\u30ff]/.test(name)), JSON.stringify(tvdbNames));
});

test("TMDB search titles drive Cinemeta Arabic catalog search when a key is configured", async () => {
  const previousKey = process.env.TMDB_API_KEY;
  process.env.TMDB_API_KEY = "tmdb-test-key";
  resetTmdbCache();
  resetElcinemaCache();
  try {
    const cinemetaSearches: string[] = [];
    const seen: string[] = [];
    const http = elcinemaHttp(seen, (url) => {
      if (url.startsWith("https://api.themoviedb.org/3/search/movie?")) {
        return {
          json: {
            results: [{ id: 289510, title: "The Blue Elephant", original_title: "الفيل الأزرق" }],
          },
        };
      }
      if (url.includes("v3-cinemeta.strem.io/catalog/movie/top/search=")) {
        const q = decodeURIComponent(url.slice(url.indexOf("search=") + "search=".length, -".json".length));
        cinemetaSearches.push(q);
        if (q === "The Blue Elephant") {
          return {
            json: {
              metas: [{ id: "tt3461252", type: "movie", name: "The Blue Elephant", year: "2014" }],
            },
          };
        }
        return { json: { metas: [] } };
      }
      return { json: {} };
    });
    const metas = await searchCinemeta(http, "movie", "الفيل الأزرق");
    assert.deepEqual(
      metas.map((meta) => meta.id),
      ["tt3461252"],
    );
    assert.ok(cinemetaSearches.includes("The Blue Elephant"));
    assert.equal(
      seen.some((url) => url.startsWith("https://elcinema.com/")),
      false,
      "elCinema is skipped when TMDB search returns names",
    );
  } finally {
    resetTmdbCache();
    resetElcinemaCache();
    if (previousKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previousKey;
  }
});

// ---------------------------------------------------------------- source query expansion

test("TMDB API key is stored per profile, masked, and exposed in Configure", () => {
  const config = normalizeConfig({
    tmdb: { apiKey: "tmdb-key-123" },
    tvdb: { apiKey: "tvdb-key-456", pin: "7890" },
  });
  assert.equal(config.tmdb?.apiKey, "tmdb-key-123");
  assert.equal(config.tvdb?.apiKey, "tvdb-key-456");
  assert.equal(config.tvdb?.pin, "7890");
  assert.equal(decodeConfig(encodeConfig(config)).tmdb?.apiKey, "tmdb-key-123");
  assert.equal(decodeConfig(encodeConfig(config)).tvdb?.pin, "7890");
  assert.equal(withoutCredentials(config).tmdb, undefined);
  assert.equal(withoutCredentials(config).tvdb, undefined);
  const masked = maskSecrets(config);
  assert.equal(masked.tmdb?.apiKey, "__quantum_saved__");
  assert.equal(masked.tvdb?.apiKey, "__quantum_saved__");
  assert.equal(masked.tvdb?.pin, "__quantum_saved__");
  assert.equal(normalizeConfig(restoreSecrets(masked, config)).tmdb?.apiKey, "tmdb-key-123");
  assert.equal(normalizeConfig(restoreSecrets(masked, config)).tvdb?.pin, "7890");
  const html = configurePage(config, "http://localhost:7010");
  assert.match(html, /id="tmdbKey"/);
  assert.match(html, /id="tvdbKey"/);
  assert.match(html, /id="tvdbPin"/);
});

test("TVDB series titles (Yalan) are preferred ahead of a slow elCinema lookup", async () => {
  const previousKey = process.env.TMDB_API_KEY;
  delete process.env.TMDB_API_KEY;
  resetTvdbCache();
  resetTmdbCache();
  resetElcinemaCache();
  let releaseElcinema!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseElcinema = resolve;
  });
  let elcinemaCalls = 0;
  try {
    const http: HttpClient = {
      async json<T>(url: string): Promise<T> {
        if (url.endsWith("/login")) return { data: { token: "tvdb-token" } } as T;
        if (url.includes("/search/remoteid/tt32345015")) {
          return {
            data: [{ series: { id: 12345, name: "Yalan", translations: { ara: "الكذبة" } } }],
          } as T;
        }
        if (url.includes("/series/12345/translations/eng")) {
          return { data: { name: "Yalan", aliases: ["The Lie"] } } as T;
        }
        if (url.includes("/series/12345/translations/ara")) {
          return { data: { name: "الكذبة", aliases: [] } } as T;
        }
        throw new Error(`unexpected json request: ${url}`);
      },
      async text(url: string) {
        elcinemaCalls += 1;
        await gate;
        return { status: 200, headers: new Headers(), body: "{}", url };
      },
      async buffer() {
        return { data: Buffer.from(""), headers: new Headers(), status: 200 };
      },
      async raw() {
        return new Response("{}", { status: 200 });
      },
    };
    const started = Date.now();
    const alt = await alternativeTitles(http, "Lie", {
      type: "series",
      imdbId: "tt32345015",
      year: 2024,
      tvdbApiKey: "tvdb-key",
      waitMs: 50,
    });
    assert.ok(Date.now() - started < 800, "slow elCinema does not block TVDB");
    assert.equal(elcinemaCalls, 0, "elCinema is not queried once TVDB returns a usable name");
    assert.equal(alt[0], "Yalan");
    assert.ok(alt.includes("الكذبة"));
  } finally {
    releaseElcinema();
    await new Promise((resolve) => setTimeout(resolve, 10));
    resetTvdbCache();
    resetTmdbCache();
    resetElcinemaCache();
    if (previousKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previousKey;
  }
});

test("TVDB search titles drive Cinemeta Arabic series search", async () => {
  resetTvdbCache();
  resetTmdbCache();
  resetElcinemaCache();
  const cinemetaSearches: string[] = [];
  const http = fakeHttp((url) => {
    if (url.endsWith("/login")) return { json: { data: { token: "tvdb-token" } } };
    if (url.includes("/search?") && url.includes("api4.thetvdb.com")) {
      return {
        json: {
          data: [{ tvdb_id: "12345", name: "Yalan", translations: { ara: "الكذبة" } }],
        },
      };
    }
    if (url.includes("v3-cinemeta.strem.io/catalog/series/top/search=")) {
      const q = decodeURIComponent(url.slice(url.indexOf("search=") + "search=".length, -".json".length));
      cinemetaSearches.push(q);
      if (q === "Yalan") {
        return {
          json: {
            metas: [{ id: "tt32345015", type: "series", name: "Yalan", year: "2024" }],
          },
        };
      }
      return { json: { metas: [] } };
    }
    return { json: {} };
  });
  const metas = await searchCinemeta(http, "series", "الكذبة", undefined, { tvdbApiKey: "tvdb-key" });
  assert.deepEqual(
    metas.map((meta) => meta.id),
    ["tt32345015"],
  );
  assert.ok(cinemetaSearches.includes("Yalan"));
  resetTvdbCache();
  resetTmdbCache();
  resetElcinemaCache();
});

test("Cinemeta Arabic series search resolves the base title before a colon subtitle", async () => {
  resetTvdbCache();
  resetTmdbCache();
  resetElcinemaCache();
  const tvdbQueries: string[] = [];
  const cinemetaSearches: string[] = [];
  const http = fakeHttp((url) => {
    if (url.endsWith("/login")) return { json: { data: { token: "tvdb-token" } } };
    if (url.includes("/search?") && url.includes("api4.thetvdb.com")) {
      const q = new URL(url).searchParams.get("query") ?? "";
      tvdbQueries.push(q);
      if (q === "طالع نازل") {
        return { json: { data: [{ tvdb_id: "294897", name: "Talae Nazil" }] } };
      }
      if (q === "طالع نازل: الحب اللي كان") {
        return { json: { data: [{ tvdb_id: "999", name: "Up and Down" }] } };
      }
      return { json: { data: [] } };
    }
    if (url.includes("v3-cinemeta.strem.io/catalog/series/top/search=")) {
      const q = decodeURIComponent(url.slice(url.indexOf("search=") + "search=".length, -".json".length));
      cinemetaSearches.push(q);
      if (q === "Talae Nazil") {
        return {
          json: {
            metas: [{ id: "tt48434821", type: "series", name: "Talae Nazil", releaseInfo: "2026" }],
          },
        };
      }
      if (q === "Up and Down") {
        return {
          json: {
            metas: [{ id: "tt13594058", type: "series", name: "Up&Down", releaseInfo: "2021" }],
          },
        };
      }
      return { json: { metas: [] } };
    }
    return { json: {} };
  });
  const metas = await searchCinemeta(http, "series", "طالع نازل: الحب اللي كان", undefined, {
    tvdbApiKey: "tvdb-key",
  });
  assert.deepEqual(
    metas.map((meta) => meta.id),
    ["tt48434821"],
  );
  assert.equal(tvdbQueries[0], "طالع نازل");
  assert.ok(!tvdbQueries.includes("طالع نازل: الحب اللي كان"));
  assert.ok(cinemetaSearches.includes("Talae Nazil"));
  assert.ok(!cinemetaSearches.includes("Up and Down"));
  resetTvdbCache();
  resetTmdbCache();
  resetElcinemaCache();
});

test("apibay searches Arabic alt titles and Franco variants and dedupes rows", async () => {
  const queries: string[] = [];
  const http = fakeHttp((url) => {
    queries.push(new URL(url).searchParams.get("q") ?? "");
    return {
      json: [
        {
          id: "1",
          name: "El.Feel.El.Azraq.2014.1080p.BluRay.x264-GRP",
          info_hash: "a".repeat(40),
          seeders: "50",
          size: "2000000000",
          category: "207",
        },
      ],
    };
  });
  const rows = await apibaySource.search(
    {
      type: "movie",
      title: "الفيل الأزرق",
      year: 2014,
      altTitles: ["El Feel El Azraq"],
    },
    ctx(http),
    10,
  );
  assert.equal(queries[0], "الفيل الأزرق");
  assert.ok(queries.includes("El Feel El Azraq"));
  assert.ok(queries.length > 2);
  assert.equal(rows.length, 1, "the same torrent from several spellings is returned once");
});

test("knaben queries Arabic alt titles alongside the primary title", async () => {
  const queries: string[] = [];
  const http = fakeHttp((_url, opts) => {
    const body = opts?.body ? (JSON.parse(String(opts.body)) as { query?: string }) : {};
    queries.push(body.query ?? "");
    return {
      json: {
        hits: [
          {
            hash: "b".repeat(40),
            title: "El.Feel.El.Azraq.2014.1080p.WEB-DL",
            bytes: 2_000_000_000,
            seeders: 20,
            peers: 3,
            tracker: "Example",
            categoryId: [2000000],
            date: "2024-01-01",
          },
        ],
      },
    };
  });
  const rows = await knabenSource.search(
    {
      type: "movie",
      title: "The Blue Elephant",
      year: 2014,
      altTitles: ["الفيل الأزرق", "El Feel El Azraq"],
    },
    ctx(http),
    10,
  );
  assert.equal(queries[0], "The Blue Elephant 2014");
  assert.ok(queries.includes("الفيل الأزرق 2014"));
  assert.ok(queries.includes("El Feel El Azraq 2014"));
  assert.equal(rows.length, 1);
});

test("Easynews tries Latin spellings first and stops at the first spelling with a matching release", async () => {
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    const terms = new URL(url).searchParams.get("gps") ?? "";
    seen.push(terms);
    if (terms.startsWith("El Feel El Azraq")) {
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h1",
              "10": "El.Feel.El.Azraq.2014.1080p.WEB-DL",
              "11": ".mkv",
              "14": "1h:50m:00s",
              rawSize: 2e9,
              type: "VIDEO",
            },
          ],
        },
      };
    }
    return { json: { data: [] } };
  });
  const config = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const query = {
    type: "movie" as const,
    title: "الفيل الأزرق",
    year: 2014,
    altTitles: ["El Feel El Azraq"],
  };
  const found = await easynewsSource.search(query, ctx(http, config), 10);
  assert.equal(seen.length, 1, "stops after the Latin spelling matches");
  assert.equal(seen[0], "El Feel El Azraq 2014");
  assert.equal(found.length, 1);
});

test("Easynews Arabic-audio searches continue past foreign matches and try Arabic episode spellings", async () => {
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    const terms = new URL(url).searchParams.get("gps") ?? "";
    seen.push(terms);
    if (terms === "الكذبة S01E01") {
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-tr",
              "10": "Al.Kdhbh.S01E01.1080p.Turkish.WEB-DL",
              "11": ".mkv",
              "14": "45m:00s",
              rawSize: 1e9,
              type: "VIDEO",
            },
          ],
        },
      };
    }
    if (terms === "الكذبة الحلقة 1") {
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-ar",
              "10": "الكذبة.الحلقة.1.1080p.WEB-DL.مدبلج",
              "11": ".mkv",
              "14": "45m:00s",
              rawSize: 1.1e9,
              type: "VIDEO",
            },
          ],
        },
      };
    }
    return { json: { data: [] } };
  });
  const config = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const query = {
    type: "series" as const,
    title: "الكذبة",
    year: 2024,
    season: 1,
    episode: 1,
    altTitles: ["Al Kdhbh"],
    arabicAudio: true,
  };
  const found = await easynewsSource.search(query, ctx(http, config), 10);
  assert.equal(seen[0], "الكذبة S01E01", "Arabic spellings are searched before Latin ones");
  assert.ok(seen.includes("الكذبة الحلقة 1"), JSON.stringify(seen));
  assert.ok(
    found.some((candidate) => candidate.title === "الكذبة.الحلقة.1.1080p.WEB-DL.مدبلج.mkv"),
    "the Arabic-dubbed release is returned",
  );
  assert.equal(
    found[0]?.title,
    "الكذبة.الحلقة.1.1080p.WEB-DL.مدبلج.mkv",
    "dubbed releases are ordered ahead of foreign-audio releases",
  );
});

test("Easynews Arabic-audio search reaches original-title aliases before the English catalog title uses the budget", async () => {
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    const terms = new URL(url).searchParams.get("gps") ?? "";
    seen.push(terms);
    if (terms === "yalan S01E01") {
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-yalan",
              "10": "Yalan.S01E01.1080p.WEB-DL.Arabic.Dubbed",
              "11": ".mkv",
              "14": "45m:00s",
              rawSize: 1.2e9,
              type: "VIDEO",
            },
          ],
        },
      };
    }
    return { json: { data: [] } };
  });
  const config = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const query = {
    type: "series" as const,
    title: "Lie",
    year: 2024,
    season: 1,
    episode: 1,
    altTitles: ["الكذبة", "yalan"],
    arabicAudio: true,
  };
  const found = await easynewsSource.search(query, ctx(http, config), 10);
  assert.ok(seen.includes("yalan S01E01"), JSON.stringify(seen));
  assert.ok(!seen.includes("Lie S01E01"), "the budget is not spent on the English catalog title");
  assert.ok(seen.length <= 5, JSON.stringify(seen));
  assert.equal(found[0]?.title, "Yalan.S01E01.1080p.WEB-DL.Arabic.Dubbed.mkv");
});

test("newznab searches Arabic alt titles and dedupes repeated NZBs", async () => {
  const asked: string[] = [];
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
    <title>El.Feel.El.Azraq.2014.1080p.WEB-DL</title>
    <guid>nzb-1</guid>
    <link>https://nzb.example/get/1</link>
    <category>2000</category>
  </item></channel></rss>`;
  const http = fakeHttp((url) => {
    asked.push(new URL(url).searchParams.get("q") ?? "");
    return { text: xml };
  });
  const source = createNewznabSource({ name: "test", url: "https://nzb.example/api", key: "KEY" });
  const rows = await source.search(
    { type: "movie", title: "The Blue Elephant", year: 2014, altTitles: ["الفيل الأزرق", "El Feel El Azraq"] },
    ctx(http),
    10,
  );
  assert.equal(asked[0], "The Blue Elephant");
  assert.ok(asked.includes("الفيل الأزرق"));
  assert.ok(asked.includes("El Feel El Azraq"));
  assert.equal(rows.length, 1);
});

// ---------------------------------------------------------------- stream handler

test("stream handler searches Arabic releases for a Latin Cinemeta title", async () => {
  resetElcinemaCache();
  const apibayQueries: string[] = [];
  const http = fakeHttp((url) => {
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt3461252.json")) {
      return {
        json: {
          meta: {
            id: "tt3461252",
            type: "movie",
            name: "The Blue Elephant",
            year: "2014",
          },
        },
      };
    }
    if (url.startsWith("https://v3-cinemeta.strem.io/")) return { json: {} };
    if (url.startsWith("https://elcinema.com/search/")) return { text: ELCINEMA_SEARCH };
    if (url.startsWith("https://elcinema.com/en/search/")) return { text: ELCINEMA_SEARCH };
    if (url === "https://elcinema.com/work/2019662/") return { text: ELCINEMA_AR_PAGE };
    if (url === "https://elcinema.com/en/work/2019662/") return { text: ELCINEMA_EN_PAGE };
    if (url.startsWith("https://elcinema.com/")) return { status: 404, text: "" };
    if (url.includes("apibay.org")) {
      const q = new URL(url).searchParams.get("q") ?? "";
      apibayQueries.push(q);
      if (q.includes("الفيل")) {
        return {
          json: [
            {
              id: "1",
              name: "El.Feel.El.Azraq.2014.1080p.BluRay.x264-GRP",
              info_hash: "e".repeat(40),
              seeders: "300",
              size: "2000000000",
              category: "207",
            },
          ],
        };
      }
      return { json: [] };
    }
    return { json: [] };
  });
  const config = normalizeConfig({
    torrent: {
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
  const result = await handleStream(config, "movie", "tt3461252", {
    http,
    logger,
    baseUrl: "http://localhost:7000",
  });
  assert.ok(apibayQueries.includes("الفيل الأزرق"), `apibay queries: ${JSON.stringify(apibayQueries)}`);
  assert.ok(
    result.streams.some((stream) => stream.infoHash === "e".repeat(40)),
    "the Arabic-named release is offered",
  );
});

test("stream handler enables Arabic-audio search when alternative titles add the Arabic name", async () => {
  resetElcinemaCache();
  resetTmdbCache();
  resetTvdbCache();
  const easynewsTerms: string[] = [];
  const http = fakeHttp((url) => {
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt3461252.json")) {
      return {
        json: {
          meta: {
            id: "tt3461252",
            type: "movie",
            name: "The Blue Elephant",
            year: "2014",
          },
        },
      };
    }
    if (url.startsWith("https://v3-cinemeta.strem.io/")) return { json: [] };
    if (url.startsWith("https://elcinema.com/search/")) return { text: ELCINEMA_SEARCH };
    if (url.startsWith("https://elcinema.com/en/search/")) return { text: ELCINEMA_SEARCH };
    if (url === "https://elcinema.com/work/2019662/") return { text: ELCINEMA_AR_PAGE };
    if (url === "https://elcinema.com/en/work/2019662/") return { text: ELCINEMA_EN_PAGE };
    if (url.startsWith("https://elcinema.com/")) return { status: 404, text: "" };
    if (url.startsWith("https://members.easynews.com/")) {
      const terms = new URL(url).searchParams.get("gps") ?? "";
      easynewsTerms.push(terms);
      if (terms.startsWith("الفيل الأزرق")) {
        return {
          json: {
            downURL: "https://members.easynews.com/dl",
            dlFarm: "auto",
            dlPort: 443,
            data: [
              {
                "0": "h-ar",
                "10": "الفيل.الأزرق.2014.1080p.WEB-DL.مدبلج",
                "11": ".mkv",
                "14": "1h:50m:00s",
                rawSize: 2e9,
                type: "VIDEO",
              },
            ],
          },
        };
      }
      return { json: { data: [] } };
    }
    return { json: [], text: "" };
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
  const result = await handleStream(config, "movie", "tt3461252", {
    http,
    logger,
    baseUrl: "http://localhost:7000",
  });
  assert.equal(easynewsTerms[0], "الفيل الأزرق 2014");
  assert.ok(
    result.streams.some((stream) => stream.behaviorHints?.filename === "الفيل.الأزرق.2014.1080p.WEB-DL.مدبلج.mkv"),
    JSON.stringify(result.streams),
  );
});

test("Arabic episode names align with short titles while generic aliases do not pull in foreign films", () => {
  assert.equal(titleMatches(["طالع نازل"], "طالع.نازل.الحلقة.1.1080p.WEB-DL.مدبلج"), true);
  assert.equal(titleMatches(["طالع نازل: الحب اللي كان"], "طالع نازل الحلقة 1 1080p WEB-DL"), true);
  assert.equal(titleMatches(["The Game"], "The.Game.S01E01.1080p"), true);
  assert.equal(titleMatches(["The Game"], "Gummo.2020.1080p"), false, "short skeletons must not collide");
  assert.equal(titleMatches(["Up"], "Up.in.the.Air.2009.1080p"), false);
  assert.equal(
    titleMatches(
      ["Muhteşem Yüzyıl"],
      "Muhtesem.Yuzyil.AKA.The.Magnificent.Century.Ara.Dub.Arabic.Dub.S01E01.1080p.AAC2.0.H.264.mkv",
    ),
    true,
    "AKA alternate release titles align with the primary title",
  );

  const candidate = (title: string): Candidate => ({
    key: title,
    title,
    parsed: parseReleaseName(title),
    protocol: "torrent",
    sourceId: "knaben",
    sourceLabel: "Knaben",
    infoHash: "c".repeat(40),
  });
  const query: SearchQuery = {
    type: "series",
    title: "طالع نازل: الحب اللي كان",
    year: 2026,
    altTitles: ["Up and Down", "The Game", "طالع نازل", "Talae Nazil"],
    arabicAudio: true,
  };
  assert.equal(scoreCandidate(candidate("Stand.Up.Guys.2026.1080p"), query).rejected, true);
  assert.equal(scoreCandidate(candidate("Game.Night.2026.1080p"), query).rejected, true);
  assert.equal(scoreCandidate(candidate("Up.And.Down.2010.1080p"), query).rejected, true);
  assert.equal(scoreCandidate(candidate("Games.People.Play.2026"), query).rejected, true);
  assert.equal(scoreCandidate(candidate("طالع.نازل.الحلقة.1.1080p.مدبلج"), query).rejected, false);
  assert.equal(scoreCandidate(candidate("Talae.Nazil.S01E01.1080p.WEB-DL"), query).rejected, false);
});

test("alternative titles use the Arabic TMDB page by id and keep both elCinema spellings", async () => {
  const previousKey = process.env.TMDB_API_KEY;
  delete process.env.TMDB_API_KEY;
  resetTmdbCache();
  resetElcinemaCache();
  try {
    const requests: Array<{ url: string; headers?: Record<string, string> }> = [];
    const tmdbPage = `<!doctype html><html><head>
      <title>طالع نازل: الحب اللي كان (TV Series 2026) — The Movie Database (TMDB)</title>
      <script type="application/ld+json">{"@type":"TVSeries","name":"طالع نازل: الحب اللي كان","countryOfOrigin":[{"@type":"Country","name":"مصر"}],"startDate":"2026-10-10T00:00:00.000Z","sameAs":["https://www.imdb.com/title/tt48434821"]}</script>
    </head></html>`;
    const elSearch = '<ul><li><a href="/en/work/2100300/">Talae Nazil</a></li></ul>';
    const elArabic =
      "<html><head><title>مسلسل - طالع نازل - 2026 مشاهدة اونلاين</title></head><body><h1>طالع نازل (2026) Talae Nazil</h1></body></html>";
    const elEnglish =
      "<html><head><title>Series - Normal - Talae Nazil - 2026 Watch Online</title></head><body><h1>Talae Nazil (2026) Up and Down</h1></body></html>";
    const http = fakeHttp((url, opts) => {
      if (url.startsWith("https://www.themoviedb.org/tv/294897")) {
        requests.push({ url, ...(opts?.headers ? { headers: opts.headers } : {}) });
        return { text: tmdbPage };
      }
      if (url.startsWith("https://elcinema.com/en/search/")) return { text: elSearch };
      if (url === "https://elcinema.com/work/2100300/") return { text: elArabic };
      if (url === "https://elcinema.com/en/work/2100300/") return { text: elEnglish };
      if (url.startsWith("https://elcinema.com/")) return { status: 404, text: "" };
      return { json: {} };
    });
    const alt = await alternativeTitles(http, "Up and Down", {
      type: "series",
      year: 2026,
      tmdbId: 294897,
    });
    assert.match(requests[0]?.url ?? "", /language=ar/);
    assert.match(String(requests[0]?.headers?.["user-agent"] ?? ""), /QuantumStremio/);
    assert.deepEqual(alt.slice(0, 3), ["طالع نازل: الحب اللي كان", "طالع نازل", "Talae Nazil"]);
  } finally {
    resetTmdbCache();
    resetElcinemaCache();
    if (previousKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previousKey;
  }
});

test("ArabP2P searches the short Arabic title and الحلقة forms instead of forcing SxxExx", () => {
  const phrases = arabP2PSearchPhrases(
    {
      type: "series",
      title: "Up and Down",
      year: 2026,
      season: 1,
      episode: 1,
      altTitles: ["طالع نازل: الحب اللي كان", "طالع نازل", "Talae Nazil"],
      arabicAudio: true,
    },
    ["Up and Down", "طالع نازل: الحب اللي كان", "طالع نازل", "Talae Nazil"],
  );
  assert.equal(phrases[0], "طالع نازل الحلقة 1");
  assert.ok(phrases.includes("طالع نازل الحب اللي كان الحلقة 1"), JSON.stringify(phrases));
  assert.ok(phrases.includes("طالع نازل S01E01"), JSON.stringify(phrases));
  assert.ok(!phrases.slice(0, 3).some((phrase) => /Up and Down/i.test(phrase)), JSON.stringify(phrases));
});

test("ArabP2P returns the matching Arabic episode and prioritizes it over generic foreign hits", async () => {
  resetArabP2PSessionsForTests();
  const hash = "d".repeat(40);
  const foreignHash = "e".repeat(40);
  const searches: string[] = [];
  const loginPage = '<form action="index.php?page=login" method="post"><input name="uid"><input name="pwd"></form>';
  const targetTitle = "طالع نازل الحلقة 1 1080p WEB-DL";
  const targetRow = `<table><tr><td><a href="index.php?page=torrent-details&amp;id=${hash}">${targetTitle}</a></td><td>2.00 GB</td><td>Seeders: 15</td></tr></table>`;
  const foreignRow = `<table><tr><td><a href="index.php?page=torrent-details&amp;id=${foreignHash}">Up.And.Down.2010.1080p.WEB-DL</a></td><td>2.00 GB</td><td>Seeders: 99</td></tr></table>`;
  const http: HttpClient = {
    json: async () => {
      throw new Error("unexpected json");
    },
    text: async () => {
      throw new Error("unexpected text");
    },
    buffer: async () => {
      throw new Error("unexpected buffer");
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
      if (url.includes("page=torrents")) {
        const search = new URL(url).searchParams.get("search") ?? "";
        searches.push(search);
        if (search.includes("طالع نازل")) return new Response(targetRow, { status: 200 });
        return new Response(foreignRow, { status: 200 });
      }
      if (url.includes("page=torrent-details")) {
        const detail = `<html><body><h1>${targetTitle}</h1><p>Seeders: 15</p><a href="magnet:?xt=urn:btih:${hash}&amp;dn=target">magnet</a></body></html>`;
        return new Response(detail, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  };
  const config = normalizeConfig({ arabp2p: { username: "ap-user", password: "ap-pass" } });
  const rows = await arabp2pSource.search(
    {
      type: "series",
      title: "Up and Down",
      year: 2026,
      season: 1,
      episode: 1,
      altTitles: ["طالع نازل: الحب اللي كان", "طالع نازل", "Talae Nazil"],
      arabicAudio: true,
    },
    ctx(http, config),
    1,
  );
  assert.equal(searches[0], "طالع نازل الحلقة 1");
  assert.equal(rows[0]?.infoHash, hash);
  assert.ok(!rows.some((row) => row.infoHash === foreignHash), "the wrong foreign row is not first");
});

test("Newznab/Atlas searches Arabic episode forms in addition to TV search", async () => {
  const requests: Array<{ q: string; t: string; season: string | null; ep: string | null }> = [];
  const targetTitle = "طالع نازل الحلقة 1 1080p WEB-DL";
  const targetXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
    <title>${targetTitle}</title>
    <guid>nzb-ar-1</guid>
    <link>https://nzbatlas.com/getnzb/ar-1.nzb</link>
    <category>5000</category>
  </item></channel></rss>`;
  const emptyXml = `<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`;
  const http = fakeHttp((url) => {
    const parsed = new URL(url);
    const q = parsed.searchParams.get("q") ?? "";
    const t = parsed.searchParams.get("t") ?? "";
    requests.push({ q, t, season: parsed.searchParams.get("season"), ep: parsed.searchParams.get("ep") });
    return { text: q === "طالع نازل الحلقة 1" ? targetXml : emptyXml };
  });
  const source = createNewznabSource({ name: "nzbatlas", url: "https://nzbatlas.com/api", key: "KEY" });
  const rows = await source.search(
    {
      type: "series",
      title: "طالع نازل: الحب اللي كان",
      year: 2026,
      season: 1,
      episode: 1,
      altTitles: ["طالع نازل", "Talae Nazil"],
      arabicAudio: true,
    },
    ctx(http),
    10,
  );
  assert.ok(
    requests.some((request) => request.q === "طالع نازل الحلقة 1" && request.t === "search"),
    JSON.stringify(requests),
  );
  assert.ok(
    requests.some(
      (request) =>
        request.q === "طالع نازل: الحب اللي كان" &&
        request.t === "tvsearch" &&
        request.season === "1" &&
        request.ep === "1",
    ),
    JSON.stringify(requests),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.nzbUrl, "https://nzbatlas.com/getnzb/ar-1.nzb");
});

test("Easynews reaches Arabic الحلقة releases for a title with a colon subtitle", async () => {
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    const terms = new URL(url).searchParams.get("gps") ?? "";
    seen.push(terms);
    if (terms === "طالع نازل الحلقة 1") {
      return {
        json: {
          downURL: "https://members.easynews.com/dl",
          dlFarm: "auto",
          dlPort: 443,
          data: [
            {
              "0": "h-ar-ep",
              "4": "1.2 GB",
              "10": "طالع نازل الحلقة 1 1080p WEB-DL مدبلج",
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
  });
  const config = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const found = await easynewsSource.search(
    {
      type: "series",
      title: "Up and Down",
      year: 2026,
      season: 1,
      episode: 1,
      altTitles: ["طالع نازل: الحب اللي كان", "طالع نازل", "Talae Nazil"],
      arabicAudio: true,
    },
    ctx(http, config),
    10,
  );
  assert.ok(seen.includes("طالع نازل الحلقة 1"), JSON.stringify(seen));
  assert.equal(found[0]?.title, "طالع نازل الحلقة 1 1080p WEB-DL مدبلج.mkv");
});

test("Newznab/Atlas ignores unrelated free-text hits and strips apostrophes from transliterations", async () => {
  const requests: string[] = [];
  const emptyXml = `<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`;
  const hitXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
    <title>Talea.Nazel.S01E10.1080p.SHAHID.WEB-DL.AAC2.0.H.264-ALANSARI87.mkv</title>
    <guid>nzb-talea-10</guid>
    <link>https://nzbatlas.com/getnzb/talea-10.nzb</link>
    <category>5000</category>
  </item></channel></rss>`;
  const http = fakeHttp((url) => {
    const q = new URL(url).searchParams.get("q") ?? "";
    requests.push(q);
    if (q === "Up and Down S01E10") {
      return {
        text: `<?xml version="1.0"?><rss version="2.0"><channel><item>
          <title>Twirlywoos.S01E10.Up.and.Down.1080p.NF.WEB-DL.mkv</title>
          <guid>twirly</guid>
          <link>https://nzbatlas.com/getnzb/twirly.nzb</link>
          <category>5000</category>
        </item></channel></rss>`,
      };
    }
    if (q === "Tale Nazel S01E10") return { text: hitXml };
    return { text: emptyXml };
  });
  const source = createNewznabSource({ name: "nzbatlas", url: "https://nzbatlas.com/api", key: "KEY" });
  const rows = await source.search(
    {
      type: "series",
      title: "Up and Down",
      year: 2026,
      season: 1,
      episode: 10,
      altTitles: ["Tale' Nazel: El Hob Elli Kan", "Tale' Nazel", "طالع نازل"],
      arabicAudio: true,
    },
    ctx(http),
    10,
  );
  assert.ok(requests.includes("Tale Nazel S01E10"), JSON.stringify(requests));
  assert.deepEqual(
    rows.map((row) => row.title),
    ["Talea.Nazel.S01E10.1080p.SHAHID.WEB-DL.AAC2.0.H.264-ALANSARI87.mkv"],
    "an unrelated Up and Down hit does not stop the transliterated fallback",
  );
});

test("Newznab/Atlas does not let a slow sibling title block a relevant fallback", async () => {
  const hitXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
    <title>Tale.Nazel.El.Hob.Elli.Kan.S01E03.2160p.SHAHID.WEB-DL.MULTI.AAC2.0.H.265-POWER.mkv</title>
    <guid>nzb-talea-3</guid>
    <link>https://nzbatlas.com/getnzb/talea-3.nzb</link>
    <category>5000</category>
  </item></channel></rss>`;
  const emptyXml = `<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`;
  const http: HttpClient = {
    async json() {
      throw new Error("unexpected json");
    },
    async text(url) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get("q") ?? "";
      if (parsed.searchParams.get("t") === "tvsearch") {
        return { status: 200, headers: new Headers(), body: emptyXml, url };
      }
      if (q.includes("El Hob Elli Kan")) return new Promise(() => {});
      return { status: 200, headers: new Headers(), body: q === "Tale Nazel S01E03" ? hitXml : emptyXml, url };
    },
    async buffer() {
      return { data: Buffer.from(""), headers: new Headers(), status: 200 };
    },
    async raw() {
      return new Response("");
    },
  };
  const source = createNewznabSource({ name: "nzbatlas", url: "https://nzbatlas.com/api", key: "KEY" });
  const rows = await Promise.race([
    source.search(
      {
        type: "series",
        title: "Up and Down",
        year: 2026,
        season: 1,
        episode: 3,
        altTitles: ["Tale' Nazel: El Hob Elli Kan", "Tale' Nazel"],
        arabicAudio: true,
      },
      ctx(http),
      10,
    ),
    new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error("slow sibling title blocked the fallback")), 1_000);
      timer.unref?.();
    }),
  ]);
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.title ?? "", /S01E03/);
});

test("Newznab/Atlas finds dubbed series episodes via free-text SxxEyy when tvsearch is empty", async () => {
  const requests: Array<{ q: string; t: string }> = [];
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
    <title>Muhtesem.Yuzyil.AKA.The.Magnificent.Century.Ara.Dub.Arabic.Dub.S01E01.1080p.AAC2.0.H.264.mkv</title>
    <guid>nzb-dub-1</guid>
    <link>https://nzbatlas.com/getnzb/dub-1.nzb</link>
    <category>5000</category>
  </item></channel></rss>`;
  const emptyXml = `<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`;
  const http = fakeHttp((url) => {
    const parsed = new URL(url);
    const q = parsed.searchParams.get("q") ?? "";
    const t = parsed.searchParams.get("t") ?? "";
    requests.push({ q, t });
    return { text: t === "search" && q === "The Magnificent Century S01E01" ? xml : emptyXml };
  });
  const source = createNewznabSource({ name: "nzbatlas", url: "https://nzbatlas.com/api", key: "KEY" });
  const rows = await source.search(
    {
      type: "series",
      title: "The Magnificent Century",
      year: 2011,
      season: 1,
      episode: 1,
      altTitles: ["حريم السلطان", "Muhteşem Yüzyıl"],
      arabicAudio: true,
    },
    ctx(http),
    10,
  );
  assert.ok(
    requests.some((request) => request.t === "search" && request.q === "The Magnificent Century S01E01"),
    JSON.stringify(requests),
  );
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.title ?? "", /Arabic\.Dub\.S01E01/);
});

test("stream search for tt48434821 resolves the full Arabic title and checks ArabP2P, Atlas and Usenet", async () => {
  const previousKey = process.env.TMDB_API_KEY;
  delete process.env.TMDB_API_KEY;
  resetTmdbCache();
  resetElcinemaCache();
  resetTvdbCache();
  resetArabP2PSessionsForTests();
  try {
    const hash = "f".repeat(40);
    const targetTitle = "طالع نازل الحلقة 1 1080p WEB-DL";
    const nzbTitle = "طالع نازل الحلقة 1 1080p WEB-DL-TEST";
    const easyTitle = "طالع نازل الحلقة 1 1080p WEB-DL مدبلج";
    const tmdbPage = `<!doctype html><html><head>
      <title>طالع نازل: الحب اللي كان (TV Series 2026) — The Movie Database (TMDB)</title>
      <script type="application/ld+json">{"@type":"TVSeries","name":"طالع نازل: الحب اللي كان","countryOfOrigin":[{"@type":"Country","name":"مصر"}],"startDate":"2026-10-10T00:00:00.000Z","sameAs":["https://www.imdb.com/title/tt48434821"]}</script>
    </head></html>`;
    const elSearch = '<ul><li><a href="/en/work/2100300/">Talae Nazil</a></li></ul>';
    const elArabic =
      "<html><head><title>مسلسل - طالع نازل - 2026 مشاهدة اونلاين</title></head><body><h1>طالع نازل (2026) Talae Nazil</h1></body></html>";
    const elEnglish =
      "<html><head><title>Series - Normal - Talae Nazil - 2026 Watch Online</title></head><body><h1>Talae Nazil (2026) Up and Down</h1></body></html>";
    const arabp2pSearches: string[] = [];
    const nzbRequests: Array<{ q: string; t: string }> = [];
    const easyTerms: string[] = [];
    const loginPage = '<form action="index.php?page=login" method="post"><input name="uid"><input name="pwd"></form>';
    const targetRow = `<table><tr><td><a href="index.php?page=torrent-details&amp;id=${hash}">${targetTitle}</a></td><td>2.00 GB</td><td>Seeders: 15</td></tr></table>`;
    const nzbXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
      <title>${nzbTitle}</title>
      <guid>nzb-tt48434821</guid>
      <link>https://nzbatlas.com/getnzb/tt48434821.nzb</link>
      <category>5000</category>
    </item></channel></rss>`;
    const emptyNzbXml = `<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`;
    const http: HttpClient = {
      async json<T>(url: string): Promise<T> {
        if (url.includes("v3-cinemeta.strem.io/meta/series/tt48434821.json")) {
          return {
            meta: {
              id: "tt48434821",
              type: "series",
              name: "Up and Down",
              releaseInfo: "2026–2026",
              country: "Egypt",
              language: "Arabic",
              moviedb_id: 294897,
              genres: ["Drama"],
            },
          } as T;
        }
        if (url.startsWith("https://members.easynews.com/")) {
          const terms = new URL(url).searchParams.get("gps") ?? "";
          easyTerms.push(terms);
          if (terms === "طالع نازل الحلقة 1") {
            return {
              downURL: "https://members.easynews.com/dl",
              dlFarm: "auto",
              dlPort: 443,
              data: [
                {
                  "0": "h-easy-ar",
                  "4": "1.2 GB",
                  "10": easyTitle,
                  "11": ".mkv",
                  "14": "45m:00s",
                  rawSize: 1_200_000_000,
                  type: "VIDEO",
                },
              ],
            } as T;
          }
          return { data: [] } as T;
        }
        return {} as T;
      },
      async text(url: string) {
        if (url.startsWith("https://www.themoviedb.org/tv/294897")) {
          return { status: 200, headers: new Headers(), body: tmdbPage, url };
        }
        if (url.startsWith("https://elcinema.com/en/search/")) {
          return { status: 200, headers: new Headers(), body: elSearch, url };
        }
        if (url === "https://elcinema.com/work/2100300/") {
          return { status: 200, headers: new Headers(), body: elArabic, url };
        }
        if (url === "https://elcinema.com/en/work/2100300/") {
          return { status: 200, headers: new Headers(), body: elEnglish, url };
        }
        if (url.startsWith("https://elcinema.com/")) return { status: 404, headers: new Headers(), body: "", url };
        if (url.startsWith("https://members.easynews.com/")) {
          const terms = new URL(url).searchParams.get("gps") ?? "";
          easyTerms.push(terms);
          const body =
            terms === "طالع نازل الحلقة 1"
              ? {
                  downURL: "https://members.easynews.com/dl",
                  dlFarm: "auto",
                  dlPort: 443,
                  data: [
                    {
                      "0": "h-easy-ar",
                      "4": "1.2 GB",
                      "10": easyTitle,
                      "11": ".mkv",
                      "14": "45m:00s",
                      rawSize: 1_200_000_000,
                      type: "VIDEO",
                    },
                  ],
                }
              : { data: [] };
          return { status: 200, headers: new Headers(), body: JSON.stringify(body), url };
        }
        if (url.startsWith("https://nzbatlas.com/api")) {
          const parsed = new URL(url);
          const q = parsed.searchParams.get("q") ?? "";
          const t = parsed.searchParams.get("t") ?? "";
          nzbRequests.push({ q, t });
          return {
            status: 200,
            headers: new Headers(),
            body: q === "طالع نازل الحلقة 1" ? nzbXml : emptyNzbXml,
            url,
          };
        }
        return { status: 404, headers: new Headers(), body: "", url };
      },
      async buffer() {
        throw new Error("unexpected buffer");
      },
      async raw(url: string, opts = {}) {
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
        if (url.includes("page=torrents")) {
          const search = new URL(url).searchParams.get("search") ?? "";
          arabp2pSearches.push(search);
          if (search.includes("طالع نازل")) return new Response(targetRow, { status: 200 });
          return new Response("<table></table>", { status: 200 });
        }
        if (url.includes("page=torrent-details")) {
          const detail = `<html><body><h1>${targetTitle}</h1><p>Seeders: 15</p><a href="magnet:?xt=urn:btih:${hash}&amp;dn=target">magnet</a></body></html>`;
          return new Response(detail, { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    };
    const config = normalizeConfig({
      arabp2p: { username: "ap-user", password: "ap-pass" },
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
    const result = await handleStream(config, "series", "tt48434821:1:1", {
      http,
      logger,
      baseUrl: "https://qntm.sh",
    });
    assert.equal(arabp2pSearches[0], "طالع نازل الحلقة 1");
    assert.ok(
      nzbRequests.some((request) => request.q === "طالع نازل الحلقة 1"),
      JSON.stringify(nzbRequests),
    );
    assert.ok(easyTerms.includes("طالع نازل الحلقة 1"), JSON.stringify(easyTerms));
    assert.ok(
      result.streams.some((stream) => stream.infoHash === hash),
      JSON.stringify(result.streams),
    );
    assert.ok(
      result.streams.some((stream) => stream.behaviorHints?.filename === nzbTitle),
      JSON.stringify(result.streams),
    );
    assert.ok(
      result.streams.some((stream) => stream.behaviorHints?.filename === `${easyTitle}.mkv`),
      JSON.stringify(result.streams),
    );
  } finally {
    resetTmdbCache();
    resetElcinemaCache();
    resetTvdbCache();
    resetArabP2PSessionsForTests();
    if (previousKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previousKey;
  }
});
