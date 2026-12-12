import type { NoteHost, TaskEdit, TaskPriority, TasksQueryResult, VaultTask } from "./host";

// The Tasks view's logic, pure and tested: grouping, filters, board columns,
// the Eisenhower matrix, sorting, date labels, and the status edit. The core
// parses tasks and plans every edit; nothing here touches task text.
// Dates are local calendar days as YYYY-MM-DD strings, never times.

/** The global filter that marks a checkbox as a task (a setting comes later). */
export const GLOBAL_FILTER = "#task";

/** A task is urgent when it is due within this many days (or overdue). Adjustable in Settings later. */
export const URGENT_DAYS = 2;

/** The "Next 7 days" window. */
export const WEEK_DAYS = 7;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A Date's local calendar day as YYYY-MM-DD. */
export function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Days since the epoch for an ISO date, or null when it is not a real date. */
function dayNumber(iso: string): number | null {
  const match = ISO.exec(iso);
  if (!match) return null;
  const [year, month, day] = [+match[1], +match[2], +match[3]];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return Math.round(date.getTime() / 86_400_000);
}

/** The ISO date `days` after `iso` (negative: before). */
export function addDays(iso: string, days: number): string {
  const number = dayNumber(iso);
  if (number === null) return iso;
  const date = new Date((number + days) * 86_400_000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

/** Whole days from `today` to `iso` (negative: in the past), or null for a malformed date. */
export function daysFrom(today: string, iso: string): number | null {
  const [from, to] = [dayNumber(today), dayNumber(iso)];
  return from === null || to === null ? null : to - from;
}

export function isDone(task: VaultTask): boolean {
  return task.status === "done";
}

export function isCancelled(task: VaultTask): boolean {
  return task.status === "cancelled";
}

/** Not done and not cancelled: open, in progress, and any custom status. */
export function isOpen(task: VaultTask): boolean {
  return !isDone(task) && !isCancelled(task);
}

export function openCount(tasks: VaultTask[]): number {
  return tasks.filter(isOpen).length;
}

const PRIORITY_RANK: Record<TaskPriority, number> = { highest: 0, high: 1, medium: 2, low: 4, lowest: 5 };

/** No priority sorts between medium and low, as in the Tasks plugin. */
function priorityRank(task: VaultTask): number {
  return task.priority ? PRIORITY_RANK[task.priority] ?? 3 : 3;
}

/** Due date (no date last), then priority (highest first), then note path and line. */
export function compareTasks(a: VaultTask, b: VaultTask): number {
  if (a.due !== b.due) {
    if (!a.due) return 1;
    if (!b.due) return -1;
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
  }
  const byPriority = priorityRank(a) - priorityRank(b);
  if (byPriority) return byPriority;
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.line - b.line;
}

export function sortTasks(tasks: VaultTask[]): VaultTask[] {
  return [...tasks].sort(compareTasks);
}

/** The relative label of a due date: Yesterday, Today, Tomorrow, "Fri 12" within a week ahead, else "Dec 18" (with the year when it is not this one). */
export function dateLabel(iso: string, today: string): string {
  const days = daysFrom(today, iso);
  if (days === null) return iso;
  if (days === 0) return "Today";
  if (days === -1) return "Yesterday";
  if (days === 1) return "Tomorrow";
  const number = dayNumber(iso)!;
  const date = new Date(number * 86_400_000);
  if (days > 1 && days <= WEEK_DAYS - 1) return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()}`;
  const text = `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
  return date.getUTCFullYear() === +today.slice(0, 4) ? text : `${text}, ${date.getUTCFullYear()}`;
}

export type FilterChip = "open" | "today" | "week" | "done";

export const FILTER_CHIPS: { id: FilterChip; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "today", label: "Today" },
  { id: "week", label: "Next 7 days" },
  { id: "done", label: "Done" },
];

/**
 * The tasks a chip shows. Open: every task not done or cancelled. Today: open
 * tasks due today or overdue. Next 7 days: open tasks due from today to 7
 * days ahead. Done: done tasks.
 */
