import assert from "node:assert/strict";
import { test } from "node:test";
import * as model from "../src/objects-model.ts";

test("template notes are not objects in Bases views", () => {
  assert.equal(typeof model.isTemplatePath, "function", "template path predicate must exist");
  assert.equal(model.isTemplatePath("Templates/Person.md", "Templates"), true);
  assert.equal(model.isTemplatePath("Templates/Note.md", "Templates"), true);
  assert.equal(model.isTemplatePath("People/Ada Example.md", "Templates"), false);
  assert.equal(model.isTemplatePath("Templates/Archive/Old.md", "Templates"), false, "only files directly in the folder are templates");
  assert.equal(model.isTemplatePath("People/Person.md", null), false, "an unconfigured vault has no template folder");
  assert.equal(model.isTemplatePath("Tpl/Note.md", "Tpl"), true, "a configured custom folder works");
});
