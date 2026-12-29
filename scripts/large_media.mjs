// Large sound and video made here, for the players: over 2 GB for whoever reads
// it, almost nothing on the disk (the files are sparse). The video is WebM of
// one VP8 picture, 640×360, ten times a second; each frame is filled up with
// zeros, which a decoder does not look at, so all of the file belongs to frames.
import { open } from "node:fs/promises";

const FRAME = Buffer.from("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", "base64");

const bytes = (value, length) => { const out = Buffer.alloc(length); out.writeUIntBE(value, Math.max(0, length - 6), Math.min(6, length)); return out; };
const size = (value) => { const out = bytes(value, 8); out[0] |= 0x01; return out; };
const element = (id, body) => { const data = Buffer.isBuffer(body) ? body : Buffer.concat(body); return Buffer.concat([Buffer.from(id, "hex"), size(data.length), data]); };
const number = (id, value) => element(id, bytes(value, 8));

/** `seconds` of video, `frame` bytes a frame (no less than the picture has, 6,000): 240 s of 1 MB frames are 2.4 GB. What is not in a part is zeros. */
export function largeVideo({ seconds = 240, frame = 1_000_000 } = {}) {
  const block = (at) => Buffer.concat([Buffer.from("a3", "hex"), size(frame + 4), Buffer.from([0x81, at >> 8, at & 255, 0x80])]);
  const step = block(0).length + frame;
  const cluster = (second) => {
    const time = number("e7", second * 1000);
    return Buffer.concat([Buffer.from("1f43b675", "hex"), size(time.length + 10 * step), time]);
  };
  const clusterSize = cluster(0).length + 10 * step;
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(seconds * 1000);
  const head = (first) => Buffer.concat([
    element("1549a966", [number("2ad7b1", 1_000_000), element("4489", duration), element("4d80", Buffer.from("test")), element("5741", Buffer.from("test"))]),
    element("1654ae6b", [element("ae", [number("d7", 1), number("73c5", 1), number("83", 1), element("86", Buffer.from("V_VP8")), number("23e383", 100_000_000),
      element("e0", [number("b0", 640), number("ba", 360)])])]),
    element("1c53bb6b", Array.from({ length: seconds }, (_, second) => element("bb", [number("b3", second * 1000),
      element("b7", [number("f7", 1), number("f1", first + second * clusterSize)])]))),
  ]);
  const first = head(0).length;
  const start = Buffer.concat([
    element("1a45dfa3", [number("4286", 1), number("42f7", 1), number("42f2", 4), number("42f3", 8), element("4282", Buffer.from("webm")), number("4287", 2), number("4285", 2)]),
    Buffer.from("18538067", "hex"), size(first + seconds * clusterSize), head(first),
  ]);
  const parts = [{ position: 0, data: start }];
  for (let second = 0; second < seconds; second++) {
    const from = start.length + second * clusterSize;
    const top = cluster(second);
    parts.push({ position: from, data: top });
    for (let index = 0; index < 10; index++) parts.push({ position: from + top.length + index * step, data: Buffer.concat([block(index * 100), FRAME]) });
  }
  return { size: start.length + seconds * clusterSize, parts };
}

async function write(path, { size, parts }) {
  const file = await open(path, "w");
  try {
    for (const { position, data } of parts) await file.write(data, 0, data.length, position);
    await file.truncate(size);
    return size;
  } finally { await file.close(); }
}

/** Writes such a video; returns the file's size. */
export const writeLargeVideo = (path, options) => write(path, largeVideo(options));

/** Silence as WAV (GStreamer reads the first 2 GiB of one, 11,184 s, whatever its length says), 16 bits, stereo, 48 kHz: four hours are 2.8 GB. Returns the file's size. */
export async function writeLargeSound(path, { seconds = 4 * 3600 } = {}) {
  const data = seconds * 48_000 * 4;
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(data + 36, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22); head.writeUInt32LE(48_000, 24); head.writeUInt32LE(48_000 * 4, 28);
  head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data, 40);
  return write(path, { size: 44 + data, parts: [{ position: 0, data: head }] });
}
