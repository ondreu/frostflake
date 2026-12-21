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

test("prependEdit writes typed text before a unit with a paragraph separator", () => {
  assert.equal(typeof map.prependEdit, "function", "prependEdit must exist in the edit map");
  const before = { kind: "paragraph", start: 0, end: 5, content_start: 0, content_end: 4, hash: "aaaa" };
  const tail = { kind: "paragraph", start: 5, end: 11, content_start: 5, content_end: 10, hash: "bbbb" };
  assert.deepEqual(map.prependEdit(enc("Head\nBody\n"), [before, tail], tail, "Typed"), {
    patch: { startByte: 5, endByte: 5, replacement: "Typed\n\n" },
  });
});

test("prependEdit keeps a CRLF note's line endings and bytes outside the insert", () => {
  const before = { kind: "paragraph", start: 0, end: 6, content_start: 0, content_end: 4, hash: "aaaa" };
  const tail = { kind: "paragraph", start: 6, end: 12, content_start: 6, content_end: 10, hash: "bbbb" };
  const edit = map.prependEdit(enc("Head\r\nBody\r\n"), [before, tail], tail, "Typed");
  assert.deepEqual(edit, { patch: { startByte: 6, endByte: 6, replacement: "Typed\r\n\r\n" } });
  const bytes = enc("Head\r\nBody\r\n");
  const applied = new TextDecoder().decode(bytes.subarray(0, edit.patch.startByte))
    + edit.patch.replacement + new TextDecoder().decode(bytes.subarray(edit.patch.endByte));
  assert.equal(applied, "Head\r\nTyped\r\n\r\nBody\r\n");
});
