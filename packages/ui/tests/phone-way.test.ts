// Back on the phone goes the way the person came, ends on Home, and only then
// leaves the app. The rules are pure; scripts/web_phone_touch.mjs walks them in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelDialog, LEAVE_MS, leaveTwice } from "../src/phone-back.ts";
import { HOME, opened, toNote, type MobileScreen, type Seen } from "../src/phone-way.ts";

const files: MobileScreen = { view: "list", panel: null, tab: "files", depth: 1 };
const note = (doc: number, depth: number): MobileScreen => ({ view: "note", panel: null, tab: "files", doc, depth });
const search = (depth: number): MobileScreen => ({ view: "panel", panel: "search", tab: "files", depth });

test("a note opened from a screen lies over it", () => {
  assert.deepEqual(toNote(files, 0, undefined), { how: "push", screen: note(0, 2) });
  assert.equal(toNote(HOME, 0, undefined).screen.depth, 1);
});

test("a note opened from a note is a step of its own, and the same note is none", () => {
  assert.deepEqual(toNote(note(0, 2), 1, undefined), { how: "push", screen: note(1, 3) });
  assert.equal(toNote(note(1, 3), 1, undefined).how, "stay");
});

test("a note chosen in Search takes Search's place", () => {
  assert.deepEqual(toNote(search(2), 0, undefined), { how: "replace", screen: note(0, 2) });
  assert.deepEqual(toNote(search(3), 1, 0), { how: "replace", screen: note(1, 3) }, "over another note");
  assert.deepEqual(toNote(search(3), 0, 0), { how: "drop", screen: note(0, 2) }, "the note under Search itself");
});

test("only another note is a step: a rename or a save is not", () => {
  const start: Seen = { path: null, step: -1, closed: false };
  const first = opened(start, "A.md", 0);
  assert.equal(first.opened, true);
  assert.equal(opened(first.seen, "A.md", 0).opened, false);
  assert.equal(opened(first.seen, "Renamed.md", 0).opened, false);
  assert.equal(opened(first.seen, "B.md", 1).opened, true);
  assert.equal(opened(first.seen, "A.md", 1).opened, true, "the same note again, further along");
});

test("a note closed for a moment and shown again opens nothing", () => {
  const seen: Seen = { path: "A.md", step: 2, closed: false };
  const gone = opened(seen, null, 0);
  assert.equal(gone.opened, false);
  assert.equal(opened(gone.seen, "A.md", 0).opened, false);
  assert.equal(opened(gone.seen, "B.md", 0).opened, true);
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
  const seen: Seen = { path: "tasks", step: 0, closed: false };
  assert.equal(opened(seen, "tasks", 0).opened, false);
  assert.equal(opened(seen, "Views/Books.base", 0).opened, true);
  assert.equal(opened({ ...seen, path: "A.md" }, "graph", 0).opened, true);
});
