import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentKind } from "../src/attachment-info.ts";

test("an attachment's kind reads as plain words", () => {
  assert.equal(attachmentKind("Pics/Chart.png", { kind: "image", mime: "image/png" }), "PNG image");
  assert.equal(attachmentKind("Paper.pdf", { kind: "pdf" }), "PDF");
  assert.equal(attachmentKind("Talk.mp3", { kind: "media", mime: "audio/mpeg" }), "Audio (MP3)");
  assert.equal(attachmentKind("Clip.webm", { kind: "media", mime: "video/webm" }), "Video (WEBM)");
  assert.equal(attachmentKind("notes.txt", { kind: "text", language: "" }), "Text (TXT)");
  assert.equal(attachmentKind("main.rs", { kind: "text", language: "rust" }), "Text (rust)");
  assert.equal(attachmentKind("Archive.zip", { kind: "other", mime: "application/zip" }), "ZIP file");
  assert.equal(attachmentKind("LICENSE", { kind: "other", mime: "application/octet-stream" }), "File");
});
