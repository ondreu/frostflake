import assert from "node:assert/strict";
import { test } from "node:test";
import { farSimulation } from "../src/graph-far.ts";
import { createSimulation, seededRandom } from "../src/graph-force.ts";
import { startPlaces } from "../src/graph-start.ts";
import { RESTED } from "../src/graph-look.ts";
import { simulationFor, type ToGraphWorker } from "../src/graph-worker.ts";

/** Topics of 60 notes with a few links between them, and some notes without links. */
function vault(topics: number, loose = 40) {
  const random = seededRandom(9);
  const links: { source: number; target: number }[] = [];
  for (let topic = 0; topic < topics; topic += 1) for (let at = 1; at < 60; at += 1) {
    links.push({ source: topic * 60 + at, target: topic * 60 + Math.floor(random() ** 2 * at) });
    if (random() < 0.04) links.push({ source: topic * 60 + at, target: Math.floor(random() * topics * 60) });
  }
  return { count: topics * 60 + loose, links };
}
type Point = { x: number; y: number };
/** How many of the 5 nearest notes are of the same topic, on average from 0 to 1. */
function together(points: Point[], topics: number): number {
  let same = 0; let seen = 0;
  for (let index = 0; index < topics * 60; index += 7) {
    const near = points.map((point, other) => ({ other, far: Math.hypot(point.x - points[index].x, point.y - points[index].y) }))
      .filter(({ other }) => other !== index).sort((a, b) => a.far - b.far).slice(0, 5);
    same += near.filter(({ other }) => other < topics * 60 && Math.floor(other / 60) === Math.floor(index / 60)).length;
    seen += near.length;
  }
  return same / seen;
}

test("in a large graph the notes of one topic end up side by side", () => {
  const { count, links } = vault(30);
  const sim = createSimulation(Array.from({ length: count }, (_, index) => ({ id: String(index), degree: 2 })), links, { seed: 42 });
  sim.alpha = 0.4;
  while (sim.alpha > RESTED) sim.tick(1);
  assert.ok(together(sim.nodes, 30) > 0.8, `only ${together(sim.nodes, 30)} of the nearest notes are of the same topic`);
  assert.ok(sim.nodes.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
});

test("the start is the same every time, and notes without links stand around the others", () => {
  const { count, links } = vault(20);
  const places = startPlaces(count, links);
  assert.deepEqual(startPlaces(count, links), places);
  const far = places.map(({ x, y }) => Math.hypot(x, y));
  assert.ok(Math.min(...far.slice(1200)) > Math.max(...far.slice(0, 1200)));
  assert.deepEqual(startPlaces(3, []).length, 3);
  assert.deepEqual(startPlaces(0, []), []);
});

test("a graph laid out before keeps its places", () => {
  const { count, links } = vault(20, 0);
  const places = new Float32Array(count * 2).map((_, at) => at % 2 ? Math.floor(at / 2 / 40) * 60 : Math.floor(at / 2) % 40 * 60);
  const sim = simulationFor({ op: "start", degree: new Int32Array(count), links: Int32Array.from(links.flatMap(({ source, target }) => [source, target])), places, options: { seed: 42 } });
  assert.deepEqual([sim.nodes[41].x, sim.nodes[41].y], [60, 60]);
  assert.equal(sim.alpha, 0.2);
});

test("the view glides to what the worker sends, keeps a dragged note in the hand, and stops the worker", () => {
  const sent: ToGraphWorker[] = [];
  let ready = 0; let failed = 0; let ended = 0;
  const worker = { postMessage: (message: ToGraphWorker) => sent.push(message), terminate: () => { ended += 1; }, onmessage: null, onerror: null } as unknown as Worker;
  const sim = farSimulation([{ id: "a", degree: 1 }, { id: "b", degree: 1 }], [{ source: 0, target: 1 }],
    { start: new Map([["b", { x: 5, y: 6 }]]) }, () => { ready += 1; }, () => { failed += 1; }, worker);
  const start = sent[0] as Extract<ToGraphWorker, { op: "start" }>;
  assert.deepEqual([...start.links], [0, 1]);
  assert.deepEqual([...start.places!], [NaN, NaN, 5, 6]);
  const reply = (places: number[], alpha: number) => worker.onmessage!({ data: { places: Float32Array.from(places), alpha } } as MessageEvent);
  sim.tick();
  assert.equal(ready, 0);
  reply([0, 0, 10, 10], 0.4);
  assert.equal(ready, 1);
  assert.deepEqual([sim.nodes[1].x, sim.nodes[1].y], [10, 10]);
  sim.pin(0, 50, 50);
  reply([1, 1, 110, 10], RESTED / 2);
  sim.tick();
  assert.ok(sim.nodes[1].x > 10 && sim.nodes[1].x < 110, "no jump");
  assert.deepEqual([sim.nodes[0].x, sim.nodes[0].y], [50, 50]);
  assert.ok(sim.alpha > RESTED, "still on the way");
  for (let step = 0; step < 40; step += 1) sim.tick();
  assert.ok(sim.alpha <= RESTED, "at rest once every note has arrived");
  sim.release(0);
  assert.equal(sent.at(-1)!.op, "release");
  worker.onerror!({} as ErrorEvent);
  assert.equal(failed, 1);
  sim.stop();
  assert.equal(ended, 2);
});
