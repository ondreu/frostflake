import type { NoteHost, Patch, TaskEdit, TaskPriority, TasksQueryResult, VaultTask } from "./host";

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
  { id: "today", label: "Today & overdue" },
  { id: "week", label: "Upcoming" },
  { id: "done", label: "Done" },
];

/**
 * The tasks a chip shows. Open: every task not done or cancelled. Today &
 * overdue: open tasks due today or overdue. Upcoming: open tasks due
 * within the next 7 days (overdue included by the list's groups). Done:
 * done tasks. Chip ids are stable; only the labels changed.
 */
export function applyChip(tasks: VaultTask[], chip: FilterChip, today: string): VaultTask[] {
  const due = (task: VaultTask) => (task.due ? daysFrom(today, task.due) : null);
  switch (chip) {
    case "open": return tasks.filter(isOpen);
    case "today": return tasks.filter((task) => isOpen(task) && due(task) !== null && due(task)! <= 0);
    case "week": return tasks.filter((task) => isOpen(task) && due(task) !== null && due(task)! <= WEEK_DAYS);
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
 * Folds a completion patch and its spawned next occurrence into the one
 * patch list the write applies: the completed line, then the next
 * occurrence as its own line right after it, with the note's line ending.
 * Pure, so the fold is testable without a host.
 */
export function foldCompletion(patch: Patch, nextLine: string | null | undefined, source: string): Patch[] {
  if (!nextLine) return [patch];
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  return [{
    startByte: patch.startByte,
    endByte: patch.endByte,
    replacement: patch.replacement + eol + nextLine,
  }];
}

export type CompleteOutcome = { outcome: EditOutcome; nextLine?: string | null };

/**
 * The one completion every surface performs: mark done (with the
 * completion stamp) or reopen, planned by the core's
 * `planTaskCompletion` when the host has it and folded with the spawned
 * next occurrence into one revision-checked write. Hosts without the
 * completion planner fall back to the status edit (stamp, no spawn).
 * A stale revision writes nothing and answers "conflict".
 */
export async function completeTask(
  host: Pick<NoteHost, "readNote" | "editNote" | "planTaskEdit" | "planTaskCompletion">,
  task: VaultTask,
  done: boolean,
  today: string,
): Promise<CompleteOutcome> {
  const latest = await host.readNote(task.path);
  if (latest.revision !== task.revision) return { outcome: "conflict" };
  let patch: Patch | null = null;
  let nextLine: string | null = null;
  if (host.planTaskCompletion) {
    const wire = await host.planTaskCompletion(latest.source, task, done, today);
    if (!wire) return { outcome: "unchanged" };
    patch = { startByte: wire.startByte, endByte: wire.endByte, replacement: wire.replacement };
    nextLine = wire.nextLine ?? null;
  } else if (host.planTaskEdit) {
    patch = await host.planTaskEdit(latest.source, task, {
      kind: "status", status: done ? "done" : "open", today,
    });
    if (!patch) return { outcome: "unchanged" };
  } else {
    throw new Error("This app cannot edit tasks.");
  }
  try {
    await host.editNote({
      path: task.path, revision: latest.revision,
      patches: foldCompletion(patch, nextLine, latest.source),
    });
    return { outcome: "saved", nextLine };
  } catch (error) {
    if ((error as { kind?: string } | null)?.kind === "conflict") return { outcome: "conflict" };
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

const WEEKDAY_INDEX: Record<string, number> = {
  mon: 0, monday: 0, tue: 1, tues: 1, tuesday: 1, wed: 2, wednesday: 2,
  thu: 3, thur: 3, thurs: 3, thursday: 3, fri: 4, friday: 4, sat: 5, saturday: 5, sun: 6, sunday: 6,
};

function monthLength(year: number, month: number): number {
  return [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 30;
}

function addMonthsIso(iso: string, shift: number): string | null {
  const match = ISO.exec(iso);
  if (!match) return null;
  const [, y, mo, d] = match.map(Number) as unknown as [string, number, number, number];
  const total = y * 12 + (mo - 1) + shift;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const day = Math.min(d, monthLength(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * One natural date relative to `today` (YYYY-MM-DD): strict ISO (with an
 * optional time suffix, dropped), today/tomorrow/yesterday, weekday
 * names (`fri`, `next friday`, `last monday` - a bare weekday is the
 * next occurrence, today when it matches), `in N day(s)|week(s)|month(s)`,
 * and `next/last week|month|year`. Mirrors the core parser in
 * `pkm_core::task_dates`; null when unparseable. Callers refuse in words.
 */
export function parseNaturalDate(text: string, today: string): string | null {
  const base = dayNumber(today);
  if (base === null) return null;
  const trimmed = text.trim().toLowerCase();
  if (!trimmed) return null;
  let words = trimmed.split(/\s+/);
  if (words.length === 2 && dayNumber(words[0]) !== null && /^\d{2}:\d{2}(:\d{2})?$/.test(words[1])) {
    words = [words[0] as string];
  }
  const weekdayOffset = (word: string, mode: 0 | 1 | -1): number | null => {
    const want = WEEKDAY_INDEX[word];
    if (want === undefined) return null;
    // dayNumber 0 = 1970-01-01 (Thursday); Mon=0 .. Sun=6. A bare
    // weekday is its next occurrence (today on a match); `next`/`last`
    // are strict: never today.
    const have = (((base + 3) % 7) + 7) % 7;
    let off = (((want - have) % 7) + 7) % 7;
    if (mode === 1 && off === 0) off = 7;
    if (mode === -1 && off === 0) off = -7;
    if (mode === -1 && off > 0) off -= 7;
    return off;
  };
  if (words.length === 1) {
    const word = words[0] as string;
    if (dayNumber(word) !== null) return word;
    if (word === "today") return today;
    if (word === "tomorrow") return addDays(today, 1);
    if (word === "yesterday") return addDays(today, -1);
    const off = weekdayOffset(word, 0);
    return off === null ? null : addDays(today, off);
  }
  if (words.length === 2) {
    const [a, b] = words as [string, string];
    if (a === "next" && b === "week") return addDays(today, 7);
    if (a === "last" && b === "week") return addDays(today, -7);
    if (a === "next" && b === "month") return addMonthsIso(today, 1);
    if (a === "last" && b === "month") return addMonthsIso(today, -1);
    if (a === "next" && b === "year") return addMonthsIso(today, 12);
    if (a === "last" && b === "year") return addMonthsIso(today, -12);
    if (a === "next" || a === "last") {
      const off = weekdayOffset(b, a === "next" ? 1 : -1);
      return off === null ? null : addDays(today, off);
    }
    return null;
  }
  if (words.length === 3 && words[0] === "in") {
    const n = Number(words[1]);
    if (!Number.isInteger(n)) return null;
    const unit = words[2];
    if (unit === "day" || unit === "days") return addDays(today, n);
    if (unit === "week" || unit === "weeks") return addDays(today, n * 7);
    if (unit === "month" || unit === "months") return addMonthsIso(today, n);
    return null;
  }
  return null;
}

const PRIORITY_EMOJI: Record<TaskPriority, string> = {
  highest: "🔺", high: "⏫", medium: "🔼", low: "⏬", lowest: "🔽",
};

export type ComposeFields = {
  due?: string;
  scheduled?: string;
  start?: string;
  priority?: string;
  repeat?: string;
  tags?: string;
};

/**
 * The one line the Add task form sends to the core, before the vault's global
 * filter is appended. Dates accept ISO or natural words (`tomorrow`,
 * `fri`, `next week`) resolved against `today`; due/scheduled/start,
 * priority and repeat use Obsidian Tasks' emoji syntax, which
 * Frostflake's metadata parser reads back into the task fields. A field
 * already in the title wins and is not duplicated. Returns null with a
 * reason when a date does not parse.
 */
export function composeTaskText(
  title: string,
  due: string,
  priority: string,
  extra?: ComposeFields,
  today?: string,
): string | { error: string } {
  const fields: ComposeFields = { due: due || undefined, priority: priority || undefined, ...extra };
  const day = today ?? localDate(new Date());
  const text = title.trim().split(/\s+/).filter(Boolean).join(" ");
  if (!text) return { error: "Task text is empty." };
  const emojiFor = (key: string) => ({ due: "📅", scheduled: "⏳", start: "🛫", created: "➕", completion: "✅" } as Record<string, string>)[key];
  const hasField = (key: string) =>
    text.includes(emojiFor(key) ?? "\u0000") || text.includes(`[${key}::`) || text.includes(`(${key}::`);
  const parts: string[] = [text];
  const datePart = (key: "due" | "scheduled" | "start", value?: string): string | { error: string } | null => {
    if (!value) return null;
    const resolved = parseNaturalDate(value, day);
    if (resolved === null) return { error: `Not a date: ${value}` };
    return hasField(key) ? null : `${emojiFor(key)} ${resolved}`;
  };
  for (const key of ["due", "scheduled", "start"] as const) {
    const part = datePart(key, fields[key]);
    if (part && typeof part === "object") return part;
    if (part) parts.push(part);
  }
  if (fields.priority) {
    const emoji = PRIORITY_EMOJI[fields.priority as TaskPriority];
    if (!emoji) return { error: `Not a priority: ${fields.priority}` };
    const anyPriority = Object.values(PRIORITY_EMOJI).some((e) => text.includes(e));
    if (!anyPriority && !hasField("priority")) parts.push(emoji);
  }
  if (fields.repeat?.trim()) {
    if (!text.includes("🔁") && !hasField("repeat")) parts.push(`🔁 ${fields.repeat.trim()}`);
  }
  for (const tag of (extra?.tags ?? "").split(/[\s,]+/).map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean)) {
    parts.push(`#${tag}`);
  }
  return parts.join(" ");
}


