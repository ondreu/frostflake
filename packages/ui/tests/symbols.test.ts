import assert from "node:assert/strict";
import { test } from "node:test";
import katex from "../../../apps/web/node_modules/katex/dist/katex.mjs";
import { findSymbols, insertTex, nextHole, SYMBOLS, TEX_PIECES } from "../src/symbols.ts";

const chars = (words: string) => findSymbols(SYMBOLS, words).map(({ char }) => char);

test("a symbol is found by everyday words, in English and in Czech, by itself and by its LaTeX name", () => {
  assert.equal(chars("degree")[0], "°");
  assert.equal(chars("stupen")[0], "°", "without its accents");
  assert.equal(chars("Not equal")[0], "≠");
  assert.equal(chars("roughly")[0], "≈");
  assert.equal(chars("ohm")[0], "Ω");
  assert.equal(chars("\\alpha")[0], "α");
  assert.equal(chars("€")[0], "€");
  assert.deepEqual(chars("arrow right").slice(0, 1), ["→"]);
  assert.ok(chars("right arrow").includes("→"), "the order of the words does not matter");
  assert.deepEqual(chars("qwertz"), []);
  assert.equal(findSymbols(TEX_PIECES, "zlomek")[0].tex, "\\frac{}{}");
});

test("every symbol is there once in its group and all LaTeX can be drawn", () => {
  assert.equal(new Set(SYMBOLS.map(({ char }) => char)).size, SYMBOLS.length);
  for (const { char, tex, names } of SYMBOLS) {
    assert.ok(names, char);
    if (tex) assert.doesNotThrow(() => katex.renderToString(/^[_^]/.test(tex) ? `x${tex}` : tex === "'" || tex === "''" ? `x${tex}` : tex, { throwOnError: true, strict: "ignore" }), `${char} ${tex}`);
  }
  for (const { tex, show } of TEX_PIECES) for (const each of [show, `x${tex}`]) assert.doesNotThrow(() => katex.renderToString(each, { throwOnError: true, strict: "ignore" }), each);
});

test("a piece goes into the formula: a selection fills its first place, the caret goes to the next", () => {
  assert.deepEqual(insertTex("x + ", 4, 4, "\\frac{}{}"), { value: "x + \\frac{}{}", at: 10 });
  assert.deepEqual(insertTex("a+b", 0, 3, "\\frac{}{}"), { value: "\\frac{a+b}{}", at: 11 });
  assert.deepEqual(insertTex("a+b", 0, 3, "\\sqrt{}"), { value: "\\sqrt{a+b}", at: 10 });
  assert.deepEqual(insertTex("b", 0, 0, "\\alpha"), { value: "\\alpha b", at: 7 }, "a command does not run into the letter after it");
  assert.equal(nextHole("\\frac{a}{}", 7), 9);
  assert.equal(nextHole("\\frac{a}{b}", 7), null);
});
