import { test } from "node:test";
import assert from "node:assert/strict";
import { mediaProblem, videoCodecs } from "../src/video-codecs.ts";
import type { NoteHost } from "../src/host.ts";

test("report track identifiers, not a guess from the extension", () => {
  assert.deepEqual(videoCodecs("ftypisom...avc1...mp4a"), ["H.264", "AAC"]);
  assert.deepEqual(videoCodecs("V_VP9\0A_OPUS"), ["VP9", "Opus"]);
  assert.deepEqual(videoCodecs("V_MPEGH/ISO/HEVC\0A_AC3"), ["HEVC", "AC-3"]);
  assert.deepEqual(videoCodecs("OggS..\x01vorbis"), ["Vorbis"]);
  assert.deepEqual(videoCodecs("fLaC\0\0"), ["FLAC"]);
  assert.deepEqual(videoCodecs("ftypqt  "), []);
});

/** A system that plays only what is named, and a file that begins with `sample`. */
const problem = (plays: RegExp, sample: string, mime: string, failed: boolean) => {
  Object.assign(globalThis, { document: { createElement: () => ({ canPlayType: (type: string) => (plays.test(type) ? "maybe" : "") }) } });
  const host = { videoSample: async () => new TextEncoder().encode(sample).buffer } as unknown as NoteHost;
  return mediaProblem(host, "file", mime, "http://127.0.0.1/media/x", failed);
};

test("a system without the codec says which one, for sound as for video", async () => {
  assert.equal(await problem(/mp4a/, "avc1 mp4a", "video/mp4", true), "Unsupported codec on this device: H.264.");
  assert.equal(await problem(/none/, "ID3", "audio/mpeg", true), "Unsupported codec on this device: MP3.");
  assert.equal(await problem(/none/, "fLaC", "audio/flac", true), "Unsupported codec on this device: FLAC.");
  assert.equal(await problem(/./, "ID3", "audio/mpeg", true), "This audio could not be played.");
});

test("a video that plays its sound and shows no picture is a missing codec, a sound in a video file is not", async () => {
  assert.equal(await problem(/mp4a/, "hvc1 mp4a", "video/mp4", false), "Unsupported codec on this device: HEVC.");
  assert.equal(await problem(/./, "mp4a", "video/mp4", false), null);
  assert.equal(await problem(/avc1/, "avc1 ac-3", "video/mp4", false), null);
});
