import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorFloating, placeCard, type Box, type Card } from "../src/menu-anchor.ts";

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

const CARD = { width: 292, height: 340 };
/** Where a placed card really is. */
function shown(at: Card): { top: number; bottom: number } {
  return at.transform ? { top: at.top - at.maxHeight, bottom: at.top } : { top: at.top, bottom: at.top + at.maxHeight };
}

test("a card with room keeps its full height, under its line or above it", () => {
  const window = { width: 1280, top: 0, bottom: 800 };
  assert.deepEqual(placeCard({ x: 300, top: 200, bottom: 226 }, CARD, window), { left: 300, top: 230, maxHeight: 340 });
  assert.deepEqual(placeCard({ x: 300, top: 700, bottom: 726 }, CARD, window), { left: 300, top: 696, maxHeight: 340, transform: "translateY(-100%)" });
});

test("a card is whole above the phone's toolbar and keyboard, wherever its line is", () => {
  // 860 high, a keyboard of 320 with a toolbar of 52, and a status bar of 32.
  const free = { width: 412, top: 32, bottom: 488 };
  for (let top = -200; top < 900; top += 7) {
    const line = { x: 390, top, bottom: top + 26 };
    const at = placeCard(line, CARD, free);
    const { top: upper, bottom: lower } = shown(at);
    assert.ok(upper >= free.top && lower <= free.bottom, `line at ${top}: ${upper} to ${lower}`);
    assert.ok(at.maxHeight >= 140, `line at ${top}: ${at.maxHeight} high`);
    assert.ok(at.left >= 8 && at.left + CARD.width <= 404);
    if (top >= free.top + 100 && line.bottom <= free.bottom - 100) assert.ok(upper >= line.bottom || lower <= line.top, `it covers the line at ${top}`);
  }
});
