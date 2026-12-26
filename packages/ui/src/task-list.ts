import type { NoteHost, TaskAsk, TasksFound, TaskTally, VaultTask } from "./host.ts";
import { applyFilters, columnOf, NO_FILTERS } from "./tasks-model.ts";

// The tasks a view shows. In a vault with very many the core gives only some
// of them, with how many there are, and a view asks for the ones it needs.

type Finder = Pick<NoteHost, "findTasks" | "listTasks">;

/** Asks the core, or picks from all tasks where the host only lists them. */
export async function findTasks(host: Finder, ask: TaskAsk): Promise<TasksFound> {
  if (host.findTasks) return host.findTasks(ask);
  const all = await host.listTasks!({ globalFilter: ask.global_filter || null });
  return pickTasks(all, ask);
}

export function pickTasks(all: VaultTask[], ask: TaskAsk): TasksFound {
  const paths = ask.paths && new Set(ask.paths);
  const counted = applyFilters(paths ? all.filter((task) => paths.has(task.path)) : all,
    { ...NO_FILTERS, words: ask.words ?? "", tag: (ask.tag ?? "").replace(/^#/, ""), priority: ask.priority ?? "", folder: ask.folder ?? "" });
  const counts: TaskTally = { todo: 0, in_progress: 0, done: 0, cancelled: 0, overdue: 0, notes: new Set(counted.map((task) => task.path)).size };
  for (const task of counted) {
    const column = columnOf(task);
    counts[column] += 1;
    if ((column === "todo" || column === "in_progress") && task.due && task.due < ask.today) counts.overdue += 1;
  }
  const tasks = counted.filter((task) => (!ask.columns || ask.columns.includes(columnOf(task)))
    && (!ask.due_from || (task.due && task.due >= ask.due_from)) && (!ask.due_to || (task.due && task.due <= ask.due_to)));
  return { tasks, total: tasks.length, counts };
}
