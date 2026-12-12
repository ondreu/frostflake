import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatches, invertPatches, UndoStack, type BytePatch } from "../src/history.ts";

const encoder = new TextEncoder();

test("invertPatches restores the exact before bytes after an insertion", () => {
  const before = "Alpha\n\nBeta\n";
  const patches: BytePatch[] = [{ startByte: 2, endByte: 2, replacement: "X" }];
  const after = applyPatches(before, patches);
  assert.equal(after, "AlXpha\n\nBeta\n");
  const inverse = invertPatches(encoder.encode(before), patches);
  assert.equal(applyPatches(after, inverse), before);
});

test("invertPatches handles several patches including a deletion and a CRLF note", () => {
  const before = "One\r\nTwo\r\nThree\r\n";
  const patches: BytePatch[] = [
    { startByte: 3, endByte: 5, replacement: "" },
    { startByte: 10, endByte: 10, replacement: "!" },
  ];
  const after = applyPatches(before, patches);
  assert.equal(after, "OneTwo\r\n!Three\r\n");
  const inverse = invertPatches(encoder.encode(before), patches);
  assert.equal(applyPatches(after, inverse), before);
});

test("UndoStack groups consecutive typing saves into one step", () => {
  const stack = new UndoStack();
  stack.record("Alpha\n", "aAlpha\n", 0, true);
  stack.record("aAlpha\n", "abAlpha\n", 200, true);
  assert.equal(stack.undoDepth, 1);
  const entry = stack.popUndo();
  assert.ok(entry);
  assert.equal(applyPatches("abAlpha\n", entry.inverse), "Alpha\n");
});

test("UndoStack groups a longer typing burst across three saves", () => {
  const stack = new UndoStack();
  stack.record("Alpha\n", "aAlpha\n", 0, true);
  stack.record("aAlpha\n", "abAlpha\n", 300, true);
  stack.record("abAlpha\n", "abcAlpha\n", 600, true);
  assert.equal(stack.undoDepth, 1);
  const entry = stack.popUndo();
  assert.ok(entry);
  assert.equal(applyPatches("abcAlpha\n", entry.inverse), "Alpha\n");
});

test("UndoStack keeps a deletion save as its own step", () => {
  const stack = new UndoStack();
  stack.record("Alpha\n", "aAlpha\n", 0, true);
  stack.record("aAlpha\n", "Alpha\n", 100, true);
  assert.equal(stack.undoDepth, 2);
});

test("UndoStack starts a new step when typing jumps to another place", () => {
  const stack = new UndoStack();
  stack.record("Alpha Beta\n", "aAlpha Beta\n", 0, true);
  stack.record("aAlpha Beta\n", "aAlpha Beta!\n", 100, true);
  assert.equal(stack.undoDepth, 2);
});

test("UndoStack refuses to undo over bytes that changed elsewhere", () => {
  const stack = new UndoStack();
  stack.record("Alpha\n", "aAlpha\n", 0, false);
  assert.equal(stack.checkUndo("ZAlpha\n").ok, false);
});

test("UndoStack allows undo when an outside change is after every patch", () => {
  const stack = new UndoStack();
  stack.record("Alpha\n", "aAlpha\n", 0, false);
  assert.equal(stack.checkUndo("aAlpha\n\nBeta!\n").ok, true);
});

test("UndoStack round-trips undo then redo, and a new edit clears redo", () => {
  const stack = new UndoStack();
  stack.record("Alpha\n", "aAlpha\n", 0, false);
  const entry = stack.popUndo();
  assert.ok(entry);
  stack.pushRedo(entry);
  assert.equal(stack.redoDepth, 1);
  assert.equal(stack.checkRedo("Alpha\n").ok, true);
  assert.equal(applyPatches("Alpha\n", entry.forward), "aAlpha\n");
  stack.record(entry.beforeSource, entry.afterSource, 1000, false);
  assert.equal(stack.redoDepth, 0);
});

test("UndoStack spans survive emoji and accented text byte-exactly", () => {
  const stack = new UndoStack();
  stack.record("Café \n", "Café \u{1F600}\n", 0, false);
  const entry = stack.popUndo();
  assert.ok(entry);
  assert.equal(applyPatches("Café \u{1F600}\n", entry.inverse), "Café \n");
});

test("applyPatches refuses overlapping or unsorted patches", () => {
  assert.throws(() => applyPatches("Alpha\n", [
    { startByte: 2, endByte: 4, replacement: "x" },
    { startByte: 1, endByte: 2, replacement: "y" },
  ]));
});
