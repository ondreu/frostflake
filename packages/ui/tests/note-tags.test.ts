import assert from "node:assert/strict";
import { test } from "node:test";
import { tagsOf } from "../src/note-tags.ts";

test("a note's tags read from every list form", () => {
  const read = (yaml: string) => tagsOf(`---\n${yaml}\n---\n\nText.\n`);
  assert.deepEqual(read("tags: [a, b]"), ["a", "b"]);
  assert.deepEqual(read("tags: a, b"), ["a", "b"]);
  assert.deepEqual(read("type: Task\ntags:\n  - family\n  - home\ndue: 2026-12-24"), ["family", "home"]);
  assert.deepEqual(read("tags:\n- family"), ["family"]);
  assert.deepEqual(tagsOf("No properties."), []);
});
