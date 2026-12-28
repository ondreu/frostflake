import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The window is a component, so its one pure step is read out of it.
const source = readFileSync(new URL("../src/inbox-convert.tsx", import.meta.url), "utf8");
const body = /export function listCompletions\([^)]*\): string\[\] \{\n([\s\S]*?)\n\}/.exec(source)![1];
const listCompletions = new Function("typed", "used", body) as (typed: string, used: string[]) => string[];

test("a list is completed item by item, without what it has", () => {
  const used = ["Fantasy", "Science fiction", "Classic"];
  assert.deepEqual(listCompletions("", used), used);
  assert.deepEqual(listCompletions("Fan", used), used);
  assert.deepEqual(listCompletions("fantasy, Cl", used), ["fantasy, Science fiction", "fantasy, Classic"]);
});
