import assert from "node:assert/strict";
import test from "node:test";
import { isShared, linkName, linkTarget, sharedNames } from "../src/link-name.ts";

test("a link is the name alone until another file has it, and never shows the folder", () => {
  const paths = ["People/Ada.md", "Projects/Ada.md", "Ada B.md", "Files/Ada.canvas"];
  assert.equal(linkTarget("Ada B.md", paths), "Ada B");
  assert.equal(linkTarget("People/Ada.md", paths), "People/Ada");
  assert.equal(linkTarget("Files/Ada.canvas", paths), "Ada.canvas", "a file that is no note has its ending in its name");
  assert.equal(linkTarget("People/New.md", paths), "New", "a file the list does not have yet");
  for (const target of ["People/Ada", "/Ada", "Ada"]) assert.equal(linkName(target), "Ada");
});

test("a note at the top of the vault is still told apart, and nobody's word means the folder", () => {
  assert.equal(linkTarget("Ada.md", ["Ada.md", "People/ada.md"]), "/Ada");
  assert.equal(linkTarget("People/Ada.md", null), "People/Ada");
});

test("names are shared whatever their capitals or accents' form", () => {
  const shared = sharedNames(["a/Žluť.md", "b/Žluť.md".normalize("NFD"), "c/One.md", "c/One.md"]);
  assert.ok(isShared("x/ŽLUŤ.md", shared));
  assert.ok(!isShared("c/One.md", shared), "one file listed twice is one file");
});
