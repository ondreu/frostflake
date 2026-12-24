import assert from "node:assert/strict";
import { test } from "node:test";
import { movedTokens } from "../src/code-tokens.ts";

test("while new colours are made, the old ones stay with their words", () => {
  const before = "let a = 'tea';";
  const tokens = [{ from: 0, to: 3, className: "k" }, { from: 8, to: 13, className: "s" }];
  assert.deepEqual(movedTokens(tokens, before, "let ab = 'tea';"), [tokens[0], { from: 9, to: 14, className: "s" }], "text after a change moves");
  assert.deepEqual(movedTokens(tokens, before, "let a = 'teas';"), [tokens[0], { from: 8, to: 14, className: "s" }], "text typed in a string is the string");
  assert.deepEqual(movedTokens(tokens, before, ""), [], "nothing is left to colour");
  assert.equal(movedTokens(tokens, before, before), tokens);
});
