import * as copyModule from "../src/display-copy.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import {
  cardTitle, cellParts, lostPhoneGuidance, movedToTrashUndo, opensHere,
  phoneSetupHint, planNewFolder, plainSnippet,
} from "../src/display-copy.ts";

test("a value that is one Markdown link shows its words and leads where it says", async () => {
  const { markdownLink } = await import("../src/display-copy.ts");
  assert.deepEqual(markdownLink("[Site](https://example.com/a?b=1)"), { text: "Site", target: "https://example.com/a?b=1" });
  assert.deepEqual(markdownLink("[the note](Notes/My%20note.md#part)"), { text: "the note", target: "Notes/My note.md" });
  assert.deepEqual(markdownLink("[](<Notes/My note.md>)"), { text: "Notes/My note.md", target: "Notes/My note.md" });
  for (const plain of ["", "[[Note]]", "see [a](b) and more", "[a]", "![a]"]) assert.equal(markdownLink(plain), null, plain);
});

test("a move says which links it could not update, by the file a person knows", async () => {
  const { movedCopy } = await import("../src/display-copy.ts");
  const { groupMessage } = await import("../src/explorer-pick.ts");
  assert.equal(movedCopy(t, "B.md"), "Moved to B.md. Links to it were updated.");
  assert.equal(movedCopy(t, "B.md", [], true), "Renamed to B.md.");
  const left = ["A/.Map.canvas.properties.md", "A/.Map.canvas.properties.md", "C.md"];
  const said = "A link to it in A/Map.canvas, C.md could not be updated. Change it there by hand.";
  assert.equal(movedCopy(t, "B.md", left), `Moved to B.md. ${said}`);
  assert.equal(movedCopy(t, "B.md", left, true), `Renamed to B.md. ${said}`);
  assert.equal(groupMessage("move", 2, [], "A", left), "Moved 2 items to A. Links to them in A/Map.canvas, C.md could not be updated. Change them there by hand.");
  assert.equal(groupMessage("move", 2, [], "A"), "Moved 2 items to A. Links to them were updated.");
});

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
  assert.equal(cardTitle("Artifacts/Snake.artifact.html"), "Snake");
  assert.equal(cardTitle("Drawings/Hut plan.excalidraw.md"), "Hut plan");
});

test("a card snippet is short plain text with frontmatter and code removed", () => {
  const source = "---\ntags: [daily]\ntitle: Café\n---\n\n# Today\n\nMet [[Ada]] at 10.\n\n```js\nconst x = 1;\n```\n\nDone.";
  assert.equal(plainSnippet(source), "Today Met Ada at 10. Done.");
  assert.ok(plainSnippet("word ".repeat(80), 20).endsWith("…"));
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

test("every kind of file with a list of its own opens from it", () => {
  for (const path of ["Tables/Stock.csv", "Drawings/Hut.excalidraw", "Drawings/Hut.excalidraw.md", "Canvases/Map.canvas", "Artifacts/Snake.artifact.html", "Views/Books.base"]) {
    assert.ok(opensHere(path), path);
  }
  assert.equal(opensHere("Attachments/page.html"), false);
});

test("a Markdown link among words is a link, and nothing of its brackets is shown", () => {
  assert.deepEqual(cellParts("See [the plan](Notes/Plan%20A.md) and [site](https://example.org/a)."), [
    { kind: "text", text: "See " }, { kind: "link", text: "the plan", path: "Notes/Plan A.md" }, { kind: "text", text: " and " },
    { kind: "web", text: "site", target: "https://example.org/a" }, { kind: "text", text: "." }]);
  assert.deepEqual(cellParts("[x](javascript:alert)"), [{ kind: "text", text: "x" }]);
});
