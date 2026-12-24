import assert from "node:assert/strict";
import { test } from "node:test";
import { withCallout } from "../src/callouts.ts";

const RAW = ">[!tip]- Ice\n>First.\n>\n>Last.";

test("a callout keeps every line that was not changed", () => {
  assert.equal(withCallout(RAW, {}), RAW);
  assert.equal(withCallout(RAW, { title: "Snow" }), "> [!tip]- Snow\n>First.\n>\n>Last.");
  assert.equal(withCallout(RAW, { name: "warning" }), "> [!warning]- Ice\n>First.\n>\n>Last.");
  assert.equal(withCallout(RAW, { body: "First.\n\nMiddle.\n\nLast." }), ">[!tip]- Ice\n>First.\n>\n> Middle.\n>\n>Last.");
});

test("a callout's text may be written, repeated and emptied", () => {
  assert.equal(withCallout("> [!note]\n>", { body: "One\n- two" }), "> [!note]\n> One\n> - two");
  assert.equal(withCallout("> [!note]", { body: "One" }), "> [!note]\n> One");
  assert.equal(withCallout("> [!note]\n> a\n> a", { body: "a\na\na" }), "> [!note]\n> a\n> a\n> a");
  assert.equal(withCallout("> [!note]\n> a\n> a", { body: "a" }), "> [!note]\n> a");
  assert.equal(withCallout("> [!note]\n> a", { body: "" }), "> [!note]\n>");
});
