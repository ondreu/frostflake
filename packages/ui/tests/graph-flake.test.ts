import assert from "node:assert/strict";
import { test } from "node:test";
import { FLAKE_STEP, flakePlaces } from "../src/graph-flake.ts";
import { createSimulation } from "../src/graph-force.ts";
import { DEFAULT_LOOK, forcesOf, readLook } from "../src/graph-look.ts";

/** Six topics of `size` notes; note 0 links to the first few of each. */
function topics(size: number) {
  const links: { source: number; target: number }[] = [];
  for (let topic = 0; topic < 6; topic += 1) {
    const head = 1 + topic * size;
    links.push({ source: 0, target: head });
    for (let note = 1; note < size / 3; note += 1) links.push({ source: 0, target: head + note });
    for (let note = 1; note < size; note += 1) links.push({ source: head + note, target: head }, { source: head + note, target: head + note - 1 });
  }
  return { count: 1 + 6 * size, links };
}
const armOf = ({ x, y }: { x: number; y: number }) => (Math.round((Math.atan2(y, x) + Math.PI / 2) / (Math.PI / 3)) + 6) % 6;

test("a snowflake has six equal arms, one of them up, and a place for each note", () => {
  const { count, links } = topics(30);
  const places = flakePlaces(count, links);
  assert.deepEqual(places[0], { x: 0, y: 0 }, "the best linked note is the middle");
  const key = (x: number, y: number) => `${Math.round(x)} ${Math.round(y)}`;
  const all = new Set(places.map(({ x, y }) => key(x + 1e-7, y + 1e-7)));
  assert.equal(all.size, count, "no two notes in one place");
  const cos = Math.cos(Math.PI / 3); const sin = Math.sin(Math.PI / 3);
  for (const { x, y } of places) {
    const near = places.some((other) => Math.hypot(other.x - (x * cos - y * sin), other.y - (x * sin + y * cos)) < 0.01);
    assert.ok(near, "turned by a sixth it is the same");
  }
  const top = places.reduce((best, place) => place.y < best.y ? place : best);
  assert.ok(Math.abs(top.x) < 0.01);
  assert.deepEqual(flakePlaces(count, links), places, "the same graph, the same snowflake");
});

test("notes that link to each other share an arm", () => {
  const { count, links } = topics(20);
  const places = flakePlaces(count, links);
  for (let topic = 0; topic < 6; topic += 1) {
    assert.equal(new Set(places.slice(1 + topic * 20, 21 + topic * 20).map(armOf)).size, 1);
  }
});

test("few notes, no links and many notes all have places that do not touch", () => {
  for (const count of [0, 1, 2, 5, 40, 3000]) {
    const places = flakePlaces(count, count > 100 ? topics(500).links.filter(({ source, target }) => source < count && target < count) : []);
    assert.equal(places.length, count);
    assert.equal(new Set(places.map(({ x, y }) => `${Math.round(x)} ${Math.round(y)}`.replace("-0", "0"))).size, count);
    const arms = [0, 0, 0, 0, 0, 0];
    for (const place of places) if (Math.hypot(place.x, place.y) > 1) arms[armOf(place)] += 1;
    assert.ok(Math.max(...arms) - Math.min(...arms) <= 1, "the arms are equal");
  }
});

test("the layout brings notes to the snowflake, leaves a held one in the hand, and lets them go again", () => {
  const { count, links } = topics(10);
  const specs = Array.from({ length: count }, (_, index) => ({ id: `n${index}`, degree: 1 }));
  const sim = createSimulation(specs, links, { seed: 1, ...forcesOf({ ...DEFAULT_LOOK, shape: "flake" }) });
  const places = flakePlaces(count, links);
  const off = () => Math.max(...sim.nodes.map(({ x, y }, index) => Math.hypot(places[index].x - x, places[index].y - y)));
  sim.pin(3, 900, 900);
  sim.tick(150);
  assert.deepEqual([sim.nodes[3].x, sim.nodes[3].y], [900, 900]);
  sim.release(3);
  sim.tick(150);
  assert.ok(off() < FLAKE_STEP / 20);
  sim.setOptions(forcesOf(DEFAULT_LOOK));
  sim.reheat(1);
  sim.tick(150);
  assert.ok(off() > FLAKE_STEP, "the usual layout has its own places");
});

test("the chosen shape is kept, and an unknown one is the usual", () => {
  assert.equal(readLook('{"shape":"flake"}').shape, "flake");
  assert.equal(readLook('{"shape":"cube"}').shape, "free");
});
