import assert from "node:assert/strict";
import { test } from "node:test";
import * as copy from "../src/welcome-copy.ts";

test("welcome offers two plain ways in", () => {
  assert.equal(typeof copy.WELCOME_COPY, "object", "welcome copy map must exist");
  assert.equal(copy.WELCOME_COPY.newNotebook, "New notebook");
  assert.match(copy.WELCOME_COPY.newNotebookDescription, /objects or your own folders/i);
  assert.equal(copy.WELCOME_COPY.openFolder, "Open a folder");
  assert.equal(copy.WELCOME_COPY.join, "Join a synced notebook");
});

test("no preset choice or slider copy remains", () => {
  assert.equal("presetDescription" in copy, false);
  assert.equal("welcomeHint" in copy, false);
  assert.equal("customize" in copy.WELCOME_COPY, false);
  assert.equal("startFrom" in copy.WELCOME_COPY, false);
});
