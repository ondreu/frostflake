import { composeTaskText } from "./tasks-model.ts";
import type { Patch } from "./units.ts";

// The shared model behind the one New task dialog. The description, dates,
// priority and recurrence are written in the Tasks emoji syntax the core
// already parses; the chosen status is applied to the created checkbox with
// the existing status planner (the core always writes "- [ ]" itself).

export type TaskDialogValue = {
  text: string; due: string; scheduled: string; start: string;
  repeat: string; priority: string; status: string; tags: string; target: string;
};

export const EMPTY_TASK_DIALOG: TaskDialogValue = {
  text: "", due: "", scheduled: "", start: "", repeat: "", priority: "", status: "open", tags: "", target: "",
};

export const TASK_DIALOG_STATUSES: { id: string; label: string }[] = [
  { id: "open", label: "Todo" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Done" },
  { id: "cancelled", label: "Cancelled" },
];

/** The checkbox mark the core planner uses for a status. */
export function taskStatusMarker(status: string): string {
  return ({ open: " ", in_progress: "/", done: "x", cancelled: "-" } as Record<string, string>)[status] ?? " ";
}

function tagNames(tags: string): string[] {
  return tags.split(/[\s,]+/).map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean);
}

/**
 * The one line sent to host.addTask plus the status to apply afterwards.
 * Returns a reason instead of writing an unparseable date, priority or status.
 */
export function composeDialogTask(value: TaskDialogValue, today?: string): { text: string; status: string } | { error: string } {
  if (!TASK_DIALOG_STATUSES.some((status) => status.id === value.status)) {
    return { error: `Not a status: ${value.status}` };
  }
  const composed = composeTaskText(value.text, value.due, value.priority,
    { scheduled: value.scheduled || undefined, start: value.start || undefined, repeat: value.repeat || undefined }, today);
  if (typeof composed === "object") return composed;
  let text = composed;
  for (const tag of tagNames(value.tags)) {
    if (!text.includes(`#${tag}`)) text += ` #${tag}`;
  }
  return { text, status: value.status };
}

/** Byte range of the checkbox line containing `text`, for a status edit after append. */
export function taskLineRange(source: string, text: string): { start: number; end: number } | null {
  const bytes = new TextEncoder().encode(source);
  const needle = new TextEncoder().encode(text);
  if (!needle.length) return null;
  // TypedArray.indexOf takes a scalar, not a byte slice: search explicitly.
  let at = -1;
  for (let i = 0; i + needle.length <= bytes.length; i++) {
    let matches = true;
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) { matches = false; break; }
    }
    if (matches) { at = i; break; }
  }
  if (at < 0) return null;
  let start = at;
  while (start > 0 && bytes[start - 1] !== 0x0a) start--;
  let end = at + needle.length;
  while (end < bytes.length && bytes[end] !== 0x0a) end++;
  if (end > start && bytes[end - 1] === 0x0d) end--;
  return { start, end };
}

export type { Patch };
