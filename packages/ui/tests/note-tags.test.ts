import assert from "node:assert/strict";
import { test } from "node:test";
import { tagProperty, typedTags } from "../src/note-tags.ts";

test("every tag is there to change, in the property the note keeps them in", () => {
  assert.deepEqual(tagProperty([["type", "Note"], ["Tags", ["#a", "b", "c", "d", "e", "f", "g", 2026, null]]]), { key: "Tags", tags: ["a", "b", "c", "d", "e", "f", "g", "2026"] });
  assert.deepEqual(tagProperty([["tag", "one, two"]]), { key: "tag", tags: ["one", "two"] });
  assert.deepEqual(tagProperty([]), { key: "tags", tags: [] });
});

test("typed words become tags", () => {
  assert.deepEqual(typedTags(" #garden, seed swap ,, home/kitchen "), ["garden", "seed-swap", "home/kitchen"]);
  assert.deepEqual(typedTags(" , #"), []);
});
