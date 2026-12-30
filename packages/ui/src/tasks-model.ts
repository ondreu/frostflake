import type { CustomTaskStatus, NoteHost, Patch, TaskPriority, TaskTally, VaultTags, VaultTask } from "./host";
import { monthYear, shortDate, weekday } from "./date-format.ts";
import { t } from "./i18n.ts";
import type { Inline, Unit } from "./units";
import { fileStem, shownLink, shownName } from "./note-names.ts";

// The Tasks view's logic, pure and tested: grouping, filters, board columns,
// the Eisenhower matrix, sorting, date labels, and the status edit. The core
// parses tasks and plans every edit; nothing here touches task text.
// Dates are local calendar days as YYYY-MM-DD strings, never times.

/** The tag that makes a checkbox a task, unless the vault's settings name another. It is never shown. */
export const GLOBAL_FILTER = "#task";

/** A task is urgent when it is due within this many days (or overdue). Adjustable in Settings later. */
export const URGENT_DAYS = 2;

/** The "Next 7 days" window. */
export const WEEK_DAYS = 7;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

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

/** How a status looks and counts. `hold` and `custom` appear only in vaults that use them. */
export type StatusKind = "open" | "progress" | "done" | "cancelled" | "hold" | "custom";
export type StatusInfo = { id: string; label: string; kind: StatusKind; symbol: string };

/** The four statuses every vault has. */
export const STATUSES: StatusInfo[] = [
  { id: "open", label: t("tasks.status.open", "To do"), kind: "open", symbol: " " },
  { id: "in_progress", label: t("tasks.status.inProgress", "In progress"), kind: "progress", symbol: "/" },
  { id: "done", label: t("tasks.status.done", "Done"), kind: "done", symbol: "x" },
  { id: "cancelled", label: t("tasks.status.cancelled", "Cancelled"), kind: "cancelled", symbol: "-" },
];

const KINDS: Record<string, StatusKind> = {
  DONE: "done", CANCELLED: "cancelled", IN_PROGRESS: "progress", ON_HOLD: "hold",
};
/** The open vault's own statuses, set whenever its settings are read. */
let vaultStatuses: CustomTaskStatus[] = [];

export function setVaultStatuses(statuses: CustomTaskStatus[]): void {
  vaultStatuses = statuses;
}

function customInfo(own: CustomTaskStatus): StatusInfo {
  const kind = own.symbol === "h" ? "hold" : KINDS[own.type] ?? "custom";
  return { id: own.symbol, label: own.name, kind, symbol: own.symbol };
}

export function statusInfo(status: string): StatusInfo {
  const known = STATUSES.find(({ id }) => id === status);
  if (known) return known;
  const own = vaultStatuses.find(({ symbol, name }) => symbol === status || name === status);
  if (own) return customInfo(own);
  return status === "h" ? { id: "h", label: t("tasks.status.hold", "On hold"), kind: "hold", symbol: "h" }
    : { id: status, label: t("tasks.status.custom", "Status {mark}", { mark: status }), kind: "custom", symbol: status };
}

/**
 * What a status of the vault's own writes in its box: the mark it is known by,
 * or the one an ordinary checkbox really has. An object's status can be any
 * word, and one nobody recognises leaves the box empty.
 */
export function boxMark(status: string, object = false): string {
  const { kind, symbol } = statusInfo(status);
  if (kind !== "custom") return "";
  const known = vaultStatuses.some((own) => own.symbol === symbol);
  return known || (!object && isStatusMark(symbol)) ? symbol : "";
}

/** The status a mark between a checkbox's brackets stands for. */
export function statusOf(mark: string): string {
  return STATUSES.find(({ symbol }) => symbol === mark.toLowerCase())?.id ?? mark;
}

