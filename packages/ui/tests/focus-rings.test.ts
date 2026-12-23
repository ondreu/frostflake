import assert from "node:assert/strict";
import { test } from "node:test";
import { ringIsCut } from "../src/focus-rings.ts";

const around = { left: 0, top: 0, right: 200, bottom: 100 };

test("a ring is cut when its control stands nearer to an edge than the ring reaches", () => {
  assert.equal(ringIsCut({ left: 10, top: 10, right: 190, bottom: 90 }, 4, around), false);
  assert.equal(ringIsCut({ left: 4, top: 4, right: 196, bottom: 96 }, 4, around), false, "it just fits");
  for (const control of [
    { left: 0, top: 10, right: 100, bottom: 40 }, { left: 10, top: 2, right: 100, bottom: 40 },
    { left: 10, top: 10, right: 199, bottom: 40 }, { left: 10, top: 10, right: 100, bottom: 100 },
  ]) assert.equal(ringIsCut(control, 4, around), true, JSON.stringify(control));
});

test("a container that clips one way only cuts the ring that way only", () => {
  const sideways = { left: 0, top: -Infinity, right: 200, bottom: Infinity };
  assert.equal(ringIsCut({ left: 10, top: -50, right: 100, bottom: 900 }, 4, sideways), false);
  assert.equal(ringIsCut({ left: 0, top: 10, right: 100, bottom: 40 }, 4, sideways), true);
});
