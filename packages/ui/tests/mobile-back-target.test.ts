// R12 finding 3: opening a note from the phone Explorer and pressing Back
// landed on Hearth (the `home` dock tab) because the Explorer tab switch is
// a history replace, not a push. Back must return to the screen the note was
// opened from. The pure resolver is exercised directly; the end-to-end path
// is pinned by scripts/web_ui_slice2.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as back from "../src/mobile-back-target.ts";

const explorer: any = { view: "list", panel: null, tab: "files" };
const hearth: any = { view: "list", panel: null, tab: "home" };
const search: any = { view: "panel", panel: "search", tab: "home" };

test("R12 finding 3: a note opened from Explorer goes back to the Explorer list", () => {
  assert.equal(typeof back.noteBackTarget, "function", "the phone has one shared back-target rule");
  assert.deepEqual(back.noteBackTarget(explorer), explorer);
  assert.notEqual(back.noteBackTarget(explorer).tab, "home", "Back must not fall through to Hearth");
});

test("R12 finding 3: notes opened from Hearth or Search still go back there", () => {
  assert.deepEqual(back.noteBackTarget(hearth), hearth, "a note from Hearth returns to Hearth");
  assert.deepEqual(back.noteBackTarget(search), hearth,
    "a note from Search returns to the list that hosted Search");
});

test("R12 finding 3: the phone shell uses the model for note Back, not a bare history.back", () => {
  const mobile = readFileSync(new URL("../src/mobile.tsx", import.meta.url), "utf8");
  assert.match(mobile, /noteBackTarget\(/, "the shell captures the back target when a note opens");
  assert.match(mobile, /noteOrigin/, "the shell remembers the origin across history events");
});
