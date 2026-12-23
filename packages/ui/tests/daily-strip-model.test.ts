import assert from "node:assert/strict";
import { test } from "node:test";
import { STRIP_SPAN, buildDateStrip, stripAnchor, wheelDays } from "../src/daily-strip-model.ts";
import { addDays } from "../src/daily-model.ts";

test("the date strip marks the selected day, today and noted days around its anchor", () => {
  const days = buildDateStrip("2026-12-14", "2026-12-15", "2026-12-14", ["2026-12-12", "2026-12-14"], 7);
  assert.equal(days.length, 15);
  assert.deepEqual([days[7].day, days[7].isToday, days[7].isSelected, days[7].hasNote], ["2026-12-14", true, false, true]);
  assert.deepEqual([days[8].day, days[8].isSelected], ["2026-12-15", true]);
  assert.deepEqual([days[5].day, days[5].hasNote, days[5].isToday], ["2026-12-12", true, false]);
  assert.deepEqual([days[7].label, days[7].weekday], ["14", "Mon"]);
});

test("the strip crosses month and year boundaries in ascending order", () => {
  const days = buildDateStrip("2026-01-02", "2026-01-02", "2026-01-02", [], 3);
  assert.deepEqual(days.map((d) => d.day), ["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"]);
});

test("an invalid anchor falls back to today instead of an empty strip", () => {
  assert.equal(buildDateStrip("not-a-day", "not-a-day", "2026-12-14", [], 2)[2].day, "2026-12-14");
});

test("the next day keeps the strip in place, so it glides by one day instead of being laid anew", () => {
  const anchor = "2026-12-14";
  const before = buildDateStrip(anchor, anchor, anchor, []).map((day) => day.day);
  const next = addDays(anchor, 1)!;
  assert.equal(stripAnchor(anchor, next), anchor);
  assert.deepEqual(buildDateStrip(stripAnchor(anchor, next), next, anchor, []).map((day) => day.day), before);
  const far = addDays(anchor, STRIP_SPAN - 1)!;
  assert.equal(stripAnchor(anchor, far), far, "near its end it is laid around the day");
  assert.equal(stripAnchor(anchor, "nonsense"), anchor);
});

test("a notch of the wheel is one day, and a touchpad's small steps add up to one", () => {
  for (const notch of [50, 100, 120, 240, 600]) assert.deepEqual(wheelDays(0, notch), { days: 1, left: 0 }, String(notch));
  assert.deepEqual(wheelDays(0, -120), { days: -1, left: 0 });
  let left = 0, days = 0;
  for (let step = 0; step < 10; step += 1) { const moved = wheelDays(left, 12); left = moved.left; days += moved.days; }
  assert.equal(days, 2);
  assert.deepEqual(wheelDays(50, -10), { days: 0, left: -10 }, "turning back starts again");
});
