import assert from "node:assert/strict";
import { test } from "node:test";
import { folderPage, kindFromName } from "../src/tree.ts";

test("kindFromName classifies attachments coarsely by extension", () => {
  assert.deepEqual(kindFromName("photo.PNG"), { kind: "image", mime: "image/png" });
  assert.deepEqual(kindFromName("icon.svg"), { kind: "image", mime: "image/svg+xml" });
  assert.deepEqual(kindFromName("report.pdf"), { kind: "pdf" });
  assert.deepEqual(kindFromName("clip.mp4"), { kind: "media", mime: "video/mp4" });
  assert.deepEqual(kindFromName("data.json"), { kind: "text", language: "json" });
  assert.deepEqual(kindFromName("report.docx"), { kind: "other", mime: "application/octet-stream" });
  assert.deepEqual(kindFromName("LICENSE"), { kind: "other", mime: "application/octet-stream" });
  // Object keys of the lookup tables are not extensions.
  assert.deepEqual(kindFromName("x.constructor"), { kind: "other", mime: "application/octet-stream" });
});

test("folderPage lists folders first, then every visible file and note by name", () => {
  const page = folderPage([
    "Daily/2026-12-05.md",
    "Images/c d.gif",
    "a.png",
    "report.docx",
    "data.json",
    "Data.csv",
    "Table.tsv",
    "Canvas.canvas",
    "Views.base",
    ".obsidian/app.json",
    "Images/.hidden.png",
  ], "");
  assert.deepEqual(page.entries.map((entry) => [entry.kind, entry.name]), [
    ["folder", "Daily"],
    ["folder", "Images"],
    ["file", "a.png"],
    ["canvas", "Canvas.canvas"],
    ["sheet", "Data.csv"],
    ["file", "data.json"],
    ["file", "report.docx"],
    ["sheet", "Table.tsv"],
    ["base", "Views.base"],
  ]);
  const png = page.entries.find((entry) => entry.name === "a.png");
  assert.deepEqual(png, { kind: "file", path: "a.png", name: "a.png", file_kind: { kind: "image", mime: "image/png" } });
});

test("folderPage keeps file paths in their folder", () => {
  const page = folderPage(["Images/c d.gif", "Images/sub/deep.webp", "Images/notes.md"], "Images");
  assert.deepEqual(page.entries.map((entry) => [entry.kind, entry.path]), [
    ["folder", "Images/sub"],
    ["file", "Images/c d.gif"],
    ["note", "Images/notes.md"],
  ]);
});
