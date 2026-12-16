import assert from "node:assert/strict";
import test from "node:test";
import { placeCardMenu, type MenuRect } from "../src/hearth-menu.ts";

const anchor = (top: number, right: number): MenuRect => ({ top, right, bottom: top + 36, left: right - 36, width: 36, height: 36 });

// Dana run 6, finding 1: Web phone 412x915, last card's menu opened at the
// bottom of the Hearth. The menu measured [185,702,196,354] with the dock at
// [10,843,392,58] and Remove card at y=1006, outside the viewport.
const PHONE = { width: 412, height: 915 };
const DOCK_TOP = 843;
const MENU = { width: 196, height: 354 };

test("finding 1: the last card's menu fits above the phone dock with Remove card reachable", () => {
  const placement = placeCardMenu(anchor(661, 381), PHONE, DOCK_TOP, MENU);
  const bottom = placement.top + Math.min(placement.maxHeight, MENU.height);
  assert.ok(placement.top >= 8, `the menu starts off-screen: ${JSON.stringify(placement)}`);
  assert.ok(bottom <= DOCK_TOP - 8,
    `the menu (bottom ${bottom}) still runs under the phone dock at ${DOCK_TOP}: ${JSON.stringify(placement)}`);
  assert.ok(placement.left >= 8 && placement.left + MENU.width <= PHONE.width - 8,
    `the menu is outside the phone's safe area: ${JSON.stringify(placement)}`);
});

test("finding 1: a menu taller than the safe viewport scrolls to every item", () => {
  const small = { width: 412, height: 400 };
  const placement = placeCardMenu(anchor(150, 381), small, 328, MENU);
  assert.ok(placement.top >= 8, `the menu starts off-screen: ${JSON.stringify(placement)}`);
  assert.ok(placement.top + placement.maxHeight <= 328 - 8,
    `the clipped menu still reaches behind the dock: ${JSON.stringify(placement)}`);
  assert.equal(placement.scrollable, true, "a clipped menu must scroll to reach every item");
  assert.ok(placement.maxHeight >= 34 * 3, "at least three menu rows must remain visible while scrolling");
});
