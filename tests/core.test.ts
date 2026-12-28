import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  normalizeConfig,
  encodeConfig,
  decodeConfig,
  effectiveConfig,
  configFromEnv,
  resolveFilters,
  resolvePlayback,
  configuredDebrids,
  adultSites,
} from "../src/core/config.js";
import { parseReleaseName, normalizeText, looksAdult, hasEpisodeMarker } from "../src/core/title.js";
import { isArabicSubtitlesOnly } from "../src/core/languages.js";
import { rankCandidates, scoreCandidate } from "../src/core/scoring.js";
import { seal, open, packId, unpackId } from "../src/core/tokens.js";
import {
  base32ToHex,
  normalizeHash,
  parseSize,
  parseDate,
  formatBytes,
  pickVideoFile,
  extractHashFromMagnet,
  decodeHtmlEntities,
} from "../src/core/util.js";
import type { Candidate, SearchQuery } from "../src/core/types.js";

function candidate(partial: Partial<Candidate> & { title: string }): Candidate {
  return {
    key: partial.title,
    protocol: "torrent",
    sourceId: "test",
    sourceLabel: "Test",
    infoHash: "a".repeat(40),
    ...partial,
    parsed: partial.parsed ?? parseReleaseName(partial.title),
  };
}

const movieQuery: SearchQuery = { type: "movie", title: "The Matrix", year: 1999 };

test("parseReleaseName extracts movie tags", () => {
  const parsed = parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GROUP");
  assert.equal(parsed.year, 1999);
  assert.equal(parsed.quality, "1080p");
  assert.equal(parsed.source, "BluRay");
  assert.equal(parsed.codec, "x264");
  assert.equal(parsed.group, "GROUP");
  assert.equal(normalizeText(parsed.cleanTitle), "the matrix");
});

