import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveHomeView } from "../src/home-choice.ts";

test("an unset home preference resolves to Hearth when Hearth is available", () => {
  assert.equal(resolveHomeView("auto", true), "hearth");
});

test("an explicit Quick access preference overrides the Hearth default", () => {
  assert.equal(resolveHomeView("quick", true), "quick");
});

test("Quick access stays available when Hearth cannot be loaded", () => {
  assert.equal(resolveHomeView("auto", false), "quick");
});
