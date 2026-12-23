import assert from "node:assert/strict";
import { test } from "node:test";
import { mathBody, withMathBody } from "../src/math-source.ts";

test("a math block is edited as its formula, and its marks keep their bytes", () => {
  assert.equal(mathBody("$$\nE = mc^2\n$$"), "E = mc^2");
  assert.equal(mathBody("$$x$$"), "x");
  assert.equal(mathBody("$$\n$$"), "");
  assert.equal(mathBody("Price: $$ and $$ more"), null);
  assert.equal(withMathBody("$$\nE = mc^2\n$$", "a + b"), "$$\na + b\n$$");
  assert.equal(withMathBody("$$x$$", "y"), "$$y$$");
  assert.equal(withMathBody("  $$  \r\nx\r\n$$", "a\nb"), "  $$  \r\na\r\nb\r\n$$");
});

test("no formula can end its own block", () => {
  assert.equal(withMathBody("$$\n$$", "a\n\nb"), "$$\na\nb\n$$");
  for (const raw of ["$$\n$$", "$$\nx\n$$", "$$x$$", "$$\r\nx\r\n$$"]) for (const body of ["", "a", "a\nb", "\n\na\n\n\nb\n"]) {
    const made = withMathBody(raw, body);
    assert.doesNotMatch(made, /\n[ \t]*\r?\n/, JSON.stringify([raw, body]));
    assert.equal(mathBody(made)?.split(/\r?\n/).filter(Boolean).join("\n"), body.split("\n").filter(Boolean).join("\n"), JSON.stringify([raw, body]));
    // The marks stand on their own lines, or all is on one line.
    assert.match(made, /^\$\$(?:\r?\n(?:[^$]*\r?\n)?|[^$\r\n]+)\$\$$/, JSON.stringify([raw, body, made]));
  }
});
