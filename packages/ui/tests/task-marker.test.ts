import assert from "node:assert/strict";
import { test } from "node:test";
import * as units from "../src/units.ts";

test("typing a task marker onto a task line does not double it", () => {
  const prefix = "- [ ] ";
  assert.equal(units.stripDuplicateTaskMarker(prefix, "- [ ] Bread"), "Bread");
  assert.equal(units.stripDuplicateTaskMarker("- [x] ", "- [x] Eggs"), "Eggs");
  assert.equal(units.stripDuplicateTaskMarker("* [ ] ", "* [ ] Milk"), "Milk");
  // Ordinary prose that merely contains a dash or a checkbox word is untouched.
  assert.equal(units.stripDuplicateTaskMarker(prefix, "- Bread"), "- Bread");
  assert.equal(units.stripDuplicateTaskMarker(prefix, "A - [ ] Bread"), "A - [ ] Bread");
  assert.equal(units.stripDuplicateTaskMarker("", "- [ ] Bread"), "- [ ] Bread");
  assert.equal(units.stripDuplicateTaskMarker(prefix, "Bread"), "Bread");
});
