// Pure web import helpers: paths, manifest bytes, destination names and the
// length-prefixed result shape. No DOM, no wasm, no storage.
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildManifest, chooseStoreKind, isRead, normalizeDestination, safeRelative,
  stripRootPath, unpackResult,
} from "../src/import-source.ts";

test("stripRootPath removes exactly the picked root segment", () => {
  assert.equal(stripRootPath("MyVault/Notes/A.md", "A.md"), "Notes/A.md");
  assert.equal(stripRootPath("MyVault/A.md", "A.md"), "A.md");
  assert.equal(stripRootPath("", "A.md"), "A.md");
  assert.equal(stripRootPath("My\\Vault\\A.md", "A.md"), "Vault/A.md");
});

test("safeRelative refuses traversal, absolute, backslash, NUL and empty segments", () => {
  for (const path of ["", "/x.md", "a\\b.md", "a\0b.md", "..", "../x.md", "a/../b.md", "a//b.md", "./a.md"]) {
    assert.equal(safeRelative(path), false, path);
  }
  assert.equal(safeRelative("Notes/A.md"), true);
});

test("buildManifest keeps notes in the byte blob and leaves attachments to the browser", () => {
  const note = new TextEncoder().encode("# A\r\n");
  const { manifest, blob } = buildManifest("MyVault", "folder", "Imported notes", [
    { path: "A.md", size: note.length, bytes: note },
    { path: "pic.png", size: 9 },
    { path: "Bad.md", size: 3, skip: "unreadable" },
  ]);
  const parsed = JSON.parse(new TextDecoder().decode(manifest));
  assert.equal(parsed.source, "MyVault");
  assert.equal(parsed.kind, "folder");
  assert.equal(parsed.destination, "Imported notes");
  assert.equal(parsed.entries[0].offset, 0);
  assert.equal(parsed.entries[0].len, note.length);
  assert.equal(parsed.entries[1].offset, null);
  assert.equal(parsed.entries[2].skip, "unreadable");
  assert.deepEqual([...blob], [...note]);
});

test("buildManifest emits the declared size, never the byte length", () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const { manifest } = buildManifest("MyVault", "folder", "Imported notes", [
    { path: "A.md", size: 10 * 1024 * 1024, bytes },
    { path: "pic.png", size: 9 },
  ]);
  const parsed = JSON.parse(new TextDecoder().decode(manifest));
  assert.equal(parsed.entries[0].size, 10 * 1024 * 1024);
  assert.equal(parsed.entries[1].size, 9);
});

test("a ZIP source passes the whole archive through as raw blob bytes", () => {
  const archive = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]);
  const { manifest, blob } = buildManifest("export.zip", "zip", "Imported", [], archive);
  assert.equal(JSON.parse(new TextDecoder().decode(manifest)).kind, "zip");
  assert.deepEqual([...blob], [...archive]);
});

test("buildManifest refuses an unsafe path before any wasm call", () => {
  assert.throws(() => buildManifest("picked", "folder", "New", [
    { path: "../escape.md", size: 1, bytes: new Uint8Array([1]) },
  ]), /Unsafe source path/);
});

test("normalizeDestination refuses existing, empty and traversal names", () => {
  assert.equal(normalizeDestination(" Imported notes ", ["Other"]), "Imported notes");
  assert.equal(normalizeDestination("Notebook", ["Notebook"]), null);
  assert.equal(normalizeDestination("", []), null);
  assert.equal(normalizeDestination("..", []), null);
  assert.equal(normalizeDestination("a/../b", []), null);
});

test("store kind follows the supplied OPFS unavailable flag", () => {
  assert.equal(chooseStoreKind(null), "opfs");
  assert.equal(chooseStoreKind("no OPFS"), "indexeddb");
});

test("unpackResult splits the JSON prefix from the byte blob", () => {
  const json = new TextEncoder().encode('{"plan":1}');
  const packed = new Uint8Array(4 + json.length + 3);
  new DataView(packed.buffer).setUint32(0, json.length, true);
  packed.set(json, 4);
  packed.set([7, 8, 9], 4 + json.length);
  const result = unpackResult(packed);
  assert.deepEqual(result.json, { plan: 1 });
  assert.deepEqual([...result.bytes], [7, 8, 9]);
  assert.throws(() => unpackResult(new Uint8Array(2)), /no result/);
});

test("the hidden properties of a canvas, drawing or table are read; other hidden notes are not", () => {
  assert.equal(isRead("Plans/.Map.canvas.properties.md", 40), true);
  assert.equal(isRead(".Parts.csv.properties.md", 40), true);
  for (const path of [".secret.md", ".hidden/.Map.canvas.properties.md", ".Note.md.properties.md"]) assert.equal(isRead(path, 40), false, path);
});
