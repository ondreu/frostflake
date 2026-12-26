import assert from "node:assert/strict";
import { test } from "node:test";
import { areaKeeper, groundOf, groupSpots } from "../src/graph-areas.ts";
import { createSimulation, seededRandom } from "../src/graph-force.ts";
import { DEFAULT_LOOK, forcesOf } from "../src/graph-look.ts";

const area = (ground: { x: number; y: number }[]) => Math.abs(ground.reduce((sum, { x, y }, at) => {
  const next = ground[(at + 1) % ground.length];
  return sum + x * next.y - next.x * y;
}, 0)) / 2;

test("the ground of a note ends half way to the next one, and at its reach elsewhere", () => {
  const [left, right] = groundOf([{ x: 0, y: 0 }, { x: 40, y: 0 }], 50);
  assert.ok(left.every(({ x }) => x <= 20.001));
  assert.ok(right.every(({ x }) => x >= 19.999));
  assert.ok(left.some(({ beyond }) => beyond === 1) && left.some(({ beyond }) => beyond === -1));
  const alone = groundOf([{ x: 5, y: 5 }], 50)[0];
  assert.ok(alone.every(({ x, y, beyond }) => Math.abs(Math.hypot(x - 5, y - 5) - 50) < 1e-6 && beyond === -1));
});

test("the grounds neither overlap nor leave a hole", () => {
  const points = Array.from({ length: 100 }, (_, index) => ({ x: index % 10 * 20 + index % 3, y: Math.floor(index / 10) * 20 + index % 7 }));
  const grounds = groundOf(points, 60);
  // A note in the middle has only neighbours around it.
  assert.ok(grounds[55].every(({ beyond }) => beyond >= 0));
  const middle = points.flatMap((_, index) => index % 10 > 2 && index % 10 < 7 && index > 29 && index < 70 ? [area(grounds[index])] : []);
  const usual = middle.reduce((sum, one) => sum + one, 0) / middle.length;
  assert.ok(Math.abs(usual - 400) < 30, `${usual} for each note on a grid of 20 by 20`);
});

test("groups gather side by side and stay one graph", () => {
  const random = seededRandom(4);
  const count = 90;
  const links = Array.from({ length: count - 3 }, (_, at) => ({ source: at + 3, target: random() < 0.1 ? Math.floor(random() * (at + 3)) : Math.max(at % 3, at + 3 - 3 * (1 + Math.floor(random() * 4))) }));
  const groups = Array.from({ length: count }, (_, index) => index % 3);
  const sim = createSimulation(groups.map((_, index) => ({ id: String(index) })), links, { seed: 42, ...forcesOf(DEFAULT_LOOK), groups });
  sim.tick(400);
  let same = 0;
  const gaps = sim.nodes.map((node, index) => {
    const near = sim.nodes.map((other, at) => ({ at, far: Math.hypot(other.x - node.x, other.y - node.y) })).filter(({ at }) => at !== index).sort((a, b) => a.far - b.far);
    same += near.slice(0, 4).filter(({ at }) => groups[at] === groups[index]).length;
    return near.find(({ at }) => groups[at] !== groups[index])!.far;
  });
  assert.ok(same / count / 4 > 0.7, `${same / count / 4} of the nearest notes are of the same group`);
  assert.ok(Math.min(...gaps) < 84, `the groups touch: ${Math.min(...gaps)}`);
});

test("only groups with a color and a few notes are named", () => {
  const points = Array.from({ length: 10 }, (_, index) => ({ x: index * 30, y: 0 }));
  const groups = points.map((_, index) => index < 6 ? "Work" : index < 9 ? "Rest" : "One");
  const spots = groupSpots(points, groups, new Map([["Work", 0], ["Rest", -1], ["One", 1]]), 1);
  assert.deepEqual(spots.map(({ name }) => name), ["Work"]);
});

test("the name of a scattered group stands by its own notes", () => {
  const ring = Array.from({ length: 24 }, (_, at) => ({ x: Math.cos(at * Math.PI / 12) * 600, y: Math.sin(at * Math.PI / 12) * 600 }));
  const inside = Array.from({ length: 49 }, (_, at) => ({ x: at % 7 * 40 - 120, y: Math.floor(at / 7) * 40 - 120 }));
  const [spot] = groupSpots([...ring, ...inside], [...ring.map(() => "Ring"), ...inside.map(() => "Work")], new Map([["Ring", 0]]), 1);
  assert.ok(Math.hypot(spot.dx, spot.dy) > 450, `${spot.dx}, ${spot.dy}`);
});

test("every note has a ground in the color of its group, one without links too", (t) => {
  // Only the browser draws; here a path keeps where each ground begins.
  class Path { starts: number[][] = []; moveTo(x: number, y: number) { this.starts.push([x, y]); } lineTo() {} closePath() {} }
  const before = (globalThis as Record<string, unknown>).Path2D;
  (globalThis as Record<string, unknown>).Path2D = Path;
  t.after(() => { (globalThis as Record<string, unknown>).Path2D = before; });
  const at = [[0, 0], [60, 0], [900, 0]].map(([x, y], index) => ({ id: String(index), x, y, vx: 0, vy: 0, pinned: false, degree: 0 }));
  // The third note links to nothing and nothing links to it.
  const areas = areaKeeper([{ source: 0, target: 1 }], [false, false, false])(at, ["People", "People", "Books"], new Map([["People", 3], ["Books", 5]]), false);
  assert.ok(areas && areas !== "unfinished");
  const count = (slot: number) => (areas.shapes.get(slot) as unknown as Path | undefined)?.starts.length;
  assert.equal(count(3), 2);
  assert.equal(count(5), 1, "the note without links has its own ground");
});