test("parseReleaseName extracts dynamic range and premium audio", () => {
  const hdr = parseReleaseName("Dune.Part.Two.2024.2160p.WEB-DL.DV.HDR10.Atmos.TrueHD.7.1.x265-GRP");
  assert.equal(hdr.quality, "2160p");
  assert.equal(hdr.source, "WEB-DL");
  assert.equal(hdr.hdr, "DV");
  assert.equal(hdr.audio, "Atmos");
  const hdr10 = parseReleaseName("The.Matrix.1999.2160p.UHD.BluRay.HDR10+.x265-GRP");
  assert.equal(hdr10.hdr, "HDR10+");
  const remux = parseReleaseName("Movie.2024.1080p.BluRay.REMUX.DTS-HD.MA.5.1.AVC-GRP");
  assert.equal(remux.source, "REMUX");
  assert.equal(remux.audio, "DTS-HD");
  assert.equal(remux.hdr, undefined);
  assert.match(normalizeText(remux.cleanTitle), /^movie$/);
  assert.equal(parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GROUP").hdr, undefined);
});

test("parseReleaseName handles episodes, packs and hyphens", () => {
  const episode = parseReleaseName("Breaking.Bad.S01E02.720p.WEB-DL.x264");
  assert.equal(episode.season, 1);
  assert.equal(episode.episode, 2);
  assert.equal(episode.quality, "720p");
  const pack = parseReleaseName("The.Show.S02.1080p.BluRay.x265");
  assert.equal(pack.season, 2);
  assert.equal(pack.isPack, true);
  const hyphenated = parseReleaseName("Spider-Man.2002.1080p.BluRay.x264-SPARKS");
  assert.equal(hyphenated.year, 2002);
  assert.match(normalizeText(hyphenated.cleanTitle), /spider man/);
});

test("looksAdult detects common adult markers", () => {
  assert.equal(looksAdult("Mia.Khalifa.XXX.1080p"), true);
  assert.equal(looksAdult("The.Matrix.1999.1080p"), false);
});

test("looksAdult keeps ambiguous words out of mainstream titles", () => {
  for (const title of [
    "Happy.Feet.2006.1080p.BluRay.x264",
    "Teen.Titans.Go.2019.1080p.WEB-DL",
    "Teen.Wolf.1985.1080p.BluRay",
    "A.Trans.Story.2020.1080p.WEB-DL",
    "Adult.World.2013.1080p.WEB-DL",
  ]) {
    assert.equal(looksAdult(title), false, title);
    assert.equal(parseReleaseName(title).adult, undefined, title);
  }
  assert.equal(looksAdult("Ebony.Lesbian.1080p.WEB-DL"), true, "multiple adult markers");
  assert.equal(looksAdult("Brazzers.Exxtra.25.02.11.Melissa.Stratton.1080p.mp4"), true);
  assert.equal(looksAdult("Latina.Scene.25.02.11.1080p.mp4"), true, "scene date code plus marker");
});

test("parseReleaseName tags WEB, HDRip, DDP.5.1 and EP episode markers", () => {
  const web = parseReleaseName("Film.2024.1080p.WEB.H.264-GRP");
  assert.equal(web.source, "WEB");
  assert.equal(web.codec, "x264");
  const rip = parseReleaseName("Film.2024.720p.HDRip.x264-GRP");
  assert.equal(rip.source, "HDRip");
  const audio = parseReleaseName("Film.2024.1080p.WEB-DL.DDP.5.1.H.264-GRP");
  assert.equal(audio.audio, "DD");
  assert.equal(audio.source, "WEB-DL");
  assert.equal(hasEpisodeMarker(normalizeText("Show.EP04.1080p.WEB-DL")), true);
  assert.equal(hasEpisodeMarker(normalizeText("Happy.Feet.2006.1080p")), false);
});

test("config encode/decode round-trips and keeps keys private in output", () => {
  const config = normalizeConfig({
    name: "Test",
    debrid: { realdebrid: "RDKEY", torbox: "TBKEY" },
    newznab: [{ name: "nzb.life", url: "https://nzb.life/api", key: "NZBKEY", categories: [2000, 5000] }],
    filters: { maxResults: 25, minSizeMB: 10 },
    playback: { proxy: "always" },
    adult: { tpdb: "TPDBKEY", web: { enabled: false } },
  });
  const encoded = encodeConfig(config);
  const decoded = decodeConfig(encoded);
  assert.deepEqual(decoded.debrid, config.debrid);
  assert.equal(decoded.filters?.maxResults, 25);
  assert.equal(decoded.playback?.proxy, "always");
  assert.equal(decoded.adult?.web?.enabled, false);
  assert.deepEqual(configuredDebrids(decoded), ["realdebrid", "torbox"]);
  assert.deepEqual(resolveFilters(decoded).qualities, ["2160p", "1080p", "720p", "480p"]);
});

test("effectiveConfig fills gaps from the server but keeps user keys", () => {
  const env = configFromEnv({
    RD_KEY: "SERVER_RD",
    TB_KEY: "SERVER_TB",
    PROWLARR_URL: "https://prowlarr.local",
    PROWLARR_KEY: "PK",
    TPDB_KEY: "SERVER_TPDB",
  } as never);
  const user = normalizeConfig({ debrid: { realdebrid: "USER_RD" } });
  const merged = effectiveConfig(user, env);
  assert.equal(merged.debrid.realdebrid, "USER_RD");
  assert.equal(merged.debrid.torbox, "SERVER_TB");
  assert.equal(merged.prowlarr?.key, "PK");
  assert.equal(merged.adult?.tpdb, "SERVER_TPDB");
  const optedOut = normalizeConfig({ debrid: { realdebrid: "USER_RD" }, useServerKeys: false });
  assert.equal(effectiveConfig(optedOut, env).debrid.torbox, undefined);
});

test("seal/open round-trips and rejects tampering", () => {
  const token = seal({ hello: "world", n: 42 });
  assert.deepEqual(open(token), { hello: "world", n: 42 });
  // Flip a character in the middle of the ciphertext (never a no-op, unlike overwriting the end).
  const at = Math.floor(token.length / 2);
  const tampered = `${token.slice(0, at)}${token[at] === "A" ? "B" : "A"}${token.slice(at + 1)}`;
  assert.notEqual(tampered, token);
  assert.throws(() => open(tampered));
  assert.deepEqual(unpackId(packId({ a: [1, 2] })), { a: [1, 2] });
});

test("util helpers parse sizes, dates and info hashes", () => {
  assert.equal(parseSize("1.5 GB"), 1_500_000_000);
  assert.equal(parseSize(1024), 1024);
  assert.equal(parseSize("nope"), undefined);
  assert.equal(parseDate("2020-01-01T00:00:00Z"), Date.parse("2020-01-01T00:00:00Z"));
  assert.equal(formatBytes(1_500_000_000), "1.5 GB");
  assert.equal(base32ToHex("MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U"), "6162636465666768696a6b6c6d6e6f7071727374");
  assert.equal(normalizeHash("A".repeat(40)), "a".repeat(40));
  assert.equal(extractHashFromMagnet("magnet:?xt=urn:btih:" + "b".repeat(40)), "b".repeat(40));
  assert.equal(decodeHtmlEntities("I ride my blond friend&#039;s bitch"), "I ride my blond friend's bitch");
  assert.equal(decodeHtmlEntities("A &amp; B &#x2014; C&hellip;"), "A & B — C…");
  assert.equal(decodeHtmlEntities("plain"), "plain");
});

test("pickVideoFile prefers the right episode over samples", () => {
  const picked = pickVideoFile(
    [
      { name: "Show.S01E01.1080p.mkv", size: 2_000_000_000 },
      { name: "Show.S01E02.1080p.mkv", size: 2_000_000_000 },
      { name: "sample.mkv", size: 5_000_000 },
    ],
    { type: "series", title: "Show", season: 1, episode: 2 },
  );
  assert.equal(picked?.file.name, "Show.S01E02.1080p.mkv");
});

test("scoring rejects wrong episode and wrong year, keeps the match", () => {
  const query: SearchQuery = { type: "series", title: "Breaking Bad", season: 1, episode: 2 };
  const good = candidate({ title: "Breaking.Bad.S01E02.1080p.WEB-DL.x264" });
  const wrongEp = candidate({ title: "Breaking.Bad.S01E03.1080p.WEB-DL.x264" });
  const wrongShow = candidate({ title: "Better.Call.Saul.S01E02.1080p.WEB-DL.x264" });
  assert.equal(scoreCandidate(good, query).rejected, false);
  assert.equal(scoreCandidate(wrongEp, query).rejected, true);
  assert.equal(scoreCandidate(wrongShow, query).rejected, true);

  const wrongYear = candidate({ title: "Matrix.2021.1080p.WEB-DL.x264" });
  assert.equal(scoreCandidate(wrongYear, movieQuery).rejected, true);
});

test("ranking dedupes by hash and prefers cached / relevant results", () => {
  const config = normalizeConfig({});
  const cached = candidate({ title: "The.Matrix.1999.1080p.BluRay.x264", cachedBy: ["torbox"], seeders: 100 });
  const plain = candidate({ title: "The.Matrix.1999.1080p.BluRay.x264", seeders: 900 });
  const other = candidate({
    title: "The.Matrix.Reloaded.2003.1080p.BluRay.x264",
    infoHash: "c".repeat(40),
    seeders: 50,
  });
  const ranked = rankCandidates([plain, cached, other], movieQuery, config);
  assert.equal(ranked[0]?.cachedBy?.[0], "torbox");
  assert.ok(ranked.length <= 2);
});

test("ranking prefers HDR and Atmos inside a resolution, but not over 4K", () => {
  const config = normalizeConfig({});
  const plain = candidate({
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    infoHash: "b".repeat(40),
  });
  const hdr = candidate({
    title: "The.Matrix.1999.1080p.BluRay.HDR.Atmos.x265-GRP",
    infoHash: "c".repeat(40),
  });
  const ultra = candidate({
    title: "The.Matrix.1999.2160p.WEB-DL.H.265-GRP",
    infoHash: "d".repeat(40),
  });
  assert.equal(rankCandidates([plain, hdr], movieQuery, config)[0]?.parsed.hdr, "HDR");
  assert.equal(
    rankCandidates([hdr, ultra], movieQuery, config)[0]?.parsed.quality,
    "2160p",
    "HDR never outranks a higher resolution",
  );
  const premium1080 = candidate({
    title: "The.Matrix.1999.1080p.BluRay.REMUX.DV.Atmos.TrueHD.7.1.x265-GRP",
    infoHash: "f".repeat(40),
  });
  assert.equal(rankCandidates([premium1080], movieQuery, config)[0]?.parsed.hdr, "DV");
  assert.equal(
    rankCandidates([premium1080, ultra], movieQuery, config)[0]?.parsed.quality,
    "2160p",
    "even DV+Atmos+REMUX 1080p stays below plain 4K",
  );
});

test("3D releases are dropped by default and can be allowed", () => {
  const config = normalizeConfig({});
  const threeD = candidate({
    title: "The.Matrix.1999.1080p.3D.HSBS.BluRay.x264-GRP",
    infoHash: "e".repeat(40),
  });
  assert.equal(threeD.parsed.threeD, true);
  assert.equal(rankCandidates([threeD], movieQuery, config).length, 0);
  assert.equal(rankCandidates([threeD], movieQuery, config, { exclude3d: false }).length, 1);
});

test("adult site defaults and filters apply", () => {
  const config = normalizeConfig({});
  assert.deepEqual(adultSites(config), [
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
  ]);
  assert.equal(configuredDebrids(config).length, 0);
});

test("ranking drops results without a usable link", () => {
  const broken: Candidate = {
    key: "broken",
    title: "The Matrix 1999 1080p BluRay",
    protocol: "torrent",
    sourceId: "test",
    sourceLabel: "Test",
    parsed: parseReleaseName("The Matrix 1999 1080p BluRay"),
  };
  const ranked = rankCandidates([broken], movieQuery, normalizeConfig({}));
  assert.equal(ranked.length, 0);
});

test("adult and file catalogs are opt-in", async () => {
  const { adultEnabled, fileCatalogsEnabled } = await import("../src/core/config.js");
  assert.equal(adultEnabled(normalizeConfig({})), false);
  assert.equal(adultEnabled(normalizeConfig({ adult: { enabled: true } })), true);
  assert.equal(adultEnabled(normalizeConfig({ adult: { tpdb: "key" } })), true);
  assert.equal(adultEnabled(normalizeConfig({ adult: { fansdb: "key" } })), true);
  const fansEnv = configFromEnv({ FANSDB_KEY: "FANS-ENV" });
  assert.equal(fansEnv.adult?.fansdb, "FANS-ENV");
  assert.equal(adultEnabled(normalizeConfig({ adult: { discreet: true } })), false);
  assert.equal(adultEnabled(normalizeConfig({ adult: { enabled: false, tpdb: "key" } })), false);

  assert.equal(fileCatalogsEnabled(normalizeConfig({})), false);
  assert.equal(fileCatalogsEnabled(normalizeConfig({ files: { enabled: true } })), true);
  assert.equal(fileCatalogsEnabled(normalizeConfig({ files: { catalogs: true } })), true);
  assert.equal(
    fileCatalogsEnabled(normalizeConfig({ files: { feeds: [{ name: "f", url: "https://example.com/feed" }] } })),
    false,
  );
});

test("image proxy only accepts public http(s) images and round-trips", async () => {
  const { isValidImageUrl, imageProxyUrl, imageSourceFromToken } = await import("../src/core/images.js");
  assert.equal(isValidImageUrl("https://cdn.example.com/poster.jpg"), true);
  assert.equal(isValidImageUrl("http://127.0.0.1/poster.png"), false);
  assert.equal(isValidImageUrl("http://192.168.1.4/poster.png"), false);
  assert.equal(isValidImageUrl("http://localhost/poster.png"), false);
  assert.equal(isValidImageUrl("http://poster.localhost/a.png"), false);
  assert.equal(isValidImageUrl("http://metadata/a.png"), false);
  assert.equal(isValidImageUrl("http://0x7f000001/a.png"), false);
  assert.equal(isValidImageUrl("file:///etc/passwd"), false);
  assert.equal(isValidImageUrl(undefined), false);

  const proxied = imageProxyUrl("https://q.example", "https://cdn.example.com/poster.jpg");
  assert.ok(proxied);
  const token = proxied.split("/img/")[1] ?? "";
  assert.equal(imageSourceFromToken(token), "https://cdn.example.com/poster.jpg");
  assert.equal(imageSourceFromToken("garbage"), undefined);
});

test("episode thumbnails are proxied alongside posters", async () => {
  const { proxyAddonImage } = await import("../src/core/images.js");
  const meta = proxyAddonImage("https://q.example", {
    id: "tt0944947",
    poster: "https://cdn.example.com/poster.jpg",
    videos: [
      { id: "tt0944947:1:1", thumbnail: "https://episodes.metahub.space/tt0944947/1/1/w780.jpg" },
      { id: "tt0944947:1:2" },
    ],
  });
  assert.ok(meta.poster?.startsWith("https://q.example/img/"));
  assert.ok(meta.videos?.[0]?.thumbnail?.startsWith("https://q.example/img/"));
  assert.equal(meta.videos?.[1]?.thumbnail, undefined);
  const { imageSourceFromToken } = await import("../src/core/images.js");
  const token = meta.videos?.[0]?.thumbnail?.split("/img/")[1] ?? "";
  assert.equal(imageSourceFromToken(token), "https://episodes.metahub.space/tt0944947/1/1/w780.jpg");
});

test("file index sources round-trip through the config URL", () => {
  const config = normalizeConfig({
    files: {
      index: {
        refreshHours: 3,
        pages: [{ name: "Board", url: "https://example.com/latest?page={page}", pages: 5 }],
        dorks: ["site:filejoker.net 1080p"],
        search: "brave",
        maxResultsPerDork: 12,
      },
    },
  });
  const decoded = decodeConfig(encodeConfig(config));
  assert.equal(decoded.files?.index?.refreshHours, 3);
  assert.equal(decoded.files?.index?.pages?.[0]?.url, "https://example.com/latest?page={page}");
  assert.equal(decoded.files?.index?.pages?.[0]?.pages, 5);
  assert.deepEqual(decoded.files?.index?.dorks, ["site:filejoker.net 1080p"]);
  assert.equal(decoded.files?.index?.search, "brave");
  assert.equal(decoded.files?.index?.maxResultsPerDork, 12);
});

test("release names carry language tags, but titles are not mistaken for them", () => {
  assert.deepEqual(parseReleaseName("Dune.Part.Two.2024.MULTi.TRUEFRENCH.1080p.WEB.x264-GRP").languages, ["fr"]);
  assert.equal(parseReleaseName("Dune.Part.Two.2024.MULTi.TRUEFRENCH.1080p.WEB.x264-GRP").multi, true);
  assert.deepEqual(parseReleaseName("Oppenheimer.2023.German.DL.1080p.BluRay.x264-GRP").languages, ["de"]);
  assert.deepEqual(parseReleaseName("Severance.S02E01.iTA.ENG.1080p.WEB.h264-GRP").languages, ["en", "it"]);
  assert.deepEqual(parseReleaseName("Borgen.S04E01.NORDiC.1080p.WEB.h264-GRP").languages, ["sv", "da", "no", "fi"]);
  // The film's title says "French", the release is English.
  assert.equal(parseReleaseName("The.French.Dispatch.2021.1080p.BluRay.x264-GRP").languages, undefined);
  assert.equal(parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GROUP").multi, undefined);
  // Episode titles and release groups are not language tags.
  assert.equal(parseReleaseName("Hells.Kitchen.S22E05.The.Italian.Job.1080p.WEB.h264-GRP").languages, undefined);
  assert.equal(parseReleaseName("Some.Show.S01E01.1080p.WEB.h264-KOR").languages, undefined);
  assert.equal(parseReleaseName("Movie.Title.2021.1080p.WEB-DL.DDP5.1.H.264-ITA").languages, undefined);
  // …while tags after the year or episode still count, even with the year in between.
  assert.deepEqual(parseReleaseName("Movie.Title.FRENCH.2021.1080p.WEB.x264-GRP").languages, ["fr"]);
  assert.deepEqual(parseReleaseName("Movie.Title.2021.1080p.WEB-DL.GERMAN.x264-GRP").languages, ["de"]);
});

test("Arabic audio tags are detected while Arabic subtitle-only releases are not audio", () => {
  assert.deepEqual(parseReleaseName("Cairo.Station.1958.ARABIC.1080p.WEB-DL").languages, ["ar"]);
  assert.ok(
    parseReleaseName("فيلم.Cairo.Station.2024.مدبلج.1080p.WEB-DL").languages?.includes("ar"),
    "Arabic-script dubbed markers count as Arabic audio",
  );
  const subs = parseReleaseName("Cairo.Station.1958.Arabic.Subbed.1080p.WEB-DL");
  assert.ok(!subs.languages?.includes("ar"), "Arabic subtitles alone do not mark the audio as Arabic");
  assert.equal(isArabicSubtitlesOnly("Cairo.Station.1958.Arabic.Subbed.1080p.WEB-DL"), true);
});

test("Arabic audio search drops foreign-only releases but keeps Arabic-subtitled ones", () => {
  const base = { protocol: "torrent" as const, sourceId: "test", sourceLabel: "Test" };
  const arabic = candidate({
    ...base,
    title: "Cairo.Station.1958.ARABIC.1080p.WEB-DL",
    infoHash: "a".repeat(40),
    seeders: 10,
  });
  const french = candidate({
    ...base,
    title: "Cairo.Station.1958.FRENCH.1080p.WEB-DL",
    infoHash: "b".repeat(40),
    seeders: 90,
  });
  const subs = candidate({
    ...base,
    title: "Cairo.Station.1958.FRENCH.1080p.WEB-DL.Arabic.Subbed",
    infoHash: "c".repeat(40),
    seeders: 90,
  });
  const untagged = candidate({
    ...base,
    title: "Cairo.Station.1958.1080p.WEB-DL",
    infoHash: "d".repeat(40),
    seeders: 20,
  });
  const multi = candidate({
    ...base,
    title: "Cairo.Station.1958.MULTi.1080p.WEB-DL",
    infoHash: "e".repeat(40),
    seeders: 20,
  });
  const ranked = rankCandidates(
    [untagged, french, subs, multi, arabic],
    { type: "movie", title: "Cairo Station", year: 1958, arabicAudio: true },
    normalizeConfig({}),
  );
  const hashes = ranked.map((entry) => entry.infoHash);
  assert.ok(!hashes.includes(french.infoHash), "French-only audio is hidden");
  assert.ok(hashes.includes(subs.infoHash), "Arabic-subtitled releases stay as a useful fallback");
  assert.ok(hashes.includes(arabic.infoHash), "Arabic audio is kept");
  assert.ok(hashes.includes(untagged.infoHash), "untagged Arabic-origin releases are still kept");
  assert.ok(hashes.includes(multi.infoHash), "multi-audio is kept");
  assert.ok(
    hashes.indexOf(arabic.infoHash) < hashes.indexOf(subs.infoHash),
    "Arabic audio ranks above Arabic-subtitled releases",
  );
  assert.ok(
    hashes.indexOf(arabic.infoHash) < hashes.indexOf(untagged.infoHash),
    "tagged Arabic audio ranks above untagged releases",
  );
});

test("preferred languages outrank the cache bonus and languagesOnly filters", () => {
  const english = candidate({ title: "The.Matrix.1999.1080p.BluRay.x264-GRP", cachedBy: ["torbox"], seeders: 900 });
  const french = candidate({
    title: "The.Matrix.1999.FRENCH.1080p.BluRay.x264-GRP",
    infoHash: "b".repeat(40),
    seeders: 40,
  });
  const multi = candidate({
    title: "The.Matrix.1999.MULTi.1080p.BluRay.x264-GRP",
    infoHash: "c".repeat(40),
    seeders: 40,
  });
  const german = candidate({
    title: "The.Matrix.1999.GERMAN.1080p.BluRay.x264-GRP",
    infoHash: "d".repeat(40),
    seeders: 40,
  });

  const prefersFrench = normalizeConfig({ filters: { languages: ["fr", "xx", "FR"] } });
  assert.deepEqual(prefersFrench.filters?.languages, ["fr"]);
  const ranked = rankCandidates([english, french, multi, german], movieQuery, prefersFrench);
  assert.equal(ranked[0]?.infoHash, "b".repeat(40));
  assert.equal(ranked[1]?.infoHash, "c".repeat(40));

  const only = normalizeConfig({ filters: { languages: ["fr"], languagesOnly: true } });
  const kept = rankCandidates([english, french, multi, german], movieQuery, only).map((c) => c.infoHash?.[0]);
  assert.deepEqual(kept.sort(), ["b", "c"]);

  // Without a preference nothing changes: English stays first by cache and seeders.
  const none = rankCandidates([english, french, multi, german], movieQuery, normalizeConfig({}));
  assert.equal(none[0]?.infoHash, "a".repeat(40));
});

test("sealed config links decode on this server only and keep working next to plain links", async () => {
  const { sealConfig, isSealedSegment } = await import("../src/core/sealed-config.js");
  const { resetSecretForTests } = await import("../src/core/tokens.js");
  resetSecretForTests("test-secret-one-0123456789");
  const config = normalizeConfig({ debrid: { torbox: "TBKEY" }, filters: { maxResults: 7 } });
  const segment = sealConfig(config);
  assert.ok(isSealedSegment(segment));
  assert.ok(!segment.includes("TBKEY"));
  assert.equal(decodeConfig(segment).debrid.torbox, "TBKEY");
  assert.equal(decodeConfig(segment).filters?.maxResults, 7);
  // Plain links still work.
  assert.equal(decodeConfig(encodeConfig(config)).debrid.torbox, "TBKEY");
  // Another server's secret cannot open it.
  resetSecretForTests("test-secret-two-0123456789");
  assert.throws(() => decodeConfig(segment), /different Quantum server/);
  resetSecretForTests();
});

test("masked secrets are only restored into the same place", async () => {
  const { maskSecrets, restoreSecrets, SECRET_MASK } = await import("../src/core/sealed-config.js");
  const base = normalizeConfig({
    debrid: { realdebrid: "RD", torbox: "TB" },
    newznab: [
      { name: "A", url: "https://a.example/api", key: "AKEY" },
      { name: "B", url: "https://b.example/api", key: "BKEY" },
    ],
    prowlarr: { url: "https://p.example", key: "PKEY" },
    easynews: { username: "me", password: "ENPASS" },
    adult: { enabled: true, tpdb: "TPDB" },
  });
  const masked = maskSecrets(base);
  const text = JSON.stringify(masked);
  for (const secret of ["RD", 'TB"', "AKEY", "BKEY", "PKEY", "ENPASS", "TPDB"])
    assert.ok(!text.includes(secret), secret);
  assert.equal(masked.newznab?.[0]?.url, "https://a.example/api");
  assert.equal(masked.easynews?.username, "me");

  // Reordered indexers, an edited name and an unchanged form restore everything.
  const edited = JSON.parse(text);
  edited.newznab.reverse();
  edited.newznab[0].name = "Renamed";
  const restored = normalizeConfig(restoreSecrets(edited, base));
  assert.equal(restored.debrid.realdebrid, "RD");
  assert.equal(restored.newznab?.find((i) => i.url === "https://b.example/api")?.key, "BKEY");
  assert.equal(restored.easynews?.password, "ENPASS");
  assert.equal(restored.adult?.tpdb, "TPDB");

  // Pointing a masked key at another server drops it instead of leaking it.
  const hijack = JSON.parse(text);
  hijack.prowlarr.url = "https://evil.example";
  hijack.newznab[0].url = "https://evil.example/api";
  hijack.easynews.username = "attacker";
  const safe = normalizeConfig(restoreSecrets(hijack, base));
  assert.equal(safe.prowlarr, undefined);
  assert.equal(
    safe.newznab?.some((i) => i.key === "AKEY"),
    false,
  );
  assert.equal(safe.easynews, undefined);
  // Without a base nothing is restored and no mask survives.
  assert.ok(!JSON.stringify(normalizeConfig(restoreSecrets(JSON.parse(text), undefined))).includes(SECRET_MASK));
});

test("next episode skips specials, unreleased episodes and crosses seasons", async () => {
  const { nextEpisode } = await import("../src/pipeline/prefetch.js");
  const now = Date.parse("2026-12-12T00:00:00Z");
  const videos = [
    { season: 0, episode: 1, released: "2020-01-01T00:00:00Z" },
    { season: 1, episode: 1, released: "2020-01-01T00:00:00Z" },
    { season: 1, episode: 2, released: "2020-01-08T00:00:00Z" },
    { season: 2, episode: 1, released: "2021-01-01T00:00:00Z" },
    { season: 2, episode: 2, released: "2027-01-01T00:00:00Z" },
  ];
  assert.deepEqual(nextEpisode(videos, 1, 1, now), { season: 1, episode: 2 });
  assert.deepEqual(nextEpisode(videos, 1, 2, now), { season: 2, episode: 1 });
  assert.equal(nextEpisode(videos, 2, 1, now), undefined);
});

test("next episode prefetch adds the top uncached release once, and only with a debrid key", async () => {
  const { prefetchNextEpisode, resetPrefetchForTests } = await import("../src/pipeline/prefetch.js");
  const { createLogger } = await import("../src/core/logger.js");
  resetPrefetchForTests();
  const added: string[] = [];
  const http = {
    json: async (url: string, opts?: { method?: string; body?: unknown }) => {
      if (url.includes("cinemeta") && url.includes("/meta/"))
        return {
          meta: {
            id: "tt1",
            type: "series",
            name: "Show",
            videos: [
              { id: "tt1:1:1", season: 1, episode: 1, released: "2020-01-01T00:00:00Z" },
              { id: "tt1:1:2", season: 1, episode: 2, released: "2020-01-08T00:00:00Z" },
            ],
          },
        };
      if (url.includes("apibay.org"))
        return [
          {
            id: "1",
            name: "Show.S01E02.1080p.WEB.h264-GRP",
            info_hash: "e".repeat(40),
            seeders: "90",
            size: "900000000",
            category: "205",
          },
        ];
      if (url.includes("premiumize.me/api/cache/check")) return { status: "success", response: [false] };
      if (url.includes("premiumize.me/api/transfer/directdl"))
        return added.length
          ? { status: "success", content: [{ path: "Show.S01E02.mkv", size: 9e8, link: "https://cdn/e2" }] }
          : { status: "error", message: "not cached" };
      if (url.includes("premiumize.me/api/transfer/create")) {
        added.push(String((opts?.body as URLSearchParams | undefined)?.get("src") ?? ""));
        return { status: "success", id: "T9" };
      }
      if (url.includes("premiumize.me/api/transfer/list"))
        return { status: "success", transfers: [{ id: "T9", status: "finished" }] };
      return {};
    },
    text: async () => ({ status: 200, headers: new Headers(), body: "", url: "" }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async () => new Response("{}"),
  } as never;
  const logger = createLogger({ module: "test" });
  const query = { type: "series" as const, title: "Show", season: 1, episode: 1, imdbId: "tt1" };
  const torrentOnly = {
    torrent: { knaben: false, yts: false, eztv: false, torrentscsv: false, nyaa: false, archive: false },
  };
  const withDebrid = normalizeConfig({
    debrid: { premiumize: "PM" },
    files: { streams: false },
    playback: { prefetchNext: true },
    ...torrentOnly,
  });

  assert.equal(
    await prefetchNextEpisode(normalizeConfig(torrentOnly), query, { http, logger, baseUrl: "http://x" }),
    "skipped",
  );
  const off = normalizeConfig({ debrid: { premiumize: "PM" }, playback: { prefetchNext: false } });
  assert.equal(await prefetchNextEpisode(off, query, { http, logger, baseUrl: "http://x" }), "skipped");

  const outcome = await prefetchNextEpisode(withDebrid, query, { http, logger, baseUrl: "http://x" });
  assert.equal(outcome, "started");
  assert.equal(added.length, 1);
  assert.match(added[0] ?? "", /e{40}/);
  // Once per episode per account.
  assert.equal(await prefetchNextEpisode(withDebrid, query, { http, logger, baseUrl: "http://x" }), "skipped");
});

test("image proxy: private DNS answers, private redirects and gone placeholders are refused", async () => {
  const { fetchProxiedImage, isPrivateAddress, setImageHostResolverForTests, thumbnailVariant } = await import(
    "../src/core/images.js"
  );
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.5",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "0.0.0.0",
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "104.16.0.1", "2606:4700::1111"]) assert.equal(isPrivateAddress(ip), false, ip);

  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const fetched: string[] = [];
  const http = {
    json: async () => ({}),
    text: async () => ({ status: 200, headers: new Headers(), body: "", url: "" }),
    buffer: async () => ({ data: Buffer.from(""), headers: new Headers(), status: 200 }),
    raw: async (url: string) => {
      fetched.push(url);
      if (url === "https://bounce.example/a.jpg") {
        return new Response(null, { status: 302, headers: { location: "http://inside.example/secret.jpg" } });
      }
      if (url === "https://gone.example/a.jpg") {
        return new Response(null, { status: 302, headers: { location: "https://gone.example/image/removed.png" } });
      }
      return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
    },
  } as unknown as import("../src/core/http.js").HttpClient;
  const { createLogger } = await import("../src/core/logger.js");
  const logger = createLogger({ module: "test" });
  setImageHostResolverForTests(async (host) =>
    host.startsWith("inside.") || host.startsWith("rebind.") ? ["10.0.0.8"] : ["203.0.113.10"],
  );
  try {
    const ok = await fetchProxiedImage("https://public.example/p.jpg", { http, logger, store: false });
    assert.equal(ok?.type, "image/png");
    assert.equal(await fetchProxiedImage("https://rebind.example/p.jpg", { http, logger, store: false }), undefined);
    assert.equal(await fetchProxiedImage("https://bounce.example/a.jpg", { http, logger, store: false }), undefined);
    assert.ok(!fetched.includes("http://inside.example/secret.jpg"), "a private redirect target is never requested");
    assert.equal(await fetchProxiedImage("https://gone.example/a.jpg", { http, logger, store: false }), undefined);
    assert.ok(!fetched.some((u) => u.endsWith("removed.png")), "placeholder pictures are not fetched");
  } finally {
    setImageHostResolverForTests();
  }

  assert.equal(thumbnailVariant("https://iili.io/oTlLZ0P.jpg"), "https://iili.io/oTlLZ0P.md.jpg");
  assert.equal(thumbnailVariant("https://picimg.net/a.png"), undefined);
});

test("PRIVATE_URLS=block keeps user-supplied requests off private networks, redirects included", async () => {
  const { createHttp } = await import("../src/core/http.js");
  const net = await import("../src/core/net.js");
  const requested: string[] = [];
  const fetchImpl = async (input: string | URL) => {
    const url = String(input);
    requested.push(url);
    if (url.startsWith("https://bounce.example/")) {
      return new Response(null, { status: 302, headers: { location: "http://10.0.0.5:9696/api" } });
    }
    if (url.startsWith("https://hop.example/")) {
      return new Response(null, { status: 301, headers: { location: "https://pub.example/final" } });
    }
    return new Response("<rss/>", { status: 200 });
  };
  const http = createHttp(fetchImpl);
  net.setHostResolverForTests(async (host) => (host.startsWith("intranet.") ? ["192.168.1.20"] : ["203.0.113.7"]));
  try {
    net.setPrivateUrlPolicy("block");
    net.setTrustedHosts(["prowlarr.lan:9696"]);
    await assert.rejects(http.text("http://127.0.0.1:9117/api", { publicOnly: true }), /private address/);
    await assert.rejects(http.text("http://intranet.example/api", { publicOnly: true }), /private address/);
    await assert.rejects(http.text("https://bounce.example/api", { publicOnly: true }), /private address/);
    assert.ok(!requested.some((u) => u.includes("10.0.0.5")), "the private redirect target is never requested");
    const followed = await http.text("https://hop.example/start", { publicOnly: true });
    assert.equal(followed.body, "<rss/>");
    assert.ok(requested.includes("https://pub.example/final"), "public redirects are followed");
    net.setHostResolverForTests(async () => ["192.168.1.30"]);
    assert.equal(
      (await http.text("http://prowlarr.lan:9696/api", { publicOnly: true })).body,
      "<rss/>",
      "operator hosts are trusted",
    );
    await assert.rejects(
      http.text("http://prowlarr.lan:6379/", { publicOnly: true }),
      /private address/,
      "only the operator's exact host and port are trusted, not every port on it",
    );
    assert.equal((await http.text("http://intranet.example/x")).body, "<rss/>", "only publicOnly requests are checked");
    net.setPrivateUrlPolicy("allow");
    assert.equal(
      (await http.text("http://127.0.0.1:9117/api", { publicOnly: true })).body,
      "<rss/>",
      "allow is the default",
    );
    assert.equal(net.privateUrlPolicyFromEnv("block"), "block");
    assert.equal(net.privateUrlPolicyFromEnv(undefined), "allow");
  } finally {
    net.setPrivateUrlPolicy("allow");
    net.setTrustedHosts([]);
    net.setHostResolverForTests();
  }
});

test("credentials inside addresses are masked on encrypted links and only restored to the same address", async () => {
  const { maskSecrets, maskUrlSecrets, restoreSecrets, SECRET_MASK } = await import("../src/core/sealed-config.js");
  const original = {
    v: 1,
    torznab: [{ name: "Tracker", url: "https://tracker.example/api?passkey=abc123&cat=2000", key: "k1" }],
    newznab: [{ name: "Box", url: "https://user:hunter2@nzb.example/api", key: "k2" }],
    files: { feeds: [{ name: "Feed", url: "https://feeds.example/rss?token=tok9&q=x" }] },
  };
  const masked = maskSecrets(original);
  const shown = JSON.stringify(masked);
  for (const secret of ["abc123", "hunter2", "tok9", "k1", "k2"])
    assert.ok(!shown.includes(secret), `${secret} leaked`);
  assert.equal(masked.torznab[0]?.url, `https://tracker.example/api?passkey=${SECRET_MASK}&cat=2000`);
  assert.equal(maskUrlSecrets("https://plain.example/rss?q=1"), "https://plain.example/rss?q=1", "nothing to hide");

  // Saved unchanged: every real value comes back.
  assert.deepEqual(restoreSecrets(masked, original), original);

  // The address was pointed elsewhere: the masked parts and the key are dropped, never forwarded.
  const edited = structuredClone(masked);
  if (edited.torznab[0]) edited.torznab[0].url = `https://evil.example/api?passkey=${SECRET_MASK}&cat=2000`;
  const restored = restoreSecrets(edited, original) as typeof original;
  assert.equal(restored.torznab[0]?.url, "https://evil.example/api?cat=2000");
  assert.equal(restored.torznab[0]?.key, undefined);
  assert.ok(!JSON.stringify(restored).includes(SECRET_MASK), "no placeholders survive");
  assert.ok(!JSON.stringify(restored.torznab).includes("abc123"));
});

test("autoplay stays on the same release: bingeGroup follows group, quality, source and codec", async () => {
  const { bingeGroup } = await import("../src/addon/stream.js");
  const e1 = { parsed: parseReleaseName("Severance.S02E01.1080p.ATVP.WEB-DL.DDP5.1.H.264-NTb.mkv") };
  const e2 = { parsed: parseReleaseName("Severance.S02E02.1080p.ATVP.WEB-DL.DDP5.1.H.264-NTb.mkv") };
  const other = { parsed: parseReleaseName("Severance.S02E02.1080p.WEB.h264-ETHEL.mkv") };
  assert.equal(bingeGroup("torrent", e1), bingeGroup("torrent", e2));
  assert.notEqual(bingeGroup("torrent", e2), bingeGroup("torrent", other));
  assert.match(bingeGroup("torrent", e1), /^quantum-torrent-1080p-.*ntb$/);
  assert.equal(bingeGroup("web", { parsed: parseReleaseName("Some Clip") }), "quantum-web-auto");
});

test("next-episode prefetch picks NZBs for Usenet services and torrents for the rest", async () => {
  const { choosePrefetch } = await import("../src/pipeline/prefetch.js");
  const provider = (id: string, torrent: boolean, usenet: boolean) =>
    ({ id, label: id, supportsTorrent: torrent, supportsUsenet: usenet, supportsCacheCheck: false }) as never;
  const nzb = candidate({
    title: "Show.S01E02.1080p.WEB.h264-GRP",
    protocol: "nzb",
    infoHash: undefined,
    key: "nzb:1",
  });
  const torrent = candidate({ title: "Show.S01E02.720p.WEB.h264-GRP", infoHash: "f".repeat(40), key: "t:1" });
  assert.equal(
    choosePrefetch([nzb, torrent], [provider("torbox", true, true)])?.key,
    "nzb:1",
    "Usenet first when ranked first",
  );
  assert.equal(
    choosePrefetch([nzb, torrent], [provider("realdebrid", true, false)])?.key,
    "t:1",
    "torrent-only services skip NZBs",
  );
  assert.equal(choosePrefetch([nzb], [provider("realdebrid", true, false)]), undefined);
});

test("subtitles come in the preferred languages first, keeping OpenSubtitles' order", async () => {
  const { sortSubtitles } = await import("../src/addon/subtitles.js");
  const subs = [
    { id: "1", lang: "eng" },
    { id: "2", lang: "fre" },
    { id: "3", lang: "spa" },
    { id: "4", lang: "fra" },
    { id: "5", lang: "eng" },
    { id: "6", lang: "pob" },
  ];
  assert.deepEqual(
    sortSubtitles(subs, ["fr", "pt"]).map((s) => s.id),
    ["2", "4", "6", "1", "3", "5"],
  );
  assert.deepEqual(
    sortSubtitles(subs, []).map((s) => s.id),
    ["1", "2", "3", "4", "5", "6"],
    "no preference, no change",
  );
});

test("audit 2: guarded redirects drop credentials off-origin; masked URL values can't be guessed", async () => {
  const { createHttp } = await import("../src/core/http.js");
  const net = await import("../src/core/net.js");
  const seen: Array<{ url: string; cookie: string | null; method: string }> = [];
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, cookie: new Headers(init?.headers).get("cookie"), method: init?.method ?? "GET" });
    if (url === "https://store.example/a") return new Response(null, { status: 302, headers: { location: "/b" } });
    if (url === "https://store.example/b")
      return new Response(null, { status: 302, headers: { location: "https://other.example/c" } });
    if (url === "https://form.example/post") return new Response(null, { status: 303, headers: { location: "/done" } });
    return new Response("ok");
  };
  net.setHostResolverForTests(async () => ["203.0.113.5"]);
  net.setPrivateUrlPolicy("block");
  try {
    const http = createHttp(fetchImpl);
    await http.text("https://store.example/a", { publicOnly: true, headers: { cookie: "accountToken=SECRET" } });
    assert.equal(
      seen.find((s) => s.url === "https://store.example/b")?.cookie,
      "accountToken=SECRET",
      "same origin keeps it",
    );
    assert.equal(seen.find((s) => s.url === "https://other.example/c")?.cookie, null, "another origin never gets it");
    await http.text("https://form.example/post", { publicOnly: true, method: "POST", body: "x=1" });
    assert.equal(seen.find((s) => s.url === "https://form.example/done")?.method, "GET", "303 continues as GET");
  } finally {
    net.setPrivateUrlPolicy("allow");
    net.setHostResolverForTests();
  }

  const { maskUrlSecrets, restoreSecrets, SECRET_MASK } = await import("../src/core/sealed-config.js");
  const original = { v: 1, newznab: [{ name: "Idx", url: "https://idx.example/api?uid=4821", key: "secret-key" }] };
  // Guessing the masked value: the unmasked guess is treated as a new address, so the key is not restored.
  const guess = restoreSecrets(
    { v: 1, newznab: [{ name: "Idx", url: "https://idx.example/api?uid=4821", key: SECRET_MASK }] },
    original,
  ) as typeof original;
  assert.equal(guess.newznab[0]?.key, undefined, "a correct guess confirms nothing");
  assert.equal(
    maskUrlSecrets("https://tracker.example/rss/0a1b2c3d4e5f60718293a4b5c6d7e8f9/feed?torrent_pass=zz"),
    `https://tracker.example/rss/${SECRET_MASK}/feed?torrent_pass=${SECRET_MASK}`,
  );
  assert.equal(
    maskUrlSecrets("https://idx.example/api/v2/search"),
    "https://idx.example/api/v2/search",
    "ordinary paths stay",
  );
});

