import assert from "node:assert/strict";
import { test } from "node:test";
import { completeTask } from "../src/tasks-model.ts";

// The query block's checkbox now goes through the one completion
// planner (mark + completion stamp, spawn fold), never a bare byte.

const task = {
  path: "Query.md", revision: "r1", line: 2, start_byte: 0, end_byte: 24,
  status: "open", text: "toggle me", tags: [],
} as import("../src/host").VaultTask;

function completeHost(revision: string, nextLine: string | null = null) {
  const calls: { edit?: unknown } = {};
  return {
    calls,
    host: {
      readNote: async (path: string) => ({ path, source: "- [ ] toggle me #task\n", revision }),
      planTaskCompletion: async (_source: string, _task: unknown, done: boolean, today: string) => ({
        startByte: 0, endByte: 24,
        replacement: done ? `- [x] toggle me #task [completion:: ${today}]` : "- [ ] toggle me #task",
        nextLine,
      }),
      editNote: async (request: unknown) => {
        calls.edit = request;
        return { path: "Query.md", source: "", revision: "r2" };
      },
    } as unknown as Parameters<typeof completeTask>[0],
  };
}

test("completeTask plans one completion against the queried revision", async () => {
  const { host, calls } = completeHost("r1");
  const result = await completeTask(host, task, true, "2026-12-11");
  assert.equal(result.outcome, "saved");
  assert.deepEqual(calls.edit, {
    path: "Query.md", revision: "r1",
    patches: [{ startByte: 0, endByte: 24, replacement: "- [x] toggle me #task [completion:: 2026-12-11]" }],
  });
});

test("completeTask refuses a stale result and folds the spawn", async () => {
  const stale = completeHost("r9");
  assert.equal((await completeTask(stale.host, task, true, "2026-12-11")).outcome, "conflict");
  assert.equal(stale.calls.edit, undefined);
  const spawning = completeHost("r1", "- [ ] toggle me #task");
  const done = await completeTask(spawning.host, task, true, "2026-12-11");
  assert.equal(done.nextLine, "- [ ] toggle me #task");
  const edit = spawning.calls.edit as { patches: { replacement: string }[] };
  assert.equal(
    edit.patches[0]?.replacement,
    "- [x] toggle me #task [completion:: 2026-12-11]\n- [ ] toggle me #task");
});
