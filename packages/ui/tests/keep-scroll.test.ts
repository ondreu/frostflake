import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { showInStrip } from "../src/keep-scroll.ts";

const box = (left: number, right: number) => ({ getBoundingClientRect: () => ({ left, right }) as DOMRect });

test("the chosen tab comes into sight sideways only, and one in sight moves nothing", () => {
  const strip = { ...box(10, 110), scrollLeft: 50 };
  showInStrip(strip, box(20, 100));
  assert.equal(strip.scrollLeft, 50);
  showInStrip(strip, box(90, 150));
  assert.equal(strip.scrollLeft, 90);
  showInStrip(strip, box(-20, 40));
  assert.equal(strip.scrollLeft, 60);
});

// On the phone the view's tab asked for `scrollIntoView` at every render, so
// each refresh of a gallery took the page back to its top.
test("a base never scrolls the page to its tabs", () => {
  assert.doesNotMatch(readFileSync(new URL("../src/bases.tsx", import.meta.url), "utf8"), /scrollIntoView/);
});
