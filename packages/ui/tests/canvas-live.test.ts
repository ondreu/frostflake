import { test } from "node:test";
import assert from "node:assert/strict";
import { curvePoint, edgeCurve, looseEdgeCurve, reconnectChange, reconnected } from "../src/canvas.ts";
import { fileCardSize, hearthFence, hearthText, soleFence, TASKS_TEXT } from "../src/canvas-embed.ts";
import { inSight, toolbarPlace } from "../src/canvas-place.ts";
import { watchedHost } from "../src/canvas-card-host.ts";
import type { NoteHost } from "../src/host.ts";

const frame = { width: 800, height: 600 };
const bar = { width: 300, height: 40 };

test("the toolbar floats above its card, below it without room, and at the frame's edge over a card that fills it", () => {
  assert.deepEqual(toolbarPlace({ x: 200, y: 200, width: 200, height: 100 }, bar, frame), { x: 150, y: 148 });
  assert.deepEqual(toolbarPlace({ x: 200, y: 20, width: 200, height: 100 }, bar, frame), { x: 150, y: 132 });
  assert.deepEqual(toolbarPlace({ x: 0, y: -50, width: 800, height: 700 }, bar, frame), { x: 250, y: 8 });
});

test("the toolbar stays inside the frame and clear of the zoom buttons", () => {
  assert.equal(toolbarPlace({ x: -100, y: 200, width: 120, height: 100 }, bar, frame).x, 8);
  assert.equal(toolbarPlace({ x: 700, y: 200, width: 120, height: 100 }, bar, frame).x, 492);
  const zoom = { x: 750, y: 10, width: 42, height: 150 };
  assert.equal(toolbarPlace({ x: 700, y: 200, width: 120, height: 100 }, bar, frame, zoom).x, 442);
});

test("a card is in sight near the frame, and not when it is far off or drawn too small to read", () => {
  const nodes = [
    { id: "in", x: 0, y: 0, width: 200, height: 100 },
    { id: "near", x: 900, y: 0, width: 200, height: 100 },
    { id: "far", x: 5000, y: 0, width: 200, height: 100 },
  ];
  assert.deepEqual([...inSight(nodes, { x: 0, y: 0, scale: 1 }, frame)], ["in", "near"]);
  assert.deepEqual([...inSight(nodes, { x: 0, y: 0, scale: 0.1 }, frame)], []);
});

const edge = { id: "e", fromNode: "a", toNode: "b", toSide: "left" as const };

test("an end moves to another card or side; the same place and the edge's other card change nothing", () => {
  assert.deepEqual(reconnectChange(edge, "to", "c", "top"), { op: "reconnect", id: "e", end: "to", node: "c", side: "top" });
  assert.deepEqual(reconnectChange(edge, "to", "b", "top"), { op: "reconnect", id: "e", end: "to", node: "b", side: "top" });
  assert.equal(reconnectChange(edge, "to", "b", "left"), null);
  assert.equal(reconnectChange(edge, "to", "a", "left"), null);
  assert.equal(reconnectChange(edge, "from", "b", "left"), null);
  assert.deepEqual(reconnected(edge, "from", "c", "top"), { ...edge, fromNode: "c", fromSide: "top" });
});

test("a loose edge keeps its other end on its card and its direction", () => {
  const card = { x: 0, y: 0, width: 100, height: 100 };
  const point = { x: 400, y: 300 };
  const to = looseEdgeCurve(card, "right", "to", point), from = looseEdgeCurve(card, "right", "from", point);
  assert.deepEqual([to[0], to[1], to[10], to[11]], [100, 50, 400, 300]);
  assert.deepEqual([from[0], from[1], from[10], from[11]], [400, 300, 100, 50]);
});

test("a handle stands on the curve, a set way from its end and never past the middle", () => {
  const line = edgeCurve({ x: -100, y: -50, width: 100, height: 100 }, { x: 300, y: -50, width: 100, height: 100 });
  assert.ok(Math.abs(curvePoint(line, "from", 20).x - 20) < 0.5);
  assert.ok(Math.abs(curvePoint(line, "to", 20).x - 280) < 0.5);
  assert.ok(Math.abs(curvePoint(line, "from", 900).x - 150) < 0.5);
});

test("a fence owns a card only when it is all the card holds", () => {
  assert.deepEqual(soleFence(TASKS_TEXT), { kind: "tasks", body: "not done\nsort by due" });
  assert.deepEqual(soleFence("\n```base\nviews: []\n```\n"), { kind: "base", body: "views: []" });
  for (const other of ["Words\n\n```tasks\nnot done\n```", "```tasks\na\n```\n\n```tasks\nb\n```", "```js\n1\n```", "```tasks\nnot done"]) assert.equal(soleFence(other), null, other);
});

test("a Hearth card is its id and its name, whatever the name holds", () => {
  const text = hearthText({ id: "card-1", title: "My ```\ncard" });
  assert.equal(text, "```hearth\ncard-1\nMy card\n```");
  assert.deepEqual(hearthFence("hearth", soleFence(text)!.body), { id: "card-1", title: "My card" });
  assert.equal(hearthFence("hearth", ""), null);
  assert.equal(hearthFence("js", "card-1"), null);
});

test("a new card starts as large as what it shows", () => {
  assert.equal(fileCardSize("a.base").width, 640);
  assert.equal(fileCardSize("a.wav").height, 120);
  assert.deepEqual(fileCardSize("Drawings/a.excalidraw.md"), { width: 400, height: 300 });
  assert.deepEqual(fileCardSize("Note.md"), { width: 400, height: 400 });
});

test("the cards hear of a write that went through, not of a read or a refused one", async () => {
  let told = 0;
  const real = {
    readNote: async (path: string) => ({ path, source: "", revision: "1" }),
    editNote: async ({ path }: { path: string }) => { if (path === "no") throw new Error("refused"); return { path, source: "", revision: "2" }; },
  } as unknown as NoteHost;
  const host = watchedHost(real, () => { told += 1; });
  await host.readNote("a");
  assert.equal(told, 0);
  await host.editNote({ path: "a", revision: "1", patches: [] });
  assert.equal(told, 1);
  await assert.rejects(async () => host.editNote({ path: "no", revision: "1", patches: [] }));
  assert.equal(told, 1);
  assert.equal(host.editNote, host.editNote, "one function, for effects that depend on it");
});