export function applyChip(tasks: VaultTask[], chip: FilterChip, today: string): VaultTask[] {
  const due = (task: VaultTask) => (task.due ? daysFrom(today, task.due) : null);
  switch (chip) {
    case "open": return tasks.filter(isOpen);
    case "today": return tasks.filter((task) => isOpen(task) && due(task) !== null && due(task)! <= 0);
    case "week": return tasks.filter((task) => isOpen(task) && due(task) !== null && due(task)! >= 0 && due(task)! <= WEEK_DAYS);
    case "done": return tasks.filter(isDone);
  }
}

export type GroupKey = "overdue" | "today" | "week" | "later" | "none" | "done";
export type TaskGroup = { key: GroupKey; title: string; tasks: VaultTask[] };

const GROUP_TITLES: Record<GroupKey, string> = {
  overdue: "Overdue", today: "Today", week: "Next 7 days", later: "Later", none: "No date", done: "Done",
};

/** The list's group of one open task, by its due date. */
export function groupOf(task: VaultTask, today: string): Exclude<GroupKey, "done"> {
  const days = task.due ? daysFrom(today, task.due) : null;
  if (days === null) return "none";
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  return days <= WEEK_DAYS ? "week" : "later";
}

/**
 * The list under a chip: open tasks grouped Overdue, Today, Next 7 days,
 * Later, No date (empty groups left out), each sorted; the Done chip is one
 * group, newest completion first.
 */
export function listGroups(tasks: VaultTask[], chip: FilterChip, today: string): TaskGroup[] {
  const shown = applyChip(tasks, chip, today);
  if (chip === "done") {
    if (!shown.length) return [];
    const newest = [...shown].sort((a, b) => (b.completion ?? "").localeCompare(a.completion ?? "") || compareTasks(a, b));
    return [{ key: "done", title: GROUP_TITLES.done, tasks: newest }];
  }
  const order: Exclude<GroupKey, "done">[] = ["overdue", "today", "week", "later", "none"];
  return order
    .map((key) => ({ key, title: GROUP_TITLES[key], tasks: sortTasks(shown.filter((task) => groupOf(task, today) === key)) }))
    .filter((group) => group.tasks.length > 0);
}

export type ColumnKey = "todo" | "in_progress" | "done" | "cancelled";
export type BoardColumn = { key: ColumnKey; title: string; tasks: VaultTask[] };

/** Board column of a task: Todo is every open task that is not in progress (custom statuses included). */
export function columnOf(task: VaultTask): ColumnKey {
  if (task.status === "in_progress") return "in_progress";
  if (task.status === "done") return "done";
  if (task.status === "cancelled") return "cancelled";
  return "todo";
}

/** Todo, In progress, Done; Cancelled only when asked. Every column is kept, even when empty. */
export function boardColumns(tasks: VaultTask[], showCancelled: boolean): BoardColumn[] {
  const columns: BoardColumn[] = [
    { key: "todo", title: "Todo", tasks: [] },
    { key: "in_progress", title: "In progress", tasks: [] },
    { key: "done", title: "Done", tasks: [] },
  ];
  if (showCancelled) columns.push({ key: "cancelled", title: "Cancelled", tasks: [] });
  for (const task of sortTasks(tasks)) columns.find((column) => column.key === columnOf(task))?.tasks.push(task);
  // The newest completion first in Done.
  const done = columns.find((column) => column.key === "done")!;
  done.tasks.sort((a, b) => (b.completion ?? "").localeCompare(a.completion ?? "") || compareTasks(a, b));
  return columns;
}

export type QuadrantKey = "do" | "schedule" | "delegate" | "eliminate";
export type Quadrant = { key: QuadrantKey; title: string; hint: string; tasks: VaultTask[] };

export function isImportant(task: VaultTask): boolean {
  return task.priority === "high" || task.priority === "highest";
}

/** Due within `URGENT_DAYS` days of today, or overdue. */
export function isUrgent(task: VaultTask, today: string, urgencyDays = URGENT_DAYS): boolean {
  const days = task.due ? daysFrom(today, task.due) : null;
  return days !== null && days <= urgencyDays;
}

