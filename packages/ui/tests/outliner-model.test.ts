import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyOutlinePatches, outlinePatches, parseOutline, subtreeRange, visibleLines,
} from "../src/outliner-model.ts";
import { utf8Length } from "../src/units.ts";

const SIMPLE = "# Topic\n- Parent\n  - Child A\n  - Child B\n- Sibling\n\nTail ✅\n";

test("parses nested list lines with exact byte offsets, CRLF and BOM", () => {
  const source = "\uFEFF- Å parent\r\n  - child\r\noutside\r\n";
  const outline = parseOutline(source);
  assert.equal(outline.lines.length, 2);
  assert.deepEqual(outline.lines.map((l) => l.depth), [0, 1]);
  assert.equal(outline.lines[0].text, "Å parent");
  assert.equal(applyOutlinePatches(source, []), source);
  assert.equal(outline.lines[0].start, utf8Length("\uFEFF"));
  assert.equal(outline.lines[0].eol, "\r\n");
});

test("indent adds two spaces to an item and its whole subtree, nothing else", () => {
  const after = applyOutlinePatches(SIMPLE, outlinePatches(SIMPLE, "indent", 0));
  assert.equal(after, "# Topic\n  - Parent\n    - Child A\n    - Child B\n- Sibling\n\nTail ✅\n");
  assert.ok(after.startsWith("# Topic\n"));
  assert.ok(after.endsWith("\nTail ✅\n"));
});

test("outdent removes two spaces from an item and its subtree, never below zero", () => {
  const after = applyOutlinePatches(SIMPLE, outlinePatches(SIMPLE, "outdent", 1));
  assert.equal(after, "# Topic\n- Parent\n- Child A\n- Child B\n- Sibling\n\nTail ✅\n");
  const again = applyOutlinePatches(after, outlinePatches(after, "outdent", 1));
  assert.equal(again, after, "outdent at depth zero is a no-op");
});

test("subtree range covers descendants up to the next sibling", () => {
  const lines = parseOutline(SIMPLE).lines;
  assert.deepEqual(subtreeRange(lines, 0), { first: 0, last: 2 });
  assert.deepEqual(subtreeRange(lines, 3), { first: 3, last: 3 });
});

test("moving up swaps a whole subtree with the previous sibling, byte-exactly", () => {
  const after = applyOutlinePatches(SIMPLE, outlinePatches(SIMPLE, "move-up", 3));
  assert.equal(after, "# Topic\n- Sibling\n- Parent\n  - Child A\n  - Child B\n\nTail ✅\n");
});

test("moving down swaps a whole subtree with the next sibling, byte-exactly", () => {
  const after = applyOutlinePatches(SIMPLE, outlinePatches(SIMPLE, "move-down", 0));
  assert.equal(after, "# Topic\n- Sibling\n- Parent\n  - Child A\n  - Child B\n\nTail ✅\n");
});

test("editing an item replaces only its text range, preserving every other byte", () => {
  const source = "\uFEFF- Å parent\r\n  - child\r\nTail\r\n";
  const after = applyOutlinePatches(source, outlinePatches(source, "edit", 0, "Å updated"));
  assert.equal(after, "\uFEFF- Å updated\r\n  - child\r\nTail\r\n");
});

test("folding hides descendants and zoom keeps only the chosen subtree", () => {
  const lines = parseOutline(SIMPLE).lines;
  assert.deepEqual(visibleLines(lines, [], null), [0, 1, 2, 3]);
  assert.deepEqual(visibleLines(lines, [0], null), [0, 3]);
  assert.deepEqual(visibleLines(lines, [], 1), [1, 2]);
  assert.deepEqual(visibleLines(lines, [1], 0), [0, 3]);
});
