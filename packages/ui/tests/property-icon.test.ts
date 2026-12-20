import assert from "node:assert/strict";
import { test } from "node:test";
import { propertiesSummary, propertyIcon } from "../src/property-icon.ts";

test("a registered or declared type decides the icon", () => {
  assert.equal(propertyIcon("due", "x", "date"), "calendar");
  assert.equal(propertyIcon("done", null, "checkbox"), "check");
  assert.equal(propertyIcon("owner", "x", undefined, "link"), "link");
});

test("without a type, the value decides", () => {
  assert.equal(propertyIcon("tags", "a"), "list");
  assert.equal(propertyIcon("items", ["a"]), "list");
  assert.equal(propertyIcon("ok", true), "check");
  assert.equal(propertyIcon("n", 3), "table");
  assert.equal(propertyIcon("when", "2026-12-20"), "calendar");
  assert.equal(propertyIcon("rel", "[[Note]]"), "link");
  assert.equal(propertyIcon("status", "draft"), "type");
});

test("the collapsed line names the count", () => {
  assert.equal(propertiesSummary(0), "Properties · 0");
  assert.equal(propertiesSummary(3), "Properties · 3");
});