/** The Eisenhower matrix of open tasks: Do first, Schedule, Delegate, Eliminate. */
export function matrixQuadrants(tasks: VaultTask[], today: string, urgencyDays = URGENT_DAYS): Quadrant[] {
  const quadrants: Quadrant[] = [
    { key: "do", title: "Do first", hint: "important · urgent", tasks: [] },
    { key: "schedule", title: "Schedule", hint: "important · not urgent", tasks: [] },
    { key: "delegate", title: "Delegate", hint: "not important · urgent", tasks: [] },
    { key: "eliminate", title: "Eliminate", hint: "neither", tasks: [] },
  ];
  for (const task of sortTasks(tasks.filter(isOpen))) {
    const important = isImportant(task);
    const urgent = isUrgent(task, today, urgencyDays);
    quadrants[important ? (urgent ? 0 : 1) : (urgent ? 2 : 3)].tasks.push(task);
  }
  return quadrants;
}

/** The status a checkbox click moves to: done tasks reopen, everything else is done. */
export function toggledStatus(task: VaultTask): "open" | "done" {
  return isDone(task) || isCancelled(task) ? "open" : "done";
}

/** A key that identifies a task across reloads while its note is unchanged. */
export function taskKey(task: VaultTask): string {
  return `${task.path}:${task.start_byte}`;
}

/**
 * Finds the task a reload shows for an earlier one: the same note and text
 * nearest the old line. Null when it changed or is gone.
 */
export function findTask(tasks: VaultTask[], old: VaultTask): VaultTask | null {
  let best: VaultTask | null = null;
  for (const task of tasks) {
    if (task.path !== old.path || task.text !== old.text) continue;
    if (!best || Math.abs(task.line - old.line) < Math.abs(best.line - old.line)) best = task;
  }
  return best;
}

export type EditOutcome = "saved" | "unchanged" | "conflict";

/**
 * Sets a task's status through the core's plan and the note's revision. The
 * task's byte range only fits the revision it was listed at, so a note that
 * has changed since (or a conflict while saving) writes nothing and answers
 * "conflict": the caller reloads the list. Other errors are thrown.
 */
export async function setTaskStatus(
  host: Pick<NoteHost, "readNote" | "editNote" | "planTaskEdit">,
  task: VaultTask,
  status: string,
  today: string,
): Promise<EditOutcome> {
  return editTask(host, task, { kind: "status", status, today });
}

export async function editTask(
  host: Pick<NoteHost, "readNote" | "editNote" | "planTaskEdit">,
  task: VaultTask,
  edit: TaskEdit,
): Promise<EditOutcome> {
  if (!host.planTaskEdit) throw new Error("This app cannot edit tasks.");
  const latest = await host.readNote(task.path);
  if (latest.revision !== task.revision) return "conflict";
  const patch = await host.planTaskEdit(latest.source, task, edit);
  if (!patch) return "unchanged";
  try {
    await host.editNote({ path: task.path, revision: latest.revision, patches: [patch] });
    return "saved";
  } catch (error) {
    if ((error as { kind?: string } | null)?.kind === "conflict") return "conflict";
    throw error;
  }
}

/**
 * The rows a query result shows. The core sends `groups: []` when the block
 * has no `group by`; that is one ungrouped list, not zero rows.
 */
export function queryGroups(result: TasksQueryResult | null): { key: string; tasks: VaultTask[] }[] {
  if (!result) return [];
  return result.groups?.length ? result.groups : [{ key: "", tasks: result.tasks }];
}

const PRIORITY_EMOJI: Record<TaskPriority, string> = {
  highest: "🔺", high: "⏫", medium: "🔼", low: "⏬", lowest: "🔽",
};

/**
 * The one line the Add task form sends to the core, before the vault's global
 * filter is appended. Due and priority use Obsidian Tasks' emoji syntax,
 * which Frostflake's metadata parser reads back into the task fields.
 */
export function composeTaskText(title: string, due: string, priority: string,
  scheduled = "", recurrence = "", tags = ""): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (due && dayNumber(due) !== null && !words.some((word) => /^(📅|\[due::|\(due::)/.test(word))) {
    words.push(`📅 ${due}`);
  }
  if (scheduled && dayNumber(scheduled) !== null && !words.some((word) => /^(⏳|\[scheduled::)/.test(word))) {
    words.push(`⏳ ${scheduled}`);
  }
  const emoji = priority && PRIORITY_EMOJI[priority as TaskPriority];
  if (emoji) words.push(emoji);
  if (recurrence.trim()) words.push(`🔁 ${recurrence.trim()}`);
  for (const tag of tags.split(/[\s,]+/).map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean)) {
    words.push(`#${tag}`);
  }
  return words.join(" ");
}


