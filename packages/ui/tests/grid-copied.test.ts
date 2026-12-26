import assert from "node:assert/strict";
import { test } from "node:test";
import { CopiedCells } from "../src/grid-copied.ts";

const cells = (text: string, cut: { row: number; column: number }[] = []) =>
  ({ lines: [[text]], from: cut.length ? null : { text, row: 1, column: 1 }, cut });
/** A clipboard that answers when it is told to. */
function answer() {
  let ok = () => {}, no = () => {};
  const wait = new Promise<void>((done, refuse) => { ok = done; no = () => refuse(new Error("blocked")); });
  return { write: () => wait, ok, no };
}

test("a copy that the clipboard refuses leaves the one before it", async () => {
  const copied = new CopiedCells();
  await copied.put(cells("=A1"), async () => {});
  assert.equal(copied.from()?.text, "=A1");
  await assert.rejects(copied.put(cells("=B2"), async () => { throw new Error("blocked"); }));
  assert.equal(copied.from()?.text, "=A1");
  // A clipboard that is not there at all throws before it is asked.
  await assert.rejects(copied.put(cells("9", [{ row: 0, column: 0 }]), () => { throw new TypeError("undefined"); }));
  assert.equal(copied.from()?.text, "=A1");
});

test("a refused copy does not take the place of a newer one, nor come back when that is refused", async () => {
  const copied = new CopiedCells();
  await copied.put(cells("=A1"), async () => {});
  const [second, third] = [answer(), answer()];
  const refused = assert.rejects(copied.put(cells("=B2"), second.write));
  const newer = copied.put(cells("=C3"), third.write);
  second.no();
  await refused;
  assert.equal(copied.from()?.text, "=C3");
  assert.deepEqual(copied.waiting()?.lines, [["=C3"]]);
  third.no();
  await assert.rejects(newer);
  assert.equal(copied.from()?.text, "=A1");
  assert.equal(copied.waiting(), null);
});

test("cells that are being cut can be pasted, and are then not emptied a second time", async () => {
  const copied = new CopiedCells();
  const at = [{ row: 2, column: 2 }];
  const first = answer();
  const cut = copied.put(cells("5", at), first.write);
  const held = copied.waiting()!;
  assert.deepEqual([held.lines, held.cut, copied.from()], [[["5"]], at, null]);
  held.cut = []; // the paste emptied them
  first.ok();
  assert.deepEqual(await cut, []);
  assert.equal(copied.waiting(), null);
  assert.deepEqual(await copied.put(cells("6", at), async () => {}), at, "without a paste the cut empties them");
});

test("a clipboard that never answers is given up: pastes read it again, and a cut empties nothing", async () => {
  const copied = new CopiedCells(20);
  await copied.put(cells("=A1"), async () => {});
  const never = answer();
  const cut = copied.put(cells("5", [{ row: 2, column: 2 }]), never.write);
  assert.ok(copied.waiting());
  await assert.rejects(cut, /does not answer/);
  assert.equal(copied.waiting(), null);
  assert.equal(copied.from()?.text, "=A1");
  // An answer long after that says only what the clipboard holds.
  never.ok();
  await new Promise((done) => setTimeout(done));
  assert.equal(copied.from(), null);
});

test("a copy that answers after a newer one does not change which block is known", async () => {
  const settled = () => new Promise((done) => setTimeout(done));
  // The newer one has answered.
  const copied = new CopiedCells();
  let [older, newer] = [answer(), answer()];
  const both = [copied.put(cells("=B2"), older.write), copied.put(cells("=C3"), newer.write)];
  newer.ok();
  await settled();
  older.ok();
  await Promise.all(both);
  assert.equal(copied.from()?.text, "=C3");

  // The newer one is overdue, and the older one answers later still.
  const slow = new CopiedCells(20);
  await slow.put(cells("=A1"), async () => {});
  [older, newer] = [answer(), answer()];
  const late = [slow.put(cells("=B2"), older.write), slow.put(cells("=C3"), newer.write)];
  await Promise.all(late.map((one) => assert.rejects(one, /does not answer/)));
  older.ok();
  await settled();
  assert.equal(slow.from()?.text, "=A1");
  assert.equal(slow.waiting(), null);
  newer.ok();
  await settled();
  assert.equal(slow.from()?.text, "=C3");
});
