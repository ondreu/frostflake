import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Every rule here is one that had a browser go through a whole long note with each block that was added.
const sheets = readdirSync(new URL("../src/", import.meta.url)).filter((name) => name.endsWith(".css")).map((name) =>
  ({ name, css: readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));
const selectors = sheets.flatMap(({ name, css }) => [...css.matchAll(/([^{};]+)\{/g)].flatMap(([, rule]) =>
  rule!.trim().startsWith("@") ? [] : rule!.split(/,(?![^(]*\))/).map((selector) => `${name}: ${selector.trim().replace(/\s+/g, " ")}`)));

test("no rule asks every element of the page what is in it", () => {
  assert.deepEqual(selectors.filter((selector) => /[\s>+~]:has\(/.test(selector.replace(/^[^:]+: /, ""))), []);
});

test("what is around a note's text is not asked what the note has in it", () => {
  // `:not(:where([data-text]))` has to come first: what stands before `:has` is looked at before it.
  const around = selectors.filter((selector) => /(\.doc-scroll|\.doc-inner|> section)[^\s>]*:has\(/.test(selector));
  assert.ok(around.length > 10);
  assert.deepEqual(around.filter((selector) => !/:not\(:where\(\[data-text\]\)\):has\(/.test(selector)), ["workspace.css: .doc-inner:has(.preview.has-comments)"]);
});

test("the page of a note is drawn with its mark, before anything in it measures itself", () => {
  assert.match(readFileSync(new URL("../src/editor.tsx", import.meta.url), "utf8"), /<section ref=\{notePage\} data-text=\{isText \? "" : undefined\}/);
});