/** Whether the core reads `- [mark]` as a checkbox (see `is_status_mark` there). */
export const isStatusMark = (mark: string): boolean => /^[ !#-\/:-Za-z{-~]$/.test(mark);

/** What the status menu offers: the four, and those this vault defines or the task has. */
export function statusChoices(current?: string): StatusInfo[] {
  const own = vaultStatuses.filter(({ symbol, type }) => type !== "NON_TASK" && !STATUSES.some((status) => status.symbol === symbol)).map(customInfo);
  const all = [...STATUSES, ...own];
  return current === undefined || all.some(({ id }) => id === statusInfo(current).id) ? all : [...all, statusInfo(current)];
}

export function isDone(task: Pick<VaultTask, "status">): boolean {
  return statusInfo(task.status).kind === "done";
}

export function isCancelled(task: Pick<VaultTask, "status">): boolean {
  return statusInfo(task.status).kind === "cancelled";
}

const TRAILING = /(?:^|\s)(#[^\s#[\]()]+|\^[\w-]+)$/u;

/**
 * A task's words and its closing tags. Tags inside the words stay in them;
 * a block id is neither. An object's tags are its own property.
 */
export function taskWords(task: Pick<VaultTask, "text" | "tags" | "object">): { title: string; tags: string[] } {
  if (task.object) return { title: task.text, tags: task.tags.map((tag) => tag.replace(/^#/, "")) };
  let title = task.text.trim();
  const tags: string[] = [];
  for (let match = TRAILING.exec(title); match; match = TRAILING.exec(title)) {
    if (match[1].startsWith("#")) tags.unshift(match[1].slice(1));
    title = title.slice(0, match.index).trimEnd();
  }
  return { title, tags };
}

/** The words as plain text: links read as their labels. For names, sorting and the overview. */
export function plainTitle(task: Pick<VaultTask, "text" | "tags" | "object">): string {
  const { title } = taskWords(task);
  return title.replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_all, target: string, label?: string) => label ?? shownLink(target))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|~~|==|`)/g, "") || t("tasks.untitled", "Untitled task");
}

/** The text under a task as a few plain words for a list: no list marks, further tasks, links or emphasis. */
export function plainDetail(detail: string): string {
  // A task of its own in there has its own row.
  return detail.split("\n").filter((line) => !/^\s*(?:[-*+]|\d+[.)])\s+\[.\]\s/.test(line)).map((line) => line.replace(/^\s*(?:(?:>|#{1,6}|[-*+]|\d+[.)])\s+)*/, "").trim())
    .filter((line) => line && !/^(?:`{3,}|~{3,}|[-*_=]{3,}$)/.test(line)).join(" · ")
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_all, target: string, label?: string) => label ?? shownLink(target))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|~~|==|`)/g, "").slice(0, 240);
}

/** How pressing a task is: the Tasks plugin's sum, as the core counts it for queries. */
export function urgency(task: VaultTask, today: string): number {
  const late = task.due ? daysFrom(today, task.due) : null;
  const due = late === null ? 0 : 12 * (-late >= 7 ? 1 : -late >= -14 ? (-late + 14) * 0.8 / 21 + 0.2 : 0.2);
  const scheduled = task.scheduled ? daysFrom(today, task.scheduled) : null;
  const start = task.start ? daysFrom(today, task.start) : null;
  const priority = { highest: 9, high: 6, medium: 3.9, low: 0, lowest: -1.8 }[task.priority as TaskPriority] ?? 1.95;
  return due + (scheduled !== null && scheduled <= 0 ? 5 : 0) - (start !== null && start > 0 ? 3 : 0) + priority;
}

/** Not done and not cancelled: open, in progress, and any custom status. */
export function isOpen(task: VaultTask): boolean {
  return !isDone(task) && !isCancelled(task);
}

/** How many are open; `cut` counts those of the whole vault when only some are here. */
export function openCount(tasks: VaultTask[], cut?: TaskTally | null): number {
  return cut ? cut.todo + cut.in_progress : tasks.filter(isOpen).length;
}

/** A number for the corner of an icon, where three letters have room. */
export const badgeText = (count: number): string => count > 999 ? "1k+" : String(count);

const PRIORITY_RANK: Record<TaskPriority, number> = { highest: 0, high: 1, medium: 2, low: 4, lowest: 5 };

/** No priority sorts between medium and low, as in the Tasks plugin. */
function priorityRank(task: VaultTask): number {
  return task.priority ? PRIORITY_RANK[task.priority] ?? 3 : 3;
}

/** Due date (no date last), then time (none last), then priority (highest first), then note path and line. */
export function compareTasks(a: VaultTask, b: VaultTask): number {
  if (a.due !== b.due) {
    if (!a.due) return 1;
    if (!b.due) return -1;
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
  }
  if (a.due && a.time !== b.time) return (a.time ?? "~") < (b.time ?? "~") ? -1 : 1;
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
  if (days > 1 && days <= WEEK_DAYS - 1) return `${weekday(iso, "short")} ${+iso.slice(8)}`;
  return shortDate(iso, iso.slice(0, 4) !== today.slice(0, 4));
}

/** The same day after a word: "Done yesterday". */
/** The one date of a task that its time is shown with. */
export function timedField(task: { due?: string; scheduled?: string; start?: string; time?: string }): "due" | "scheduled" | "start" | null {
  return !task.time ? null : task.due ? "due" : task.scheduled ? "scheduled" : task.start ? "start" : null;
}

export function dayWords(iso: string, today: string): string {
  const days = daysFrom(today, iso);
  return days !== null && Math.abs(days) <= 1 ? dateLabel(iso, today).toLowerCase() : dateLabel(iso, today);
}

export type FilterChip = "open" | "today" | "week" | "done";

export const FILTER_CHIPS: { id: FilterChip; label: string }[] = [
  { id: "open", label: t("tasks.chip.open", "Open") },
  { id: "today", label: t("tasks.chip.today", "Today & overdue") },
  { id: "week", label: t("tasks.chip.week", "Upcoming") },
  { id: "done", label: t("tasks.chip.done", "Done") },
];

/**
 * The tasks a chip shows. Open: every task not done or cancelled. Today &
 * overdue: open tasks due today or overdue. Upcoming: open tasks due
 * within the next 7 days, overdue ones included. Done: done tasks.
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

/** What the Filter menu narrows every view to. Empty parts do nothing. */
export type TaskFilters = { words: string; tag: string; priority: string; folder: string; cancelled: boolean };
export const NO_FILTERS: TaskFilters = { words: "", tag: "", priority: "", folder: "", cancelled: false };

/** How many parts of the filter are in use, for the button's count. */
export function filterCount(filters: TaskFilters): number {
  return [filters.words.trim(), filters.tag, filters.priority, filters.folder, filters.cancelled].filter(Boolean).length;
}

export function applyFilters(tasks: VaultTask[], filters: TaskFilters): VaultTask[] {
  const words = filters.words.trim().toLowerCase();
  const tag = filters.tag.toLowerCase();
  return tasks.filter((task) => (!words || plainTitle(task).toLowerCase().includes(words) || noteName(task.path).toLowerCase().includes(words))
    && (!tag || task.tags.some((own) => bareTag(own) === tag || bareTag(own).startsWith(`${tag}/`)))
    && (!filters.priority || (task.priority ?? "none") === filters.priority)
    && (!filters.folder || folderOf(task.path) === filters.folder || task.path.startsWith(`${filters.folder}/`)));
}

export const noteName = shownName;

export function folderOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

export function bareTag(tag: string): string {
  return tag.replace(/^#/, "").toLowerCase();
}

export type SortKey = "urgency" | "due" | "priority" | "title" | "note" | "created";
export type GroupBy = "due" | "priority" | "status" | "tag" | "note" | "folder" | "none";

export const SORTS: { id: SortKey; label: string }[] = [
  { id: "urgency", label: t("tasks.sort.urgency", "Urgency") }, { id: "due", label: t("tasks.sort.due", "Due date") },
  { id: "priority", label: t("tasks.sort.priority", "Priority") }, { id: "title", label: t("tasks.sort.title", "Name") },
  { id: "note", label: t("tasks.sort.note", "Note") }, { id: "created", label: t("tasks.sort.created", "Created") },
];
export const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "due", label: t("tasks.group.due", "Due date") }, { id: "priority", label: t("tasks.group.priority", "Priority") },
  { id: "status", label: t("tasks.group.status", "Status") }, { id: "tag", label: t("tasks.group.tag", "Tag") },
  { id: "note", label: t("tasks.group.note", "Note") }, { id: "folder", label: t("tasks.group.folder", "Folder") },
  { id: "none", label: t("tasks.group.none", "Nothing") },
];

export function sortBy(tasks: VaultTask[], key: SortKey, today: string): VaultTask[] {
  const order: Record<SortKey, (a: VaultTask, b: VaultTask) => number> = {
    urgency: (a, b) => urgency(b, today) - urgency(a, today),
    due: () => 0,
    priority: (a, b) => priorityRank(a) - priorityRank(b),
    title: (a, b) => plainTitle(a).localeCompare(plainTitle(b)),
    note: (a, b) => a.path.localeCompare(b.path) || a.line - b.line,
    created: (a, b) => (b.created ?? "").localeCompare(a.created ?? ""),
  };
  return [...tasks].sort((a, b) => order[key](a, b) || compareTasks(a, b));
}

export type GroupKey = "overdue" | "today" | "week" | "later" | "none" | "done";
export type TaskGroup = { key: string; title: string; tasks: VaultTask[] };

const GROUP_TITLES: Record<GroupKey, string> = {
  overdue: t("tasks.overdue", "Overdue"), today: t("tasks.today", "Today"), week: t("tasks.week", "Next 7 days"),
  later: t("tasks.later", "Later"), none: t("tasks.noDate", "No date"), done: t("tasks.status.done", "Done"),
};
export const PRIORITIES: { id: TaskPriority; label: string }[] = [
  { id: "highest", label: t("tasks.priority.highest", "Highest") }, { id: "high", label: t("tasks.priority.high", "High") },
  { id: "medium", label: t("tasks.priority.medium", "Medium") }, { id: "low", label: t("tasks.priority.low", "Low") },
  { id: "lowest", label: t("tasks.priority.lowest", "Lowest") },
];
export function priorityLabel(priority: string): string {
  return PRIORITIES.find(({ id }) => id === priority)?.label ?? priority;
}

/** The list's group of one open task, by its due date. */
export function groupOf(task: VaultTask, today: string): Exclude<GroupKey, "done"> {
  const days = task.due ? daysFrom(today, task.due) : null;
  if (days === null) return "none";
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  return days <= WEEK_DAYS ? "week" : "later";
}

/** Puts tasks into groups, empty ones left out. A task with two tags is in both of their groups. */
export function groupTasks(tasks: VaultTask[], by: GroupBy, sort: SortKey, today: string): TaskGroup[] {
  const sorted = sortBy(tasks, sort, today);
  const fixed = (keys: { key: string; title: string }[], of: (task: VaultTask) => string): TaskGroup[] =>
    keys.map(({ key, title }) => ({ key, title, tasks: sorted.filter((task) => of(task) === key) })).filter((group) => group.tasks.length > 0);
  const named = (of: (task: VaultTask) => string[], none: string): TaskGroup[] => {
    const groups = new Map<string, VaultTask[]>();
    for (const task of sorted) for (const key of of(task)) groups.set(key, [...(groups.get(key) ?? []), task]);
    return [...groups].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
      .map(([key, own]) => ({ key: key || "none", title: key || none, tasks: own }));
  };
  switch (by) {
    case "due": return fixed((["overdue", "today", "week", "later", "none"] as const).map((key) => ({ key, title: GROUP_TITLES[key] })),
      (task) => groupOf(task, today));
    case "priority": return fixed([...PRIORITIES.map(({ id, label }) => ({ key: id as string, title: label })),
      { key: "none", title: t("tasks.noPriority", "No priority") }], (task) => task.priority ?? "none");
    case "status": return fixed([...new Map(tasks.map((task) => statusInfo(task.status)).concat(STATUSES)
      .map(({ id, label }) => [id, { key: id, title: label }])).values()]
      .sort((a, b) => statusRank(a.key) - statusRank(b.key)), (task) => statusInfo(task.status).id);
    case "tag": return named((task) => (task.tags.length ? task.tags.map((tag) => tag.replace(/^#/, "")) : [""]), t("tasks.noTag", "No tag"));
    case "note": return named((task) => [noteName(task.path)], "");
    case "folder": return named((task) => [folderOf(task.path)], t("tasks.topFolder", "Vault"));
    case "none": return sorted.length ? [{ key: "all", title: "", tasks: sorted }] : [];
  }
}

function statusRank(id: string): number {
  const at = STATUSES.findIndex((status) => status.id === id);
  return at < 0 ? 1.5 : at;
}

/** Newest completion first. */
export function doneFirst(tasks: VaultTask[]): VaultTask[] {
  return [...tasks].sort((a, b) => (b.completion ?? b.cancelled ?? "").localeCompare(a.completion ?? a.cancelled ?? "") || compareTasks(a, b));
}

/** The list under a chip; the Done chip is one group, newest first. */
export function listGroups(tasks: VaultTask[], chip: FilterChip, today: string, by: GroupBy = "due", sort: SortKey = "due"): TaskGroup[] {
  const shown = applyChip(tasks, chip, today);
  if (chip === "done") return shown.length ? [{ key: "done", title: GROUP_TITLES.done, tasks: doneFirst(shown) }] : [];
  return groupTasks(shown, by, sort, today);
}

export type ColumnKey = "todo" | "in_progress" | "done" | "cancelled";
export type BoardColumn = { key: ColumnKey; title: string; tasks: VaultTask[] };

/** Board column of a task: Todo is every open task that is not in progress (custom statuses included). */
export function columnOf(task: VaultTask): ColumnKey {
  const { kind } = statusInfo(task.status);
  return kind === "progress" ? "in_progress" : kind === "done" || kind === "cancelled" ? kind : "todo";
}

/** To do, In progress, Done; Cancelled only when asked. Every column is kept, even when empty. */
export function boardColumns(tasks: VaultTask[], showCancelled: boolean, sort: SortKey = "due", today = ""): BoardColumn[] {
  const titles: Record<ColumnKey, string> = { todo: STATUSES[0].label, in_progress: STATUSES[1].label, done: STATUSES[2].label, cancelled: STATUSES[3].label };
  const sorted = sortBy(tasks, sort, today);
  return (["todo", "in_progress", "done", ...(showCancelled ? ["cancelled" as const] : [])] as ColumnKey[]).map((key) => {
    const own = sorted.filter((task) => columnOf(task) === key);
    return { key, title: titles[key], tasks: key === "done" || key === "cancelled" ? doneFirst(own) : own };
  });
}

/** The status a card gets in a column. */
export function columnStatus(column: ColumnKey): string {
  return column === "todo" ? "open" : column;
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

/** The Eisenhower matrix of open tasks. */
export function matrixQuadrants(tasks: VaultTask[], today: string, urgencyDays = URGENT_DAYS, sort: SortKey = "due"): Quadrant[] {
  const quadrants: Quadrant[] = [
    { key: "do", title: t("tasks.matrix.do", "Do now"), hint: t("tasks.matrix.doHint", "important and urgent"), tasks: [] },
    { key: "schedule", title: t("tasks.matrix.schedule", "Schedule"), hint: t("tasks.matrix.scheduleHint", "important, not urgent"), tasks: [] },
    { key: "delegate", title: t("tasks.matrix.delegate", "Get it done"), hint: t("tasks.matrix.delegateHint", "urgent, less important"), tasks: [] },
    { key: "eliminate", title: t("tasks.matrix.eliminate", "When there is time"), hint: t("tasks.matrix.eliminateHint", "not urgent"), tasks: [] },
  ];
  for (const task of sortBy(tasks.filter(isOpen), sort, today)) {
    const important = isImportant(task);
    const urgent = isUrgent(task, today, urgencyDays);
    quadrants[important ? (urgent ? 0 : 1) : (urgent ? 2 : 3)].tasks.push(task);
  }
  return quadrants;
}

/**
 * What a card dropped on a quadrant changes: the priority sets itself, and
 * `date` says that a due date is still needed, or that this one is too near.
 * The app never makes a deadline up.
 */
export function quadrantDrop(task: VaultTask, to: QuadrantKey, today: string, urgencyDays = URGENT_DAYS): { priority?: TaskPriority | null; date: boolean } {
  const important = to === "do" || to === "schedule";
  const urgent = to === "do" || to === "delegate";
  return {
    ...(important === isImportant(task) ? {} : { priority: important ? "high" as const : null }),
    date: urgent !== isUrgent(task, today, urgencyDays),
  };
}

/** The status a checkbox click moves to: done tasks reopen, everything else is done. */
export function toggledStatus(task: VaultTask): "open" | "done" {
  return isDone(task) || isCancelled(task) ? "open" : "done";
}

/** A key that identifies a task across reloads while its note is unchanged. */
export function taskKey(task: VaultTask): string {
  return `${task.path}:${task.object ? "object" : task.start_byte}`;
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
 * Folds a completion patch and its spawned next occurrence into the one
 * patch list the write applies: the completed line, then the next
 * occurrence as its own line right after it, with the note's line ending.
 * Pure, so the fold is testable without a host.
 */
export function foldCompletion(patch: Patch, nextLine: string | null | undefined, source: string): Patch[] {
  // Only what a write takes: the core refuses a patch with anything more.
  if (!nextLine) return [{ startByte: patch.startByte, endByte: patch.endByte, replacement: patch.replacement }];
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  return [{
    startByte: patch.startByte,
    endByte: patch.endByte,
    replacement: patch.replacement + eol + nextLine,
  }];
}

/** Six weeks of a month, Monday first, as ISO dates. */
export function monthDays(year: number, month: number): string[] {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const weekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => addDays(first, index - weekday));
}

export function monthName(year: number, month: number): string {
  return monthYear(`${year}-${String(month).padStart(2, "0")}-01`);
}

export function weekdayName(iso: string): string {
  return weekday(iso, "short");
}

/** The next Saturday; next week's when today is one. */
export function nextSaturday(today: string): string {
  const day = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, ((6 - day + 7) % 7) || 7);
}

/** The tasks another one waits for, and whether it still has to. */
export function waitsFor(task: VaultTask, all: VaultTask[]): VaultTask[] {
  return (task.depends_on ?? []).flatMap((id) => all.find((other) => other.id === id) ?? []);
}

/** A short id for a task others wait for, as the Tasks plugin writes them. */
export function newTaskId(taken: Iterable<string | undefined>): string {
  const used = new Set(taken);
  const letters = "0123456789abcdefghijklmnopqrstuvwxyz";
  for (;;) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => letters[byte % 36]).join("");
    if (!used.has(id)) return id;
  }
}

/** Whether a wikilink's target names one of these objects: by path, or by its name when only one has it. */
export function linkedObject(target: string, objects: VaultTask[]): VaultTask | null {
  if (target.includes("#")) return null;
  // A note that only holds tasks is a note, and a link to it stays a link.
  objects = objects.filter((task) => task.object);
  const wanted = target.replace(/\.md$/i, "").toLowerCase();
  const path = objects.find((task) => task.path.replace(/\.md$/i, "").toLowerCase() === wanted);
  if (path || wanted.includes("/")) return path ?? null;
  const named = objects.filter((task) => fileStem(task.path).toLowerCase() === wanted);
  return named.length === 1 ? named[0] : null;
}

/** The vault's tags without the one that only marks tasks for the app; one with tags of its own under it stays. */
export function withoutTaskTag(tree: VaultTags, filter: string): VaultTags {
  const hidden = bareTag(filter);
  return hidden ? { ...tree, tags: tree.tags.filter((tag) => bareTag(tag.name) !== hidden || tag.children.length > 0) } : tree;
}

/**
 * A piece of a note as words, for a search result or a preview: without the
 * tag and the fields that only the app reads. A piece may end inside a field.
 */
export function withoutTaskWords(text: string, filter: string): string {
  const bare = text.replace(/ ?[[(](?:(?:due|scheduled|start|created|completion|cancelled|priority|repeat|id|dependsOn|onCompletion):: ?[^\])\n]*|time:: ?\d{1,2}:\d\d ?)(?:[\])]|$)/g, "");
  const tag = filter.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return tag ? bare.replace(new RegExp(`(^|\\s)${tag}(?![\\p{L}\\p{N}_/-])`, "giu"), (_, before: string) => (before === "\n" ? before : "")) : bare;
}

/** What inline Markdown a task's name can hold, so that a plain one is not parsed. */
const MARKUP = /[[\]*_`~=$<\\]|https?:/;

