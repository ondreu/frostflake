// The phone's widgets sort tasks into groups, filter them and colour types
// without the app's page, in Rust (`task_widget.rs`). Both read this file's
// JSON, so that a widget and the app never say different things.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NO_FILTERS, applyChip, applyFilters, groupTasks, type FilterChip, type GroupBy } from "../src/tasks-model.ts";
import { typeColor } from "../src/type-color.ts";
import type { VaultTask } from "../src/host";

const parity = JSON.parse(readFileSync(new URL("widget-parity.json", import.meta.url), "utf8")) as {
  today: string;
  tasks: VaultTask[];
  groups: Record<GroupBy, [word: string, title: string, tasks: string[]][]>;
  shows: Record<string, string[]>;
  colors: [name: string, icon: string, color: string | null, wanted: string][];
};

/** The codes the widget has words of its own for, and what the app calls them. */
const WORDS: Record<string, string> = {
  overdue: "Overdue", today: "Today", week: "Next 7 days", later: "Later", none: "No date", no_priority: "No priority", no_tag: "No tag", vault: "Vault",
  highest: "Highest", high: "High", lowest: "Lowest", open: "To do", in_progress: "In progress",
};

test("the app puts tasks into the same groups as the widget", () => {
  for (const [by, wanted] of Object.entries(parity.groups)) {
    const found = groupTasks(parity.tasks, by as GroupBy, "due", parity.today).map((group) => [group.title, group.tasks.map((task) => task.text)]);
    assert.deepEqual(found, wanted.map(([word, title, tasks]) => [word ? WORDS[word] : title, tasks]), by);
  }
});

test("the app's filters show the same tasks", () => {
  for (const [show, wanted] of Object.entries(parity.shows)) {
    const [kind, of] = show.split(" ");
    const found = of ? applyFilters(parity.tasks, { ...NO_FILTERS, [kind]: of }) : applyChip(parity.tasks, kind as FilterChip, parity.today);
    assert.deepEqual(found.map((task) => task.text).sort(), wanted, show);
  }
});

test("types have the same colours", () => {
  for (const [name, icon, color, wanted] of parity.colors) assert.equal(typeColor({ name, icon, color } as Parameters<typeof typeColor>[0]), wanted, name);
});
