import assert from "node:assert/strict";
import { test } from "node:test";
import { listPlace, nextOption, typedOption } from "../src/themed-lists-model.ts";

const view = { width: 800, height: 600 };

test("a list opens below its control, above it near the window's foot, and never outside the window", () => {
  assert.deepEqual(listPlace({ left: 100, top: 100, bottom: 130 }, { width: 200, height: 150 }, view), { left: 100, top: 134, maxHeight: 150 });
  assert.deepEqual(listPlace({ left: 700, top: 540, bottom: 570 }, { width: 200, height: 150 }, view), { left: 592, top: 386, maxHeight: 150 });
  const long = listPlace({ left: 0, top: 250, bottom: 280 }, { width: 200, height: 4000 }, view);
  assert.ok(long.top >= 0 && long.top + long.maxHeight <= view.height, "a long list scrolls inside the window");
});

const options = ["Apple", "Banana", "Blueberry", "Cherry"].map((label) => ({ label, disabled: label === "Banana" }));

test("arrows skip what cannot be chosen and stop at the ends", () => {
  assert.equal(nextOption(options, 0, "ArrowDown"), 2);
  assert.equal(nextOption(options, 2, "ArrowUp"), 0);
  assert.equal(nextOption(options, 3, "ArrowDown"), 3);
  assert.equal(nextOption(options, 0, "ArrowUp"), 0);
  assert.equal(nextOption(options, 3, "Home"), 0);
  assert.equal(nextOption(options, 0, "End"), 3);
  assert.equal(nextOption(options, -1, "ArrowDown"), 0);
});

test("typed letters find an option", () => {
  assert.equal(typedOption(options, "c", 0), 3);
  assert.equal(typedOption(options, "blu", 0), 2);
  assert.equal(typedOption(options, "b", 0), 2, "the disabled one is passed over");
  assert.equal(typedOption(options, "x", 0), -1);
});
