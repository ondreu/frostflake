import assert from "node:assert/strict";
import { test } from "node:test";
import { movedRecent, openedRecent, RECENT } from "../src/recent-model.ts";

test("a move renames what is in Recent and puts nothing else there", () => {
  const recent = ["Work/Plan.md", "Home.md"];
  assert.equal(movedRecent(recent, "Work/Never opened.md", "Archive/Never opened.md"), recent);
  assert.deepEqual(movedRecent(recent, "Home.md", "Work/Home.md"), ["Work/Plan.md", "Work/Home.md"], "it keeps its place");
  assert.deepEqual(movedRecent(recent, "Home.md", "Work/Plan.md"), ["Work/Plan.md"]);
});

test("opening a file puts it first, once, in a list that stays short", () => {
  assert.deepEqual(openedRecent(["a", "b"], "b"), ["b", "a"]);
  assert.equal(openedRecent(Array.from({ length: RECENT }, (_, at) => `${at}`), "new").length, RECENT);
});
