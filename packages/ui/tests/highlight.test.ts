import assert from "node:assert/strict";
import { test } from "node:test";
import { highlightedParts, highlightTokens } from "../src/highlight.ts";

test("highlightedParts covers code exactly with non-overlapping segments", () => {
  const code = "const a = 1;";
  const parts = highlightedParts(code, [{ from: 0, to: 5, className: "hljs-keyword" }]);
  assert.equal(parts.map((p) => p.text).join(""), code);
  assert.deepEqual(parts, [
    { text: "const", className: "hljs-keyword" },
    { text: " a = 1;", className: null },
  ]);
  // Overlapping tokens are trimmed so segments never overlap.
  const covered = highlightedParts(code, [
    { from: 0, to: 5, className: "hljs-keyword" },
    { from: 3, to: 7, className: "hljs-string" },
  ]);
  assert.equal(covered.map((p) => p.text).join(""), code);
  assert.ok(covered.every((p) => p.text.length > 0));
});

test("highlightedParts keeps raw text (React escapes at render)", () => {
  const code = "<div class=\"a\">&'\"";
  const parts = highlightedParts(code, []);
  assert.equal(parts.map((p) => p.text).join(""), code);
  assert.ok(!parts.some((p) => p.text.includes("&lt;") || p.text.includes("&amp;") || p.text.includes("&quot;")));
});

test("unknown or empty language returns []", async () => {
  assert.deepEqual(await highlightTokens("const x = 1;", "frobnicate-xyz"), []);
  assert.deepEqual(await highlightTokens("const x = 1;", ""), []);
  assert.deepEqual(await highlightTokens("const x = 1;", "   "), []);
});

test("JS snippet produces at least one hljs-keyword token (fake lowlight)", async () => {
  const fakeLoader = async () => ({
    highlight(lang: string, code: string) {
      assert.equal(lang, "javascript");
      return {
        type: "root",
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { className: ["hljs-keyword"] },
            children: [{ type: "text", value: code.slice(0, 5) }],
          },
          { type: "text", value: code.slice(5) },
        ],
      };
    },
  });
  const code = "const x = 1;";
  const tokens = await highlightTokens(code, "js", fakeLoader as any);
  assert.ok(tokens.some((t) => t.className === "hljs-keyword"), `expected hljs-keyword in ${JSON.stringify(tokens)}`);
  assert.equal(highlightedParts(code, tokens).map((p) => p.text).join(""), code);
});

test("every supported language is in the grammars the bundle keeps", async () => {
  // The build keeps lowlight's `common` set only (build/trim-assets.ts).
  const lowlight = await import(new URL("../../../apps/desktop/node_modules/lowlight/index.js", import.meta.url).href);
  const loader = async () => ({ common: lowlight.common, createLowlight: lowlight.createLowlight });
  const samples: Record<string, string> = {
    js: "const a = 1;", ts: "let a: number = 1;", py: "def f(): return 1", rs: "fn main() {}", sh: "echo \"$HOME\"",
    json: "{\"a\": 1}", css: "a { color: red; }", html: "<b class=\"x\">y</b>", sql: "SELECT 1 FROM t",
  };
  for (const [lang, code] of Object.entries(samples)) {
    assert.ok((await highlightTokens(code, lang, loader)).length > 0, `${lang} is not highlighted`);
  }
});
