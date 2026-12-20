import assert from "node:assert/strict";
import { test } from "node:test";
import * as copy from "../src/display-copy.ts";
import { t } from "../src/i18n.ts";

const caps = {
  canWrite: true, hasDrawing: false, hasBeside: false,
  noteCount: 1, hasFolderWrite: false, hasDuplicate: false,
};
const noteOf = (plan: ReturnType<typeof copy.planNewFolder>): string =>
  "note" in plan ? plan.note : assert.fail(JSON.stringify(plan));

test("R11 finding 1: a new folder's placeholder note avoids a same-named note anywhere in the vault", () => {
  // The core refuses a second note with the same name anywhere in the vault,
  // so a folder created next to an existing `New note.md` must plan a
  // different placeholder title instead of reusing "New note".
  const plan = copy.planNewFolder("", "Class B", ["New note.md", "Class A/New note.md"]);
  assert.equal(noteOf(plan), "Class B/New note 2.md");
  assert.equal(copy.placeholderTitle(noteOf(plan)), "New note 2");
  const variant = copy.planNewFolder("Projects", "Atlas 2", ["new note.MD", "Projects/New nöte.md"]);
  assert.equal(copy.placeholderTitle(noteOf(variant)), "New note 2");
});

test("R11 finding 2: a raw core name collision becomes plain folder wording", () => {
  assert.equal(typeof copy.folderErrorSentence, "function", "the folder row owns a plain sentence");
  const sentence = copy.folderErrorSentence({
    kind: "failed", code: "type_error",
    message: "item note: the note was not created: equivalent_exists; nothing was written",
  }, t);
  assert.match(sentence, /already exists/i);
  assert.doesNotMatch(sentence, /equivalent_exists|nothing was written|item note|type_error/);
});

test("R11 finding 4: disabled folder actions explain themselves in the menu row", async () => {
  const model = await import("../src/context-menu-model.ts");
  const items = model.explorerMenuItems("folder", caps);
  const rename = items.find((item) => item.id === "rename");
  const removal = items.find((item) => item.id === "delete");
  assert.equal(rename?.disabled, true);
  assert.equal(removal?.disabled, true);
  assert.match(rename?.hint ?? "", /not available yet/i, "the reason is visible, not hover-only");
  assert.match(removal?.hint ?? "", /not available yet/i);
  // The same rows become live once the host proves every folder method.
  const enabled = model.explorerMenuItems("folder", { ...caps, hasFolderWrite: true });
  assert.equal(enabled.find((item) => item.id === "rename")?.disabled, false);
  assert.equal(enabled.find((item) => item.id === "delete")?.disabled, false);
  assert.equal(enabled.find((item) => item.id === "delete")?.shortcut, "Delete");
});
