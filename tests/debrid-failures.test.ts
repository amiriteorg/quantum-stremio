import assert from "node:assert/strict";
import { test } from "node:test";
import type { HttpClient, HttpOptions } from "../src/core/http.js";
import { HttpError } from "../src/core/http.js";
import { parseReleaseName } from "../src/core/title.js";
import { checkDebridKeys } from "../src/debrid/account.js";
import { allDebridProvider, resetAllDebridCachesForTests } from "../src/debrid/alldebrid.js";
import { debridLinkProvider, resetDebridLinkCachesForTests } from "../src/debrid/debridlink.js";
import { offcloudProvider, resetOffcloudCachesForTests } from "../src/debrid/offcloud.js";
import { premiumizeProvider, premiumizeWebLink, resetPremiumizeCachesForTests } from "../src/debrid/premiumize.js";
import { realDebridProvider, resetRealDebridCachesForTests } from "../src/debrid/realdebrid.js";
import { resetTorboxCachesForTests, torboxProvider } from "../src/debrid/torbox.js";
import type { Candidate } from "../src/core/types.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;

function candidate(): Candidate {
  const title = "The.Matrix.1999.1080p.BluRay.x264-GRP";
  return {
    key: "t:fixture",
    title,
    parsed: parseReleaseName(title),
    protocol: "torrent",
    sourceId: "test",
    sourceLabel: "Test",
    infoHash: "a".repeat(40),
  };
}

function ctx(http: HttpClient, key = ["fixture", "rd", "key"].join("-"), signal?: AbortSignal) {
  return { http, logger, key, baseUrl: "https://qntm.sh", ...(signal ? { signal } : {}) };
}

function jsonHttp(
  handler: (url: string, opts?: HttpOptions) => unknown,
): HttpClient & { calls: Array<{ url: string; opts?: HttpOptions }> } {
  const calls: Array<{ url: string; opts?: HttpOptions }> = [];
  return {
    calls,
    async json<T>(url: string, opts?: HttpOptions): Promise<T> {
      calls.push({ url, opts });
      return handler(url, opts) as T;
    },
    async text(url: string) {
      return { status: 200, headers: new Headers(), body: "", url };
    },
    async buffer() {
      return { data: Buffer.from(""), headers: new Headers(), status: 200 };
    },
    async raw(url: string) {
      return new Response("", { status: 200, url });
    },
  };
}

test("Real-Debrid: expired/invalid key fails clearly before any add", async () => {
  resetRealDebridCachesForTests();
  const http = jsonHttp((url) => {
    throw new HttpError("HTTP 401", 401, JSON.stringify({ error: "bad_token" }), url, new Headers());
  });
  const key = ["expired", "rd"].join("-");
  await assert.rejects(
    realDebridProvider.resolve(candidate(), { type: "movie", title: "The Matrix" }, ctx(http, key), {
      timeoutMs: 10_000,
    }),
    /Real-Debrid: key rejected or expired.*HTTP 401/,
  );
  assert.ok(!http.calls.some((call) => call.url.includes("/torrents/addMagnet")), "no blind add on a bad key");

  const checkHttp = {
    raw: async () => new Response(JSON.stringify({ error: "bad_token" }), { status: 401 }),
  } as unknown as HttpClient;
  const checks = await checkDebridKeys({ realdebrid: key }, checkHttp);
  assert.deepEqual(checks.realdebrid, { ok: false, error: "Key rejected" });
});

test("Real-Debrid: cache checks retry 429 with Retry-After and return cached files", async () => {
  resetRealDebridCachesForTests();
  const hash = "ab".repeat(20);
  let calls = 0;
  const http = jsonHttp((url) => {
    calls += 1;
    if (calls === 1) {
      throw new HttpError("HTTP 429", 429, "", url, new Headers({ "retry-after": "0" }));
    }
    return { [hash]: { rd: [{ 1: { filename: "Scene.1080p.mkv", filesize: 1234 } }] } };
  });
  const map = await realDebridProvider.checkCached([hash], ctx(http));
  assert.equal(calls, 2, "429 is retried once");
  assert.equal(map.get(hash)?.cached, true);
  assert.equal(map.get(hash)?.files?.[0]?.id, 1);
  assert.equal(map.get(hash)?.files?.[0]?.name, "Scene.1080p.mkv");
});

