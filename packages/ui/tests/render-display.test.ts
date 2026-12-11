// #26 and #27: display-only recognition of footnote definitions and $$ blocks.
import assert from "node:assert/strict";
import test from "node:test";
import { footnoteDefinition, mathBlockOf } from "../src/units.ts";

test("a footnote definition is split into its id and body", () => {
  assert.deepEqual(footnoteDefinition("[^1]: The note"), { id: "1", body: "The note" });
  assert.deepEqual(footnoteDefinition("  [^note-a]: two lines\nnext"), { id: "note-a", body: "two lines\nnext" });
});

test("a footnote reference or ordinary text is not a definition", () => {
  for (const text of ["[^1]", "[^1] text", "text [^1]: here", ""]) {
    assert.equal(footnoteDefinition(text), null, text);
  }
});

test("a $$ block is display math; inline $...$ is not", () => {
  assert.equal(mathBlockOf("$$\nx^2\n$$"), "x^2");
  assert.equal(mathBlockOf("$$x + y$$"), "x + y");
  assert.equal(mathBlockOf("$x$"), null);
  assert.equal(mathBlockOf("text $$x$$"), null);
});
