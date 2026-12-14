import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDateStrip, stripTargetIndex } from "../src/daily-strip-model.ts";

test("the date strip centres the selected day and marks today and noted days", () => {
  const days = buildDateStrip("2026-12-14", "2026-12-14", ["2026-12-12", "2026-12-14"]);
  assert.equal(days.length, 15);
  assert.equal(stripTargetIndex("2026-12-14", days), 7);
  assert.equal(days[7].day, "2026-12-14");
  assert.equal(days[7].isToday, true);
  assert.equal(days[7].isSelected, true);
  assert.equal(days[7].hasNote, true);
  assert.equal(days[5].day, "2026-12-12");
  assert.equal(days[5].hasNote, true);
  assert.equal(days[5].isToday, false);
  assert.ok(days.every((d) => d.label && d.weekday));
});

test("the strip crosses month and year boundaries in ascending order", () => {
  const days = buildDateStrip("2026-01-02", "2026-01-02", [], 3);
  assert.deepEqual(days.map((d) => d.day), ["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"]);
});

test("an invalid selected day falls back to today instead of an empty strip", () => {
  const days = buildDateStrip("not-a-day", "2026-12-14", [], 2);
  assert.equal(stripTargetIndex("not-a-day", days), 2);
  assert.equal(days[2].day, "2026-12-14");
});
