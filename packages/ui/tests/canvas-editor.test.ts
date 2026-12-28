import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  MIN_CARD, NOTHING, canvasColor, clickSelect, connectChange, deleteChanges, edgeGeometry, edgeSides, facing,
  TEXTURE_TILE, gridSpacing, labelLines, groupsInOrder, texturePlace, nearestSide, wheelZoom, nodeAt, parseCanvas, rectSelect, resizeBox, snapMove, snapResize, type CanvasNode,
} from "../src/canvas.ts";

const FIXTURES = new URL("../../../crates/pkm-core/tests/fixtures/canvas/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");

const text = (id: string, x: number, y: number, width = 100, height = 50): CanvasNode =>
  ({ id, type: "text", text: id, x, y, width, height });
const group = (id: string, x: number, y: number, width: number, height: number): CanvasNode =>
  ({ id, type: "group", x, y, width, height });

// ---- Edge sides (finding 7) ---------------------------------------------------

test("an edge's stored sides are drawn as stored, even when other sides face better", () => {
  const [a, b] = [text("a", 0, 0), text("b", 400, 0)];
  const edge = { fromSide: "bottom" as const, toSide: "top" as const };
  assert.deepEqual(edgeSides(edge, a, b), { fromSide: "bottom", toSide: "top" });
  // The path leaves a's bottom middle and reaches b's top middle.
  assert.match(edgeGeometry(a, b, edge.fromSide, edge.toSide).path, /^M 50 50 .* L 450 0$/);
});

test("an edge without stored sides gets the facing sides for drawing only", () => {
  const [a, b] = [text("a", 0, 0), text("b", 400, 0)];
  const edge: { fromSide?: "top"; toSide?: "top" } = {};
  assert.deepEqual(edgeSides(edge, a, b), { fromSide: "right", toSide: "left" });
  assert.deepEqual(edge, {}, "nothing is added to the edge");
  // Moving b below a changes only the drawn sides.
  assert.deepEqual(edgeSides(edge, a, text("b", 0, 400)), { fromSide: "bottom", toSide: "top" });
});

test("a connection drawn from a dot stores both sides", () => {
  assert.deepEqual(connectChange("e1", "a", "right", "b", "top"), {
    op: "connect", edge: { id: "e1", fromNode: "a", fromSide: "right", toNode: "b", toSide: "top" },
  });
  assert.equal(connectChange("e1", "a", "right", "a", "left"), null, "no edge from a card to itself");
});

test("a dropped edge attaches to the side of the card nearest the pointer", () => {
  const box = { x: 0, y: 0, width: 200, height: 100 };
  assert.equal(nearestSide(box, { x: 100, y: 2 }), "top");
  assert.equal(nearestSide(box, { x: 100, y: 97 }), "bottom");
  assert.equal(nearestSide(box, { x: 3, y: 50 }), "left");
  assert.equal(nearestSide(box, { x: 199, y: 40 }), "right");
  assert.equal(facing(box, { x: 0, y: 500, width: 10, height: 10 }), "bottom");
});

// ---- Snapping (finding 5) -----------------------------------------------------

const options = { enabled: true, threshold: 6, grid: 20 };

test("a moved card snaps its left edge to another card's left edge, with a guide", () => {
  const other = { x: 100, y: 0, width: 200, height: 80 };
  const result = snapMove({ x: 104, y: 300, width: 120, height: 60 }, [other], options);
  assert.equal(result.box.x, 100);
  assert.equal(result.box.y, 300, "y falls back to the grid (300 is on it)");
  assert.deepEqual(result.guides, [{ axis: "x", at: 100, from: 0, to: 360 }]);
});

test("centres align too, and the closest line wins", () => {
  const other = { x: 0, y: 0, width: 200, height: 100 }; // centre x 100, right 200
  const result = snapMove({ x: 47, y: 503, width: 100, height: 40 }, [other], options); // centre 97
  assert.equal(result.box.x, 50, "centre 97 → 100");
  assert.equal(result.box.y, 500, "nothing to align: the grid");
});

test("without a line in reach the card snaps to the grid; with Alt nothing snaps", () => {
  assert.deepEqual(snapMove({ x: 33, y: 47, width: 10, height: 10 }, [], options).box, { x: 40, y: 40, width: 10, height: 10 });
  const off = snapMove({ x: 33, y: 47, width: 10, height: 10 }, [{ x: 30, y: 0, width: 10, height: 10 }], { ...options, enabled: false });
  assert.deepEqual(off, { box: { x: 33, y: 47, width: 10, height: 10 }, guides: [], gaps: [] });
});

test("a resize snaps the moving edge and keeps the opposite one", () => {
  const start = { x: 0, y: 0, width: 200, height: 100 };
  const other = { x: 300, y: 0, width: 50, height: 50 };
  const result = snapResize(start, "se", 97, 13, [other], options);
  assert.deepEqual(result.box, { x: 0, y: 0, width: 300, height: 120 });
  assert.equal(result.guides[0].axis, "x");
  assert.equal(result.guides[0].at, 300);
});