/**
 * Marks the units that are tasks, and draws the names that have links or
 * emphasis in them. `filter` is the vault's task tag, null when the app has no
 * tasks. A list paragraph under a task keeps its place under it.
 */
export async function attachTasks(host: Pick<NoteHost, "blocks" | "noteTasks">, units: Unit[], source: string, path: string,
  revision: string, filter: string | null): Promise<Unit[]> {
  if (filter === null || !host.noteTasks || !/\[[^\]]\]/.test(source)) return units;
  const tasks = (await host.noteTasks(source, path, filter)).filter((task) => !task.object);
  if (!tasks.length) return units;
  const found: { unit: Unit; title: string }[] = [];
  let next = 0;
  const marked = units.map((unit) => {
    if (unit.kind !== "list_item" || unit.listHeading) return unit;
    while (next < tasks.length && tasks[next].end_byte < unit.content_start) next += 1;
    const task = tasks[next];
    if (!task || task.start_byte > unit.content_start) return unit;
    next += 1;
    const own: Unit = { ...unit, vaultTask: { ...task, revision } };
    const { title } = taskWords(task);
    if (MARKUP.test(title)) found.push({ unit: own, title });
    return own;
  });
  if (found.length) {
    const titles = (await host.blocks(found.map(({ title }) => title).join("\n\n"))).filter(({ kind }) => kind !== "blank");
    // A name that is itself a block (`1. x`) would shift the rest: then all are shown as words.
    if (titles.length === found.length) found.forEach(({ unit }, index) => { unit.titleInline = titles[index].inline; });
  }
  return marked;
}

