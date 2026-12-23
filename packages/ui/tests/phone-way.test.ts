// Back on the phone goes the way the person came, ends on Home, and only then
// leaves the app. The rules are pure; scripts/web_phone_touch.mjs walks them in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelDialog, LEAVE_MS, leaveTwice } from "../src/phone-back.ts";
import { HOME, opened, toNote, type MobileScreen, type Seen } from "../src/phone-way.ts";

const files: MobileScreen = { view: "list", panel: null, tab: "files", depth: 1 };
const note = (doc: string, depth: number): MobileScreen => ({ view: "note", panel: null, tab: "files", doc, depth });
const search = (depth: number): MobileScreen => ({ view: "panel", panel: "search", tab: "files", depth });

test("a note opened from a screen lies over it", () => {
  assert.deepEqual(toNote(files, "A.md", undefined), { how: "push", screen: note("A.md", 2) });
  assert.equal(toNote(HOME, "A.md", undefined).screen.depth, 1);
});

test("a note opened from a note is a step of its own, and the same note is none", () => {
  assert.deepEqual(toNote(note("A.md", 2), "B.md", undefined), { how: "push", screen: note("B.md", 3) });
  assert.equal(toNote(note("B.md", 3), "B.md", undefined).how, "stay");
});

test("a note chosen in Search takes Search's place", () => {
  assert.deepEqual(toNote(search(2), "A.md", undefined), { how: "replace", screen: note("A.md", 2) });
  assert.deepEqual(toNote(search(3), "B.md", "A.md"), { how: "replace", screen: note("B.md", 3) }, "over another note");
  assert.deepEqual(toNote(search(3), "A.md", "A.md"), { how: "drop", screen: note("A.md", 2) }, "the note under Search itself");
});

test("another note is a step, also in another tab; a rename is not", () => {
  const start: Seen = { path: null, place: "", closed: false };
  const first = opened(start, "A.md", "0/0");
  assert.equal(first.what, "opened");
  assert.equal(opened(first.seen, "A.md", "0/0").what, "same");
  assert.equal(opened(first.seen, "Renamed.md", "0/0").what, "renamed");
  assert.equal(opened(first.seen, "B.md", "0/1").what, "opened");
  assert.equal(opened(first.seen, "B.md", "1/0").what, "opened", "the first note of another tab");
});

test("a note closed for a moment and shown again opens nothing", () => {
  const gone = opened({ path: "A.md", place: "0/2", closed: false }, null, "0/0");
  assert.equal(gone.what, "same");
  assert.equal(opened(gone.seen, "A.md", "0/0").what, "same");
  assert.equal(opened(gone.seen, "B.md", "0/2").what, "opened");
});

test("Back closes a dialog as Escape does, unless it refuses", () => {
  const dialog = (stays: boolean) => {
    let closed = 0;
    const each = Object.assign(new EventTarget(), { close: () => { closed += 1; } });
    if (stays) each.addEventListener("cancel", (event) => event.preventDefault());
    cancelDialog(each as unknown as HTMLDialogElement);
    return closed;
  };
  assert.equal(dialog(false), 1);
  assert.equal(dialog(true), 0);
});

test("on Home the first Back says so, and only a second one soon after leaves", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const said: boolean[] = [];
  const back = leaveTwice((shown) => said.push(shown), () => now);
  assert.equal(back(), false);
  now += LEAVE_MS + 1;
  context.mock.timers.tick(LEAVE_MS + 1);
  assert.deepEqual(said, [true, false], "the note goes away by itself");
  assert.equal(back(), false, "too late: it starts again");
  now += 400;
  assert.equal(back(), true);
  assert.equal(back(), false, "after coming back to the app it is asked again");
});

test("what is opened from Tasks or the graph is a step, though both are the first of their tab", () => {
  const seen: Seen = { path: "tasks", place: "0/0", closed: false };
  assert.equal(opened(seen, "tasks", "0/0").what, "same");
  assert.equal(opened(seen, "Views/Books.base", "0/0").what, "opened");
  assert.equal(opened({ ...seen, path: "A.md" }, "graph", "0/0").what, "opened");
});
