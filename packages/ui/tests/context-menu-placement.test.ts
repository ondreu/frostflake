import assert from "node:assert/strict";
import { test } from "node:test";
import * as menu from "../src/context-menu-model.ts";

const DOCK_INSET = 72;

test("R11 finding 5: a desktop context menu opened near the bottom stays inside the viewport", () => {
  assert.equal(typeof menu.menuPlacement, "function", "the menu has one shared placement rule");
  const result = menu.menuPlacement(
    { x: 160, y: 872 }, { width: 1440, height: 900 },
    { width: 550, height: 980 }, 0,
  );
  assert.ok(result.top >= 8, `menu starts off-screen: ${JSON.stringify(result)}`);
  assert.ok(result.top + result.maxHeight <= 900 - 8,
    `menu runs past the desktop viewport: ${JSON.stringify(result)}`);
  assert.equal(result.scrollable, true, "a tall menu must scroll to every item");
});

test("slice 2: a menu opened low on the screen flips above the pointer, not to the window top", () => {
  const height = 180;
  const pointerY = 872;
  const result = menu.menuPlacement(
    { x: 400, y: pointerY }, { width: 1440, height: 900 },
    { width: 240, height }, 0,
  );
  assert.equal(result.top, pointerY - height,
    `the bottom edge sits at the pointer instead of jumping to 8: ${JSON.stringify(result)}`);
  assert.ok(result.top > 100, `the menu jumped to the window top: ${JSON.stringify(result)}`);
});

test("slice 2: a menu with room below opens at the pointer", () => {
  const result = menu.menuPlacement(
    { x: 300, y: 300 }, { width: 1440, height: 900 },
    { width: 240, height: 180 }, 0,
  );
  assert.ok(Math.abs(result.top - 300) <= 8, `the menu did not open at the pointer: ${JSON.stringify(result)}`);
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

test("the scroll that brings a right-clicked row into view does not close its menu; a later scroll does", () => {
  assert.equal(typeof menu.scrollClosesMenu, "function", "one shared rule decides when a scroll closes the menu");
  // Measured in the browser: the side panel scrolled 13 ms after the right-click.
  assert.equal(menu.scrollClosesMenu(2049, 2062), false);
  assert.equal(menu.scrollClosesMenu(2049, 2049 + menu.MENU_OPEN_SCROLL_GRACE_MS - 1), false);
  assert.equal(menu.scrollClosesMenu(2049, 2049 + menu.MENU_OPEN_SCROLL_GRACE_MS), true);
  assert.equal(menu.scrollClosesMenu(2049, 5000), true);
});
