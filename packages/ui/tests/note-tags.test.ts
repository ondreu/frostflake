import assert from "node:assert/strict";
import { test } from "node:test";
import { tagProperty, tagsOf, typedTags } from "../src/note-tags.ts";

test("a note's tags read from every list form", () => {
  const read = (yaml: string) => tagsOf(`---\n${yaml}\n---\n\nText.\n`);
  assert.deepEqual(read("tags: [a, b]"), ["a", "b"]);
  assert.deepEqual(read("tags: a, b"), ["a", "b"]);
  assert.deepEqual(read("type: Task\ntags:\n  - family\n  - home\ndue: 2026-12-24"), ["family", "home"]);
  assert.deepEqual(read("tags:\n- family"), ["family"]);
  assert.deepEqual(tagsOf("No properties."), []);
});

test("every tag is there to change, in the property the note keeps them in", () => {
  assert.deepEqual(tagProperty([["type", "Note"], ["Tags", ["#a", "b", "c", "d", "e", "f", "g", 2026, null]]]), { key: "Tags", tags: ["a", "b", "c", "d", "e", "f", "g", "2026"] });
  assert.deepEqual(tagProperty([["tag", "one, two"]]), { key: "tag", tags: ["one", "two"] });
  assert.deepEqual(tagProperty([]), { key: "tags", tags: [] });
});

test("typed words become tags", () => {
  assert.deepEqual(typedTags(" #garden, seed swap ,, home/kitchen "), ["garden", "seed-swap", "home/kitchen"]);
  assert.deepEqual(typedTags(" , #"), []);
});
