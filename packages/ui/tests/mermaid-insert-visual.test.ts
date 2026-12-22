import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const editor = readFileSync(new URL("../src/rich-editor.tsx", import.meta.url), "utf8");

test("the Insert block's Mermaid item opens the visual editor", () => {
  assert.match(editor, /item\.id === "mermaid"\) this\.env\.onMermaidInserted\?\.\(at\)/);
  assert.match(editor, /setMermaidVisual\(\{ index, before: .*, pending: true \}\)/);
  assert.match(editor, /<MermaidDialog start\s+onClose=/);
});
