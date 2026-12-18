import assert from "node:assert/strict";
import { test } from "node:test";
import * as menu from "../src/context-menu-model.ts";

const DOCK_INSET = 72;

test("R11 finding 5: a desktop context menu opened near the bottom stays inside the viewport", () => {
  assert.equal(typeof menu.menuPlacement, "function", "the menu has one shared placement rule");
  const result = menu.menuPlacement(
    { x: 160, y: 872 }, { width: 1440, height: 900 },
    { width: 550, height: 610 }, 0,
  );
  assert.ok(result.top >= 8, `menu starts off-screen: ${JSON.stringify(result)}`);
  assert.ok(result.top + result.maxHeight <= 900 - 8,
    `menu runs past the desktop viewport: ${JSON.stringify(result)}`);
  assert.equal(result.scrollable, true, "a tall menu must scroll to every item");
});

test("R11 finding 7: a phone menu stays above the dock and still reaches its last item", () => {
  assert.equal(typeof menu.menuPlacement, "function");
  const result = menu.menuPlacement(
    { x: 320, y: 830 }, { width: 412, height: 915 },
    { width: 300, height: 520 }, DOCK_INSET,
  );
  assert.ok(result.top >= 8, `menu starts off-screen: ${JSON.stringify(result)}`);
  assert.ok(result.top + result.maxHeight <= 915 - DOCK_INSET - 8,
    `menu covers the phone dock: ${JSON.stringify(result)}`);
  assert.ok(result.maxHeight >= 34 * 3, "at least three rows remain visible while scrolling");
});
