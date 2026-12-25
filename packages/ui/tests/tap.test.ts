import assert from "node:assert/strict";
import { test } from "node:test";
import { TAP_SLOP, Tap } from "../src/tap.ts";

const at = (clientX: number, clientY: number, pointerId = 1) => ({ pointerId, clientX, clientY });

test("a press that stays where it began is a tap", () => {
  const tap = new Tap();
  tap.down(at(100, 100));
  tap.move(at(103, 98));
  assert.equal(tap.up(at(102, 99)), true);
  assert.equal(tap.up(at(102, 99)), false, "one press is one tap");
});

test("a press that moved is no tap, also when it comes back", () => {
  const tap = new Tap();
  tap.down(at(100, 100));
  assert.equal(tap.up(at(100, 100 + TAP_SLOP + 1)), false);
  tap.down(at(100, 100));
  tap.move(at(100, 60));
  assert.equal(tap.up(at(100, 100)), false);
});

test("a press the scroll took over, or of another finger, is no tap", () => {
  const tap = new Tap();
  tap.down(at(100, 100));
  tap.cancel();
  assert.equal(tap.up(at(100, 100)), false);
  tap.down(at(100, 100, 1));
  assert.equal(tap.up(at(100, 100, 2)), false);
});
