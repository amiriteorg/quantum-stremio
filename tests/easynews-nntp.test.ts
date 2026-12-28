import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeYenc, parseNzb, selectNzbFile } from "../src/sources/easynews-nntp.js";

function yenc(data: Buffer, begin: number, size: number): Buffer {
  let body = "";
  for (const value of data) {
    let encoded = (value + 42) & 0xff;
    if (encoded === 0 || encoded === 10 || encoded === 13 || encoded === 61) {
      body += `=${String.fromCharCode((encoded + 64) & 0xff)}`;
    } else {
      body += String.fromCharCode(encoded);
    }
  }
  const end = begin + data.length - 1;
  return Buffer.from(
    `=ybegin part=1 total=2 line=128 size=${size} name=episode.mkv\r\n` +
      `=ypart begin=${begin} end=${end}\r\n` +
      `${body}\r\n` +
      `=yend size=${data.length} part=1 pcrc32=00000000\r\n`,
    "latin1",
  );
}

test("decodeYenc decodes segment bytes, offsets and total file size", () => {
  const original = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x0a, 0x0d, 0x3d, 0x7f, 0xff]);
  const decoded = decodeYenc(yenc(original, 1, 1000));
  assert.deepEqual(decoded.data, original);
  assert.equal(decoded.begin, 1);
  assert.equal(decoded.end, original.length);
  assert.equal(decoded.size, 1000);
});

test("parseNzb selects the requested video file and keeps ordered segment ids", () => {
  const nzb = `<?xml version="1.0"?><nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">
    <file poster="a@b" date="1" subject="[1/2] - &quot;Show.S01E01.mkv&quot; yEnc 100 (1/2)">
      <groups><group>alt.binaries.misc</group></groups>
      <segments>
        <segment bytes="60" number="2">seg-2@ngPost</segment>
        <segment bytes="60" number="1">seg-1@ngPost</segment>
      </segments>
    </file>
    <file poster="a@b" date="1" subject="[2/2] - &quot;Show.S01E01.mkv.par2&quot; yEnc 10 (1/1)">
      <groups><group>alt.binaries.misc</group></groups>
      <segments><segment bytes="10" number="1">par-1@ngPost</segment></segments>
    </file>
  </nzb>`;
  const files = parseNzb(nzb);
  assert.equal(files.length, 2);
  const selected = selectNzbFile(files, { type: "series", title: "Show", season: 1, episode: 1 });
  assert.equal(selected?.name, "Show.S01E01.mkv");
  assert.deepEqual(
    selected?.segments.map((segment) => segment.messageId),
    ["seg-1@ngPost", "seg-2@ngPost"],
  );
  const missing = selectNzbFile(files, { type: "series", title: "Show", season: 1, episode: 2 });
  assert.equal(missing?.name, "Show.S01E01.mkv", "a single video file remains the fallback");
});
