import assert from "node:assert/strict";
import { test } from "node:test";
import * as copy from "../src/welcome-copy.ts";

test("welcome offers two plain ways in and keeps vault as a precise hint", () => {
  assert.equal(typeof copy.WELCOME_COPY, "object", "welcome copy map must exist");
  assert.equal(copy.WELCOME_COPY.newNotebook, "New notebook");
  assert.match(copy.WELCOME_COPY.newNotebookDescription, /typed notes/i);
  assert.match(copy.WELCOME_COPY.newNotebookDescription, /every note is an object/i);
  assert.equal(copy.WELCOME_COPY.openFolder, "Open a folder");
  assert.match(copy.WELCOME_COPY.openDescription, /Obsidian/i);
  assert.match(copy.WELCOME_COPY.openHint, /changes nothing/i);
  assert.equal(copy.WELCOME_COPY.join, "Join a synced notebook");
  assert.match(copy.WELCOME_COPY.joinHint, /vault/i);
  assert.doesNotMatch(copy.WELCOME_COPY.footer, /Markdown · Private · Open source/);
  assert.match(copy.WELCOME_COPY.footer, /notes/i);
  assert.match(copy.WELCOME_COPY.footer, /private/i);
});

test("no preset choice or slider copy remains", () => {
  assert.equal("presetDescription" in copy, false);
  assert.equal("welcomeHint" in copy, false);
  assert.equal("customize" in copy.WELCOME_COPY, false);
  assert.equal("startFrom" in copy.WELCOME_COPY, false);
});
