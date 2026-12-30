import assert from "node:assert/strict";
import { test } from "node:test";
import { PhoneHistory, QuietHistory } from "../src/phone-history.ts";

/** A browser history whose go() lands later, as in a real browser. */
function browser() {
  const entries: unknown[] = ["before", "home"];
  let at = 1;
  const deferred: (() => void)[] = [];
  const pops: (() => void)[] = [];
  const seen: unknown[] = [];
  const phone = new PhoneHistory({
    pushState(state) { entries.splice(at + 1); entries.push(state); at += 1; },
    replaceState(state) { entries[at] = state; },
    go(by) { pops.push(() => { at += by!; if (!phone.handled()) seen.push(entries[at]); }); },
  }, (run) => { deferred.push(run); });
  const settle = () => { while (deferred.length || pops.length) (deferred.shift() ?? pops.shift())!(); };
  const back = () => { at -= 1; if (!phone.handled()) seen.push(entries[at]); settle(); };
  phone.attach("home");
  return { phone, settle, back, seen, at: () => entries[at], depth: () => at };
}

test("back closes an open sheet and leaves the screen", () => {
  const b = browser();
  b.phone.push("note");
  let closed = 0;
  b.phone.open(() => { closed += 1; });
  b.settle();
  b.back();
  assert.equal(closed, 1);
  assert.deepEqual(b.seen, [], "the screen did not change");
  assert.equal(b.at(), "note");
  b.back();
  assert.deepEqual(b.seen, ["home"], "the next back leaves the note");
});

test("closing a sheet with its button leaves no dead back step", () => {
  const b = browser();
  b.phone.push("note");
  const release = b.phone.open(() => {});
  b.settle();
  release();
  b.settle();
  assert.equal(b.at(), "note");
  b.back();
  assert.deepEqual(b.seen, ["home"]);
});

test("choosing something in a sheet that opens a screen keeps the order", () => {
  const b = browser();
  const release = b.phone.open(() => {});
  b.settle();
  release();
  b.phone.push("search");
  b.settle();
  assert.equal(b.at(), "search");
  assert.equal(b.depth(), 2, "the sheet's entry was reused");
  b.back();
  assert.deepEqual(b.seen, ["home"]);
});

test("a screen opened while a back step is running is not lost", () => {
  const b = browser();
  const release = b.phone.open(() => {});
  b.settle();
  release();
  // back() is called, its popstate is not here yet.
  b.phone.home("home");
  b.phone.push("note");
  b.settle();
  assert.equal(b.at(), "note");
});

test("one sheet over another: back closes the top one first", () => {
  const b = browser();
  const order: string[] = [];
  b.phone.open(() => { order.push("under"); });
  b.phone.open(() => { order.push("top"); });
  b.settle();
  b.back();
  b.back();
  assert.deepEqual(order, ["top", "under"]);
  assert.deepEqual(b.seen, []);
});

test("a sheet that is saving stays, and back works again after it", () => {
  const b = browser();
  let saving = true;
  let closed = 0;
  b.phone.open(() => { if (saving) return false; closed += 1; });
  b.settle();
  b.back();
  assert.equal(closed, 0);
  saving = false;
  b.back();
  assert.equal(closed, 1);
  assert.deepEqual(b.seen, []);
});

test("replacing the screen under a sheet drops the sheet's entry", () => {
  const b = browser();
  b.phone.push("tasks");
  const release = b.phone.open(() => {});
  b.settle();
  release();
  b.phone.replace("daily");
  b.settle();
  assert.equal(b.at(), "daily");
  b.back();
  assert.deepEqual(b.seen, ["home"]);
});

test("a back that comes at once after a sheet opens closes the sheet", () => {
  const b = browser();
  b.phone.push("note");
  let closed = 0;
  b.phone.open(() => { closed += 1; });
  b.back();
  assert.equal(closed, 1);
  assert.deepEqual(b.seen, [], "the note stays open");
  assert.equal(b.at(), "note");
});

test("Home from deep inside leaves nothing to go back to", () => {
  const b = browser();
  b.phone.push("files");
  b.phone.push("note");
  b.phone.push("tasks");
  const release = b.phone.open(() => {});
  b.settle();
  release();
  b.phone.home("home");
  b.settle();
  assert.equal(b.depth(), 1, "the sheet's entry and all three screens are gone");
  assert.equal(b.at(), "home");
  assert.equal(b.phone.canStep(), false, "the next Back leaves the app");
});

test("the app knows whether Back still leads somewhere", () => {
  const b = browser();
  assert.equal(b.phone.canStep(), false);
  b.phone.push("files");
  assert.equal(b.phone.canStep(), true);
  b.phone.arrived("home", 0);
  assert.equal(b.phone.canStep(), false);
  const release = b.phone.open(() => {});
  assert.equal(b.phone.layered(), true);
  assert.equal(b.phone.canStep(), true, "a sheet on Home closes first");
  release();
  b.settle();
  assert.equal(b.phone.canStep(), false);
});

test("a private session's screens are not in the browser's own history", () => {
  const kept: unknown[] = [];
  const quiet = new QuietHistory({ pushState: (state) => { kept.push(state); }, replaceState: (state) => { kept[kept.length - 1] = state; }, go: () => {} });
  const phone = new PhoneHistory(quiet, (run) => run());
  phone.attach({ doc: null });
  phone.push({ doc: "Doctor.md" });
  assert.doesNotMatch(JSON.stringify(kept), /Doctor/);
  assert.deepEqual(quiet.read(kept.at(-1)), { doc: "Doctor.md" });
  quiet.forget();
  assert.equal(quiet.read(kept.at(-1)), null);
  assert.equal(quiet.read(null), null);
});
