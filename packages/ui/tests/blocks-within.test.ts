import assert from "node:assert/strict";
import { test } from "node:test";
import { blocksWithin } from "../src/blocks-within.ts";

test("the blocks around the window are found without asking each", () => {
  let asked = 0;
  const edges = { length: 5000, top: (at: number) => { asked += 1; return at * 30 - 60_000; }, bottom: (at: number) => { asked += 1; return at * 30 - 60_000 + 20; } };
  assert.deepEqual(blocksWithin(edges, -800, 1600), [1973, 2054]);
  assert.ok(asked <= 26, `${asked} were asked`);
  assert.deepEqual(blocksWithin(edges, 200_000, 201_000), [5000, 5000], "past the end there are none");
  assert.deepEqual(blocksWithin({ ...edges, length: 0 }, 0, 800), [0, 0]);
});
