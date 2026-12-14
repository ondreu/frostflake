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

export type { Patch };
