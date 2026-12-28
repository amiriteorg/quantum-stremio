import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ELCINEMA_MAX_PLATFORMS,
  cleanPlatforms,
  parseElcinemaIndex,
  type ElcinemaWork,
} from "../src/meta/elcinema-index.js";
import {
  mergeCatalogAliases,
  parseShahidCatalog,
  parseWatcherFullRecord,
  parseWatcherIndex,
  watcherRecordHasArabicAudio,
} from "../src/meta/elcinema-merge.js";

test("local index parser preserves canonical platform tags and tolerates junk", () => {
  const state = parseElcinemaIndex(
    JSON.stringify({
      v: 1,
      updatedAt: 3,
      works: [
        {
          id: "1",
          type: "series",
          ar: "مسلسل",
          en: "Show",
          platforms: ["netflix", "Shahid", "unknown", "SHahid", "Prime Video"],
          arabicAudio: true,
        },
        { id: "2", type: "movie", ar: "فيلم", platforms: "Shahid", arabicAudio: false },
        { id: "3", type: "movie", ar: "آخر", platforms: ["Bogus", "TOD"] },
        { id: "1", type: "series", ar: "مسلسل", platforms: ["STARZPLAY"] },
      ],
    }),
  );
  assert.deepEqual(state.works.find((work) => work.id === "1")?.platforms, [
    "Shahid",
    "STARZPLAY",
    "Netflix",
    "Prime Video",
  ]);
  assert.equal(state.works.find((work) => work.id === "2")?.platforms, undefined);
  assert.equal(state.works.find((work) => work.id === "2")?.arabicAudio, undefined);
  assert.equal(state.works.find((work) => work.id === "1")?.arabicAudio, true);
  assert.deepEqual(state.works.find((work) => work.id === "3")?.platforms, ["TOD"]);
  assert.deepEqual(cleanPlatforms(["SHAHID"]), ["Shahid"]);
  assert.deepEqual(cleanPlatforms(Array.from({ length: 20 }, () => "Netflix")), ["Netflix"]);
  assert.ok(
    (cleanPlatforms(["TOD", "Netflix", "Shahid", "OSN", "STARZPLAY", "Prime Video"]) ?? []).length <=
      ELCINEMA_MAX_PLATFORMS,
  );
});

test("Shahid catalog parser keeps movies/series, skips unavailable and programs", () => {
  const rows = parseShahidCatalog({
    titles: [
      { type: "SERIES", title_ar: "مجنونة بيك", title_en: "Magnouna Beek!", year: 2022, available: true },
      { type: "MOVIE", title_ar: "فيلم", title_en: "Film", year: "2020", available: true },
      { type: "PROGRAM", title_ar: "برنامج", title_en: "Program", year: 2021, available: true },
      { type: "MOVIE", title_ar: "محذوف", title_en: "Gone", year: 2019, available: false },
      { type: "MOVIE", title_ar: "", title_en: "", year: 2018 },
    ],
  });
  assert.deepEqual(rows, [
    { type: "series", platform: "Shahid", ar: "مجنونة بيك", en: "Magnouna Beek!", year: 2022 },
    { type: "movie", platform: "Shahid", ar: "فيلم", en: "Film", year: 2020 },
  ]);
  assert.deepEqual(parseShahidCatalog(null), []);
  assert.deepEqual(parseShahidCatalog({ titles: "nope" }), []);
});

test("Watcher index parser maps platforms and supported types only", () => {
  const rows = parseWatcherIndex("amazon", [
    { id: "x", type: "MOVIE", titles: { ar: "عفريت ترانزيت", en: "Ghost in Transit" }, year: 2020 },
    { id: "y", type: "SERIES", titles: { ar: "مسلسل", en: "Series" }, year: 2021 },
    { id: "z", type: "EVENT", titles: { en: "Event" }, year: 2022 },
    { id: "w", type: "SHOW", titles: { en: "Show" }, year: 2023 },
    { id: "bad", type: "MOVIE", titles: {}, year: 2020 },
  ]);
  assert.deepEqual(rows, [
    { type: "movie", platform: "Prime Video", ar: "عفريت ترانزيت", en: "Ghost in Transit", year: 2020 },
    { type: "series", platform: "Prime Video", ar: "مسلسل", en: "Series", year: 2021 },
    { type: "series", platform: "Prime Video", en: "Show", year: 2023 },
  ]);
  assert.deepEqual(parseWatcherIndex("netflix", [{ type: "UNAVAILABLE", titles: { en: "Gone" } }]), []);
  assert.deepEqual(parseWatcherIndex("unknown", [{ type: "MOVIE", titles: { en: "Film" } }]), []);
});

