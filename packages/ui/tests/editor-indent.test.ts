import assert from "node:assert/strict";
import { test } from "node:test";
import { codeIndentUnit, codeOutdent, listIndent, type IndentPatch } from "../src/editor-indent.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function apply(source: string, patches: IndentPatch[]): string {
  let bytes = encoder.encode(source);
  for (const patch of [...patches].sort((a, b) => b.startByte - a.startByte)) {
    const head = bytes.subarray(0, patch.startByte);
    const tail = bytes.subarray(patch.endByte);
    const mid = encoder.encode(patch.replacement);
    const next = new Uint8Array(head.length + mid.length + tail.length);
    next.set(head, 0); next.set(mid, head.length); next.set(tail, head.length + mid.length);
    bytes = next;
  }
  return decoder.decode(bytes);
}
const at = (source: string, needle: string) => encoder.encode(source.slice(0, source.indexOf(needle))).length;

test("Tab nests a bullet under the previous one, with its children", () => {
  const source = "- a\n- b\n  - c\n- d\n";
  const result = listIndent(source, at(source, "b"), 1);
  assert.ok(result);
  assert.equal(apply(source, result.patches), "- a\n  - b\n    - c\n- d\n");
  assert.equal(result.shift, 2);
});

test("Tab aligns under a numbered parent's text (3 columns)", () => {
  const source = "1. one\n2. two\n";
  assert.equal(apply(source, listIndent(source, at(source, "two"), 1)!.patches), "1. one\n   2. two\n");
});

test("Tab on the first item, or one already nested deeper than the previous, does nothing", () => {
  assert.equal(listIndent("- a\n- b\n", 2, 1), null);
  const nested = "- a\n  - b\n";
  assert.equal(listIndent(nested, at(nested, "b"), 1), null);
});

test("Shift+Tab outdents to the parent's column, with children; at the margin it does nothing", () => {
  const source = "- a\n  - b\n    - c\n";
  const result = listIndent(source, at(source, "b"), -1)!;
  assert.equal(apply(source, result.patches), "- a\n- b\n  - c\n");
  assert.equal(result.shift, -2);
  assert.equal(listIndent(source, 0, -1), null);
});

test("tasks indent like bullets and an empty new item can be indented", () => {
  const source = "- [ ] one\n- [ ] \n";
  const result = listIndent(source, at(source, "- [ ] \n"), 1)!;
  assert.equal(apply(source, result.patches), "- [ ] one\n  - [ ] \n");
});

test("tab-indented lists keep tabs; CRLF, BOM and text outside the item stay byte for byte", () => {
  const tabbed = "- a\n\t- b\n- c\n";
  assert.equal(apply(tabbed, listIndent(tabbed, at(tabbed, "c"), 1)!.patches), "- a\n\t- b\n\t- c\n");
  assert.equal(apply(tabbed, listIndent(tabbed, at(tabbed, "b"), -1)!.patches), "- a\n- b\n- c\n");
  const crlf = "\uFEFF# T\r\n\r\n- a\r\n- b\r\n\r\nAfter.\r\n";
  assert.equal(apply(crlf, listIndent(crlf, at(crlf, "b"), 1)!.patches), "\uFEFF# T\r\n\r\n- a\r\n  - b\r\n\r\nAfter.\r\n");
});

test("a paragraph is not a list item", () => {
  assert.equal(listIndent("Text\n", 1, 1), null);
});

test("code blocks indent with their own unit", () => {
  assert.equal(codeIndentUnit("fn x() {\n    y();\n}"), "    ");
  assert.equal(codeIndentUnit("a:\n  b: 1"), "  ");
  assert.equal(codeIndentUnit("x\n\ty"), "\t");
  assert.equal(codeIndentUnit("plain"), "\t");
  assert.equal(codeOutdent("a\n    b", 2, "    "), 4);
  assert.equal(codeOutdent("a\n  b", 2, "    "), 2);
  assert.equal(codeOutdent("a\n\tb", 2, "\t"), 1);
  assert.equal(codeOutdent("a\nb", 2, "\t"), 0);
});
