import assert from "node:assert/strict";
import { test } from "node:test";
import { detectSeries } from "../src/grid-series.ts";

test("fill extends numeric, date, weekday and numbered-text series", () => {
  assert.equal(detectSeries(["2", "4"])?.(2), "6");
  assert.equal(detectSeries(["2026-12-31"])?.(1), "2027-01-01");
  assert.equal(detectSeries(["Friday"])?.(1), "Saturday");
  assert.equal(detectSeries(["Item 09"])?.(1), "Item 10");
});

test("a single number, gaps and irregular sequences repeat instead of extrapolating", () => {
  assert.equal(detectSeries(["7"]), null);
  assert.equal(detectSeries(["1", "", "3"]), null);
  assert.equal(detectSeries(["1", "3", "6"]), null);
});
