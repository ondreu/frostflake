import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LOOK, colorSlots, fitCamera, forcesOf, groupOf, readLook, roomForNames, zoomAt } from "../src/graph-look.ts";
import { createSimulation } from "../src/graph-force.ts";

test("a saved look is read back, and a damaged one falls back to the usual", () => {
  const mine = { ...DEFAULT_LOOK, color: "tag" as const, repulsion: 200, ghosts: false };
  assert.deepEqual(readLook(JSON.stringify(mine)), mine);
  assert.deepEqual(readLook(null), DEFAULT_LOOK);
  assert.deepEqual(readLook("{broken"), DEFAULT_LOOK);
  assert.deepEqual(readLook('{"repulsion":99999,"names":"loud","arrows":"yes","color":null}'), DEFAULT_LOOK);
});

test("a note's group is its top folder or its first tag", () => {
  const note = { id: "Work/Plans/Year.md", tags: ["#home/garden", "x"], ghost: false };
  assert.equal(groupOf(note, "folder"), "Work");
  assert.equal(groupOf(note, "tag"), "home");
  assert.equal(groupOf(note, "none"), null);
  assert.equal(groupOf({ ...note, id: "Year.md", tags: [] }, "folder"), null);
  assert.equal(groupOf({ ...note, tags: [] }, "tag"), null);
  assert.equal(groupOf({ ...note, ghost: true }, "folder"), null);
});

test("groups keep their color when the graph shows other notes, and colors run out quietly", () => {
  const known = new Map<string, number>();
  assert.deepEqual([...colorSlots(["b", "a", "b", null], known)], [["b", 0], ["a", 1]]);
  assert.deepEqual([...colorSlots(["a", "a", "c"], known)], [["a", 1], ["c", 2]]);
  const many = colorSlots(Array.from({ length: 12 }, (_, index) => `g${String(index).padStart(2, "0")}`), new Map());
  assert.equal([...many.values()].filter((slot) => slot >= 0).length, 8);
  assert.equal(new Set([...many.values()].filter((slot) => slot >= 0)).size, 8);
});

test("Fit shows every note, on a wide and on a tall stage", () => {
  const points = [{ x: -900, y: -100 }, { x: 700, y: 400 }, { x: 0, y: 0 }];
  for (const [width, height] of [[1200, 700], [390, 760]]) {
    const camera = fitCamera(points, width, height, 40);
    const scale = Math.min(width, height) / camera.size;
    for (const { x, y } of points) {
      const left = width / 2 + (x - camera.x - camera.size / 2) * scale;
      const top = height / 2 + (y - camera.y - camera.size / 2) * scale;
      assert.ok(left >= 40 && left <= width - 40 && top >= 40 && top <= height - 80, `${width}: ${left}, ${top}`);
    }
  }
  assert.ok(Number.isFinite(fitCamera([], 300, 300).size));
});

test("zooming keeps the point under the pointer", () => {
  const camera = { x: -500, y: -500, size: 1000 };
  const at = { x: 250, y: -100 };
  const next = zoomAt(camera, 0.5, at);
  assert.equal((at.x - camera.x) / camera.size, (at.x - next.x) / next.size);
  assert.equal((at.y - camera.y) / camera.size, (at.y - next.y) / next.size);
});

test("names never cover one another", () => {
  const box = (index: number, x: number) => ({ index, x, y: 0, width: 50, height: 10 });
  assert.deepEqual(roomForNames([box(0, 0), box(1, 30), box(2, 50)]).map(({ index }) => index), [0, 2]);
});

// The tree forgot a note whenever two shared a cell, so close notes did not
// push each other apart.
test("every note pushes its neighbours away", () => {
  const spread = (repulsion: number) => {
    const sim = createSimulation([{ id: "a" }, { id: "b" }, { id: "c" }], [], { seed: 5, repulsion, gravity: 0, collision: 0,
      start: new Map([["a", { x: 0, y: 0 }], ["b", { x: 40, y: 0 }], ["c", { x: 0, y: 40 }]]) });
    sim.tick(1);
    return sim.nodes;
  };
  const [a, b, c] = spread(5200);
  assert.ok(a.x < 0 && a.y < 0, `a is pushed by both: ${a.x}, ${a.y}`);
  assert.ok(b.x > 40, `b: ${b.x}`);
  assert.ok(c.y > 40, `c: ${c.y}`);
});

test("stronger links and less repulsion bring linked notes closer", () => {
  const length = (look: Partial<typeof DEFAULT_LOOK>) => {
    const sim = createSimulation(Array.from({ length: 12 }, (_, index) => ({ id: `n${index}` })),
      Array.from({ length: 11 }, (_, index) => ({ source: 0, target: index + 1 })), { seed: 3, collision: 0, ...forcesOf({ ...DEFAULT_LOOK, ...look }) });
    sim.tick(400);
    return sim.nodes.slice(1).reduce((sum, node) => sum + Math.hypot(node.x - sim.nodes[0].x, node.y - sim.nodes[0].y), 0) / 11;
  };
  const usual = length({});
  assert.ok(length({ linkStrength: 300 }) < usual);
  assert.ok(length({ repulsion: 300 }) > usual);
  assert.ok(length({ linkLength: 250 }) > usual);
});
