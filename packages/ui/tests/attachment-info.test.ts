import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentKind, fileBacklinkRows, fileSize, modifiedTime } from "../src/attachment-info.ts";

test("an attachment's kind reads as plain words", () => {
  assert.equal(attachmentKind("Pics/Chart.png", { kind: "image", mime: "image/png" }), "PNG image");
  assert.equal(attachmentKind("Artifacts/Game.artifact.html", { kind: "text", language: "html" }), "Artifact");
  assert.equal(attachmentKind("Paper.pdf", { kind: "pdf" }), "PDF");
  assert.equal(attachmentKind("Talk.mp3", { kind: "media", mime: "audio/mpeg" }), "Audio (MP3)");
  assert.equal(attachmentKind("Clip.webm", { kind: "media", mime: "video/webm" }), "Video (WEBM)");
  assert.equal(attachmentKind("notes.txt", { kind: "text", language: "" }), "Text (TXT)");
  assert.equal(attachmentKind("main.rs", { kind: "text", language: "rust" }), "Text (rust)");
  assert.equal(attachmentKind("Archive.zip", { kind: "other", mime: "application/zip" }), "ZIP file");
  assert.equal(attachmentKind("LICENSE", { kind: "other", mime: "application/octet-stream" }), "File");
});

test("sizes read as bytes, KB, MB and GB", () => {
  assert.equal(fileSize(0, "en-US"), "0 bytes");
  assert.equal(fileSize(1, "en-US"), "1 byte");
  assert.equal(fileSize(1023, "en-US"), "1,023 bytes");
  assert.equal(fileSize(1024, "en-US"), "1 KB");
  assert.equal(fileSize(1536, "en-US"), "1.5 KB");
  assert.equal(fileSize(5 * 1024 * 1024 + 300 * 1024, "en-US"), "5.3 MB");
  assert.equal(fileSize(3 * 1024 ** 3, "en-US"), "3 GB");
  assert.equal(fileSize(1536, "de-DE"), "1,5 KB");
  assert.equal(fileSize(-1, "en-US"), "");
});

test("a modification time reads as a local date", () => {
  const text = modifiedTime(Date.UTC(2026, 11, 21, 12, 0), "en-US");
  assert.match(text, /Dec 2[01], 2026/);
  assert.equal(modifiedTime(Number.NaN), "");
});

test("backlinks group by note, sorted by name, contexts in order", () => {
  const context = (text: string) => ({ context: text, highlight: { utf16_start: 0, utf16_end: 1, byte_start: 0, byte_end: 1 }, block_start_byte: 0, block_end_byte: 1 });
  const link = (path: string, text: string, start: number) => ({ path, kind: "embed" as const, embed: true, start_byte: start, end_byte: start + 1, context: context(text) });
  const rows = fileBacklinkRows([link("Notes/Zeta.md", "z1", 0), link("Notes/Zeta.md", "z2", 9), link("alpha.md", "a", 0)]);
  assert.deepEqual(rows.map((row) => [row.name, row.folder, row.contexts.map((entry) => entry.context)]),
    [["alpha", "", ["a"]], ["Zeta", "Notes", ["z1", "z2"]]]);
});
