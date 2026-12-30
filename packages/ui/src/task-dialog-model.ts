import type { NewTaskDetails, TaskFields, VaultTask } from "./host";
import type { TaskChange } from "./task-actions.ts";
import { taskWords } from "./tasks-model.ts";

// What the one edit window holds, and what saving it changes. Only what the
// user touched is sent: a field this window does not know stays as it is.

export type TaskDraft = {
  text: string; status: string;
  due?: string; scheduled?: string; start?: string; time?: string; priority?: VaultTask["priority"]; repeat?: string; on_completion?: string;
  tags: string[];
  depends_on: string[];
  /** Tasks chosen to wait for that have no id yet; saving gives them one. */
  waits: VaultTask[];
  /** The note a new task goes to; empty is today's. */
  target: string;
  /** The text under the task. */
  detail: string;
};

export const EMPTY_DRAFT: TaskDraft = { text: "", status: "open", tags: [], depends_on: [], waits: [], target: "", detail: "" };

export function draftOf(task: VaultTask): TaskDraft {
  const { title, tags } = taskWords(task);
  return { text: title, status: task.status, due: task.due, scheduled: task.scheduled, start: task.start, time: task.time, priority: task.priority,
    repeat: task.repeat, on_completion: task.on_completion, tags, depends_on: task.depends_on ?? [], waits: [], target: "", detail: task.detail ?? "" };
}

/** Puts a picker's answer into the draft. */
export function draftWith(draft: TaskDraft, change: TaskChange): TaskDraft {
  const next = { ...draft };
  if (change.status !== undefined) next.status = change.status;
  if (change.text !== undefined) next.text = change.text;
  if (change.tags) next.tags = change.tags;
  for (const [name, value] of Object.entries(change.fields ?? {})) {
    if (name === "dependsOn") next.depends_on = value ? value.split(",") : [];
    else if (name === "onCompletion") next.on_completion = value ?? undefined;
    else if (name === "due" || name === "scheduled" || name === "start" || name === "time" || name === "repeat") next[name] = value ?? undefined;
    else if (name === "priority") next.priority = (value ?? undefined) as TaskDraft["priority"];
  }
  return next;
}

const oneLine = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
const same = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** What saving changes on `task`; null when nothing did. */
export function draftChange(task: VaultTask, draft: TaskDraft): TaskChange | null {
  const before = draftOf(task);
  const change: TaskChange = {};
  const text = oneLine(draft.text);
  if (text && text !== before.text) change.text = text;
  if (draft.status !== before.status) change.status = draft.status;
  if (!same(draft.tags, before.tags)) change.tags = draft.tags;
  const fields: TaskFields = {};
  for (const name of ["due", "scheduled", "start", "time", "priority", "repeat"] as const) {
    if (draft[name] !== before[name]) fields[name] = draft[name] ?? null;
  }
  if ((draft.on_completion ?? "keep") !== (before.on_completion ?? "keep")) fields.onCompletion = draft.on_completion ?? null;
  if (!same(draft.depends_on, before.depends_on)) fields.dependsOn = draft.depends_on.join(",") || null;
  // An object's text is its own page.
  if (!task.object && draft.detail.trimEnd() !== before.detail) change.detail = draft.detail.trimEnd();
  if (Object.keys(fields).length > 0) change.fields = fields;
  return Object.keys(change).length > 0 ? change : null;
}

/** A new task's words and details. `ids` are those of the tasks it waits for. */
export function draftDetails(draft: TaskDraft, ids: string[] = []): { text: string; details: NewTaskDetails } {
  const fields: TaskFields = {};
  for (const name of ["due", "scheduled", "start", "time", "priority", "repeat"] as const) if (draft[name]) fields[name] = draft[name];
  if (draft.on_completion && draft.on_completion !== "keep") fields.onCompletion = draft.on_completion;
  const depends = [...draft.depends_on, ...ids];
  if (depends.length) fields.dependsOn = depends.join(",");
  return { text: oneLine(draft.text), details: { fields, tags: draft.tags, ...(draft.status === "open" ? {} : { status: draft.status }),
    ...(draft.detail.trim() ? { under: draft.detail } : {}) } };
}
