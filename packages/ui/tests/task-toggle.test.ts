import assert from "node:assert/strict";
import { test } from "node:test";
import { planTaskToggle } from "../src/units.ts";

const task = {
  path: "Query.md", revision: "r1", line: 2, start_byte: 40, end_byte: 80,
  status: "open", text: "toggle me", tags: [],
} as import("../src/host").VaultTask;

function toggleHost(revision: string, units: object[]) {
  return {
    readNote: async (path: string) => ({ path, source: "- [ ] toggle me", revision }),
    blocks: async () => units,
  } as unknown as Parameters<typeof planTaskToggle>[0];
}

test("planTaskToggle plans one checkbox byte against the queried revision", async () => {
  const plan = await planTaskToggle(toggleHost("r1", [
    { start: task.start_byte, task: { offset: task.start_byte + 3, checked: false } },
  ]), task);
  assert.deepEqual(plan, {
    kind: "ready", revision: "r1",
    patch: { startByte: task.start_byte + 3, endByte: task.start_byte + 4, replacement: "x" },
  });
});

test("planTaskToggle refuses a stale result and a line with no task mark", async () => {
  assert.deepEqual(await planTaskToggle(toggleHost("r9", [
    { start: task.start_byte, task: { offset: task.start_byte + 3, checked: false } },
  ]), task), { kind: "conflict" });
  assert.deepEqual(await planTaskToggle(toggleHost("r1", [
    { start: task.start_byte, task: null },
  ]), task), { kind: "missing" });
});