test("Real-Debrid: 429 on addMagnet retries once and resolves without duplicate adds", async () => {
  resetRealDebridCachesForTests();
  let addCalls = 0;
  let successfulAdds = 0;
  const http = jsonHttp((url, opts) => {
    if (url.includes("/torrents?limit=100")) return [];
    if (url.includes("/torrents/addMagnet")) {
      addCalls += 1;
      if (addCalls === 1) {
        throw new HttpError(
          "HTTP 429",
          429,
          JSON.stringify({ error: "too_many_requests" }),
          url,
          new Headers({ "retry-after": "0" }),
        );
      }
      successfulAdds += 1;
      return { id: "RD1" };
    }
    if (url.includes("/torrents/selectFiles/")) return {};
    if (url.includes("/torrents/info/")) {
      return {
        id: "RD1",
        hash: "a".repeat(40),
        status: "downloaded",
        files: [{ id: 1, path: "/Scene.1080p.mkv", bytes: 1234, selected: 1 }],
        links: ["https://rd.example/link"],
      };
    }
    if (url.includes("/unrestrict/link")) {
      return { download: "https://cdn.rd.example/Scene.1080p.mkv", filename: "Scene.1080p.mkv", filesize: 1234 };
    }
    return {};
  });
  // Form posts carry URLSearchParams bodies.
  assert.ok(http.calls.length === 0);
  const resolved = await realDebridProvider.resolve(candidate(), { type: "movie", title: "The Matrix" }, ctx(http), {
    timeoutMs: 10_000,
  });
  assert.equal(resolved.url, "https://cdn.rd.example/Scene.1080p.mkv");
  assert.equal(addCalls, 2, "one 429 attempt + one retry");
  assert.equal(successfulAdds, 1, "only one torrent is actually added");
});

test("Real-Debrid: list timeout mid-flow does not blind-add a duplicate torrent", async () => {
  resetRealDebridCachesForTests();
  const http = jsonHttp((url) => {
    if (url.includes("/torrents?limit=100")) throw new Error("The operation was aborted due to timeout");
    return {};
  });
  await assert.rejects(
    realDebridProvider.resolve(candidate(), { type: "movie", title: "The Matrix" }, ctx(http), {
      timeoutMs: 10_000,
    }),
    /Real-Debrid could not read your torrent list \(nothing was added\).*timeout/,
  );
  assert.ok(!http.calls.some((call) => call.url.includes("/torrents/addMagnet")));
});

