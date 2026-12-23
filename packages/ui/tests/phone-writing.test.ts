// Writing on a phone: Enter as on-screen keyboards send it, the caret above
// the keyboard, and the text that scrolls under a lifted block.
// scripts/web_phone_touch.mjs does the same in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeScroll } from "../src/block-lift.ts";
import { scrollFor } from "../src/caret-view.ts";
import { enterOf } from "../src/enter-input.ts";
import { searchSettings } from "../src/settings-catalog.ts";

test("every way a keyboard sends Enter is one", () => {
  assert.deepEqual(enterOf({ inputType: "insertParagraph", data: null }), { text: "\n", shift: false });
  assert.deepEqual(enterOf({ inputType: "insertLineBreak", data: null }), { text: "\n", shift: true });
  assert.deepEqual(enterOf({ inputType: "insertText", data: "\n" }), { text: "\n", shift: false });
  assert.deepEqual(enterOf({ inputType: "insertText", data: "one\r\ntwo" }), { text: "one\ntwo", shift: false });
});

test("words are no Enter", () => {
  assert.equal(enterOf({ inputType: "insertText", data: "word" }), null);
  assert.equal(enterOf({ inputType: "insertCompositionText", data: "word" }), null);
  assert.equal(enterOf({ inputType: "deleteContentBackward", data: null }), null);
});

test("a caret under the keyboard comes up, one in sight stays", () => {
  const band = { top: 50, bottom: 400 };
  assert.equal(scrollFor({ top: 500, bottom: 520 }, band, 16), 136);
  assert.equal(scrollFor({ top: 200, bottom: 220 }, band, 16), 0);
  assert.equal(scrollFor({ top: 20, bottom: 40 }, band, 16), -46);
  assert.equal(scrollFor({ top: 60, bottom: 900 }, band, 16), 10, "a caret taller than the room keeps its top in sight");
});

test("the note scrolls only while the finger is at its edge", () => {
  assert.equal(edgeScroll(300, 0, 800), 0);
  assert.ok(edgeScroll(10, 0, 800) < 0);
  assert.ok(edgeScroll(795, 0, 800) > 0);
  assert.ok(Math.abs(edgeScroll(2000, 0, 800)) <= 14);
});

test("a phone's settings search does not offer the line width", () => {
  const pages = [{ id: "editor", name: "Editor" }];
  const width = (phone: boolean) => searchSettings("line width", pages, phone).some((hit) => hit.label === "Line width");
  assert.equal(width(false), true);
  assert.equal(width(true), false);
});
