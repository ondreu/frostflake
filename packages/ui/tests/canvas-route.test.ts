import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeCurve, edgeGeometry, pendingEdgeCurve, type Rect, type Side } from "../src/canvas.ts";

const SIDES: Side[] = ["top", "right", "bottom", "left"];
const box = (x: number, y: number): Rect => ({ x, y, width: 200, height: 100 });
const pointsOf = (curve: number[]) => curve.flatMap((x, at) => (at % 2 ? [] : [{ x, y: curve[at + 1] }]));
const crosses = (a: { x: number; y: number }, b: { x: number; y: number }, card: Rect) =>
  Math.max(a.x, b.x) > card.x + 1 && Math.min(a.x, b.x) < card.x + card.width - 1
  && Math.max(a.y, b.y) > card.y + 1 && Math.min(a.y, b.y) < card.y + card.height - 1;

test("every edge goes only across and up or down, from any side to any side", () => {
  for (const to of [box(400, 0), box(400, 300), box(-400, 40), box(0, 300), box(60, -260), box(230, 10)]) {
    for (const fromSide of SIDES) for (const toSide of SIDES) {
      const points = pointsOf(edgeCurve(box(0, 0), to, fromSide, toSide));
      const name = `${fromSide} to ${toSide}, ${to.x},${to.y}: ${JSON.stringify(points)}`;
      for (let at = 1; at < points.length; at += 1) {
        assert.ok(Math.abs(points[at].x - points[at - 1].x) < 1e-6 || Math.abs(points[at].y - points[at - 1].y) < 1e-6, name);
      }
    }
  }
});

test("an edge goes around its two cards, not through them, when there is room", () => {
  for (const to of [box(400, 0), box(400, 300), box(-400, 240), box(0, 300)]) {
    for (const fromSide of SIDES) for (const toSide of SIDES) {
      const points = pointsOf(edgeCurve(box(0, 0), to, fromSide, toSide));
      for (let at = 1; at < points.length; at += 1) for (const card of [box(0, 0), to]) {
        assert.ok(!crosses(points[at - 1], points[at], card), `${fromSide} to ${toSide}, ${to.x},${to.y}: ${JSON.stringify(points)}`);
      }
    }
  }
});

test("facing cards at one height are joined by one straight line; others by one bend halfway", () => {
  assert.equal(edgeGeometry(box(0, 0), box(400, 0), "right", "left").path, "M 200 50 L 400 50");
  assert.deepEqual(edgeGeometry(box(0, 0), box(400, 200), "right", "left").middle, { x: 300, y: 150 });
  assert.doesNotMatch(edgeGeometry(box(0, 0), box(400, 200), "right", "left").path, /C/);
});

test("an edge in the hand turns at right angles to the pointer", () => {
  const points = pointsOf(pendingEdgeCurve(box(0, 0), "right", { x: 420, y: 333 }));
  assert.deepEqual(points.at(-1), { x: 420, y: 333 });
  for (let at = 1; at < points.length; at += 1) assert.ok(points[at].x === points[at - 1].x || points[at].y === points[at - 1].y);
});
