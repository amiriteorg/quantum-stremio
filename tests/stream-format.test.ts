import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeConfig, encodeConfig, normalizeConfig } from "../src/core/config.js";
import type { Candidate, SearchQuery } from "../src/core/types.js";
import { detectPlatform, parseReleaseName } from "../src/core/title.js";
import { formatStreamText } from "../src/addon/stream-format.js";
import { configurePage } from "../src/server/pages.js";

const query: SearchQuery = { type: "movie", title: "The Matrix", year: 1999 };

function matrix(): Candidate {
  return {
    key: `t:${"f".repeat(40)}`,
    title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
    parsed: {
      title: "The.Matrix.1999.1080p.BluRay.x264-GRP",
      cleanTitle: "The Matrix",
      year: 1999,
      quality: "1080p",
      source: "BluRay",
      codec: "x264",
      group: "GRP",
    },
    protocol: "torrent",
    sourceId: "apibay",
    sourceLabel: "TPB",
    infoHash: "f".repeat(40),
    size: 2_000_000_000,
    seeders: 500,
    cachedBy: ["torbox"],
  };
}

test("the built-in English stream template renders an AIOStreams-style name and description", () => {
  const config = normalizeConfig({ debrid: { torbox: "TB" } });
  const out = formatStreamText(config, query, "movie", matrix(), "Quantum 1080p", "old");
  assert.match(out.name, /🚀 FHD/);
  assert.match(out.name, /⚡ Ready/);
  assert.match(out.name, /🧩 Quantum/);
  assert.match(out.name, /🛰 TB/);
  assert.match(out.title, /Quality: Bluray/);
  assert.match(out.title, /Source: Quantum/);
  assert.match(out.title, /GRP/);
  assert.match(out.title, /TPB/);
  assert.ok(!/[\u0600-\u06ff]/.test(`${out.name}\n${out.title}`), "default template labels stay English");
});

test("custom stream templates from Configure override the built-in layout", () => {
  const config = normalizeConfig({
    streamNameTemplate: "TEST {stream.resolution} {?· {stream.encode}?}",
    streamDescriptionTemplate:
      '{stream.quality} · {stream.size::sbytes} · {stream.seeders::>0["⇄ {stream.seeders}"||""]}',
  });
  const out = formatStreamText(config, query, "movie", matrix(), "Quantum 1080p", "old");
  assert.equal(out.name, "TEST 1080p · AVC");
  assert.match(out.title, /^Bluray · 2 GB · ⇄ 500$/);
});

test("NZB cards carry the Usenet badge instead of a debrid provider badge", () => {
  const nzb: Candidate = {
    key: "nzb:1",
    title: "Cairo.Station.1958.1080p.AMZN.WEB-DL.DDP2.0.H.264-TEPES.mkv",
    parsed: {
      title: "Cairo.Station.1958.1080p.AMZN.WEB-DL.DDP2.0.H.264-TEPES.mkv",
      cleanTitle: "Cairo Station",
      year: 1958,
      quality: "1080p",
      source: "Web-dl",
      codec: "AVC",
      group: "TEPES",
    },
    protocol: "nzb",
    sourceId: "newznab",
    sourceLabel: "NZB/nzbatlas",
    nzbUrl: "https://nzbatlas.com/getnzb/example.nzb",
    size: 6_306_627_882,
  };
  const config = normalizeConfig({ debrid: { realdebrid: "RD", torbox: "TB" } });
  const out = formatStreamText(
    config,
    { type: "movie", title: "Cairo Station", year: 1958 },
    "movie",
    nzb,
    "Quantum 1080p",
    "old",
  );
  assert.match(out.name, /🛰 Usenet/, "the NZB card carries the Usenet badge");
  assert.ok(!/🛰 (?:RD|TB|OC)/.test(out.name), "the NZB card does not pretend to come from a debrid provider");

  const withEasynews = normalizeConfig({ easynews: { username: "me", password: "secret" } });
  const easyOut = formatStreamText(
    withEasynews,
    { type: "movie", title: "Cairo Station", year: 1958 },
    "movie",
    nzb,
    "Quantum 1080p",
    "old",
  );
  assert.match(easyOut.name, /🛰 Easynews/, "an Easynews-backed NZB card names Easynews");
  assert.ok(!/🛰 (?:RD|TB|OC)/.test(easyOut.name));
});

test("streaming platform tags are parsed from release names and exposed to stream templates", () => {
  assert.equal(parseReleaseName("El.Gawahergy.2026.1080p.SHAHID.WEB-DL.AAC2.0.H.264-GROUP.mkv").platform, "Shahid");
  assert.equal(parseReleaseName("[Yango] Series.Name.S01E01.1080p.WEB-DL").platform, "Yango");
  assert.equal(parseReleaseName("Film.Name.2025.1080p.WATCHIT.WEB-DL").platform, "Watch It");
  assert.equal(parseReleaseName("Film.Name.2025.1080p.OSN.WEB-DL").platform, "OSN");
  assert.equal(parseReleaseName("Film.Name.2025.1080p.NF.WEB-DL").platform, "Netflix");
  assert.equal(detectPlatform("فيلم.شاهد.2025.1080p"), "Shahid");
  assert.equal(parseReleaseName("Film.Name.2025.1080p.WEB-DL").platform, undefined);
  const withPlatform = parseReleaseName("El.Gawahergy.2026.1080p.SHAHID.WEB-DL.AAC2.0.H.264-GROUP.mkv");
  const withoutPlatform = parseReleaseName("El.Gawahergy.2026.1080p.WEB-DL.AAC2.0.H.264-GROUP.mkv");
  assert.ok(!/shahid/i.test(withPlatform.cleanTitle), "the platform tag is stripped from the clean title");
  assert.equal(withPlatform.cleanTitle, withoutPlatform.cleanTitle);

  const candidate = matrix();
  candidate.title = "El.Gawahergy.2026.1080p.SHAHID.WEB-DL.x264-GRP";
  candidate.parsed = parseReleaseName(candidate.title);
  const config = normalizeConfig({
    streamNameTemplate: "{stream.platform}",
    streamDescriptionTemplate: "{stream.platform} | {stream.title}",
  });
  const out = formatStreamText(config, query, "movie", candidate, "Quantum 1080p", "old");
  assert.equal(out.name, "Shahid");
  assert.equal(out.title, "Shahid | El Gawahergy");
});

test("stream templates round-trip through the addon config and appear on Configure", () => {
  const config = normalizeConfig({
    streamNameTemplate: "{stream.resolution} · {addon.name}",
    streamDescriptionTemplate: "{stream.title} ({stream.year})",
  });
  const decoded = decodeConfig(encodeConfig(config));
  assert.equal(decoded.streamNameTemplate, "{stream.resolution} · {addon.name}");
  assert.equal(decoded.streamDescriptionTemplate, "{stream.title} ({stream.year})");
  const page = configurePage(config, "https://qntm.sh");
  assert.match(page, /id="streamNameTemplate"/);
  assert.match(page, /id="streamDescriptionTemplate"/);
  assert.match(page, /Stream formatting/);
});
