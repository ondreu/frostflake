import assert from "node:assert/strict";
import { test } from "node:test";
import { LET_GO, REST, answerAfter, createMotion } from "../src/graph-motion.ts";

const nothing = { lit: null, one: null, dims: false, over: null };
const links = [{ source: 0, target: 1 }, { source: 1, target: 2 }];

test("pointing at a note never changes the picture in one step", () => {
  const motion = createMotion(3, links, []);
  const goal = { lit: new Set([0, 1]), one: 0, dims: true, over: 0 };
  let before = 0; let frames = 0;
  while (motion.step(16, goal)) {
    assert.ok(motion.focus - before < 0.15, `a jump of ${motion.focus - before}`);
    before = motion.focus;
    frames += 1;
  }
  assert.ok(frames > 15, `${frames} frames`);
  assert.deepEqual([motion.focus, ...motion.lit, ...motion.links], [1, 1, 1, 0, 1, 0]);
});

test("from one note to the next the picture stays back instead of flashing", () => {
  const motion = createMotion(3, links, []);
  while (motion.step(16, { lit: new Set([0, 1]), one: 0, dims: true, over: 0 }));
  motion.step(16, { lit: new Set([1, 2]), one: 2, dims: true, over: 2 });
  assert.equal(motion.focus, 1);
  assert.ok(motion.lit[0] > 0.8, "what was lit fades");
  while (motion.step(16, nothing));
  assert.deepEqual([motion.focus, ...motion.lit], [0, 0, 0, 0]);
  assert.equal(motion.busy, false);
});

test("a pointer that crosses a note lights nothing, and leaving waits longer than arriving", () => {
  assert.equal(answerAfter(3, null), REST);
  assert.ok(REST >= 80);
  assert.equal(answerAfter(null, 3), LET_GO);
  assert.ok(LET_GO > answerAfter(4, 3), "on the way to the next note the picture is not let go");
});
