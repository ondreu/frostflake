import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const editor = readFileSync(new URL("../src/rich-editor.tsx", import.meta.url), "utf8");
const view = readFileSync(new URL("../src/mermaid-view.tsx", import.meta.url), "utf8");

test("the Insert block's Mermaid item opens the visual editor", () => {
  assert.match(editor, /item\.id === "mermaid"\) this\.env\.onMermaidInserted\?\.\(\)/);
  assert.match(editor, /visualRequest: mermaidVisualRequest/);
  assert.match(view, /autoOpen\?/, "the diagram accepts the one-shot request");
  assert.match(view, /void openVisual\(\)/, "the diagram opens its visual editor on request");
});
