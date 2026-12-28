import { test } from "node:test";
import assert from "node:assert/strict";
import { videoCodecs } from "../src/video-codecs.ts";

test("report track identifiers, not a guess from the extension", () => {
  assert.deepEqual(videoCodecs("ftypisom...avc1...mp4a"), ["H.264", "AAC"]);
  assert.deepEqual(videoCodecs("V_VP9\0A_OPUS"), ["VP9", "Opus"]);
  assert.deepEqual(videoCodecs("V_MPEGH/ISO/HEVC\0A_AC3"), ["HEVC", "AC-3"]);
  assert.deepEqual(videoCodecs("ftypqt  "), []);
});