test("audit 2: the API failover goes back to the primary after its window", async () => {
  const { createBaseFailover } = await import("../src/sources/torrent/common.js");
  let primaryUp = false;
  const asked: string[] = [];
  const http = {
    json: async (url: string) => {
      asked.push(new URL(url).host);
      if (url.startsWith("https://primary.example") && !primaryUp) throw new Error("down");
      return {};
    },
  } as never;
  const failover = createBaseFailover(["https://primary.example", "https://backup.example"]);
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    await failover.json({ http }, "/x", {});
    for (let i = 0; i < 5; i++) {
      now += 5 * 60_000;
      await failover.json({ http }, "/x", {});
    }
    primaryUp = true;
    asked.length = 0;
    now += 6 * 60_000;
    await failover.json({ http }, "/x", {});
    assert.equal(asked[0], "primary.example", "after 30 minutes the primary is tried again");
  } finally {
    Date.now = realNow;
  }
});

test("maxPerResolution caps streams per resolution after ranking", () => {
  const query = { type: "movie" as const, title: "The Matrix", year: 1999 };
  const list = [1, 2, 3].map((n) =>
    candidate({ title: `The.Matrix.1999.1080p.BluRay.x264-G${n}`, infoHash: String(n).repeat(40), seeders: 10 + n }),
  );
  const config = normalizeConfig({ filters: { maxPerResolution: 2 } });
  assert.equal(rankCandidates(list, query, config).length, 2);
  assert.equal(rankCandidates(list, query, normalizeConfig({})).length, 3);
});