test("Watcher full records flag Arabic audio at work, season or episode level", () => {
  assert.equal(watcherRecordHasArabicAudio({ audio: ["Arabic"] }), true);
  assert.equal(watcherRecordHasArabicAudio({ audio: [{ code: "ar", label: "العربية" }] }), true);
  assert.equal(watcherRecordHasArabicAudio({ audio: [{ language: "ara" }] }), true);
  assert.equal(
    watcherRecordHasArabicAudio({
      audio: [{ code: "en" }],
      subtitles: [{ code: "ar" }],
      seasons: [{ episodes: [{ audio: [{ code: "ar" }] }] }],
    }),
    true,
  );
  assert.equal(watcherRecordHasArabicAudio({ seasons: [{ audio: ["Arabic"], episodes: [] }] }), true);
  assert.equal(
    watcherRecordHasArabicAudio({
      audio: [{ code: "es" }, { code: "en" }],
      subtitles: [{ code: "ar" }],
      seasons: [{ episodes: [{ audio: ["English"] }] }],
    }),
    false,
  );
  assert.equal(watcherRecordHasArabicAudio({ subtitles: ["Arabic"] }), false);
  assert.equal(watcherRecordHasArabicAudio(null), false);

  const full = {
    type: "SERIES",
    titles: { ar: "مسلسل", en: "Show" },
    year: 2021,
    audio: [{ code: "ar", label: "العربية" }],
  };
  assert.deepEqual(parseWatcherFullRecord("netflix", full), {
    type: "series",
    platform: "Netflix",
    arabicAudio: true,
    ar: "مسلسل",
    en: "Show",
    year: 2021,
  });
  assert.equal(parseWatcherFullRecord("netflix", { ...full, audio: ["English"] }), undefined);
  assert.equal(parseWatcherFullRecord("netflix", { ...full, type: "EVENT" }), undefined);
  assert.equal(parseWatcherFullRecord("unknown", full), undefined);
});

test("merge fills missing names/platforms on existing works without adding or overwriting", () => {
  const works: ElcinemaWork[] = [
    { id: "1", type: "series", year: 2022, ar: "مجنونة بيك" },
    { id: "2", type: "movie", year: 2014, ar: "الفيلم الأزرق", en: "El Feel El Azraq" },
    { id: "3", type: "series", year: 2015, ar: "مسلسل قديم" },
  ];
  const stats = mergeCatalogAliases(works, [
    // missing en filled, Shahid tag added
    { type: "series", platform: "Shahid", ar: "مجنونة بيك", en: "Magnouna Beek!", year: 2022 },
    // existing en kept, platform union sorted
    { type: "movie", platform: "Netflix", en: "El Feel El Azraq", ar: "اسم مختلف", year: 2014 },
    { type: "movie", platform: "Shahid", en: "El Feel El Azraq", year: 2014 },
    // unmatched (different type) and new work is not added
    { type: "movie", platform: "Shahid", ar: "مجنونة بيك", en: "Magnouna Beek!", year: 2022 },
    { type: "series", platform: "TOD", ar: "مسلسل جديد", en: "New Show", year: 2024 },
    // unique match fills a missing en and a platform tag
    { type: "series", platform: "Netflix", ar: "مسلسل قديم", en: "Old Series", year: 2015 },
    // wrong year (>1) does not match
    { type: "series", platform: "Netflix", ar: "مجنونة بيك", en: "Magnouna Beek!", year: 2020 },
  ]);
  assert.equal(works.length, 3);
  assert.deepEqual(works[0], {
    id: "1",
    type: "series",
    year: 2022,
    ar: "مجنونة بيك",
    en: "Magnouna Beek!",
    platforms: ["Shahid"],
  });
  assert.deepEqual(works[1], {
    id: "2",
    type: "movie",
    year: 2014,
    ar: "الفيلم الأزرق",
    en: "El Feel El Azraq",
    platforms: ["Shahid", "Netflix"],
  });
  assert.deepEqual(works[2], {
    id: "3",
    type: "series",
    year: 2015,
    ar: "مسلسل قديم",
    en: "Old Series",
    platforms: ["Netflix"],
  });
  assert.equal(stats.matched, 4);
  assert.equal(stats.filledEn, 2);
  assert.equal(stats.filledAr, 0);
  assert.equal(stats.platformsAdded, 4);
  assert.equal(stats.ambiguous, 0);
  assert.equal(stats.unmatched, 3);
});

test("merge flags Arabic audio once on matched existing works", () => {
  const works: ElcinemaWork[] = [
    { id: "20", type: "movie", year: 2018, en: "Dubbed Film", platforms: ["Shahid"] },
    { id: "21", type: "movie", year: 2019, en: "Other Film" },
  ];
  const stats = mergeCatalogAliases(works, [
    { type: "movie", platform: "Shahid", en: "Dubbed Film", year: 2018, arabicAudio: true },
    { type: "movie", platform: "Netflix", en: "Dubbed Film", year: 2018, arabicAudio: true },
    { type: "movie", platform: "Netflix", en: "Unknown Film", year: 2019, arabicAudio: true },
  ]);
  assert.equal(stats.matched, 2);
  assert.equal(stats.flaggedArabicAudio, 1);
  assert.equal(works[0]?.arabicAudio, true);
  assert.deepEqual(works[0]?.platforms, ["Shahid", "Netflix"]);
  assert.equal(works[1]?.arabicAudio, undefined);
});

test("merge resolves near-release years and fills missing Arabic names", () => {
  const works: ElcinemaWork[] = [
    { id: "10", type: "movie", year: 2021, en: "Blue Film" },
    { id: "11", type: "movie", year: 2021, en: "Blue Film" },
  ];
  const stats = mergeCatalogAliases(works, [
    { type: "movie", platform: "Shahid", ar: "فيلم أزرق", en: "Blue Film", year: 2022 },
  ]);
  assert.equal(stats.ambiguous, 1);
  assert.equal(stats.matched, 0);
  assert.equal(works[0]?.ar, undefined);
  assert.equal(works[0]?.platforms, undefined);

  const single: ElcinemaWork[] = [{ id: "12", type: "movie", year: 2020, en: "Blue Film" }];
  const near = mergeCatalogAliases(single, [
    { type: "movie", platform: "Shahid", ar: "فيلم أزرق", en: "Blue Film", year: 2021 },
  ]);
  assert.equal(near.matched, 1);
  assert.equal(single[0]?.ar, "فيلم أزرق");
  assert.deepEqual(single[0]?.platforms, ["Shahid"]);
});
