import assert from "node:assert/strict";
import { test } from "node:test";
import { firstBlockIsTitleHeading, namedForTitle } from "../src/note-title.ts";

test("a first H1 equal to the file name is the title, frontmatter included", () => {
  // The synthetic fixture note: properties first, then its title as an H1.
  assert.equal(
    firstBlockIsTitleHeading("---\naliases: [Cafe sources]\n---\n\n# Café sources\n\nBody.\n", "Café sources"),
    true,
  );
  assert.equal(firstBlockIsTitleHeading("# Café sources\n\nBody.\n", "Café sources"), true);
  // BOM and CRLF, as in the daily fixture note.
  assert.equal(
    firstBlockIsTitleHeading("\uFEFF---\r\ntags: [daily]\r\n---\r\n\r\n# Café sources\r\n", "Café sources"),
    true,
  );
});

test("the comparison ignores case, surrounding whitespace, and accent decomposition", () => {
  assert.equal(firstBlockIsTitleHeading("#  café SOURCES  \n", "Café sources"), true);
  assert.equal(firstBlockIsTitleHeading("# Café sources\n", "Café sources"), true);
  assert.equal(firstBlockIsTitleHeading("# Café sources ##\n", "Café sources"), true);
  assert.equal(firstBlockIsTitleHeading("# **Café** sources\n", "Café sources"), true);
  assert.equal(firstBlockIsTitleHeading("Café sources\n===\n\nBody.\n", "Café sources"), true);
});

test("only a matching first-block H1 counts", () => {
  // A different title (the daily note's heading is not its file name).
  assert.equal(firstBlockIsTitleHeading("# Thursday\n", "2026-12-05"), false);
  // An H2 is not the title heading.
  assert.equal(firstBlockIsTitleHeading("## Café sources\n", "Café sources"), false);
  // The H1 must be the first block of the body, not after an introduction.
  assert.equal(firstBlockIsTitleHeading("Intro.\n\n# Café sources\n", "Café sources"), false);
  assert.equal(firstBlockIsTitleHeading("---\ntitle: Café sources\n---\n\nBody.\n", "Café sources"), false);
  // A heading-like line inside a fence or indented as code is not a heading.
  assert.equal(firstBlockIsTitleHeading("```\n# Café sources\n```\n", "Café sources"), false);
  assert.equal(firstBlockIsTitleHeading("    # Café sources\n", "Café sources"), false);
  assert.equal(firstBlockIsTitleHeading("", "Café sources"), false);
  assert.equal(firstBlockIsTitleHeading("# Café sources\n", ""), false);
});

test("editing the title heading renames the note; an ordinary first H1 never does", async () => {
  const { titleRenameTarget, firstTitleHeading, titleAsFileName } = await import("../src/note-title.ts");
  assert.equal(titleRenameTarget("# Plan\n\nBody.\n", "# Plan 2026\n\nBody.\n", "Plan", false), "Plan 2026");
  assert.equal(titleRenameTarget("---\ntags: [a]\n---\n# Plan\n", "---\ntags: [a]\n---\n# **New** plan\n", "Plan", false), "New plan");
  // A first H1 that never was the title is just a heading.
  assert.equal(titleRenameTarget("# Intro\n", "# Introduction\n", "Plan", false), null);
  // ...unless a rename is already pending for it.
  assert.equal(titleRenameTarget("# Pla\n", "# Plans\n", "Plan", true), "Plans");
  // Deleting the heading, emptying it, or typing the same name back renames nothing.
  assert.equal(titleRenameTarget("# Plan\n", "Body.\n", "Plan", false), null);
  assert.equal(titleRenameTarget("# Plan\n", "# **\n", "Plan", false), null);
  assert.equal(titleRenameTarget("# Plan x\n", "# plan\n", "Plan", true), null);
  assert.equal(firstTitleHeading("\n\nTitle\n===\n"), "Title");
  assert.equal(firstTitleHeading("## Two\n"), null);
  assert.equal(titleAsFileName("a/b: c? [[Link|shown]] "), "a b c shown");
});

test("a title the file system cannot spell is still the file's own title", () => {
  assert.equal(firstBlockIsTitleHeading("# Meeting: notes\n\nBody.\n", "Meeting notes"), true);
  assert.equal(firstBlockIsTitleHeading("# What?\n", "What"), true);
  assert.equal(firstBlockIsTitleHeading("# Meeting: plan\n", "Meeting notes"), false);
});

test("an emptied title is still the title, so the file name does not jump in above it", async () => {
  const { firstTitleHeading, titleRenameTarget } = await import("../src/note-title.ts");
  assert.equal(firstTitleHeading("#\n\nBody.\n"), "");
  assert.equal(firstTitleHeading("# \n"), "");
  assert.equal(firstTitleHeading("#tag\n"), null);
  assert.equal(titleRenameTarget("# A\n", "# \n", "A", true), null, "and it renames nothing");
});

test("a file its type named after the title shows no second name", () => {
  const meeting = "---\ntype: Meeting\n---\n# Garden planning\n";
  assert.ok(namedForTitle(meeting, "2026-12-20 Garden planning"));
  assert.ok(namedForTitle(meeting, "Garden planning 2"));
  // The title was changed since, and the type still names the file.
  assert.ok(namedForTitle("# Autumn plan\n", "2026-12-20 Garden planning", "{{date}} {{title}}"));
});

test("a file with a name of its own still says it", () => {
  assert.ok(!namedForTitle("# Thoughts\n", "2026-12-05"));
  assert.ok(!namedForTitle("# Thoughts\n", "Something else", "{{title}}"));
  assert.ok(!namedForTitle("No heading.\n", "2026-12-20 Garden planning", "{{date}} {{title}}"));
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