test("ordinary searches drop adult candidates even when adult catalogs are enabled", () => {
  const config = normalizeConfig({ adult: { enabled: true } });
  const adult = candidate({
    title: "Up.and.Down.2026.XXX.1080p.WEB-GRP",
    infoHash: "e".repeat(40),
    seeders: 20,
  });
  assert.equal(
    rankCandidates([adult], { type: "movie", title: "Up and Down", year: 2026 }, config).length,
    0,
    "adult copies never leak into ordinary movies/series when showInMain is off",
  );
  assert.equal(
    rankCandidates([adult], { type: "movie", title: "Up and Down", year: 2026, adult: true }, config).length,
    1,
    "explicit adult searches still find them",
  );
});

test("excludeHdr drops HDR and Dolby Vision releases when configured", () => {
  const query = { type: "movie" as const, title: "The Matrix", year: 1999 };
  const hdr = candidate({
    title: "The.Matrix.1999.2160p.UHD.BluRay.HDR10+.x265-GRP",
    infoHash: "a".repeat(40),
    seeders: 10,
  });
  const sdr = candidate({ title: "The.Matrix.1999.1080p.BluRay.x264-GRP", infoHash: "b".repeat(40), seeders: 10 });
  const config = normalizeConfig({ filters: { excludeHdr: true } });
  assert.deepEqual(
    rankCandidates([hdr, sdr], query, config).map((entry) => entry.infoHash),
    ["b".repeat(40)],
  );
  assert.equal(rankCandidates([hdr, sdr], query, normalizeConfig({})).length, 2);
});

