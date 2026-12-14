import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorFloating, type Box } from "../src/menu-anchor.ts";

function trigger(left: number, top: number, width = 32, height = 28): Box {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

test("a menu opens under its trigger, not at the toolbar start", () => {
  const at = anchorFloating(trigger(640, 220), { width: 210, height: 180 }, { width: 1280, height: 800 });
  assert.deepEqual(at, { left: 640, top: 252, placement: "below" });
});

test("a menu is clamped to the right and bottom edges of a desktop viewport", () => {
  const at = anchorFloating(trigger(1200, 760), { width: 210, height: 180 }, { width: 1280, height: 800 });
  assert.equal(at.left, 1062);
  assert.ok(at.top + 180 <= 792, `menu left the viewport: ${at.top}`);
});

test("a menu flips above a trigger near the bottom, including on a phone", () => {
  const at = anchorFloating(trigger(300, 820), { width: 260, height: 300 }, { width: 412, height: 915 });
  assert.equal(at.placement, "above");
  assert.equal(at.left, 144);
  assert.ok(at.top < 820);
  assert.ok(at.top >= 8);
});

test("a menu taller than the viewport stays reachable inside it", () => {
  const at = anchorFloating(trigger(24, 900), { width: 500, height: 1200 }, { width: 390, height: 844 });
  assert.equal(at.left, 8);
  assert.equal(at.top, 8);
});
