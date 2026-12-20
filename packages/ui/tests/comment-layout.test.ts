import assert from "node:assert/strict";
import { test } from "node:test";
import { stackCards } from "../src/comment-layout.ts";

test("cards sit level with their anchors when they do not collide", () => {
  assert.deepEqual(stackCards([{ top: 10, height: 40 }, { top: 200, height: 40 }]), [10, 200]);
});

test("a card that would overlap moves down below the previous one", () => {
  assert.deepEqual(stackCards([{ top: 10, height: 60 }, { top: 30, height: 40 }], 8), [10, 78]);
});

test("cards are placed in anchor order whatever the input order", () => {
  assert.deepEqual(stackCards([{ top: 100, height: 20 }, { top: 0, height: 120 }], 8), [128, 0]);
});

test("an unknown anchor follows the previous card", () => {
  assert.deepEqual(stackCards([{ top: 50, height: 20 }, { top: null, height: 20 }], 8), [50, 78]);
});

test("the focused card keeps its anchor; the cards above move up, never above zero", () => {
  assert.deepEqual(stackCards([{ top: 40, height: 60 }, { top: 60, height: 40 }], 8, 1), [0, 68]);
  assert.deepEqual(stackCards([{ top: 100, height: 60 }, { top: 120, height: 40 }], 8, 1), [52, 120]);
});
