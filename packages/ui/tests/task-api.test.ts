import assert from "node:assert/strict";
import { test } from "node:test";
import { taskMethods, taskPatch } from "../src/task-api.ts";

test("a planned patch has the three fields a write takes, and the next occurrence only when there is one", () => {
  // The core refuses a patch with any other field, so `nextLine: null` once
  // made every plain checkbox and every object fail to save.
  assert.deepEqual(Object.keys(taskPatch({ start_byte: 1, end_byte: 2, replacement: "x", next_line: null })!), ["startByte", "endByte", "replacement"]);
  assert.equal(taskPatch({ start_byte: 1, end_byte: 2, replacement: "x", next_line: "- [ ] y" })!.nextLine, "- [ ] y");
  assert.equal(taskPatch(null), null);
});

test("an edit names the range, or the object, and passes the change on as it is", async () => {
  const asked: unknown[] = [];
  const host = taskMethods(async (source, request) => { asked.push([source, request]); return null; });
  assert.equal(await host.planTaskEdit("S", { start_byte: 3, end_byte: 9 }, { kind: "check", done: true }), null);
  await host.planTaskCompletion("S", { start_byte: 0, end_byte: 0, object: true } as never, true, "2026-12-22");
  assert.deepEqual(asked, [
    ["S", { op: "edit", request: { start_byte: 3, end_byte: 9, object: false, edit: { kind: "check", done: true } } }],
    ["S", { op: "edit", request: { start_byte: 0, end_byte: 0, object: true, edit: { kind: "update", status: "done", today: "2026-12-22" } } }],
  ]);
});