/** What a task says on the lines after its own. */
export function continuation(unit: Unit): Inline[] {
  const end = unit.vaultTask?.end_byte ?? unit.end;
  const rest = unit.inline.filter((node) => node.start >= end);
  while (rest[0]?.t === "br") rest.shift();
  return rest;
}

/** The description of a task's block, the lines after its own, without the indentation that ties them to the task. */
export function taskDescription(raw: string, lineEnd: number): string {
  return raw.slice(lineEnd).replace(/^\r?\n/, "").replace(/\s+$/, "").split(/\r?\n/).map((line) => line.trimStart()).join("\n");
}

/**
 * The same block with another description. Empty lines go: after one the text
 * would be a paragraph of its own, not the task's. No description leaves the task's line alone.
 */
export function withTaskDescription(raw: string, lineEnd: number, text: string): string {
  const head = raw.slice(0, lineEnd).replace(/[ \t]+$/, "");
  const old = raw.slice(lineEnd);
  const tail = /\s*$/.exec(old)![0].replace(/^[ \t]+/, "");
  const lead = /^[ \t]*/.exec(raw)![0];
  const marker = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/.exec(raw)?.[0].length ?? 2;
  const indent = /^\r?\n([ \t]+)\S/.exec(old)?.[1] ?? lead + " ".repeat(marker - lead.length);
  const lines = text.split(/\r?\n/).map((line) => line.trimStart()).filter(Boolean);
  return [head, ...lines.map((line) => indent + line)].join("\n") + tail;
}

/** Whether a unit's text is one link and nothing else but a block id. */
export function soleLink(inline: Inline[]): boolean {
  const said = inline.filter((node) => node.t !== "text" || !/^\s*(?:\^[\w-]+)?\s*$/.test(node.text));
  return said.length === 1 && said[0].t === "wikilink";
}

/** A group name without the `%%order%%` parts a query's functions may put in it. */
export function groupTitle(key: string): string {
  return key.replace(/%%.*?%%/g, "").trim();
}
