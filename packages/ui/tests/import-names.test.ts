import { test } from "node:test";
import assert from "node:assert/strict";
import { importEmbed, uniqueImportName } from "../src/import-names.ts";

test("the embed names the chosen path, never a string-replaced first choice", () => {
  // The race: two drops pick the same first name; the loser retries under the
  // next name. Deriving the retry embed by replacing the first path inside
  // the embed text mislinks whenever the path text appears elsewhere (or
  // not at all): the embed must be built from the path that landed.
  assert.equal(importEmbed("Attachments/loop1.pdf", "pdf"), "![[Attachments/loop1.pdf]]");
  assert.equal(importEmbed("Attachments/loop1.pdf", "other"), "[[Attachments/loop1.pdf]]");
  assert.equal(importEmbed("Attachments/dropped 1.pdf", "pdf"), "![[Attachments/dropped 1.pdf]]");
  assert.equal(importEmbed("dropped.pdf", "media"), "![[dropped.pdf]]");
});

test("uniqueImportName picks the free name in order, case- and form-insensitively", () => {
  assert.equal(uniqueImportName("dropped.pdf", []), "dropped.pdf");
  assert.equal(uniqueImportName("dropped.pdf", ["dropped.pdf"]), "dropped 1.pdf");
  assert.equal(uniqueImportName("dropped.pdf", ["dropped.pdf", "dropped 1.pdf"]), "dropped 2.pdf");
  assert.equal(uniqueImportName("Dropped.PDF", ["dropped.pdf"]), "Dropped 1.PDF");
  assert.equal(uniqueImportName("README", ["readme"]), "README 1");
  assert.equal(uniqueImportName("a.tar.gz", ["a.tar.gz"]), "a.tar 1.gz");
});
