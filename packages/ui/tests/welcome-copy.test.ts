import assert from "node:assert/strict";
import { test } from "node:test";
import * as copy from "../src/welcome-copy.ts";

test("welcome uses notebook first and keeps vault as a precise hint", () => {
  assert.equal(typeof copy.WELCOME_COPY, "object", "welcome copy map must exist");
  assert.equal(copy.WELCOME_COPY.create, "Create a notebook");
  assert.match(copy.WELCOME_COPY.createHint, /vault/i);
  assert.equal(copy.WELCOME_COPY.openFolder, "Open a folder of notes…");
  assert.match(copy.WELCOME_COPY.openHint, /vault/i);
  assert.equal(copy.WELCOME_COPY.join, "Join a synced notebook");
  assert.match(copy.WELCOME_COPY.joinHint, /vault/i);
  assert.doesNotMatch(copy.WELCOME_COPY.footer, /Markdown · Private · Open source/);
  assert.match(copy.WELCOME_COPY.footer, /notes/i);
  assert.match(copy.WELCOME_COPY.footer, /private/i);
});

test("setup presets keep their names and gain one plain description each", () => {
  assert.equal(typeof copy.presetDescription, "function");
  for (const preset of ["kepano", "folders", "para", "johnny_decimal"]) {
    const description = copy.presetDescription(preset);
    assert.ok(description.length > 0 && description.length < 90, `${preset} needs a one-line description`);
  }
  assert.match(copy.presetDescription("kepano"), /notebook|note/i);
  assert.match(copy.presetDescription("para"), /project/i);
  assert.match(copy.presetDescription("johnny_decimal"), /number/i);
});