test("Real-Debrid: malformed add response, empty files and empty links fail cleanly", async () => {
  resetRealDebridCachesForTests();
  const malformed = jsonHttp((url) => {
    if (url.includes("/torrents?limit=100")) return [];
    if (url.includes("/torrents/addMagnet")) return {};
    return {};
  });
  await assert.rejects(
    realDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(malformed, ["malformed", "key"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /Real-Debrid did not return a torrent id/,
  );

  resetRealDebridCachesForTests();
  const noFiles = jsonHttp((url) => {
    if (url.includes("/torrents?limit=100")) return [];
    if (url.includes("/torrents/addMagnet")) return { id: "RD2" };
    if (url.includes("/torrents/selectFiles/")) return {};
    if (url.includes("/torrents/info/")) return { id: "RD2", status: "downloaded", files: [], links: [] };
    return {};
  });
  await assert.rejects(
    realDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(noFiles, ["nofiles", "key"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /contains no video files/,
  );

  resetRealDebridCachesForTests();
  const noLinks = jsonHttp((url) => {
    if (url.includes("/torrents?limit=100")) return [];
    if (url.includes("/torrents/addMagnet")) return { id: "RD3" };
    if (url.includes("/torrents/selectFiles/")) return {};
    if (url.includes("/torrents/info/")) {
      return {
        id: "RD3",
        status: "downloaded",
        files: [{ id: 1, path: "/Scene.1080p.mkv", bytes: 100, selected: 1 }],
        links: [],
      };
    }
    return {};
  });
  await assert.rejects(
    realDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(noLinks, ["nolinks", "key"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /returned no download links/,
  );
});

test("Real-Debrid: invalid JSON and info timeout propagate as clear errors", async () => {
  resetRealDebridCachesForTests();
  const badJson = jsonHttp((url) => {
    throw new HttpError(`Invalid JSON from api.real-debrid.com/rest/1.0/torrents`, 200, "<html>", url, new Headers());
  });
  await assert.rejects(
    realDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(badJson, ["badjson", "key"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /Invalid JSON/,
  );

  resetRealDebridCachesForTests();
  const infoTimeout = jsonHttp((url) => {
    if (url.includes("/torrents?limit=100")) return [];
    if (url.includes("/torrents/addMagnet")) return { id: "RD3" };
    if (url.includes("/torrents/selectFiles/")) return {};
    if (url.includes("/torrents/info/")) throw new Error("timed out");
    return {};
  });
  await assert.rejects(
    realDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(infoTimeout, ["timeout", "key"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /timed out/,
  );
  assert.ok(!infoTimeout.calls.some((call) => call.url.includes("/unrestrict/link")), "no partial link returned");
});

test("Real-Debrid: empty cache results are reported uncached and empty hash checks are a no-op", async () => {
  resetRealDebridCachesForTests();
  const http = jsonHttp(() => ({}));
  const empty = await realDebridProvider.checkCached([], ctx(http, ["empty", "key"].join("-")));
  assert.equal(empty.size, 0);
  const hash = "cd".repeat(20);
  const map = await realDebridProvider.checkCached([hash], ctx(http, ["empty", "key"].join("-")));
  assert.deepEqual(map.get(hash), { cached: false });
});

test("TorBox: expired/invalid key fails clearly before any torrent add", async () => {
  resetTorboxCachesForTests();
  const http = jsonHttp((url) => {
    throw new HttpError(
      "HTTP 401",
      401,
      JSON.stringify({ success: false, error: "AUTH_ERROR", detail: "Invalid API key" }),
      url,
      new Headers(),
    );
  });
  const key = ["expired", "tb"].join("-");
  await assert.rejects(
    torboxProvider.resolve(candidate(), { type: "movie", title: "The Matrix" }, ctx(http, key), {
      timeoutMs: 10_000,
    }),
    /TorBox: key rejected or expired.*Invalid API key/,
  );
  assert.ok(!http.calls.some((call) => call.url.includes("createtorrent")), "no blind add on a bad key");
});

test("TorBox: list timeout mid-flow does not blind-add a duplicate torrent", async () => {
  resetTorboxCachesForTests();
  const http = jsonHttp((url) => {
    if (url.includes("/torrents/mylist")) throw new Error("The operation was aborted due to timeout");
    return {};
  });
  await assert.rejects(
    torboxProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(http, ["timeout", "tb"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /TorBox could not read your torrent list \(nothing was added\).*timeout/,
  );
  assert.ok(!http.calls.some((call) => call.url.includes("createtorrent")));
});

test("TorBox: 429 on createtorrent retries once and resolves without duplicate adds", async () => {
  resetTorboxCachesForTests();
  let createCalls = 0;
  let successfulAdds = 0;
  const hash = "a".repeat(40);
  const http = jsonHttp((url) => {
    if (url.includes("/torrents/checkcached")) return { success: true, data: [] };
    if (url.includes("/torrents/mylist") && url.includes("id=7")) {
      return {
        success: true,
        data: {
          id: 7,
          hash,
          download_state: "cached",
          download_present: true,
          files: [{ id: 3, name: "Scene.1080p.mkv", size: 4321 }],
        },
      };
    }
    if (url.includes("/torrents/mylist")) return { success: true, data: [] };
    if (url.includes("/torrents/createtorrent")) {
      createCalls += 1;
      if (createCalls === 1) {
        throw new HttpError(
          "HTTP 429",
          429,
          JSON.stringify({ success: false, error: "RATE_LIMIT" }),
          url,
          new Headers({ "retry-after": "0" }),
        );
      }
      successfulAdds += 1;
      return { success: true, data: { torrent_id: 7 } };
    }
    if (url.includes("/torrents/requestdl"))
      return { success: true, data: "https://cdn.torbox.example/Scene.1080p.mkv" };
    return {};
  });
  const resolved = await torboxProvider.resolve(
    candidate(),
    { type: "movie", title: "The Matrix" },
    ctx(http, ["retry", "tb"].join("-")),
    { timeoutMs: 10_000 },
  );
  assert.equal(resolved.url, "https://cdn.torbox.example/Scene.1080p.mkv");
  assert.equal(createCalls, 2, "one 429 + one retry");
  assert.equal(successfulAdds, 1, "one torrent is actually created");
  assert.ok(http.calls.some((call) => call.url.includes("/torrents/requestdl") && call.url.includes("token=")));
});

test("TorBox: malformed responses and empty cache/files fail cleanly", async () => {
  resetTorboxCachesForTests();
  const badJson = jsonHttp((url) => {
    throw new HttpError("Invalid JSON from api.torbox.app/v1/api/torrents/mylist", 200, "<html>", url, new Headers());
  });
  await assert.rejects(
    torboxProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(badJson, ["badjson", "tb"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /TorBox could not read your torrent list.*Invalid JSON/,
  );

  resetTorboxCachesForTests();
  const noFiles = jsonHttp((url) => {
    if (url.includes("/torrents/mylist") && url.includes("id=9")) {
      return {
        success: true,
        data: { id: 9, hash: "a".repeat(40), download_state: "cached", download_present: true, files: [] },
      };
    }
    if (url.includes("/torrents/mylist")) return { success: true, data: [] };
    if (url.includes("/torrents/createtorrent")) return { success: true, data: { torrent_id: 9 } };
    return {};
  });
  await assert.rejects(
    torboxProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(noFiles, ["nofiles", "tb"].join("-")),
      {
        timeoutMs: 10_000,
      },
    ),
    /TorBox torrent contains no video files/,
  );

  resetTorboxCachesForTests();
  const emptyHttp = jsonHttp(() => ({ success: true, data: [] }));
  const empty = await torboxProvider.checkCached([], ctx(emptyHttp, ["empty", "tb"].join("-")));
  assert.equal(empty.size, 0);
  const hash = "ef".repeat(20);
  const map = await torboxProvider.checkCached([hash], ctx(emptyHttp, ["empty", "tb"].join("-")));
  assert.deepEqual(map.get(hash), { cached: false });
});

test("AllDebrid: bad key, list timeout and malformed upload fail without duplicate adds", async () => {
  resetAllDebridCachesForTests();
  const badKey = jsonHttp((url) => {
    throw new HttpError("HTTP 401", 401, JSON.stringify({ error: { code: "AUTH_BAD_APIKEY" } }), url, new Headers());
  });
  await assert.rejects(
    allDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(badKey, ["bad", "ad"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /AllDebrid: key rejected or expired.*HTTP 401/,
  );
  assert.ok(!badKey.calls.some((call) => call.url.includes("/magnet/upload")), "no upload on a bad key");

  resetAllDebridCachesForTests();
  const timeout = jsonHttp((url) => {
    if (url.includes("/magnet/status")) throw new Error("The operation was aborted due to timeout");
    return {};
  });
  await assert.rejects(
    allDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(timeout, ["timeout", "ad"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /AllDebrid could not read your magnet list \(nothing was added\).*timeout/,
  );
  assert.ok(!timeout.calls.some((call) => call.url.includes("/magnet/upload")));

  resetAllDebridCachesForTests();
  const malformed = jsonHttp((url) => {
    if (url.includes("/magnet/status")) return { status: "success", data: { magnets: [] } };
    if (url.includes("/magnet/upload")) return { status: "success", data: { magnets: [] } };
    return {};
  });
  await assert.rejects(
    allDebridProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(malformed, ["malformed", "ad"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /AllDebrid did not return a magnet id/,
  );
});

test("AllDebrid: 429 on upload retries once and resolves without duplicate adds", async () => {
  resetAllDebridCachesForTests();
  const hash = "a".repeat(40);
  let uploadCalls = 0;
  let successfulUploads = 0;
  const http = jsonHttp((url) => {
    if (url.includes(`/magnet/status?id=555`)) {
      return {
        status: "success",
        data: {
          magnets: {
            id: 555,
            hash,
            statusCode: 4,
            links: [{ link: "https://ad.example/link", filename: "Scene.1080p.mkv", size: 1234 }],
          },
        },
      };
    }
    if (url.includes("/magnet/status")) return { status: "success", data: { magnets: [] } };
    if (url.includes("/magnet/upload")) {
      uploadCalls += 1;
      if (uploadCalls === 1) {
        throw new HttpError("HTTP 429", 429, "", url, new Headers({ "retry-after": "0" }));
      }
      successfulUploads += 1;
      return { status: "success", data: { magnets: [{ id: 555, hash }] } };
    }
    if (url.includes("/link/unlock")) {
      return {
        status: "success",
        data: { link: "https://cdn.ad.example/Scene.1080p.mkv", filename: "Scene.1080p.mkv", filesize: 1234 },
      };
    }
    return {};
  });
  const resolved = await allDebridProvider.resolve(
    candidate(),
    { type: "movie", title: "The Matrix" },
    ctx(http, ["retry", "ad"].join("-")),
    { timeoutMs: 10_000 },
  );
  assert.equal(resolved.url, "https://cdn.ad.example/Scene.1080p.mkv");
  assert.equal(uploadCalls, 2, "one 429 + one retry");
  assert.equal(successfulUploads, 1, "only one magnet is actually uploaded");
});

test("Debrid-Link: bad key and list timeout fail before any seedbox add", async () => {
  resetDebridLinkCachesForTests();
  const badKey = jsonHttp((url) => {
    throw new HttpError("HTTP 401", 401, JSON.stringify({ success: false, error: "badToken" }), url, new Headers());
  });
  await assert.rejects(
    debridLinkProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(badKey, ["bad", "dl"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Debrid-Link: key rejected or expired.*HTTP 401/,
  );
  assert.ok(!badKey.calls.some((call) => call.url.includes("/seedbox/add")), "no add on a bad key");

  resetDebridLinkCachesForTests();
  const timeout = jsonHttp((url) => {
    if (url.includes("/seedbox/list")) throw new Error("The operation was aborted due to timeout");
    return {};
  });
  await assert.rejects(
    debridLinkProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(timeout, ["timeout", "dl"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Debrid-Link could not read your torrent list \(nothing was added\).*timeout/,
  );
  assert.ok(!timeout.calls.some((call) => call.url.includes("/seedbox/add")));
});

test("Debrid-Link: 429 on seedbox add retries once and malformed adds fail cleanly", async () => {
  resetDebridLinkCachesForTests();
  const hash = "a".repeat(40);
  let addCalls = 0;
  let successfulAdds = 0;
  const http = jsonHttp((url) => {
    if (url.includes("/seedbox/list?ids=DL1")) {
      return {
        success: true,
        value: {
          id: "DL1",
          hashString: hash,
          status: 100,
          files: [
            {
              name: "Scene.1080p.mkv",
              size: 1234,
              downloadUrl: "https://cdn.dl.example/Scene.1080p.mkv",
            },
          ],
        },
      };
    }
    if (url.includes("/seedbox/list")) return { success: true, value: [] };
    if (url.includes("/seedbox/add")) {
      addCalls += 1;
      if (addCalls === 1) {
        throw new HttpError("HTTP 429", 429, "", url, new Headers({ "retry-after": "0" }));
      }
      successfulAdds += 1;
      return { success: true, value: { id: "DL1" } };
    }
    return { success: true, value: {} };
  });
  const resolved = await debridLinkProvider.resolve(
    candidate(),
    { type: "movie", title: "The Matrix" },
    ctx(http, ["retry", "dl"].join("-")),
    { timeoutMs: 10_000 },
  );
  assert.equal(resolved.url, "https://cdn.dl.example/Scene.1080p.mkv");
  assert.equal(addCalls, 2, "one 429 + one retry");
  assert.equal(successfulAdds, 1, "one torrent is actually added");

  resetDebridLinkCachesForTests();
  const malformed = jsonHttp((url) => {
    if (url.includes("/seedbox/list")) return { success: true, value: [] };
    if (url.includes("/seedbox/add")) return { success: true, value: {} };
    return { success: true, value: {} };
  });
  await assert.rejects(
    debridLinkProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(malformed, ["malformed", "dl"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Debrid-Link did not return a torrent id/,
  );
});

test("Premiumize: bad key fails clearly before any transfer is created", async () => {
  resetPremiumizeCachesForTests();
  const badKey = jsonHttp((url) => {
    throw new HttpError(
      "HTTP 401",
      401,
      JSON.stringify({ status: "error", message: "Invalid apikey" }),
      url,
      new Headers(),
    );
  });
  await assert.rejects(
    premiumizeProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(badKey, ["bad", "pm"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Premiumize: key rejected or expired.*HTTP 401/,
  );
  assert.ok(!badKey.calls.some((call) => call.url.includes("/transfer/create")), "no transfer created");

  const envelope = jsonHttp(() => ({ status: "error", message: "Invalid apikey" }));
  await assert.rejects(
    premiumizeProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(envelope, ["bad2", "pm"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Premiumize: key rejected or expired.*Invalid apikey/,
  );
  assert.ok(!envelope.calls.some((call) => call.url.includes("/transfer/create")));
});

test("Premiumize: transfer list timeout does not create duplicates and existing transfers are reused", async () => {
  resetPremiumizeCachesForTests();
  let createCalls = 0;
  const timeout = jsonHttp((url) => {
    if (url.includes("/transfer/directdl")) return { status: "error", message: "not cached" };
    if (url.includes("/transfer/list")) throw new Error("The operation was aborted due to timeout");
    if (url.includes("/transfer/create")) {
      createCalls += 1;
      return { status: "success", id: "T1" };
    }
    return {};
  });
  await assert.rejects(
    premiumizeProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(timeout, ["timeout", "pm"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Premiumize could not read your transfers \(nothing was added\).*timeout/,
  );
  assert.equal(createCalls, 0, "nothing is created when the transfer list cannot be read");

  resetPremiumizeCachesForTests();
  const hash = "a".repeat(40);
  let listCalls = 0;
  const reuse = jsonHttp((url) => {
    if (url.includes("/transfer/list")) {
      listCalls += 1;
      return {
        status: "success",
        transfers: [{ id: "T9", status: "finished", src: `magnet:?xt=urn:btih:${hash}` }],
      };
    }
    if (url.includes("/transfer/directdl")) {
      if (listCalls === 0) return { status: "error", message: "not cached" };
      return {
        status: "success",
        content: [{ path: "Movie/Scene.1080p.mkv", size: 1234, link: "https://cdn.pm.example/Scene.1080p.mkv" }],
      };
    }
    if (url.includes("/transfer/create")) {
      createCalls += 1;
      return { status: "success", id: "NEW" };
    }
    return {};
  });
  const resolved = await premiumizeProvider.resolve(
    candidate(),
    { type: "movie", title: "The Matrix" },
    ctx(reuse, ["reuse", "pm"].join("-")),
    { timeoutMs: 10_000 },
  );
  assert.equal(resolved.url, "https://cdn.pm.example/Scene.1080p.mkv");
  assert.equal(createCalls, 0, "an existing transfer is reused instead of creating a duplicate");
});

test("Premiumize: 429 on POST retries once and malformed transfers fail cleanly", async () => {
  resetPremiumizeCachesForTests();
  let calls = 0;
  const http = jsonHttp((url) => {
    if (url.includes("/transfer/directdl")) {
      calls += 1;
      if (calls === 1) {
        throw new HttpError("HTTP 429", 429, "", url, new Headers({ "retry-after": "0" }));
      }
      return {
        status: "success",
        content: [{ path: "Movie/Scene.1080p.mkv", size: 1234, link: "https://cdn.pm.example/Scene.1080p.mkv" }],
      };
    }
    return {};
  });
  const web = await premiumizeWebLink(ctx(http, ["retry", "pm"].join("-")), "https://rapidgator.net/file/abc");
  assert.equal(web?.url, "https://cdn.pm.example/Scene.1080p.mkv");
  assert.equal(calls, 2, "one 429 + one retry");

  resetPremiumizeCachesForTests();
  const malformed = jsonHttp((url) => {
    if (url.includes("/transfer/directdl")) return { status: "error", message: "not cached" };
    if (url.includes("/transfer/list")) return { status: "success", transfers: [] };
    if (url.includes("/transfer/create")) return { status: "success" };
    return {};
  });
  await assert.rejects(
    premiumizeProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(malformed, ["malformed", "pm"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Premiumize did not return a transfer id/,
  );
});

test("Offcloud: bad key and history timeout fail before adding a cloud request", async () => {
  resetOffcloudCachesForTests();
  const badKey = jsonHttp((url) => {
    throw new HttpError("HTTP 401", 401, JSON.stringify({ error: "Invalid API key" }), url, new Headers());
  });
  await assert.rejects(
    offcloudProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(badKey, ["bad", "oc"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Offcloud: key rejected or expired.*HTTP 401/,
  );
  assert.ok(
    !badKey.calls.some((call) => new URL(call.url).pathname === "/api/cloud" && call.opts?.method === "POST"),
    "no cloud add on a bad key",
  );

  resetOffcloudCachesForTests();
  const timeout = jsonHttp((url) => {
    if (url.includes("/cloud/history")) throw new Error("The operation was aborted due to timeout");
    return {};
  });
  await assert.rejects(
    offcloudProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(timeout, ["timeout", "oc"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Offcloud could not read your cloud history \(nothing was added\).*timeout/,
  );
  assert.ok(!timeout.calls.some((call) => new URL(call.url).pathname === "/api/cloud" && call.opts?.method === "POST"));
});

test("Offcloud: 429 on cloud add retries once and malformed add fails cleanly", async () => {
  resetOffcloudCachesForTests();
  let addCalls = 0;
  let successfulAdds = 0;
  const http = jsonHttp((url) => {
    if (url.includes("/cloud/history")) return [];
    if (url.includes("/cloud/status")) {
      return {
        status: "downloaded",
        requestId: "r1",
        files: [{ name: "Scene.1080p.mkv", size: 1234, url: "https://cdn.oc.example/Scene.1080p.mkv" }],
      };
    }
    if (new URL(url).pathname === "/api/cloud") {
      addCalls += 1;
      if (addCalls === 1) {
        throw new HttpError("HTTP 429", 429, "", url, new Headers({ "retry-after": "0" }));
      }
      successfulAdds += 1;
      return { requestId: "r1", status: "downloaded" };
    }
    return {};
  });
  const resolved = await offcloudProvider.resolve(
    candidate(),
    { type: "movie", title: "The Matrix" },
    ctx(http, ["retry", "oc"].join("-")),
    { timeoutMs: 10_000 },
  );
  assert.equal(resolved.url, "https://cdn.oc.example/Scene.1080p.mkv");
  assert.equal(addCalls, 2, "one 429 + one retry");
  assert.equal(successfulAdds, 1, "only one cloud request is created");

  resetOffcloudCachesForTests();
  const malformed = jsonHttp((url) => {
    if (url.includes("/cloud/history")) return [];
    if (new URL(url).pathname === "/api/cloud") return { status: "created" };
    return {};
  });
  await assert.rejects(
    offcloudProvider.resolve(
      candidate(),
      { type: "movie", title: "The Matrix" },
      ctx(malformed, ["malformed", "oc"].join("-")),
      { timeoutMs: 10_000 },
    ),
    /Offcloud did not return a request id/,
  );
});

test("Debrid-Link skips unavailable cache routes per account without caching false misses", async () => {
  resetDebridLinkCachesForTests();
  const hashes = Array.from({ length: 42 }, (_, i) => String(i).padStart(40, "0"));
  const http = jsonHttp((url, opts) => {
    assert.equal(opts?.retries, 0);
    if (http.calls.length === 1) throw new HttpError("404", 404, '{"error":"unknowR"}', url);
    return { success: true, value: { [hashes[0]!]: true } };
  });
  assert.equal((await debridLinkProvider.checkCached(hashes, ctx(http, "one"))).size, 0);
  assert.equal((await debridLinkProvider.checkCached(hashes, ctx(http, "one"))).size, 0);
  assert.equal(http.calls.length, 1);
  const other = await debridLinkProvider.checkCached(hashes.slice(0, 1), ctx(http, "two"));
  assert.equal(other.get(hashes[0]!)?.cached, true);
  assert.equal(http.calls.length, 2);
  resetDebridLinkCachesForTests();
});

test("TorBox leaves throttled batches unknown, without retrying before Retry-After", async () => {
  const hashes = Array.from({ length: 55 }, (_, i) => String(i).padStart(40, "0"));
  const http = jsonHttp((url) => {
    throw new HttpError("busy", 429, "{}", url, new Headers({ "retry-after": "120" }));
  });
  assert.equal((await torboxProvider.checkCached(hashes, ctx(http, "limited"))).size, 0);
  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0]?.opts?.retries, 0);
});

test("TorBox accepts file ID zero for torrent, NZB and web playback", async (t) => {
  const { webDownloadLink } = await import("../src/debrid/torbox.js");
  for (const kind of ["torrents", "usenet", "webdl"]) {
    await t.test(kind, async () => {
      resetTorboxCachesForTests();
      const http = jsonHttp((url) => {
        if (url.includes("/mylist"))
          return {
            success: true,
            data: [{ id: 8, hash: "a".repeat(40), download_finished: true, files: [{ id: 0, name: "Film.mkv" }] }],
          };
        if (url.includes("/requestdl")) {
          assert.equal(new URL(url).searchParams.get("file_id"), "0");
          return { success: true, data: "https://cdn.example/Film.mkv" };
        }
        return { success: true, data: { id: 8 } };
      });
      const account = ctx(http, "zero-" + kind);
      const item = candidate();
      if (kind === "usenet") {
        item.protocol = "nzb";
        item.nzbUrl = "https://index.example/file.nzb";
      }
      const result =
        kind === "webdl"
          ? await webDownloadLink(account, "https://host.example/file")
          : await torboxProvider.resolve(item, { type: "movie", title: "Film" }, account, { timeoutMs: 10000 });
      assert.equal(result?.url, "https://cdn.example/Film.mkv");
    });
  }
});

test("TorBox waits for extracted NZB files and shares one submission across warm and play", async () => {
  resetTorboxCachesForTests();
  let submissions = 0,
    polls = 0;
  const http = jsonHttp((url) => {
    if (url.includes("createusenetdownload")) {
      submissions++;
      return { data: { usenetdownload_id: 7 } };
    }
    if (url.includes("/mylist")) {
      polls++;
      return {
        data:
          polls === 1
            ? { id: 7, download_state: "processing", download_finished: true, download_present: false, files: [] }
            : { id: 7, download_state: "completed", download_present: true, files: [{ id: 0, name: "Movie.mp4" }] },
      };
    }
    if (url.includes("requestdl")) return { data: "https://cdn.example/Movie.mp4" };
    throw new Error("unexpected request");
  });
  const item: Candidate = { ...candidate(), protocol: "nzb", key: "nzb:7", nzbUrl: "https://index.example/7.nzb" };
  const account = ctx(http, "process-test");
  const play = () => torboxProvider.resolve(item, { type: "movie", title: "Movie" }, account, { timeoutMs: 10000 });
  const [, r] = await Promise.all([torboxProvider.warm!(item, account), play()]);
  assert.equal(r.url, "https://cdn.example/Movie.mp4");
  assert.equal(submissions, 1);
  assert.equal(polls, 2);
  assert.equal((await play()).url, r.url);
  assert.equal(submissions, 1);
});

test("TorBox NZB limits stop new submissions for only that account and leave alternate providers available", async () => {
  const { normalizeConfig } = await import("../src/core/config.js");
  const { runSearch } = await import("../src/pipeline/search.js");
  const { scheduleWarmCache } = await import("../src/debrid/warm.js");
  for (const status of [429, 403]) {
    resetTorboxCachesForTests();
    const key = "nz-limit-" + status;
    let submissions = 0;
    const http = jsonHttp((url, opts) => {
      if (url.includes("createusenetdownload")) {
        submissions++;
        if (opts?.headers?.authorization === "Bearer " + key)
          throw new HttpError(
            "private message",
            status,
            JSON.stringify({ error: status === 403 ? "PLAN_RESTRICTED_FEATURE" : "RATE_LIMIT_EXCEEDED" }),
            url,
            new Headers({ "retry-after": "77" }),
          );
        return { data: { usenetdownload_id: 5 } };
      }
      return {};
    });
    const title = "Harbor.2024.1080p.mkv";
    http.text = async (url) => ({
      status: 200,
      url,
      headers: new Headers(),
      body: url.includes("index.example")
        ? `<rss><channel><item><title>${title}</title><guid>new</guid><link>https://index.example/new.nzb</link><size>900000000</size></item></channel></rss>`
        : "",
    });
    const item: Candidate = { ...candidate(), protocol: "nzb", key: "nzb:1", nzbUrl: "https://index.example/1.nzb" };
    const account = ctx(http, key);
    const query = { type: "movie" as const, title: "Harbor" };
    for (const n of [1, 2])
      await assert.rejects(
        torboxProvider.resolve({ ...item, nzbUrl: "https://index.example/" + n + ".nzb" }, query, account, {
          timeoutMs: 10000,
        }),
        (e) => e instanceof Error && !e.message.includes("private") && "status" in e && e.status === status,
      );
    assert.equal(submissions, 1);
    const config = normalizeConfig({
      debrid: { torbox: key },
      newznab: [{ url: "https://index.example/api", key: "index-test" }],
      playback: { autoCache: false },
      files: { enabled: false },
    });
    const find = async (c: typeof config) =>
      (await runSearch(c, query, account, { releasesOnly: true })).filter((x) => x.protocol === "nzb").length;
    assert.equal(await find(config), 0);
    assert.equal(
      await find({ ...config, debrid: { ...config.debrid, offcloud: "other" }, debridOrder: ["torbox", "offcloud"] }),
      1,
    );
    assert.equal(scheduleWarmCache({ ...config, playback: { autoCache: true } }, [item], account), 0);
    await torboxProvider.warm!(item, ctx(http, key + "-second"));
    assert.equal(submissions, 2);
  }
});

test("a slow TorBox NZB resumes without another POST or leaking a signed link to another client", async () => {
  resetTorboxCachesForTests();
  let ready = false,
    adds = 0,
    links = 0;
  const http = jsonHttp((url) => {
    if (url.includes("createusenetdownload")) {
      adds++;
      return { data: { usenetdownload_id: 9 } };
    }
    if (url.includes("/mylist"))
      return {
        data: ready
          ? { id: 9, download_present: true, files: [{ id: 0, name: "Movie.mkv" }] }
          : { id: 9, download_finished: true, download_present: false, download_state: "processing", files: [] },
      };
    if (url.includes("/requestdl")) {
      links++;
      return { data: "https://cdn.example/" + links };
    }
    throw Error("unexpected request");
  });
  const item: Candidate = { ...candidate(), protocol: "nzb", key: "nzb:9", nzbUrl: "https://index.example/9.nzb" };
  const play = (ip: string, ms: number) =>
    torboxProvider.resolve(
      item,
      { type: "movie", title: "Movie" },
      { ...ctx(http, "slow-job"), clientIp: ip },
      { timeoutMs: ms },
    );
  await assert.rejects(play("192.0.2.1", 300), { status: 409, retryAfterSeconds: 15 });
  ready = true;
  const first = await play("192.0.2.1", 5000);
  const second = await play("192.0.2.2", 5000);
  assert.equal(adds, 1);
  assert.notEqual(first.url, second.url);
  assert.equal(links, 2);
});

test("TorBox skips unrelated jobs and stops resubmitting a finished archive without video", async () => {
  resetTorboxCachesForTests();
  let adds = 0,
    polls = 0;
  const http = jsonHttp((url) => {
    if (url.includes("createusenetdownload")) {
      adds++;
      return { data: { usenetdownload_id: 12 } };
    }
    if (url.includes("/mylist")) {
      polls++;
      return {
        data: [
          { id: 11, download_present: true, files: [{ id: 1, name: "Other.mp4" }] },
          {
            id: 12,
            download_present: true,
            files: [
              { id: 1, name: "Film.rar" },
              { id: 2, name: "poster.jpg" },
            ],
          },
        ],
      };
    }
    throw Error("unexpected request");
  });
  const item: Candidate = { ...candidate(), protocol: "nzb", key: "nzb:12", nzbUrl: "https://index.example/12.nzb" };
  const play = () =>
    torboxProvider.resolve(item, { type: "movie", title: "Film" }, ctx(http, "archive-job"), { timeoutMs: 4000 });
  await Promise.all([assert.rejects(play(), { status: 422 }), assert.rejects(play(), { status: 422 })]);
  await assert.rejects(play(), { status: 422 });
  assert.equal(adds, 1);
  assert.equal(polls, 1);
});
