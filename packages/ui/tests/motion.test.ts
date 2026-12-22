import assert from "node:assert/strict";
import { test } from "node:test";
import { milliseconds } from "../src/motion.ts";

test("a duration token is read in milliseconds, also as the minifier writes it", () => {
  assert.equal(milliseconds("180ms"), 180);
  assert.equal(milliseconds(" .18s"), 180);
  assert.equal(milliseconds(""), 0);
});
