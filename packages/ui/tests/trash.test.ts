import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isTrashPath,
  obsidianTrashOption,
  originalPathFor,
  parseTrashMeta,
  rawTrashEntries,
  restoreTargetFor,
  trashMetaPath,
  trashPathFor,
} from "../src/trash.ts";

test("first delete keeps the relative path, repeats are numbered", () => {
  assert.equal(trashPathFor("Research/Note.md", []), ".trash/Research/Note.md");
  assert.equal(trashPathFor("Research/Note.md", [".trash/Research/Note.md"]), ".trash/Research/Note (2).md");
  assert.equal(
    trashPathFor("Research/Note.md", [".trash/Research/Note.md", ".trash/Research/Note (2).md"]),
    ".trash/Research/Note (3).md",
  );
  assert.equal(trashPathFor("Research/Note.md", [".TRASH/research/note.md"]), ".trash/Research/Note (2).md");
});

test("original path strips one counter", () => {
  assert.equal(originalPathFor(".trash/Research/Note.md"), "Research/Note.md");
  assert.equal(originalPathFor(".trash/Research/Note (2).md"), "Research/Note.md");
  assert.equal(originalPathFor(".trash/Note (2) (2).md"), "Note (2).md");
  assert.equal(originalPathFor(".trash/Note (1).md"), "Note (1).md");
  assert.equal(originalPathFor("Research/Note.md"), null);
  assert.equal(isTrashPath(".trash/A.md"), true);
  assert.equal(isTrashPath("A.md"), false);
  for (const path of [".trash/", ".trash/../A.md", ".trash/a/../../A.md", ".trash/./A.md", ".trash//A.md"]) assert.equal(isTrashPath(path), false, path);
});

test("restore target numbers only when taken", () => {
  assert.equal(restoreTargetFor("A/Note.md", []), "A/Note.md");
  assert.equal(restoreTargetFor("A/Note.md", ["A/Note.md"]), "A/Note (2).md");
});

test("meta paths and parsing refuse hidden originals", () => {
  assert.equal(trashMetaPath(".trash/A/Note (2).md"), ".trash-meta/A/Note (2).md.json");
  assert.deepEqual(parseTrashMeta('{"original_path":"A/Note.md","deleted_at_ms":5}'), {
    original_path: "A/Note.md",
    deleted_at_ms: 5,
  });
  assert.equal(parseTrashMeta('{"original_path":".trash/x.md","deleted_at_ms":5}'), null);
  assert.equal(parseTrashMeta("{oops"), null);
});

test("obsidian trashOption reads local/system/undeclared", () => {
  assert.equal(obsidianTrashOption('{"trashOption":"local"}'), "local");
  assert.equal(obsidianTrashOption('{"trashOption":"system"}'), "system");
  assert.equal(obsidianTrashOption("{}"), "undeclared");
  assert.equal(obsidianTrashOption(null), "undeclared");
});

test("raw entries hold every trashed file, a picture too, newest first", () => {
  const modified = new Map<string, number | null>([
    [".trash/A/Old.md", 10],
    [".trash/A/New.md", 20],
  ]);
  const entries = rawTrashEntries(
    [".trash/A/Old.md", ".trash/A/New.md", ".trash/A/pic.png", ".trash/A/.hidden.md", "A/Note.md"],
    modified,
  );
  assert.deepEqual(entries.map((e) => e.name), ["New.md", "Old.md", "pic.png"]);
});
