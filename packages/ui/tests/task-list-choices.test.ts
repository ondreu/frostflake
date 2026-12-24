import assert from "node:assert/strict";
import { test } from "node:test";
import type { VaultTask } from "../src/host.ts";
import { taskListChoices } from "../src/task-list-choices.ts";

const task = (path: string, more: Partial<VaultTask> = {}): VaultTask => ({
  path, revision: "r", line: 1, start_byte: 0, end_byte: 1, status: "open", text: "T", tags: [], ...more });

test("a task list can show everything, what is due, a note, a folder or a tag", () => {
  const all = [
    task("Projects/Web.md", { due: "2026-12-24", tags: ["web"] }), task("Projects/Web.md", { tags: ["web"], priority: "high" }),
    task("Home.md", { due: "2026-12-30" }), task("Tasks/Party.md", { object: true }), task("Old.md", { status: "done", completion: "2026-12-01" }),
  ];
  const seen = taskListChoices(all, "Home.md", "2026-12-24");
  assert.deepEqual(seen.map(({ id, count }) => [id, count]), [["all", 4], ["today", 1], ["week", 2], ["important", 1],
    ["note:Home.md", 1], ["tag:web", 2], ["folder:Projects", 2], ["note:Projects/Web.md", 2], ["folder:Tasks", 1]]);
  const source = (id: string) => seen.find((each) => each.id === id)!.source;
  assert.equal(source("note:Projects/Web.md"), "```tasks\n# Web\nnot done\npath includes Projects/Web.md\nsort by due\n```");
  assert.match(source("note:Home.md"), /path includes \{\{query\.file\.path\}\}/, "the list still holds when the note is renamed");
  assert.match(source("tag:web"), /tags include #web/);
  assert.deepEqual(taskListChoices(all, "Home.md", "2026-12-24", "proj web").map(({ id }) => id), ["note:Projects/Web.md"]);
  assert.deepEqual(taskListChoices([], "Home.md", "2026-12-24").map(({ count }) => count), [0, 0, 0, 0]);
});