// ---- Resize bounds (finding 4) --------------------------------------------------

test("each corner resizes from the opposite corner", () => {
  const start = { x: 100, y: 100, width: 200, height: 100 };
  assert.deepEqual(resizeBox(start, "se", 50, 20), { x: 100, y: 100, width: 250, height: 120 });
  assert.deepEqual(resizeBox(start, "nw", -50, -20), { x: 50, y: 80, width: 250, height: 120 });
  assert.deepEqual(resizeBox(start, "ne", 10, 10), { x: 100, y: 110, width: 210, height: 90 });
  assert.deepEqual(resizeBox(start, "sw", 10, 10), { x: 110, y: 100, width: 190, height: 110 });
});

test("a resize never goes below the minimum size and never flips the card", () => {
  const start = { x: 0, y: 0, width: 200, height: 100 };
  assert.deepEqual(resizeBox(start, "se", -500, -500), { x: 0, y: 0, ...MIN_CARD });
  assert.deepEqual(resizeBox(start, "nw", 500, 500), { x: 200 - MIN_CARD.width, y: 100 - MIN_CARD.height, ...MIN_CARD });
  const snapped = snapResize(start, "se", -500, -500, [{ x: 10, y: 10, width: 5, height: 5 }], options);
  assert.ok(snapped.box.width >= MIN_CARD.width && snapped.box.height >= MIN_CARD.height);
});

// ---- Selection (finding 6) ------------------------------------------------------

test("a click selects one item; Shift adds and removes; a click on a selected item keeps the group", () => {
  let selection = clickSelect(NOTHING, { kind: "node", id: "a" }, false);
  assert.deepEqual(selection, { nodes: ["a"], edges: [] });
  selection = clickSelect(selection, { kind: "edge", id: "e" }, true);
  selection = clickSelect(selection, { kind: "node", id: "b" }, true);
  assert.deepEqual(selection, { nodes: ["a", "b"], edges: ["e"] });
  assert.equal(clickSelect(selection, { kind: "node", id: "b" }, false), selection, "kept for a drag");
  assert.deepEqual(clickSelect(selection, { kind: "node", id: "a" }, true), { nodes: ["b"], edges: ["e"] });
  assert.deepEqual(clickSelect(selection, { kind: "edge", id: "f" }, false), { nodes: [], edges: ["f"] });
});

test("a drag rectangle picks touched cards, and a group only when it holds all of it", () => {
  const nodes = [group("g", 0, 0, 500, 500), text("in", 50, 50), text("far", 1000, 1000)];
  assert.deepEqual(rectSelect(nodes, { x: 40, y: 40, width: 30, height: 30 }).nodes, ["in"]);
  assert.deepEqual(rectSelect(nodes, { x: -10, y: -10, width: 600, height: 600 }).nodes, ["g", "in"]);
  assert.deepEqual(rectSelect(nodes, { x: 990, y: 990, width: 20, height: 20 }, { nodes: ["in"], edges: ["e"] }),
    { nodes: ["in", "far"], edges: ["e"] });
});

test("Delete removes the selected nodes and only the selected edges that survive them", () => {
  const edges = [
    { id: "e1", fromNode: "a", toNode: "b", fromArrow: false, toArrow: true },
    { id: "e2", fromNode: "b", toNode: "c", fromArrow: false, toArrow: true },
  ];
  assert.deepEqual(deleteChanges({ nodes: ["a"], edges: ["e1", "e2"] }, edges), [
    { op: "remove", id: "a" }, { op: "disconnect", id: "e2" },
  ]);
  assert.deepEqual(deleteChanges(NOTHING, edges), []);
});

test("the card under a point is the top card, then a group", () => {
  const nodes = [group("g", 0, 0, 500, 500), text("a", 10, 10), text("b", 20, 20)];
  assert.equal(nodeAt(nodes, { x: 25, y: 25 })?.id, "b");
  assert.equal(nodeAt(nodes, { x: 25, y: 25 }, "b")?.id, "a");
  assert.equal(nodeAt(nodes, { x: 400, y: 400 })?.id, "g");
  assert.equal(nodeAt(nodes, { x: 900, y: 900 }), undefined);
});

test("a group never hides one that stands in it, whatever their order in the file", () => {
  const nodes = [group("small", 100, 100, 200, 200), group("large", 0, 0, 500, 500), text("a", 120, 120)];
  assert.equal(nodeAt(nodes, { x: 290, y: 290 })?.id, "small");
  assert.deepEqual(groupsInOrder(nodes).map((node) => node.id), ["large", "small"]);
});

test("an edge let go on a card's dot, just outside the card, lands on the card and not on its group", () => {
  const nodes = [group("g", 0, 0, 500, 500), text("a", 100, 100)];
  assert.equal(nodeAt(nodes, { x: 96, y: 125 }, undefined, 10)?.id, "a");
  assert.equal(nodeAt(nodes, { x: 80, y: 125 }, undefined, 10)?.id, "g");
});