test("torrents/magnets and NZBs rank ahead of web or tube links", () => {
  const parsed = parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GRP");
  const base = { title: "The.Matrix.1999.1080p.BluRay.x264-GRP", parsed, sourceId: "test", sourceLabel: "Test" };
  const web = {
    ...base,
    key: "web",
    protocol: "web" as const,
    webUrl: "https://example.com/clip.mp4",
    direct: true,
    size: 1_500_000_000,
  };
  const nzb = {
    ...base,
    key: "nzb",
    protocol: "nzb" as const,
    nzbUrl: "https://nzb.example/x.nzb",
    size: 2_000_000_000,
  };
  const torrent = {
    ...base,
    key: "torrent",
    protocol: "torrent" as const,
    infoHash: "a".repeat(40),
    seeders: 100,
    size: 2_000_000_000,
  };
  const ranked = rankCandidates(
    [web, nzb, torrent],
    { type: "movie", title: "The Matrix", year: 1999 },
    normalizeConfig({}),
  );
  assert.equal(ranked.length, 3);
  assert.equal(ranked[2]?.protocol, "web", "web/tube/file links come after provider formats");
  assert.deepEqual(
    ranked
      .slice(0, 2)
      .map((candidate) => candidate.protocol)
      .sort(),
    ["nzb", "torrent"],
  );
});

