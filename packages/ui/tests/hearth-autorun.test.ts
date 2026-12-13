import assert from "node:assert/strict";
import test from "node:test";
import { hearthTemplateMayAutorun } from "../src/hearth-autorun.ts";

test("plain-profile trusted templates may autorun; Preact cards and untrusted or unallowed cards may not", () => {
  // The December 13 bug: profileOverride "plain" made a truthiness check on
  // the profile value false for every starter card, so nothing autoran.
  assert.equal(hearthTemplateMayAutorun("plain", true, true), true);
  assert.equal(hearthTemplateMayAutorun(undefined, true, true), true);
  assert.equal(hearthTemplateMayAutorun("preact-htm", true, true), false);
  assert.equal(hearthTemplateMayAutorun("plain", false, true), false);
  assert.equal(hearthTemplateMayAutorun("plain", true, false), false);
});
