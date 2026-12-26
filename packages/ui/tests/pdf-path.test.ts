import assert from "node:assert/strict";
import test from "node:test";
import { boxSegments, corners, pathSegments, times, viewMatrix } from "../src/pdf-path.ts";

const round = (value: unknown): unknown => Array.isArray(value) ? value.map(round) : typeof value === "number" ? Math.round(value * 100) / 100 + 0 : value;

test("relative, repeated and short commands become plain lines and curves", () => {
  assert.deepEqual(pathSegments("m1 1 2 0h1v-1z"), [["M", 1, 1], ["L", 3, 1], ["L", 4, 1], ["L", 4, 0], ["Z"]]);
  assert.deepEqual(pathSegments("M0,0L1e1-.5.5"), [["M", 0, 0], ["L", 10, -.5]]);
  assert.deepEqual(round(pathSegments("M0 0Q3 3 6 0T12 0")), [["M", 0, 0], ["C", 2, 2, 4, 2, 6, 0], ["C", 8, -2, 10, -2, 12, 0]]);
  assert.deepEqual(pathSegments("M0 0C1 1 2 1 3 0S5-1 6 0").at(-1), ["C", 4, -1, 5, -1, 6, 0]);
});

test("an arc ends where it says, also with its flags run together", () => {
  const half = pathSegments("M0 0a5 5 0 0110 0");
  assert.equal(half.length, 3);
  assert.deepEqual(round(half.at(-1)!.slice(-2)), [10, 0]);
  assert.deepEqual(round(half[1].slice(-2)), [5, -5], "over the top");
  assert.deepEqual(round(pathSegments("M0 0A5 5 0 0 0 10 0")[1].slice(-2)), [5, 5], "and under it");
});

test("arrowheads know where the line goes", () => {
  const found = corners(pathSegments("M0 0L10 0L10 10"));
  assert.deepEqual(found.map(({ at, angle }) => [at, Math.round(angle * 180 / Math.PI)]), [["start", 0], ["mid", 45], ["end", 90]]);
  assert.equal(Math.round(corners(pathSegments("M0 0C0 0 5 5 5 10"))[1].angle * 180 / Math.PI), 90);
});

test("matrices and round boxes", () => {
  assert.deepEqual(times([2, 0, 0, 2, 5, 5], [1, 0, 0, 1, 1, 1]), [2, 0, 0, 2, 7, 7]);
  assert.equal(boxSegments(0, 0, 10, 10).length, 5);
  assert.deepEqual(boxSegments(0, 0, 10, 4, [9, 9, 9, 9])[0], ["M", 2, 0], "never more than half");
});

test("a viewBox is placed in its picture as preserveAspectRatio says", () => {
  const view = { x: 10, y: 0, width: 100, height: 50 }, box = { x: 5, y: 7, width: 200, height: 200 };
  assert.deepEqual(viewMatrix(view, box), [2, 0, 0, 2, -15, 57]);
  assert.deepEqual(viewMatrix(view, box, 1), [2, 0, 0, 4, -15, 7]);
  assert.deepEqual(viewMatrix(view, box, 2, true), [4, 0, 0, 4, -35, 7]);
  assert.deepEqual(viewMatrix(view, box, 10), [2, 0, 0, 2, -15, 107]);
});
