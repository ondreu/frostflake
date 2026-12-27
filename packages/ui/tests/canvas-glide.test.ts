import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeCurve, edgeSides, type Rect } from "../src/canvas.ts";
import { cameraView, CanvasGlide, viewBetween, viewShowing, type GlideEdge } from "../src/canvas-glide.ts";

const at = (x: number, y: number): Rect => ({ x, y, width: 200, height: 100 });
const edge = (a: Rect, b: Rect): GlideEdge => {
  const { fromSide, toSide } = edgeSides({}, a, b);
  return { id: "e", key: `${fromSide} ${toSide}`, curve: (box) => edgeCurve(box("a")!, box("b")!, fromSide, toSide) };
};
const aim = (glide: CanvasGlide, a: Rect, b: Rect) => glide.aim([["a", a], ["b", b]], [edge(a, b)]);
const FRAME = 1000 / 60;

test("a card closes the distance to its next place over several frames and arrives exactly", () => {
  const glide = new CanvasGlide();
  aim(glide, at(0, 0), at(600, 0));
  assert.equal(glide.behind, false, "a card starts where it belongs");
  aim(glide, at(0, 0), at(620, 0));
  let before = glide.box("b")!.x;
  assert.equal(before, 600);
  let frames = 0;
  while (glide.step(FRAME)) {
    const now = glide.box("b")!.x;
    assert.ok(now > before && now - before < 10, `one frame moved the card by ${now - before}`);
    before = now;
    frames += 1;
  }
  assert.ok(frames > 3 && frames < 30, `${frames} frames`);
  assert.deepEqual(glide.box("b"), at(620, 0));
});

test("an edge that takes another side of a card bends over instead of jumping", () => {
  const glide = new CanvasGlide();
  aim(glide, at(0, 0), at(300, 130));
  const start = [...glide.curve("e")!];
  // One more step down: the edge now leaves by the bottom and enters by the top.
  aim(glide, at(0, 0), at(300, 160));
  const jump = Math.hypot(edgeCurve(at(0, 0), at(300, 160))[0] - start[0], edgeCurve(at(0, 0), at(300, 160))[1] - start[1]);
  assert.ok(jump > 100, "the sides changed");
  assert.deepEqual(glide.curve("e")!.map(Math.round), start.map(Math.round), "nothing has moved yet");
  let last = glide.curve("e")!;
  while (glide.step(FRAME)) {
    const now = glide.curve("e")!;
    assert.ok(Math.hypot(now[0] - last[0], now[1] - last[1]) < jump / 2);
    last = now;
  }
  assert.deepEqual(glide.curve("e"), edgeCurve(at(0, 0), at(300, 160)));
});

test("without movement everything is in place at once, and what is gone is forgotten", () => {
  const glide = new CanvasGlide();
  aim(glide, at(0, 0), at(300, 130));
  aim(glide, at(40, 0), at(300, 400));
  glide.step(Infinity);
  assert.equal(glide.behind, false);
  assert.deepEqual(glide.box("a"), at(40, 0));
  glide.aim([["a", at(40, 0)]], []);
  assert.equal(glide.box("b"), undefined);
  assert.equal(glide.curve("e"), undefined);
});

test("a zoom keeps the point under the pointer still all the way", () => {
  const point = { x: 400, y: 300 };
  const from = { scale: 1, x: 50, y: 20 };
  const to = { scale: 2, x: point.x - (point.x - 50) * 2, y: point.y - (point.y - 20) * 2 };
  for (const part of [0, 0.2, 0.5, 0.9, 1]) {
    const view = viewBetween(from, to, part);
    assert.ok(Math.abs((point.x - view.x) / view.scale - 350) < 1e-6 && Math.abs((point.y - view.y) / view.scale - 280) < 1e-6);
  }
  assert.equal(viewBetween(from, to, 1), to);
});

test("the view moves only as far as a card out of sight needs", () => {
  const view = { scale: 0.5, x: 10, y: 10 };
  assert.equal(viewShowing(view, at(0, 0), 800, 600), view, "in sight already");
  assert.deepEqual(viewShowing(view, at(2000, 0), 800, 600), { scale: 0.5, x: 800 - 24 - 100 - 1000, y: 10 });
  assert.deepEqual(viewShowing(view, at(0, -400), 800, 600), { scale: 0.5, x: 10, y: 24 + 200 });
  const all = { x: -4000, y: -4000, width: 9000, height: 9000 };
  assert.equal(viewShowing(view, all, 800, 600), view, "a group larger than the board already fills it");
});

test("the camera shows every point of a painted board where the view has it, and enlarges nothing once it is painted there", () => {
  const painted = { scale: 0.5, x: 40, y: -20 }, view = { scale: 1.4, x: -300, y: 75 };
  const camera = cameraView(view, painted);
  for (const point of [0, 100, -950]) {
    assert.ok(Math.abs(camera.x + camera.scale * (painted.x + painted.scale * point) - (view.x + view.scale * point)) < 1e-9);
    assert.ok(Math.abs(camera.y + camera.scale * (painted.y + painted.scale * point) - (view.y + view.scale * point)) < 1e-9);
  }
  assert.deepEqual(cameraView(view, view), { scale: 1, x: 0, y: 0 });
  assert.deepEqual(cameraView({ ...view, x: view.x + 24 }, view), { scale: 1, x: 24, y: 0 }, "a pan moves the picture and paints nothing");
});
