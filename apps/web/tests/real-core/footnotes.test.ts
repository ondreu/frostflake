import assert from "node:assert/strict";
import { test } from "node:test";
import { footnoteReads, hasFootnoteText, nextFootnote, planFootnote } from "../../../../packages/ui/src/footnotes.ts";
import { applyPatch, utf8Length } from "../../../../packages/ui/src/units.ts";
import { realVault } from "./host.ts";

const { host } = await realVault({});
const blocks = (source: string) => host.blocks(source);
/** Adds a footnote after the first `after` in the note. */
async function add(source: string, after: string, text = "The source."): Promise<{ source: string; reads: boolean; caret: string }> {
  const at = utf8Length(source.slice(0, source.indexOf(after) + after.length));
  const id = nextFootnote(source);
  const { patches, caret } = planFootnote(source, await blocks(source), at, id, text);
  const next = [...patches].reverse().reduce((now, patch) => applyPatch(now, 0, patch), source);
  return { source: next, reads: footnoteReads(next, await blocks(next), id), caret: new TextDecoder().decode(new TextEncoder().encode(next).subarray(0, caret!)) };
}

test("a footnote is a reference and its text, and the rest of the note stays", async () => {
  const made = await add("# Pumps\n\nThe pump is běžně old.\n\n- item\n", "old");
  assert.equal(made.source, "# Pumps\n\nThe pump is běžně old[^1].\n\n- item\n\n[^1]: The source.\n");
  assert.ok(made.reads);
  assert.ok(made.caret.endsWith("old[^1]"));
});

test("the next one gets the next number and stands under the others", async () => {
  const first = "A[^1] b[^4].\n\n[^1]: One.\n[^4]: Four.\n\nMore text.\n";
  const made = await add(first, "More");
  assert.equal(made.source, "A[^1] b[^4].\n\n[^1]: One.\n[^4]: Four.\n[^5]: The source.\n\nMore[^5] text.\n");
  assert.ok(made.reads);
  assert.ok(made.caret.endsWith("More[^5]"), "the caret counts what was added above it");
});

test("the end of a note, Windows line endings and no last newline", async () => {
  assert.equal((await add("Text", "Text")).source, "Text[^1]\n\n[^1]: The source.");
  assert.equal((await add("Text\r\n", "Text")).source, "Text[^1]\r\n\r\n[^1]: The source.\r\n");
  for (const source of ["Text", "Text\r\n", "# Title", "- one\n- two", "> quoted\n\n\n"]) {
    assert.ok((await add(source, /[a-z]+(?=\s*$)/.exec(source)![0])).reads, JSON.stringify(source));
  }
});

test("lines further in stay with the footnote above them", async () => {
  const made = await add("A[^1].\n\n[^1]: One.\n\n    Its second paragraph.\n\nEnd.\n", "A", "Two.");
  assert.equal(made.source, "A[^2][^1].\n\n[^1]: One.\n\n    Its second paragraph.\n[^2]: Two.\n\nEnd.\n");
  assert.ok(made.reads);
});

test("after a sentence that ends in ! it is a footnote, no picture", async () => {
  const made = await add("Wow! Yes.\n", "Wow!");
  assert.ok(made.reads, made.source);
});

test("where it would stay plain text it is not a footnote", async () => {
  assert.equal((await add("Run `make all` now.\n", "make")).reads, false);
  assert.equal((await add("```\ncode\n```\n", "code")).reads, false);
  assert.equal((await add("Text\n\n```\nnever closed\n", "Text")).reads, false);
});

test("a reference without a text gets one", async () => {
  const source = "A[^note].\n";
  assert.equal(hasFootnoteText(source, await blocks(source), "note"), false);
  const { patches } = planFootnote(source, await blocks(source), null, "note", " Its \n text ");
  const next = applyPatch(source, 0, patches[0]);
  assert.equal(next, "A[^note].\n\n[^note]: Its text\n");
  assert.ok(footnoteReads(next, await blocks(next), "note"));
});

test("spaces at the end of a line stay where they are", async () => {
  assert.equal((await add("Text \n", "Text ")).source, "Text [^1]\n\n[^1]: The source.\n");
  assert.equal((await add("Text  ", "Text  ")).source, "Text  [^1]\n\n[^1]: The source.");
  assert.equal((await add("Text \n", "Text")).source, "Text[^1] \n\n[^1]: The source.\n");
  const made = await add("A[^1].\n\n[^1]: One.  \n", "A", "Two.");
  assert.equal(made.source, "A[^2][^1].\n\n[^1]: One.  \n[^2]: Two.\n");
  assert.ok(made.reads);
  // Below the last line with text: the footnote's text is still under its reference.
  const { patches } = planFootnote("Text\r\n", await blocks("Text\r\n"), 6, "1", "One.");
  assert.equal(applyPatch("Text\r\n", 0, patches[0]), "Text\r\n[^1]\r\n\r\n[^1]: One.");
});

test("a reference in the footnote's own text does not stand for the one in the note", async () => {
  assert.equal((await add("Run `make all` now.\n", "make", "see [^1]")).reads, false);
  assert.ok((await add("Run it now.\n", "it", "see [^1]")).reads);
  assert.ok((await add("A[^1].\n\n[^1]: One.\n", "A", "see [^1]")).reads);
});
