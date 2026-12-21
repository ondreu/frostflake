// Editor input contract: a line break typed with Enter at the start of a unit
// and a multi-line paste must both survive the save round-trip.
import assert from "node:assert/strict";
import test from "node:test";
import * as map from "../src/edit-map.ts";

const enc = (text: string) => new TextEncoder().encode(text);

test("pasteLines splits pasted text into visible lines, dropping blank separators", () => {
  assert.equal(typeof map.pasteLines, "function", "pasteLines must exist in the edit map");
  assert.deepEqual(map.pasteLines("one\ntwo"), ["one", "two"]);
  assert.deepEqual(map.pasteLines("one\r\ntwo\r\n"), ["one", "two"]);
  assert.deepEqual(map.pasteLines("one\n\ntwo\n\nthree"), ["one", "two", "three"]);
  assert.deepEqual(map.pasteLines("single"), ["single"]);
  assert.deepEqual(map.pasteLines(""), []);
});

test("pasteParts moves the text after the caret exactly once", () => {
  assert.equal(typeof map.pasteParts, "function", "pasteParts must exist in the edit map");
  const parts = map.pasteParts("AlphaBeta", 5, 5, ["ONE", "TWO"]);
  assert.equal(parts.first, "ONE", "the node keeps its own prefix");
  assert.equal(parts.suffix, "Beta");
  assert.equal(parts.last, "TWOBeta");
  assert.equal(parts.deleteTo, 9, "the old suffix is removed from the anchor node");
  const written = "Alpha" + parts.first + "\n\n" + parts.last;
  assert.equal(written.split("Beta").length - 1, 1, "text after the caret is written once");
});

test("pasteParts moves a selected range's suffix exactly once", () => {
  const parts = map.pasteParts("abcdef", 2, 3, ["X", "Y"]);
  assert.equal(parts.first, "X", "the selected range is replaced by the first pasted line");
  assert.equal(parts.suffix, "def");
  assert.equal(parts.last, "Ydef");
  assert.equal(parts.deleteFrom, 2);
  assert.equal(parts.deleteTo, 6, "the old range and its suffix are removed");
  const written = "ab" + parts.first + "\n\n" + parts.last;
  assert.equal(written.split("def").length - 1, 1, "the suffix after the selection is written once");
});

test("prependEdit writes typed text before a unit with a paragraph separator", () => {
  assert.equal(typeof map.prependEdit, "function", "prependEdit must exist in the edit map");
  const tail = { kind: "paragraph", start: 5, end: 11, content_start: 5, content_end: 10, hash: "bbbb", inline: [] };
  assert.deepEqual(map.prependEdit(enc("Head\nBody\n"), tail, "Typed"), {
    patch: { startByte: 5, endByte: 5, replacement: "Typed\n\n" },
  });
});

test("prependEdit keeps a CRLF note's line endings and bytes outside the insert", () => {
  const tail = { kind: "paragraph", start: 6, end: 12, content_start: 6, content_end: 10, hash: "bbbb", inline: [] };
  const edit = map.prependEdit(enc("Head\r\nBody\r\n"), tail, "Typed");
  assert.deepEqual(edit, { patch: { startByte: 6, endByte: 6, replacement: "Typed\r\n\r\n" } });
  const bytes = enc("Head\r\nBody\r\n");
  const applied = new TextDecoder().decode(bytes.subarray(0, edit.patch.startByte))
    + edit.patch.replacement + new TextDecoder().decode(bytes.subarray(edit.patch.endByte));
  assert.equal(applied, "Head\r\nTyped\r\n\r\nBody\r\n");
});
