import { test } from "node:test";
import assert from "node:assert/strict";
import { movedWith, newCanvasId, type CanvasNode } from "../src/canvas.ts";

const text = (id: string, x: number, y: number, width = 100, height = 50): CanvasNode =>
  ({ id, type: "text", text: id, x, y, width, height });
const group = (id: string, x: number, y: number, width: number, height: number): CanvasNode =>
  ({ id, type: "group", x, y, width, height });

test("a card moves alone", () => {
  const nodes = [text("a", 0, 0), text("b", 10, 10)];
  assert.deepEqual([...movedWith(nodes, ["a"])], ["a"]);
});

test("a group takes nodes entirely inside it, through nested groups, and leaves a node partly inside", () => {
  const nodes = [
    group("outer", 0, 0, 1000, 1000),
    group("inner", 100, 100, 400, 400),
    text("deep", 150, 150),
    text("edge", 500, 500, 500, 500),
    text("partly", 950, 950),
    text("outside", 2000, 0),
  ];
  assert.deepEqual([...movedWith(nodes, ["outer"])].sort(), ["deep", "edge", "inner", "outer"]);
  assert.deepEqual([...movedWith(nodes, ["inner"])].sort(), ["deep", "inner"]);
});

test("unknown ids are skipped and each node counts once", () => {
  const nodes = [group("g", 0, 0, 500, 500), text("a", 10, 10)];
  assert.deepEqual([...movedWith(nodes, ["g", "a", "missing", "g"])].sort(), ["a", "g"]);
});

test("new ids are 16 hex digits and avoid taken ones", () => {
  const values = [0, 0.99];
  let call = 0;
  const random = () => values[Math.floor(call++ / 16) % 2];
  const taken = new Set(["0000000000000000"]);
  assert.equal(newCanvasId(taken, random), "ffffffffffffffff");
  assert.match(newCanvasId(new Set()), /^[0-9a-f]{16}$/);
});
