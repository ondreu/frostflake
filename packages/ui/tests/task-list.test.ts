import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteHost, TaskAsk, VaultTask } from "../src/host.ts";
import { findTasks } from "../src/task-list.ts";

const task = (path: string, status: string, text: string, more: Partial<VaultTask> = {}): VaultTask => ({ path, revision: "r", line: 1, start_byte: 0, end_byte: 1, status, text, tags: [], ...more });
const ALL = [
  task("Home/Garden.md", "open", "rake", { due: "2026-12-20", tags: ["out/lawn"] }), task("Home/Garden.md", "done", "dig"),
  task("Work/Tax.md", "in_progress", "pay", { due: "2026-12-30", priority: "high" }), task("Work/Tax.md", "cancelled", "call"),
];
const host = { listTasks: async () => ALL } as unknown as NoteHost;
const texts = async (ask: Partial<TaskAsk>) => (await findTasks(host, { global_filter: null, today: "2026-12-26", ...ask })).tasks.map((one) => one.text);

test("where the host only lists tasks they are picked as the core picks them", async () => {
  const { tasks, total, counts } = await findTasks(host, { global_filter: null, today: "2026-12-26" });
  assert.equal(tasks.length, 4);
  assert.equal(total, 4);
  assert.deepEqual(counts, { todo: 1, in_progress: 1, done: 1, cancelled: 1, overdue: 1, notes: 2 });
  assert.deepEqual(await texts({ tag: "#out" }), ["rake"]);
  assert.deepEqual(await texts({ columns: ["done"] }), ["dig"]);
  assert.deepEqual(await texts({ due_to: "2026-12-26" }), ["rake"]);
  assert.deepEqual(await texts({ due_from: "2026-12-26" }), ["pay"]);
  assert.deepEqual(await texts({ paths: ["Work/Tax.md"], priority: "high" }), ["pay"]);
});

test("a host that chooses is asked, and lists nothing", async () => {
  const asked: TaskAsk[] = [];
  const own = { findTasks: async (ask: TaskAsk) => { asked.push(ask); return { tasks: [ALL[0]], total: 900_000, counts: {} }; }, listTasks: async () => { throw new Error("all tasks came to the window"); } } as unknown as NoteHost;
  assert.equal((await findTasks(own, { global_filter: "#task", today: "2026-12-26" })).total, 900_000);
  assert.deepEqual(asked, [{ global_filter: "#task", today: "2026-12-26" }]);
});
