import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HttpClient } from "../src/core/http.js";
import { elcinemaArabicNames, elcinemaNames, resetElcinemaCache } from "../src/meta/elcinema.js";
import {
  elcinemaIndexPath,
  elcinemaLocalNames,
  loadElcinemaIndex,
  parseElcinemaIndex,
  resetElcinemaIndexCache,
  type ElcinemaIndexState,
} from "../src/meta/elcinema-index.js";

function fakeHttp(handler: (url: string) => { status?: number; text?: string }): HttpClient {
  return {
    async json<_T>() {
      throw new Error("unexpected json request");
    },
    async text(url) {
      const result = handler(url);
      return {
        status: result.status ?? 200,
        headers: new Headers(),
        body: result.text ?? "",
        url,
      };
    },
    async buffer() {
      return { data: Buffer.from(""), headers: new Headers(), status: 200 };
    },
    async raw(url) {
      const result = handler(url);
      return new Response(result.text ?? "", { status: result.status ?? 200 });
    },
  };
}

test("elCinema index file tolerates malformed records and merges duplicate ids", () => {
  assert.deepEqual(parseElcinemaIndex("not json"), { works: [], updatedAt: 0 });
  assert.deepEqual(
    parseElcinemaIndex(
      JSON.stringify({
        v: 1,
        updatedAt: 5,
        works: [
          { id: "bad", type: "movie", ar: "x" },
          { id: "1", type: "play", ar: "x" },
          { id: "2", type: "series", ar: " " },
          { id: "3", type: "movie", year: 1800, ar: "قديم" },
          { id: "4", type: "movie", ar: "فيلم" },
          { id: "4", type: "movie", en: "Film", year: 2014 },
        ],
      }),
    ),
    {
      works: [
        { id: "4", type: "movie", year: 2014, ar: "فيلم", en: "Film" },
        { id: "3", type: "movie", ar: "قديم" },
      ],
      updatedAt: 5,
    },
  );
});

test("local elCinema lookup matches Arabic/Latin spellings, year and type without mixing sequels", () => {
  const state: ElcinemaIndexState = {
    updatedAt: 1,
    works: [
      { id: "100", type: "movie", year: 2014, ar: "فيلم قديم", en: "Old Movie" },
      { id: "101", type: "movie", year: 2019, ar: "فيلم جديد", en: "Old Movie" },
      { id: "102", type: "movie", year: 2022, ar: "فيلم قديم 2", en: "Old Movie 2" },
      { id: "103", type: "movie", year: 2015, ar: "الفيل الأزرق", en: "El Feel El Azraq" },
      { id: "104", type: "series", year: 2015, ar: "فيلم قديم", en: "Old Movie" },
    ],
  };
  assert.deepEqual(elcinemaLocalNames(state, "الفيل الازرق"), ["El Feel El Azraq"]);
  assert.deepEqual(elcinemaLocalNames(state, "El Feel El Azraq"), ["الفيل الأزرق"]);
  assert.deepEqual(elcinemaLocalNames(state, "el feel el azraq"), ["الفيل الأزرق"]);
  assert.deepEqual(elcinemaLocalNames(state, "ElFeelElAzraq"), ["الفيل الأزرق"]);
  assert.deepEqual(elcinemaLocalNames(state, "Old Movie", { year: 2014, type: "movie" }), ["فيلم قديم"]);
  assert.deepEqual(elcinemaLocalNames(state, "Old Movie", { year: 2019, type: "movie" }), ["فيلم جديد"]);
  assert.deepEqual(elcinemaLocalNames(state, "Old Movie 2"), ["فيلم قديم 2"]);
  assert.deepEqual(elcinemaLocalNames(state, "Old Movie", { year: 2015, type: "series" }), ["فيلم قديم"]);
  assert.deepEqual(elcinemaLocalNames(state, "Nothing Here"), []);
});

test("elCinema bridge uses the local index first and falls back to live search on a miss", async () => {
  const dir = await mkdtemp(join(tmpdir(), "quantum-elcinema-runtime-"));
  const path = join(dir, "elcinema-index.json");
  const previous = process.env.ELCINEMA_INDEX_FILE;
  process.env.ELCINEMA_INDEX_FILE = path;
  resetElcinemaIndexCache();
  resetElcinemaCache();
  assert.equal(elcinemaIndexPath(), path);
  await writeFile(
    path,
    JSON.stringify({
      v: 1,
      updatedAt: Date.now(),
      works: [{ id: "2019662", type: "movie", year: 2014, ar: "الفيل الأزرق", en: "El Feel El Azraq" }],
    }),
    "utf8",
  );
  assert.equal((await loadElcinemaIndex(path)).works.length, 1);
  const seen: string[] = [];
  const http = fakeHttp((url) => {
    seen.push(url);
    return { status: 404, text: "" };
  });
  try {
    assert.deepEqual(await elcinemaNames(http, "الفيل الأزرق", { year: 2014 }), ["El Feel El Azraq"]);
    assert.deepEqual(await elcinemaArabicNames(http, "El Feel El Azraq", { year: 2014, type: "movie" }), [
      "الفيل الأزرق",
    ]);
    assert.deepEqual(seen, [], "local hits do not touch the network");

    assert.deepEqual(await elcinemaNames(http, "عنوان غير موجود"), []);
    assert.ok(
      seen.some((url) => url.startsWith("https://elcinema.com/search/")),
      "misses fall through to elCinema",
    );
  } finally {
    if (previous === undefined) delete process.env.ELCINEMA_INDEX_FILE;
    else process.env.ELCINEMA_INDEX_FILE = previous;
    resetElcinemaIndexCache();
    resetElcinemaCache();
    await rm(dir, { recursive: true, force: true });
  }
});
