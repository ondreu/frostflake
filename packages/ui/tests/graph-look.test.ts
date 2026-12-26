import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LOOK, colorSlots, drawnRadius, fitCamera, keepPlace, forcesOf, groupName, groupOf, namesAt, noteAt, readLook, roomForNames, typeSlots, withoutLinks, zoomAt } from "../src/graph-look.ts";
import { createSimulation } from "../src/graph-force.ts";

test("a saved look is read back, and a damaged one falls back to the usual", () => {
  const mine = { ...DEFAULT_LOOK, color: "tag" as const, repulsion: 200, ghosts: false };
  assert.deepEqual(readLook(JSON.stringify(mine)), mine);
  assert.deepEqual(readLook(null), DEFAULT_LOOK);
  assert.deepEqual(readLook("{broken"), DEFAULT_LOOK);
  assert.deepEqual(readLook('{"repulsion":99999,"names":"loud","arrows":"yes","color":null,"similarWhen":"never","areas":1}'), DEFAULT_LOOK);
});

test("a saved snowflake is the usual look: that layout is gone", () => {
  assert.deepEqual(readLook('{"shape":"flake"}'), DEFAULT_LOOK);
  assert.deepEqual(readLook('{"shape":"flake","repulsion":200}'), { ...DEFAULT_LOOK, repulsion: 200 });
  assert.ok(!("shape" in DEFAULT_LOOK) && !("flake" in forcesOf(DEFAULT_LOOK)));
});

test("a note in the folder of a type is of that type, however deep the folder is", () => {
  const kinds = typeSlots([{ name: "Book", folder: "Library/Books", icon: "book", color: "amber" }, { name: "Person", folder: "People", icon: "user" }] as never);
  const of = (id: string) => groupOf({ id, tags: [], ghost: false }, "folder", kinds);
  assert.equal(of("Library/Books/Ice.md"), "Library/Books");
  assert.equal(of("Library/Books/Old/Ice.md"), "Library/Books");
  assert.equal(of("Library/Shelf.md"), "Library");
  assert.equal(of("People/Ada.md"), "People");
  const slots = colorSlots(["Library/Books", "Library", "People"].map(String), new Map(), kinds);
  assert.equal(slots.get("Library/Books"), 5, "amber, the color of the type");
  assert.equal(slots.get("People"), 3, "violet, the color of a person");
  assert.equal(groupName("Library/Books"), "Books");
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
test("two close notes push each other away, both of them", () => {
  const sim = createSimulation([{ id: "a" }, { id: "b" }], [], { seed: 5, gravity: 0, collision: 0,
    start: new Map([["a", { x: 0, y: 0 }], ["b", { x: 40, y: 0 }]]) });
  sim.tick(1);
  const [a, b] = sim.nodes;
  assert.ok(a.x < 0, `a: ${a.x}`);
  assert.ok(b.x > 40, `b is pushed by a: ${b.x}`);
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

test("a stage that changes size leaves every note where it was on the screen", () => {
  const camera = { x: -100, y: -50, size: 600 };
  const was = { left: 300, top: 100, width: 1100, height: 700 };
  const now = { left: 300, top: 100, width: 800, height: 640 };
  const onScreen = (view: typeof camera, stage: typeof was) => {
    const scale = Math.min(stage.width, stage.height) / view.size;
    return [stage.left + stage.width / 2 + (40 - view.x - view.size / 2) * scale, stage.top + stage.height / 2 + (70 - view.y - view.size / 2) * scale]
      .map((value) => Math.round(value * 1000) / 1000);
  };
  assert.deepEqual(onScreen(keepPlace(camera, was, now), now), onScreen(camera, was));
});

test("a note is pointed at on itself, not from far off, and a finger has more room", () => {
  const notes = [{ x: 0, y: 0, degree: 1 }, { x: 40, y: 0, degree: 1 }];
  // Hundreds of notes seen whole: one pixel is about two units.
  const at = (x: number, finger = false) => noteAt(notes, { x, y: 0 }, DEFAULT_LOOK, 2, finger);
  assert.equal(at(8), 0);
  assert.equal(at(-20), null, "10 pixels beside a note is not on it");
  assert.equal(at(-20, true), 0);
  assert.equal(at(22, true), 1, "the nearer of two within reach");
});

test("names wait until the graph is zoomed in, the best linked notes first", () => {
  assert.equal(namesAt(0.5, 20), 0);
  assert.ok(namesAt(0.95, 8) > 0 && namesAt(0.95, 8) < 1);
  assert.equal(namesAt(0.95, 1), 0);
  assert.equal(namesAt(1.5, 1), 1);
  assert.ok(namesAt(1.2, 4, true) < namesAt(1.2, 4), "where groups have names, those of notes come later");
});

test("zooming in makes room: notes grow slower than the space between them", () => {
  const onScreen = (scale: number) => drawnRadius(4, DEFAULT_LOOK, 1 / scale, false) * scale;
  assert.ok(onScreen(2) > onScreen(1));
  assert.ok(onScreen(2) < onScreen(1) * 1.7);
});

test("similar but not linked leaves out pairs that link either way", () => {
  const pairs = [{ source: 0, target: 1 }, { source: 2, target: 1 }, { source: 0, target: 2 }];
  assert.deepEqual(withoutLinks(pairs, [{ source: 1, target: 0 }, { source: 2, target: 1 }]), [{ source: 0, target: 2 }]);
});
