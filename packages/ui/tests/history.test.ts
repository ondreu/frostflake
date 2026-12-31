import assert from "node:assert/strict";
import { test } from "node:test";
import { addedBySave, applyPatches, invertPatches, keepUpdated, undoPatches, UndoStack, type BytePatch } from "../src/history.ts";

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

const STAMP = "2026-12-22T14:03:05+01:00";

test("a date the save added is no step to undo", () => {
  const before = "---\ntype: Book\n---\nOne é two\nend\n";
  const at = new TextEncoder().encode("---\ntype: Book\n---\nOne é").length;
  const patches = [
    { startByte: at, endByte: at + 4, replacement: " or three" },
    { startByte: at + 5, endByte: at + 8, replacement: "END" },
  ];
  const planned = applyPatches(before, patches);
  const saved = planned.replace("type: Book\n", `type: Book\nupdated: ${STAMP}\n`);
  const kept = before.replace("type: Book\n", `type: Book\nupdated: ${STAMP}\n`);
  assert.equal(applyPatches(saved, undoPatches(before, patches, saved)), kept);
  assert.equal(applyPatches(planned, undoPatches(before, patches, planned)), before);
  assert.deepEqual(addedBySave(before, patches, planned), null);

  const stack = new UndoStack();
  stack.record(before, saved, 0, false, patches);
  const step = stack.peekUndo()!;
  assert.ok(stack.checkUndo(saved).ok);
  assert.equal(applyPatches(saved, step.inverse), kept);
  assert.equal(applyPatches(kept, step.forward), saved);
});

test("undoing a property edit beside the date keeps the date", () => {
  const before = "---\ntype: Book\nstatus: Open\nupdated: 2020-01-01\n---\n";
  const start = before.indexOf("Open");
  const patches = [{ startByte: start, endByte: start + 4, replacement: "Read" }];
  const saved = applyPatches(before, patches).replace("2020-01-01", STAMP);
  assert.equal(applyPatches(saved, undoPatches(before, patches, saved)), before.replace("2020-01-01", STAMP));
});

test("an earlier version comes back with the present date", () => {
  const version = "---\r\ntype: Book\r\nupdated: 2020-01-01\r\n---\r\nupdated: in the text\r\n";
  const current = `---\r\ntype: Book\r\nupdated: ${STAMP}\r\n---\r\nNew\r\n`;
  const head = (text: string) => text.slice(0, text.indexOf("---\r\n", 4) + 5);
  assert.equal(keepUpdated(version, current, { version: head(version), current: head(current) }), version.replace("2020-01-01", STAMP));
  const quoted = version.replace("updated:", '"updated":');
  assert.equal(keepUpdated(quoted, current, { version: head(quoted), current: head(current) }), version.replace("2020-01-01", STAMP));
  assert.equal(keepUpdated("No properties\n", current, { version: "", current: head(current) }), "No properties\n");
  assert.equal(keepUpdated(version, "No properties\n", { version: head(version), current: "" }), version);
});

test("undo takes back one's own writing after a change made elsewhere above it", () => {
  const stack = new UndoStack();
  stack.record("One.\n\nTwo.\n", "One.\n\nTwo. Mine\n", 0, true);
  const now = "One. Theirs\n\nTwo. Mine\n\nAnd theirs.\n";
  assert.ok(stack.checkUndo(now).ok);
  const step = stack.popUndo()!;
  assert.equal(applyPatches(now, step.inverse), "One. Theirs\n\nTwo.\n\nAnd theirs.\n");
  stack.pushRedo(step);
  const later = "One. Theirs, longer\n\nTwo.\n\nAnd theirs.\n";
  assert.ok(stack.checkRedo(later).ok);
  assert.equal(applyPatches(later, stack.peekRedo()!.forward), "One. Theirs, longer\n\nTwo. Mine\n\nAnd theirs.\n");
});

test("undo puts deleted text back where it was, not where its position is now", () => {
  const stack = new UndoStack();
  stack.record("One.\n\nTwo and three.\n", "One.\n\nTwo.\n", 0, false);
  const now = "One. Theirs\n\nTwo.\n";
  assert.ok(stack.checkUndo(now).ok);
  assert.equal(applyPatches(now, stack.peekUndo()!.inverse), "One. Theirs\n\nTwo and three.\n");
});

test("typing that goes on after a change made elsewhere is one step without that change", () => {
  const stack = new UndoStack();
  stack.record("One.\n\nTwo.\n", "One.\n\nTwo. My\n", 0, true);
  stack.record("One. Theirs\n\nTwo. My\n", "One. Theirs\n\nTwo. My words\n", 1000, true);
  assert.equal(stack.undoDepth, 1);
  const now = "One. Theirs\n\nTwo. My words\n";
  assert.ok(stack.checkUndo(now).ok);
  assert.equal(applyPatches(now, stack.peekUndo()!.inverse), "One. Theirs\n\nTwo.\n");
});

test("older steps follow too, one after the other", () => {
  const stack = new UndoStack();
  stack.record("a\n\nb\n", "a1\n\nb\n", 0, false);
  stack.record("a1\n\nb\n", "a1\n\nb2\n", 5000, false);
  let now = "é\n\na1\n\nmiddle\n\nb2\n";
  for (const wanted of ["é\n\na1\n\nmiddle\n\nb\n", "é\n\na\n\nmiddle\n\nb\n"]) {
    assert.ok(stack.checkUndo(now).ok);
    now = applyPatches(now, stack.popUndo()!.inverse);
    assert.equal(now, wanted);
  }
});

test("undo is refused when the change made elsewhere is in one's own words", () => {
  const stack = new UndoStack();
  stack.record("One.\n", "One. My words\n", 0, true);
  assert.equal(stack.checkUndo("One. My other words\n").ok, false);
  assert.equal(stack.undoDepth, 1, "the step stays");
});
