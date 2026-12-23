import assert from "node:assert/strict";
import test from "node:test";
import { EditMark } from "../src/edit-mark.ts";

const settled = () => new Promise<void>((done) => queueMicrotask(done));

test("a cell that moves to the larger editor keeps the moment it was opened", async () => {
  let steps = 0;
  const mark = new EditMark<number>();
  mark.editing(true, () => steps);
  mark.editing(false, () => steps);
  mark.editing(true, () => steps);
  await settled();
  steps = 1;
  assert.equal(mark.current, 0);
});

test("the larger editor opened straight away keeps its moment too", async () => {
  const mark = new EditMark<number>();
  mark.editing(false, () => 0);
  mark.editing(true, () => 0);
  await settled();
  assert.equal(mark.current, 0);
});

test("the write that ends an edit still sees the mark, the next edit takes a new one", async () => {
  const mark = new EditMark<number>();
  mark.editing(true, () => 0);
  mark.editing(false, () => 0);
  assert.equal(mark.current, 0);
  await settled();
  assert.equal(mark.current, null);
  mark.editing(true, () => 3);
  assert.equal(mark.current, 3);
});
