import assert from "node:assert/strict";
import { test } from "node:test";
import { createSimulation, seededRandom } from "../src/graph-force.ts";

const chain = (count: number) => Array.from({ length: count - 1 }, (_, index) => ({ source: index, target: index + 1 }));
const specs = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `note-${index}` }));

test("the simulation converges: motion decays and linked nodes settle", () => {
  const sim = createSimulation(specs(30), chain(30), { seed: 7 });
  sim.tick(1);
  const early = sim.energy();
  const distance = () => {
    const a = sim.nodes[0]; const b = sim.nodes[1];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const earlyDistance = distance();
  sim.tick(220);
  assert.ok(sim.energy() < early / 4, `energy should decay: ${early} -> ${sim.energy()}`);
  assert.ok(distance() < earlyDistance, `linked nodes should pull together: ${earlyDistance} -> ${distance()}`);
});

test("a seed makes the layout deterministic", () => {
  const first = createSimulation(specs(40), chain(40), { seed: 42 });
  const second = createSimulation(specs(40), chain(40), { seed: 42 });
  first.tick(80); second.tick(80);
  assert.deepEqual(first.nodes.map(({ x, y }) => [x, y]), second.nodes.map(({ x, y }) => [x, y]));
  assert.notDeepEqual(seededRandom(1)(), seededRandom(2)());
});

test("collision keeps nodes apart", () => {
  const sim = createSimulation(specs(12), [], { seed: 3, repulsion: 0, gravity: 0, collision: 40 });
  for (const node of sim.nodes) { node.x = 0; node.y = 0; }
  sim.tick(40);
  let closest = Infinity;
  for (let a = 0; a < sim.nodes.length; a += 1) {
    for (let b = a + 1; b < sim.nodes.length; b += 1) {
      closest = Math.min(closest, Math.hypot(sim.nodes[a].x - sim.nodes[b].x, sim.nodes[a].y - sim.nodes[b].y));
    }
  }
  assert.ok(closest >= 30, `overlapping nodes must separate, closest=${closest}`);
});

test("2,000 nodes stay within a frame budget", () => {
  const count = 2000;
  const edges = Array.from({ length: count - 1 }, (_, index) => ({ source: index, target: Math.min(count - 1, index + 1) }));
  const sim = createSimulation(specs(count), edges, { seed: 11 });
  sim.tick(2);
  const started = performance.now();
  sim.tick(20);
  const perFrame = (performance.now() - started) / 20;
  assert.ok(perFrame < 60, `2,000 nodes should tick in under 60 ms, got ${perFrame.toFixed(2)} ms`);
});