test("one notch of a mouse wheel zooms by a tenth, in every browser's units, and a pinch follows the fingers", () => {
  for (const event of [{ deltaY: -100, deltaMode: 0 }, { deltaY: -120, deltaMode: 0 }, { deltaY: -3, deltaMode: 1 }]) {
    for (const pinch of [false, true]) {
      const factor = wheelZoom(event, pinch);
      assert.ok(factor > 1.05 && factor < 1.15, `${JSON.stringify(event)}: ${factor}`);
      assert.ok(Math.abs(factor * wheelZoom({ ...event, deltaY: -event.deltaY }, pinch) - 1) < 1e-9, "back again");
    }
  }
  assert.ok(Math.abs(wheelZoom({ deltaY: -4, deltaMode: 0 }, true) - Math.exp(0.04)) < 1e-9);
});

test("the background grid keeps its dots at least 12 px apart and scales with zoom", () => {
  assert.equal(gridSpacing(1), 20);
  assert.equal(gridSpacing(2), 40);
  assert.equal(gridSpacing(0.25), 20);
  assert.equal(gridSpacing(0.1), 16);
});

// ---- Obsidian files open as they are (finding 11) ---------------------------------

test("every Obsidian-shaped fixture opens with all its nodes and edges", () => {
  const names = readdirSync(FIXTURES).filter((name) => name.endsWith(".canvas"));
  assert.ok(names.length >= 5);
  for (const name of names) {
    const source = fixture(name);
    const raw = JSON.parse(source);
    const canvas = parseCanvas(source);
    assert.deepEqual(canvas.problems, [], name);
    assert.equal(canvas.nodes.length, raw.nodes.length, name);
    assert.equal(canvas.edges.length, raw.edges.length, name);
    for (const node of canvas.nodes) {
      const original = raw.nodes.find((item: { id: string }) => item.id === node.id);
      assert.deepEqual([node.x, node.y, node.width, node.height], [original.x, original.y, original.width, original.height], `${name} ${node.id}`);
      assert.equal(node.color, original.color, `${name} ${node.id} color`);
      if (original.color) assert.ok(canvasColor(original.color), `${name}: color ${original.color} is drawn`);
    }
    for (const edge of canvas.edges) {
      const original = raw.edges.find((item: { id: string }) => item.id === edge.id);
      assert.equal(edge.fromSide, original.fromSide, `${name} ${edge.id}`);
      assert.equal(edge.toSide, original.toSide, `${name} ${edge.id}`);
      assert.equal(edge.label, original.label);
      assert.equal(edge.toArrow, original.toEnd !== "none");
      assert.equal(edge.fromArrow, original.fromEnd === "arrow");
    }
  }
});

test("groups keep their labels and background images", () => {
  const canvas = parseCanvas(fixture("research-map.canvas"));
  const literature = canvas.nodes.find((node) => node.id === "5d6e7f8091a2b3c4");
  assert.deepEqual(literature && literature.type === "group" && [literature.label, literature.background, literature.backgroundStyle],
    ["Literature", "Attachments/paper-texture.png", "repeat"]);
  const file = canvas.nodes.find((node) => node.id === "1a2b3c4d5e6f7a8b");
  assert.deepEqual(file && file.type === "file" && [file.file, file.subpath], ["Papers/Smith 2024.md", "#Results"]);
});

test("the dots stay on the board's grid at every zoom, on whole tiles", () => {
  for (const scale of [0.05, 0.31, 0.59, 0.61, 1, 1.1, 1.331, 2.7, 4]) for (const x of [-731.25, 0, 13, 502.4]) {
    const place = texturePlace({ x, y: 0, scale });
    // The middle of a tile, where its dot is, in canvas units.
    const dot = (tile: number) => (place.x + (tile + 0.5) * TEXTURE_TILE * place.scale - x) / scale;
    for (const tile of [0, 1, 40]) assert.ok(Math.abs(dot(tile) / 20 - Math.round(dot(tile) / 20)) < 1e-6, `${scale}: a dot at ${dot(tile)}`);
    // Dots that go when the board is zoomed out leave the ones on wider lines, counted from zero.
    const wide = gridSpacing(scale) / scale;
    assert.ok(Math.abs(dot(3) / wide - Math.round(dot(3) / wide)) < 1e-6);
    // The layer covers the board: a tile before its edge, and past the other one.
    assert.ok(place.x <= 0 && place.x + place.room * 400 * place.scale >= 400, `${scale}: ${JSON.stringify(place)}`);
  }
});

test("a long label of an arrow is broken into lines at its spaces", () => {
  assert.deepEqual(labelLines("sends"), ["sends"]);
  assert.deepEqual(labelLines("Sends every change to the office"), ["Sends every change to the", "office"]);
  assert.deepEqual(labelLines("one\ntwo"), ["one", "two"]);
  assert.deepEqual(labelLines(`a ${"b".repeat(40)} c`), ["a", "b".repeat(40), "c"]);
  assert.deepEqual(labelLines("  "), []);
});
