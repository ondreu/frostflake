import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { opusSamples, OggWriter, webmToOgg } from "../src/ogg-opus.ts";

// Three seconds of a synthetic beep, as Chromium's MediaRecorder gave it.
const live = new Uint8Array(readFileSync(new URL("./fixtures/recording-live.webm", import.meta.url)));

type Page = { flags: number; granule: number; sequence: number; packets: number; body: Uint8Array };

/** An independent reading of Ogg, with the checksum worked out bit by bit. */
function pagesOf(bytes: Uint8Array): Page[] {
  const pages: Page[] = [];
  let at = 0;
  while (at + 27 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at);
    assert.equal(new TextDecoder().decode(bytes.subarray(at, at + 4)), "OggS");
    const table = bytes.subarray(at + 27, at + 27 + bytes[at + 26]);
    const size = 27 + table.length + table.reduce((sum, one) => sum + one, 0);
    if (at + size > bytes.length) break;
    const page = bytes.slice(at, at + size);
    page.fill(0, 22, 26);
    let crc = 0;
    for (const byte of page) {
      crc ^= byte << 24;
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    }
    assert.equal(view.getUint32(22, true), crc >>> 0, "the page's checksum");
    pages.push({ flags: page[5], granule: Number(view.getBigInt64(6, true)), sequence: view.getUint32(18, true),
      packets: table.filter((one) => one < 255).length, body: page.slice(27 + table.length) });
    at += size;
  }
  return pages;
}

const converted = (step: number): Uint8Array[] => {
  const pack = webmToOgg(7), out: Uint8Array[] = [];
  for (let at = 0; at < live.length; at += step) out.push(pack.add(live.subarray(at, at + step)));
  out.push(pack.end());
  return out;
};
const whole = (parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

test("a recording from Chromium becomes an Ogg file with its length", () => {
  const pages = pagesOf(whole(converted(1000)));
  assert.equal(new TextDecoder().decode(pages[0].body.subarray(0, 8)), "OpusHead");
  assert.equal(pages[0].flags, 2);
  assert.equal(new TextDecoder().decode(pages[1].body.subarray(0, 8)), "OpusTags");
  assert.deepEqual(pages.map(({ sequence }) => sequence), pages.map((_, index) => index));
  const end = pages.at(-1)!;
  assert.equal(end.flags, 4);
  assert.ok(end.granule > 2.8 * 48_000 && end.granule < 3.8 * 48_000, `${end.granule / 48_000} s`);
});

test("how the pieces are cut changes nothing in the sound", () => {
  const sound = (step: number) => Buffer.concat(pagesOf(whole(converted(step))).slice(2).map(({ body }) => body)).toString("hex");
  const all = sound(live.length);
  for (const step of [1, 7, 333, 1000]) assert.equal(sound(step), all, `pieces of ${step}`);
});

test("a file cut off anywhere is whole up to the last page", () => {
  const bytes = whole(converted(500));
  for (let size = 200; size < bytes.length; size += 97) {
    const pages = pagesOf(bytes.slice(0, size));
    assert.ok(pages.length >= 2 || size < 300);
    for (let index = 1; index < pages.length; index++) assert.ok(pages[index].granule >= pages[index - 1].granule);
  }
});

test("a page holds no more than it can, and long packets end where they should", () => {
  const writer = new OggWriter(1);
  const packets = Array.from({ length: 300 }, (_, index) => new Uint8Array(index % 3 ? 255 : 510).fill(8));
  const pages = pagesOf(writer.add(packets));
  assert.equal(pages.reduce((sum, page) => sum + page.packets, 0), 300);
  assert.equal(pages.reduce((sum, page) => sum + page.body.length, 0), packets.reduce((sum, one) => sum + one.length, 0));
});

test("how long a packet plays is read from its first bytes", () => {
  assert.equal(opusSamples(new Uint8Array([0xfc])), 960); // CELT, 20 ms, one frame
  assert.equal(opusSamples(new Uint8Array([0x0b, 3])), 3 * 960); // SILK, 20 ms, three frames
  assert.equal(opusSamples(new Uint8Array([0x19])), 2 * 2880); // SILK, 60 ms, two frames
  assert.equal(opusSamples(new Uint8Array(0)), 0);
});

test("something that is not a recording is refused, not written", () => {
  assert.throws(() => webmToOgg().add(new Uint8Array([0, 1, 2, 3])));
});
