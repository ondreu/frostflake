import assert from "node:assert/strict";
import { test } from "node:test";
import { planDocument, type LiveBlock } from "../src/block-writer.ts";
import { applyPatches } from "../src/history.ts";
import { inStep, sparesUntouched } from "../src/save-guard.ts";

const encoder = new TextEncoder();

/** A list as the editor holds it, nothing edited. */
function list(source: string) {
  const bytes = encoder.encode(source);
  let at = 0;
  const units = source.split(/(?<=\n)/).filter(Boolean).map((line) => {
    const start = at;
    at += encoder.encode(line).length;
    return { kind: "list_item", start, end: at, content_start: start + 2, content_end: at - 1, hash: line, inline: [] };
  });
  const blocks: LiveBlock[] = units.map((unit) => ({ type: "list_item", unit, lead: null, map: null, text: "", marks: [], clean: true }));
  return { source, bytes, units, blocks };
}

test("a save planned from the ranges of an older note is refused", () => {
  // What stood in the user's note on December 27, 2026: the note had grown, the blocks still had their old places.
  const old = list("- [[People/Ada|A person]]\n- [[People/Bob|Another one]]\n- [[People/Cyril|A third]]\n");
  const now = list(`- some words\n${old.source}`);
  const { patches } = planDocument(now.bytes, now.units, old.blocks, true);
  assert.match(applyPatches(now.source, patches), /\[\[[^\]]*\n/, "it would break lines inside the links");
  assert.equal(sparesUntouched(now.bytes, now.units, old.blocks, patches), false);
});

test("patches may meet at the edges of an untouched block and not reach into it", () => {
  const { bytes, units, blocks } = list("- one\n- two\n- three\n");
  const edited = [blocks[0], { ...blocks[1], clean: false }, blocks[2]];
  const allowed = (startByte: number, endByte: number, replacement = "") => sparesUntouched(bytes, units, edited, [{ startByte, endByte, replacement }]);
  assert.ok(allowed(8, 11, "2"), "inside the edited block");
  assert.ok(allowed(5, 12, "\n"), "all of it, with the line ending before it");
  assert.ok(allowed(0, 0, "- new\n"), "in front of the first");
  assert.ok(allowed(19, 19, "\n- new"), "after the last");
  assert.ok(!allowed(4, 8), "the end of the block above");
  assert.ok(!allowed(8, 13), "the start of the block below");
  assert.ok(!allowed(3, 3, "\n"), "a line end put into a block");
  assert.ok(!sparesUntouched(bytes, units, edited, [{ startByte: 9, endByte: 10, replacement: "" }, { startByte: 8, endByte: 9, replacement: "" }]), "out of order");
  // A block that was deleted is no untouched one.
  assert.ok(sparesUntouched(bytes, units, [blocks[0], blocks[2]], [{ startByte: 6, endByte: 12, replacement: "" }]));
});

test("a block twice, out of its order or of another note is refused", () => {
  const { bytes, units, blocks } = list("- one\n- two\n");
  assert.ok(sparesUntouched(bytes, units, blocks, []));
  assert.ok(!sparesUntouched(bytes, units, [blocks[1], blocks[0]], []));
  assert.ok(!sparesUntouched(bytes, units, [blocks[0], blocks[0]], []));
  assert.ok(!sparesUntouched(bytes, units, [{ ...blocks[0], unit: null }], []));
  assert.ok(!sparesUntouched(bytes, units, list("- one\n- two\n").blocks, []), "the same text, read another time");
});

test("entries and the page must be the same blocks", () => {
  const content = (text: string) => ({ size: text.length });
  const units = [{ hash: "a" }, { hash: "f" }, { hash: "b" }];
  const [a, b] = [content("one"), content("two")];
  const entries = [{ kind: "text" as const, unit: units[0], base: a }, { kind: "atom" as const, unit: units[1], base: null }, { kind: "text" as const, unit: units[2], base: b }];
  const text = (of: { size: number }) => ({ type: { name: "textUnit" }, attrs: {}, content: of });
  const atom = (hash: string) => ({ type: { name: "atomUnit" }, attrs: { hash }, content: content("") });
  assert.ok(inStep(entries, [text(a), atom("f"), text(b)], units));
  assert.ok(inStep(entries, [text(content("one!")), atom("f"), text(content(""))], units), "edited, and emptied");
  assert.ok(!inStep(entries, [text(a), text(b)], units), "the formula is gone from the page alone");
  assert.ok(!inStep(entries, [text(a), atom("g"), text(b)], units), "another formula");
  assert.ok(!inStep([entries[0], entries[2]], [text(b), text(a)], units), "two blocks changed places");
  assert.ok(!inStep(entries, [text(a), atom("f"), text(b)], [...units.slice(0, 2), { hash: "b" }]), "a unit of an older note");
});