test("unbounded filter limits are accepted and ranking stops slicing at zero", () => {
  const config = normalizeConfig({ filters: { maxResults: 0, maxPerSource: 0 } });
  const filters = resolveFilters(config);
  assert.equal(filters.maxResults, 0);
  assert.equal(filters.maxPerSource, 0);
  const candidates = [1, 2, 3].map((n) =>
    candidate({ title: `The.Matrix.1999.1080p.BluRay.x264-G${n}`, infoHash: String(n).repeat(40) }),
  );
  const ranked = rankCandidates(candidates, movieQuery, config);
  assert.equal(ranked.length, 3, "maxResults 0 means no cap");
  const capped = rankCandidates(candidates, movieQuery, normalizeConfig({ filters: { maxResults: 2 } }));
  assert.equal(capped.length, 2);
});

test("stopword-only titles such as From still score releases", () => {
  const release = candidate({
    title: "From.2022.S01E01.1080p.WEB.h264-GRP",
    infoHash: "9".repeat(40),
  });
  const result = scoreCandidate(release, {
    type: "series",
    title: "From",
    year: 2022,
    season: 1,
    episode: 1,
    imdbId: "tt9813792",
    altTitles: ["فروم", "الفخ", "مِن"],
  });
  assert.equal(result.rejected, false, JSON.stringify(result));
  assert.ok(result.coverage > 0.9);
  const unrelated = candidate({
    title: "How.To.Get.To.Heaven.From.Belfast.S01E01.1080p.WEB-DL",
    infoHash: "8".repeat(40),
  });
  const wrong = scoreCandidate(unrelated, {
    type: "series",
    title: "From",
    year: 2022,
    season: 1,
    episode: 1,
    imdbId: "tt9813792",
  });
  assert.equal(wrong.rejected, true, "a generic word later in another title is not a match");
});

