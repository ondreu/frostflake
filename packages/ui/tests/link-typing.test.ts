import assert from "node:assert/strict";
import { test } from "node:test";
import { typedLink, withLink } from "../src/link-typing.ts";

test("@ and [[ start a link in a text property, an address does not", () => {
  const at = (text: string) => typedLink(text, text.length);
  assert.deepEqual(at("@"), { from: 0, query: "" });
  assert.deepEqual(at("met @Jan Nov"), { from: 4, query: "Jan Nov" });
  assert.deepEqual(at("see [[Du"), { from: 4, query: "Du" });
  for (const text of ["me@example.com", "[[Dune]]", "[[Dune]] and", "plain", ""]) assert.equal(at(text), null, text);
  assert.deepEqual(typedLink("[[Du]] later", 4), { from: 0, query: "Du" });
});

test("the link takes the place of what was typed, and the words around it stay", () => {
  assert.deepEqual(withLink("met @Jan", 8, "[[Jan]]"), { text: "met [[Jan]]", caret: 11 });
  assert.deepEqual(withLink("a [[Du]] b", 6, "[[Dune]]"), { text: "a [[Dune]] b", caret: 10 });
  assert.deepEqual(withLink("@J tomorrow", 2, "[[Jan]]"), { text: "[[Jan]] tomorrow", caret: 7 });
});
