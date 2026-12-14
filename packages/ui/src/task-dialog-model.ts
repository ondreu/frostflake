import type { Patch } from "./units";

export type TaskDialogValue = {
  text: string; due: string; scheduled: string; start: string;
  repeat: string; priority: string; status: string; tags: string; target: string;
};
export const EMPTY_TASK_DIALOG: TaskDialogValue = {
  text: "", due: "", scheduled: "", start: "", repeat: "", priority: "", status: "open", tags: "", target: "",
};
export const TASK_DIALOG_STATUSES: { id: string; label: string }[] = [];
export function taskStatusMarker(_status: string): string { return " "; }
export function composeDialogTask(_value: TaskDialogValue, _today?: string): { text: string; status: string } | { error: string } {
  return { text: "", status: "" };
}
export type { Patch };
