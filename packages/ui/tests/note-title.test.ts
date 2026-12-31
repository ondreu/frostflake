import assert from "node:assert/strict";
import { test } from "node:test";
import { isTitleHeading, namedForTitle } from "../src/note-title.ts";

test("a heading that says the same as the file is its title", () => {
  // Case, blanks around it and the way an accent is written say nothing; nor does what a file system cannot spell.
  for (const [heading, file] of [["Café sources", "Café sources"], ["café SOURCES ", "Cafe\u0301 sources"], ["Meeting: notes", "Meeting notes"], ["What?", "What"]]) {
    assert.equal(isTitleHeading(heading, file), true, heading);
  }
  for (const [heading, file] of [["Thursday", "2026-12-05"], ["Meeting: plan", "Meeting notes"], [null, "Café sources"], ["Café sources", ""]] as const) {
    assert.equal(isTitleHeading(heading, file), false, `${heading}`);
  }
});

test("editing the title heading renames the note; an ordinary first H1 never does", async () => {
  const { titleRenameTarget, titleAsFileName } = await import("../src/note-title.ts");
  assert.equal(titleRenameTarget("Plan", "Plan 2026", "Plan", false), "Plan 2026");
  // A first H1 that never was the title is just a heading.
  assert.equal(titleRenameTarget("Intro", "Introduction", "Plan", false), null);
  // ...unless a rename is already pending for it.
  assert.equal(titleRenameTarget("Pla", "Plans", "Plan", true), "Plans");
  // Deleting the heading, emptying it, or typing the same name back renames nothing.
  assert.equal(titleRenameTarget("Plan", null, "Plan", false), null);
  assert.equal(titleRenameTarget("Plan", "**", "Plan", false), null);
  assert.equal(titleRenameTarget("A", "", "A", true), null);
  assert.equal(titleRenameTarget("Plan x", "plan", "Plan", true), null);
  assert.equal(titleAsFileName("a/b: c? "), "a b c");
});

test("a file its type named after the title shows no second name", () => {
  const meeting = "Garden planning";
  assert.ok(namedForTitle(meeting, "2026-12-20 Garden planning"));
  assert.ok(namedForTitle(meeting, "Garden planning 2"));
  // The title was changed since, and the type still names the file.
  assert.ok(namedForTitle("Autumn plan", "2026-12-20 Garden planning", "{{date}} {{title}}"));
});

test("a file with a name of its own still says it", () => {
  assert.ok(!namedForTitle("Thoughts", "2026-12-05"));
  assert.ok(!namedForTitle("Thoughts", "Something else", "{{title}}"));
  assert.ok(!namedForTitle(null, "2026-12-20 Garden planning", "{{date}} {{title}}"));
});

test("a file named by the day and the title follows a changed title", async () => {
  const { addsToTitle, datedForTitle, retitledFile } = await import("../src/note-title.ts");
  assert.ok(datedForTitle("2026-12-20 Garden planning", "Garden planning"));
  assert.ok(!datedForTitle("2026-12-20 Garden", "Garden planning") && !datedForTitle("Garden planning", "Garden planning"));
  assert.ok(addsToTitle("{{date}} {{title}}"));
  assert.ok(!addsToTitle("{{title}}") && !addsToTitle(undefined) && !addsToTitle("{{date}}"));
  assert.equal(retitledFile("2026-12-28 Untitled meeting", "Untitled meeting", "Budget $& 2027"), "2026-12-28 Budget $& 2027");
  assert.equal(retitledFile("2026-12-28 Untitled meeting", "Untitled meeting", "Untitled meeting"), null);
  assert.equal(retitledFile("My own name", "Untitled meeting", "Budget"), null, "a name somebody chose stays");
  assert.equal(retitledFile("2026-12-28 Untitled meeting", "Untitled meeting", ""), null);
});
