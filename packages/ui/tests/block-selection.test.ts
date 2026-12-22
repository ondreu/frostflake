import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("selected blocks are styled by class: :has() restyled a long note for seconds on every focus change", () => {
  const css = readFileSync(new URL("../src/workspace.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = css.split("}").map((rule) => rule.split("{")[0]).filter((selector) => /ProseMirror|block-selected/.test(selector));
  assert.ok(rules.some((selector) => selector.includes(".block-selected")));
  assert.deepEqual(rules.filter((selector) => /block-selected/.test(selector) && /:has\(/.test(selector)), []);
});
