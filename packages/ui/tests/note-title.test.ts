import assert from "node:assert/strict";
import { test } from "node:test";
import { firstBlockIsTitleHeading } from "../src/note-title.ts";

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
