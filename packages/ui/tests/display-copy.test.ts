import * as copyModule from "../src/display-copy.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import {
  cardTitle, cellParts, formatTimestamp, lostPhoneGuidance, movedToTrashUndo,
  phoneSetupHint, planNewFolder, plainSnippet,
} from "../src/display-copy.ts";

test("a Base cell keeps raw text and turns wikilinks into note links", () => {
  assert.deepEqual(cellParts("Hi [[Ada]], see [[Projects/Plan|the plan]]."), [
    { kind: "text", text: "Hi " },
    { kind: "link", text: "Ada", path: "Ada.md" },
    { kind: "text", text: ", see " },
    { kind: "link", text: "the plan", path: "Projects/Plan.md" },
    { kind: "text", text: "." },
  ]);
  assert.deepEqual(cellParts("[[Note#Heading]]"), [
    { kind: "link", text: "Note", path: "Note.md" },
  ]);
  assert.deepEqual(cellParts("plain text"), [{ kind: "text", text: "plain text" }]);
});

test("a card title is the note name without .md", () => {
  assert.equal(cardTitle("Projects/Atlas.md", "Atlas.md"), "Atlas");
  assert.equal(cardTitle("2026-12-14.md"), "2026-12-14");
  assert.equal(cardTitle("Projects/Atlas.base", "Atlas.base"), "Atlas");
});

test("a card snippet is short plain text with frontmatter and code removed", () => {
  const source = "---\ntags: [daily]\ntitle: Café\n---\n\n# Today\n\nMet [[Ada]] at 10.\n\n```js\nconst x = 1;\n```\n\nDone.";
  assert.equal(plainSnippet(source), "Today Met Ada at 10. Done.");
  assert.ok(plainSnippet("word ".repeat(80), 20).endsWith("…"));
});

test("trash dates follow the app language, not the machine locale", () => {
  const when = Date.UTC(2026, 11, 14, 20, 13, 46);
  const shown = formatTimestamp(when, "en", "UTC");
  assert.match(shown, /^December 14, 2026/);
  assert.doesNotMatch(shown, /prosinec|14\./);
  assert.equal(formatTimestamp(Number.NaN, "en", "UTC"), "");
});

test("a new folder is planned from a plain name and creates a note to exist", () => {
  assert.deepEqual(planNewFolder("", "Class 6.A", ["Inbox/Welcome.md"]), {
    folder: "Class 6.A", note: "Class 6.A/New note.md",
  });
  assert.deepEqual(planNewFolder("Projects", "Atlas", ["Projects/Atlas/Plan.md"]), {
    error: "A folder with that name is already here.",
  });
  // The folder already holds a file, so the name is taken (no silent merge).
  assert.deepEqual(planNewFolder("", "Notes", ["Notes/New note.md"]), {
    error: "A folder with that name is already here.",
  });
  assert.ok("error" in planNewFolder("", "../Not allowed", []));
  assert.ok("error" in planNewFolder("", "", []));
});

test("delete feedback says the note moved to Trash and can be undone", () => {
  assert.equal(movedToTrashUndo(t), "Moved to Trash · Undo");
});

test("web setup offers a phone path without a desktop app or a 64-character key", () => {
  const hint = phoneSetupHint(t);
  assert.match(hint, /phone/i);
  assert.match(hint, /sync server/i);
  assert.doesNotMatch(hint, /desktop app|64-character/i);
  const guidance = lostPhoneGuidance(t);
  assert.match(guidance, /recovery kit/i);
  assert.match(guidance, /phone/i);
});
test("a stale tab explains a deleted note in plain words", () => {
  assert.equal(typeof copyModule.missingNoteCopy, "function");
  assert.equal(copyModule.missingNoteCopy(t, true), "This note was moved to Trash.");
  assert.equal(copyModule.missingNoteCopy(t, false), "This note no longer exists.");
  assert.doesNotMatch(copyModule.missingNoteCopy(t, false), /NotFoundError|not_found/);
});

test("an Explorer delete shows one Trash status and a plain Undo control", () => {
  assert.equal(typeof copyModule.explorerDeleteNotice, "function");
  assert.equal(copyModule.explorerDeleteNotice(t), "Undo");
  assert.equal(copyModule.movedToTrashUndo(t), "Moved to Trash · Undo", "other delete paths keep their notice");
});
