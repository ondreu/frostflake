import { test } from "node:test";
import assert from "node:assert/strict";
import { cutout, type Cover } from "../src/canvas-cutout.ts";

/** Whether a path of polygons has this point; the pieces never overlap, so one that has it is enough. */
const inside = (path: string, x: number, y: number) => path.split("Z").filter(Boolean).some((piece) => {
  const points = piece.slice(1).split("L").map((point) => point.split(" ").map(Number));
  let odd = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [[ax, ay], [bx, by]] = [points[i], points[j]];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  }
  return odd;
});
const covered = ({ x, y, width, height, radius }: Cover, at: number, down: number) => {
  const r = Math.min(radius, width / 2, height / 2);
  const [dx, dy] = [Math.max(x + r - at, at - (x + width - r), 0), Math.max(y + r - down, down - (y + height - r), 0)];
  return at > x && at < x + width && down > y && down < y + height && dx * dx + dy * dy <= r * r;
};

test("a page beside the board shows everywhere but under the cards, corners and dots over it", () => {
  const covers: Cover[] = [
    { x: 150, y: 90, width: 100, height: 100, radius: 10 },
    // Two that overlap each other, and one of them the first.
    { x: 130, y: 70, width: 60, height: 40, radius: 12 },
    { x: -6, y: 40, width: 12, height: 12, radius: 6 },
    { x: 40.5, y: -20, width: 30, height: 200, radius: 0 },
  ];
  const path = cutout(200, 120, covers)!;
  for (let y = 0.51; y < 120; y += 1.7) for (let x = 0.53; x < 200; x += 1.7) {
    // Within a pixel of an edge either is right.
    const near = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([dx, dy]) => covers.some((cover) => covered(cover, x + dx, y + dy)));
    const here = covers.some((cover) => covered(cover, x, y));
    if (near.some((side) => side !== here)) continue;
    assert.equal(inside(path, x, y), !here, `at ${x}, ${y}`);
  }
});

test("nothing over it is no path at all, and all of it covered is one without area", () => {
  assert.equal(cutout(200, 120, [{ x: 200, y: 0, width: 50, height: 50, radius: 0 }]), null);
  assert.equal(cutout(200, 120, [{ x: -5, y: -5, width: 300, height: 300, radius: 0 }]), "M0 0Z");
});
