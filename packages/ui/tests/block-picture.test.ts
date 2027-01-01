import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The view in the context is always the newest, while a table is drawn again only some time after a save. Read later,
// by a cell that opens, `view.bytes` would be the new bytes at the old places: text from elsewhere, written over the cell.
test("a block reads its text from the picture it was drawn from, not from the newest view", () => {
  const source = readFileSync(new URL("../src/rich-editor.tsx", import.meta.url), "utf8");
  const start = source.indexOf("function AtomUnitNode("), body = source.slice(start, source.indexOf("\n}\n", start));
  assert.ok(start > 0 && body.includes("<TableGrid"));
  assert.match(body, /const \{ units, bytes \} = view;/);
  assert.doesNotMatch(body, /view\.(bytes|units)/);
});