test("auto-cache queues a few uncached releases once and marks them as warming", async () => {
  const { scheduleWarmCache, resetWarmCacheForTests } = await import("../src/debrid/warm.js");
  resetWarmCacheForTests();
  const asked: string[] = [];
  const http = {
    json: async (url: string) => {
      asked.push(new URL(url).pathname);
      return { success: true, data: { torrent_id: 7 } };
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const config = normalizeConfig({
    debrid: { torbox: "TBKEY" },
    playback: { autoCache: true, autoCacheLimit: 2 },
  });
  const context = { http, logger, baseUrl: "https://qntm.sh" };
  const uncached = (n: number) =>
    candidate({ title: `The.Matrix.1999.1080p.BluRay.x264-G${n}`, infoHash: String(n).repeat(40) });
  const cached = candidate({
    title: "The.Matrix.1999.2160p.BluRay.x265-G0",
    infoHash: "c".repeat(40),
    cachedBy: ["torbox"],
  });
  const batch = [cached, uncached(1), uncached(2), uncached(3)];
  const disabledByDefault = normalizeConfig({ debrid: { torbox: "TBKEY" } });
  assert.equal(scheduleWarmCache(disabledByDefault, batch, context), 0, "auto-cache is opt-in and off by default");
  assert.equal(scheduleWarmCache(config, batch, context), 2);
  assert.equal(cached.warming, undefined, "an already-cached release is not sent again");
  assert.equal(batch.filter((item) => item.warming).length, 2);
  assert.equal(
    scheduleWarmCache(config, batch, context),
    1,
    "a later search catches up on the releases the first one did not reach",
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(
    asked.some((path) => path.includes("asynccreatetorrent")),
    "a queued release reaches the provider",
  );
});

test("every attached provider's cache check covers all candidates, not just the first batch", async () => {
  const { providerFor } = await import("../src/debrid/index.js");
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const hashes = Array.from({ length: 105 }, (_, i) => i.toString(16).padStart(40, "0"));
  const calls: string[] = [];
  const http = {
    json: async (url: string, opts?: { body?: string }) => {
      calls.push(url);
      if (url.includes("real-debrid")) {
        const batch = decodeURIComponent(url.split("/torrents/instantAvailability/")[1] ?? "").split("/");
        return Object.fromEntries(
          batch.map((hash) => [hash, { rd: [{ 1: { filename: "Scene.mp4", filesize: 100 } }] }]),
        );
      }
      if (url.includes("alldebrid")) {
        const magnets = [...new URLSearchParams(opts?.body ?? "").getAll("magnets[]")];
        return { status: "success", data: { magnets: magnets.map((hash) => ({ hash, instant: true })) } };
      }
      if (url.includes("offcloud.com/api/cache/info")) {
        const body = JSON.parse(opts?.body ?? "{}") as { urls?: string[] };
        return (body.urls ?? []).map(() => true);
      }
      if (url.includes("premiumize.me/api/cache/check")) {
        const count = [...new URL(url).searchParams.getAll("items[]")].length;
        return { status: "success", response: Array.from({ length: count }, () => true) };
      }
      if (url.includes("debrid-link.com/api/v2/seedbox/cached/")) {
        const batch = decodeURIComponent(url.split("/seedbox/cached/")[1] ?? "").split(",");
        return { success: true, value: Object.fromEntries(batch.map((hash) => [hash.toUpperCase(), true])) };
      }
      return {};
    },
  } as never;
  const ctx = { http, logger, key: "KEY", baseUrl: "https://qntm.sh" } as never;
  for (const id of ["realdebrid", "alldebrid", "offcloud", "premiumize", "debridlink"] as const) {
    calls.length = 0;
    const result = await providerFor(id).checkCached(hashes, ctx);
    assert.equal(result.size, hashes.length, `${id} checks every candidate`);
    assert.equal(result.get(hashes[104]!)?.cached, true, `${id} kept the last batch`);
    const cacheCalls = calls.filter((url) => !url.includes("/torrents?") && !url.includes("/seedbox/list"));
    assert.ok(cacheCalls.length >= (id === "debridlink" ? 6 : 2), `${id} batched the hash list`);
  }
});

test("repeated cache checks are memoized per provider account", async () => {
  const { checkCachedForCandidates, createDebridProviders, resetCacheCheckMemoForTests } = await import(
    "../src/debrid/index.js"
  );
  resetCacheCheckMemoForTests();
  let calls = 0;
  const hash = "9".repeat(40);
  const http = {
    json: async (url: string) => {
      if (url.includes("/torrents/instantAvailability/")) {
        calls += 1;
        return { [hash]: { rd: [{ 1: { filename: "Scene.mp4", filesize: 100 } }] } };
      }
      return {};
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const config = normalizeConfig({ debrid: { realdebrid: "MEMO-KEY" } });
  const providers = createDebridProviders(config);
  const ctx = { http, logger, key: "", baseUrl: "https://qntm.sh" };
  const first = candidate({ title: "Scene.2024.1080p.mkv", infoHash: hash });
  await checkCachedForCandidates([first], providers, config, ctx, 3_000);
  const second = candidate({ title: "Scene.2024.1080p.mkv", infoHash: hash });
  await checkCachedForCandidates([second], providers, config, ctx, 3_000);
  assert.equal(calls, 1, "second search reuses the memoized cache answer");
  assert.deepEqual(first.cachedBy, ["realdebrid"]);
  assert.deepEqual(second.cachedBy, ["realdebrid"]);

  const otherConfig = normalizeConfig({ debrid: { realdebrid: "OTHER-MEMO-KEY" } });
  const third = candidate({ title: "Scene.2024.1080p.mkv", infoHash: hash });
  await checkCachedForCandidates([third], createDebridProviders(otherConfig), otherConfig, ctx, 3_000);
  assert.equal(calls, 2, "another account is never served from someone else's cache");
});

test("resolving a torrent asks the attached providers' cache first and tries a cached one first", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const hash = "e".repeat(40);
  const seen: string[] = [];
  const http = {
    json: async (url: string) => {
      seen.push(url);
      if (url.includes("torbox.app")) {
        if (url.includes("/torrents/checkcached")) return { success: true, data: [] };
        throw new Error("TorBox resolve should not be reached: Real-Debrid has it cached");
      }
      if (url.includes("/torrents/instantAvailability/")) {
        return { [hash]: { rd: [{ 1: { filename: "Scene.mp4", filesize: 123 } }] } };
      }
      if (url.includes("/torrents?limit=100")) return [];
      if (url.includes("/torrents/addMagnet")) return { id: "RD1" };
      if (url.includes("/torrents/selectFiles/")) return {};
      if (url.includes("/torrents/info/")) {
        return {
          id: "RD1",
          hash,
          status: "downloaded",
          files: [{ id: 1, path: "/Scene.mp4", bytes: 123, selected: 1 }],
          links: ["https://rd.example/link"],
        };
      }
      if (url.includes("/unrestrict/link")) {
        return { download: "https://cdn.rd.example/Scene.mp4", filename: "Scene.mp4", filesize: 123 };
      }
      return {};
    },
  } as never;
  const config = normalizeConfig({
    debrid: { torbox: "TB-TEST-KEY", realdebrid: "RD-TEST-KEY" },
    debridOrder: ["torbox", "realdebrid"],
  });
  const candidate = {
    key: `t:${hash}`,
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    parsed: parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GRP"),
    protocol: "torrent" as const,
    sourceId: "test",
    sourceLabel: "Test",
    infoHash: hash,
  };
  const resolved = await resolveCandidate(
    config,
    candidate,
    { type: "movie", title: "The Matrix", year: 1999 },
    { http, logger: logger as never, baseUrl: "https://qntm.sh" },
  );
  assert.equal(resolved.provider, "realdebrid");
  assert.equal(resolved.url, "https://cdn.rd.example/Scene.mp4");
  assert.ok(candidate.cachedBy?.includes("realdebrid"), "cache status learned at play time");
  assert.ok(!seen.some((url) => url.includes("/torrents/mylist")), "TorBox was not asked to download it");
});

test("multiple cached providers race so a stalled account cannot block playback", async () => {
  const { resolveCandidate } = await import("../src/pipeline/resolve.js");
  const { resetRealDebridCachesForTests } = await import("../src/debrid/realdebrid.js");
  const { resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  resetRealDebridCachesForTests();
  resetTorboxCachesForTests();
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const hash = "d".repeat(40);
  const http = {
    json: async (url: string) => {
      if (url.includes("torbox.app")) return new Promise(() => {}); // stalled account
      if (url.includes("/torrents?limit=100")) return [];
      if (url.includes("/torrents/addMagnet")) return { id: "RD-RACE" };
      if (url.includes("/torrents/selectFiles/")) return {};
      if (url.includes("/torrents/info/")) {
        return {
          id: "RD-RACE",
          hash,
          status: "downloaded",
          files: [{ id: 1, path: "/Scene.mp4", bytes: 123, selected: 1 }],
          links: ["https://rd.example/race-link"],
        };
      }
      if (url.includes("/unrestrict/link")) {
        return { download: "https://cdn.rd.example/race.mp4", filename: "Scene.mp4", filesize: 123 };
      }
      return {};
    },
  } as never;
  const config = normalizeConfig({
    debrid: { torbox: "RACE-TB", realdebrid: "RACE-RD" },
    debridOrder: ["torbox", "realdebrid"],
  });
  const started = Date.now();
  const resolved = await resolveCandidate(
    config,
    {
      key: `t:${hash}`,
      title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
      parsed: parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GRP"),
      protocol: "torrent" as const,
      sourceId: "test",
      sourceLabel: "Test",
      infoHash: hash,
      cachedBy: ["torbox", "realdebrid"],
    },
    { type: "movie", title: "The Matrix", year: 1999 },
    { http, logger: logger as never, baseUrl: "https://qntm.sh" },
  );
  assert.equal(resolved.provider, "realdebrid");
  assert.equal(resolved.url, "https://cdn.rd.example/race.mp4");
  assert.ok(Date.now() - started < 2_000, "fast cached account wins without waiting on the stalled one");
});

test("TorBox cache checks retry rate limits and return cached files", async () => {
  const { torboxProvider, resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  const { HttpError } = await import("../src/core/http.js");
  resetTorboxCachesForTests();
  const hash = "ab".repeat(20);
  let calls = 0;
  const http = {
    json: async (url: string) => {
      calls += 1;
      if (calls === 1) throw new HttpError("HTTP 429", 429, "", url, new Headers({ "retry-after": "0" }));
      return {
        success: true,
        data: [{ hash: hash.toUpperCase(), files: [{ id: 1, name: "Matrix.1999.1080p.mkv", size: 1234 }] }],
      };
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const map = await torboxProvider.checkCached([hash], { http, logger, key: "TBKEY", baseUrl: "https://qntm.sh" });
  assert.equal(calls, 2, "429 is retried once");
  assert.equal(map.get(hash)?.cached, true);
  assert.equal(map.get(hash)?.files?.[0]?.id, 1);
});

test("TorBox does not add a torrent twice when the cached-only add rejects the key", async () => {
  const { torboxProvider, resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  const { HttpError } = await import("../src/core/http.js");
  resetTorboxCachesForTests();
  const calls: string[] = [];
  const http = {
    json: async (url: string) => {
      calls.push(url);
      if (url.includes("/torrents/mylist")) return { success: true, data: [] };
      if (url.includes("/torrents/createtorrent")) {
        throw new HttpError("HTTP 401", 401, "bad key", url, new Headers());
      }
      return {};
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const hash = "c".repeat(40);
  const candidate = {
    key: `t:${hash}`,
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    parsed: parseReleaseName("The.Matrix.1999.1080p.BluRay.x264-GRP"),
    protocol: "torrent" as const,
    sourceId: "test",
    sourceLabel: "Test",
    infoHash: hash,
  };
  await assert.rejects(
    torboxProvider.resolve(
      candidate,
      { type: "movie", title: "The Matrix" },
      { http, logger, key: "bad", baseUrl: "https://qntm.sh" },
      { timeoutMs: 5_000 },
    ),
    /HTTP 401/,
  );
  assert.equal(calls.filter((url) => url.includes("/torrents/createtorrent")).length, 1);
});

test("TorBox web downloads send application/x-www-form-urlencoded", async () => {
  const { webDownloadLink, resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  resetTorboxCachesForTests();
  let createdBody: unknown;
  const http = {
    json: async (url: string, opts?: { body?: unknown }) => {
      if (url.includes("/webdl/createwebdownload")) {
        createdBody = opts?.body;
        return { success: true, data: { webdownload_id: 9 } };
      }
      if (url.includes("/webdl/mylist")) {
        return {
          success: true,
          data: { download_present: true, files: [{ id: 3, name: "Scene.1080p.mp4", size: 4321 }] },
        };
      }
      if (url.includes("/webdl/requestdl")) return { success: true, data: "https://cdn.torbox.example/Scene.mp4" };
      return {};
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const resolved = await webDownloadLink(
    { http, logger, key: "TB", baseUrl: "https://qntm.sh" },
    "https://gofile.io/d/x",
    5_000,
  );
  assert.ok(createdBody instanceof URLSearchParams, "form fields are urlencoded");
  assert.equal(createdBody.get("link"), "https://gofile.io/d/x");
  assert.equal(resolved?.url, "https://cdn.torbox.example/Scene.mp4");
  assert.equal(resolved?.provider, "torbox");
});

test("auto-cache hands a release to the attached providers that do not have it cached yet", async () => {
  const { scheduleWarmCache, resetWarmCacheForTests } = await import("../src/debrid/warm.js");
  resetWarmCacheForTests();
  const asked: string[] = [];
  const http = {
    json: async (url: string) => {
      const path = new URL(url).pathname;
      asked.push(path);
      if (path.includes("addMagnet")) return { id: "RD1" };
      if (path.includes("selectFiles")) return {};
      if (path.includes("asynccreatetorrent")) return { success: true, data: { torrent_id: 7 } };
      return [];
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const config = normalizeConfig({
    debrid: { torbox: "TBKEY", realdebrid: "RDKEY" },
    playback: { autoCache: true, autoCacheLimit: 1 },
  });
  const batch = [
    candidate({
      title: "The.Matrix.1999.1080p.BluRay.x264-G1",
      infoHash: "4".repeat(40),
      cachedBy: ["torbox"],
    }),
  ];
  assert.equal(scheduleWarmCache(config, batch, { http, logger, baseUrl: "https://qntm.sh" }), 1);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.ok(
    asked.some((path) => path.includes("addMagnet")),
    "Real-Debrid receives the release",
  );
  assert.ok(!asked.some((path) => path.includes("asynccreatetorrent")), "TorBox already has it cached");
});

test("auto-cache stays off when the user asked for cached results only", async () => {
  const { scheduleWarmCache, resetWarmCacheForTests } = await import("../src/debrid/warm.js");
  resetWarmCacheForTests();
  const config = normalizeConfig({
    debrid: { torbox: "TBKEY" },
    filters: { requireCached: true },
    playback: { autoCache: true },
  });
  const batch = [candidate({ title: "The.Matrix.1999.1080p.BluRay.x264-G1", infoHash: "1".repeat(40) })];
  const queued = scheduleWarmCache(config, batch, {
    http: { json: async () => ({ success: true, data: {} }) } as never,
    logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    baseUrl: "https://qntm.sh",
  });
  assert.equal(queued, 0);
  assert.equal(batch[0]?.warming, undefined);
});

test("auto-cache warms every configured debrid account, not just the first", async () => {
  const { scheduleWarmCache, resetWarmCacheForTests } = await import("../src/debrid/warm.js");
  resetWarmCacheForTests();
  const asked: string[] = [];
  const http = {
    json: async (url: string) => {
      const path = new URL(url).pathname;
      asked.push(path);
      if (path.includes("addMagnet")) return { id: "RD1" };
      if (path.includes("selectFiles")) return {};
      if (path.includes("asynccreatetorrent")) return { success: true, data: { torrent_id: 7 } };
      return [];
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const config = normalizeConfig({
    debrid: { torbox: "TBKEY", realdebrid: "RDKEY" },
    playback: { autoCache: true, autoCacheLimit: 1 },
  });
  const batch = [candidate({ title: "The.Matrix.1999.1080p.BluRay.x264-G1", infoHash: "1".repeat(40) })];
  assert.equal(scheduleWarmCache(config, batch, { http, logger, baseUrl: "https://qntm.sh" }), 1);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.ok(
    asked.some((path) => path.includes("asynccreatetorrent")),
    "TorBox warm call sent",
  );
  assert.ok(
    asked.some((path) => path.includes("addMagnet")),
    "Real-Debrid warm call sent",
  );
});

test("a failed auto-cache hand-off is retried on a later search", async () => {
  const { scheduleWarmCache, resetWarmCacheForTests } = await import("../src/debrid/warm.js");
  resetWarmCacheForTests();
  let fail = true;
  const asked: string[] = [];
  const http = {
    json: async (url: string) => {
      asked.push(new URL(url).pathname);
      if (fail) throw new Error("rate limited");
      return [];
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const config = normalizeConfig({
    debrid: { realdebrid: "RDKEY" },
    playback: { autoCache: true, autoCacheLimit: 1 },
  });
  const batch = [candidate({ title: "The.Matrix.1999.1080p.BluRay.x264-G1", infoHash: "2".repeat(40) })];
  const context = { http, logger, baseUrl: "https://qntm.sh" };
  assert.equal(scheduleWarmCache(config, batch, context), 1);
  await new Promise((resolve) => setTimeout(resolve, 350));
  const before = asked.length;
  fail = false;
  assert.equal(
    scheduleWarmCache(
      config,
      batch.map((item) => ({ ...item, warming: undefined })),
      context,
    ),
    1,
    "the failed release can be queued again",
  );
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(asked.length > before, "the retry actually reaches the provider");
});

test("auto-cache warms NZBs on Usenet-capable attached accounts", async () => {
  const { scheduleWarmCache, resetWarmCacheForTests } = await import("../src/debrid/warm.js");
  resetWarmCacheForTests();
  const asked: string[] = [];
  const http = {
    json: async (url: string) => {
      const path = new URL(url).pathname;
      asked.push(path);
      if (path.includes("/api/cloud")) return { requestId: "oc-1" };
      return {};
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const config = normalizeConfig({
    debrid: { realdebrid: "RDKEY", offcloud: "OCKEY" },
    playback: { autoCache: true, autoCacheLimit: 1 },
  });
  const nzb = candidate({
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    protocol: "nzb",
    infoHash: undefined,
    key: "nzb:matrix",
    nzbUrl: "https://nzb.example/matrix.nzb",
  });
  assert.equal(scheduleWarmCache(config, [nzb], { http, logger, baseUrl: "https://qntm.sh" }), 1);
  assert.equal(nzb.warming, true);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(
    asked.some((path) => path.includes("/api/cloud")),
    "Offcloud receives the NZB",
  );
  assert.ok(!asked.some((path) => path.includes("real-debrid")), "Torrent-only providers skip NZBs");
});

test("opt-in debrid library items join stream searches as cached releases", async () => {
  const { libraryCandidates, resetLibrarySearchCacheForTests } = await import("../src/debrid/library.js");
  resetLibrarySearchCacheForTests();
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const hash = "a".repeat(40);
  const other = "b".repeat(40);
  const http = {
    json: async (url: string) => {
      if (url.includes("real-debrid.com") && url.includes("/torrents?limit=100")) {
        return [
          { id: "1", status: "downloaded", filename: "The.Matrix.1999.1080p.BluRay.x264-GRP.mkv", hash },
          { id: "2", status: "downloaded", filename: "Completely.Other.Film.2020.1080p.mkv", hash: other },
        ];
      }
      return [];
    },
  } as never;
  const config = normalizeConfig({ library: true, debrid: { realdebrid: "RD-LIB-TEST" } });
  const found = await libraryCandidates(
    config,
    { type: "movie", title: "The Matrix", year: 1999 },
    { http, logger: logger as never, baseUrl: "https://qntm.sh" },
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.infoHash, hash);
  assert.equal(found[0]?.protocol, "torrent");
  assert.deepEqual(found[0]?.cachedBy, ["realdebrid"]);
  assert.match(found[0]?.sourceLabel ?? "", /library/i);
  const optOut = normalizeConfig({ debrid: { realdebrid: "RD-LIB-TEST" } });
  assert.equal(
    (
      await libraryCandidates(
        optOut,
        { type: "movie", title: "The Matrix" },
        { http, logger: logger as never, baseUrl: "https://qntm.sh" },
      )
    ).length,
    0,
    "library search stays opt-in",
  );
  resetLibrarySearchCacheForTests();
});

test("debrid library fallback matches season packs to the requested episode", async () => {
  const { libraryCandidates, resetLibrarySearchCacheForTests } = await import("../src/debrid/library.js");
  const { resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  resetLibrarySearchCacheForTests();
  resetTorboxCachesForTests();
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const fullPack = "c".repeat(40);
  const partialPack = "d".repeat(40);
  const files = (episodes: number[]) => ({
    id: 1,
    name: "[ArabP2P].Tale.Nazel.El.Hob.Elli.Kan.S01.720p.SHAHID.WEB-DL",
    hash: fullPack,
    download_state: "cached",
    download_present: true,
    files: episodes.map((episode) => ({
      id: episode,
      name: `[ArabP2P].Tale.Nazel.El.Hob.Elli.Kan.S01E${String(episode).padStart(2, "0")}.720p.SHAHID.WEB-DL.mp4`,
      size: 400_000_000,
    })),
  });
  const http = {
    json: async (url: string) => {
      if (!url.includes("api.torbox.app")) return [];
      if (url.includes("/torrents/mylist")) {
        return {
          success: true,
          data: [
            files([1, 2, 3, 4]),
            {
              ...files([1, 2]),
              hash: partialPack,
              name: "Tale.Nazel.S01.1080p.SHAHID.WEB-DL",
              files: [1, 2].map((episode) => ({
                id: episode,
                name: `Tale.Nazel.S01E${String(episode).padStart(2, "0")}.1080p.SHAHID.WEB-DL.mkv`,
                size: 1_000_000_000,
              })),
            },
          ],
        };
      }
      return [];
    },
  } as never;
  const query = {
    type: "series" as const,
    title: "Up and Down",
    season: 1,
    episode: 3,
    altTitles: ["طالع نازل", "Tale' Nazel"],
  };
  const config = normalizeConfig({ debrid: { torbox: "TB-LIB-FALLBACK" } });
  const found = await libraryCandidates(
    config,
    query,
    { http, logger: logger as never, baseUrl: "https://qntm.sh" },
    {
      fallback: true,
    },
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]?.infoHash, fullPack);
  assert.match(found[0]?.title ?? "", /S01E03/);
  assert.deepEqual(found[0]?.cachedBy, ["torbox"]);
  assert.equal(
    (await libraryCandidates(config, query, { http, logger: logger as never, baseUrl: "https://qntm.sh" })).length,
    0,
    "catalog listings still require the library opt-in",
  );
  resetLibrarySearchCacheForTests();
  resetTorboxCachesForTests();
});

test("TorBox accepts file id 0 when resolving a cached episode", async () => {
  const { torboxProvider, resetTorboxCachesForTests } = await import("../src/debrid/torbox.js");
  resetTorboxCachesForTests();
  const hash = "e".repeat(40);
  const requested: string[] = [];
  const http = {
    json: async (url: string) => {
      requested.push(url);
      if (url.includes("/torrents/mylist")) {
        return {
          success: true,
          data: [
            {
              id: 7,
              name: "Tale.Nazel.S01.720p.SHAHID.WEB-DL",
              hash,
              download_state: "cached",
              download_present: true,
              files: [
                {
                  id: 0,
                  name: "Tale.Nazel.S01E10.720p.SHAHID.WEB-DL.mp4",
                  size: 490_000_000,
                },
              ],
            },
          ],
        };
      }
      if (url.includes("/torrents/requestdl")) return { success: true, data: "https://cdn.torbox.example/ep10.mp4" };
      return {};
    },
  } as never;
  const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
  const resolved = await torboxProvider.resolve(
    {
      key: `t:${hash}`,
      title: "Tale.Nazel.S01.720p.SHAHID.WEB-DL",
      parsed: parseReleaseName("Tale.Nazel.S01.720p.SHAHID.WEB-DL"),
      protocol: "torrent",
      sourceId: "library",
      sourceLabel: "TorBox library",
      infoHash: hash,
      cachedBy: ["torbox"],
    },
    { type: "series", title: "Up and Down", season: 1, episode: 10 },
    { http, logger, key: "TBKEY", baseUrl: "https://qntm.sh" },
    { timeoutMs: 5_000 },
  );
  assert.equal(resolved.url, "https://cdn.torbox.example/ep10.mp4");
  assert.match(resolved.filename ?? "", /S01E10/);
  assert.ok(requested.some((url) => url.includes("/torrents/requestdl") && url.includes("file_id=0")));
  resetTorboxCachesForTests();
});

test("the configure page exposes the auto-cache limit setting with its privacy note", async () => {
  const { configurePage } = await import("../src/server/pages.js");
  const html = configurePage(normalizeConfig({}), "https://qntm.sh");
  assert.ok(html.includes('id="autoCacheLimit"'));
  assert.match(html, /nothing is stored on the Quantum server/i);
  assert.ok(!/id="autoCache"[^>]*checked/.test(html), "auto-cache is opt-in");
  assert.ok(!/id="prefetchNext"[^>]*checked/.test(html), "next-episode prefetch is opt-in");
  const defaults = resolvePlayback(normalizeConfig({}));
  assert.equal(defaults.autoCache, false);
  assert.equal(defaults.prefetchNext, false);
  const script = readFileSync(new URL("../assets/configure.js", import.meta.url), "utf8");
  assert.ok(script.includes("autoCacheLimit"), "configure.js serializes the limit");
  const roundTrip = decodeConfig(
    encodeConfig(normalizeConfig({ debrid: { torbox: "TBKEY" }, playback: { autoCache: false, autoCacheLimit: 0 } })),
  );
  assert.equal(roundTrip.playback?.autoCache, false);
  assert.equal(roundTrip.playback?.autoCacheLimit, 0, "0 turns auto-cache off and survives the link");
});
