import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const folder = new URL("../src/", import.meta.url);

test("what was done and its Undo is said in one place, not in a header or a list", () => {
  const own = readdirSync(folder).filter((name) => name.endsWith(".tsx") && /className="[^"]*(?:trash-undo|explorer-undo|properties-undo|task-toast|artifact-undo)/.test(readFileSync(new URL(name, folder), "utf8")));
  assert.deepEqual(own, [], "use Notice of notice.tsx");
});
