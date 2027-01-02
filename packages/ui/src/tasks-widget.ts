import type { VaultTask } from "./host.ts";
import { sameTask } from "./task-actions.ts";

// The page's half of the widgets on the phone's home screen. They are native
// themselves and work without the page (apps/desktop/src-tauri/src/task_widget.rs).

/** What a tap on the widget opens: one task, the form for a new one, the list, a note, or the day's note. */
export type WidgetOpening = {
  kind: "task" | "add" | "list" | "note" | "daily";
  /** The id of the notebook the widget shows. */
  vault: string;
  /** The task as the widget's list saw it. */
  task: { revision: string; task: Omit<VaultTask, "revision"> } | null;
  /** The note to open. */
  path?: string | null;
};

export type WidgetNews = {
  /** Tasks were ticked on the home screen. */
  ticked: boolean;
  open: WidgetOpening | null;
};

/** The tapped task as it is now; null when it is not certain which one that is. */
export function widgetTask(tasks: VaultTask[], { task: seen }: WidgetOpening): VaultTask | null {
  return seen && sameTask(tasks.filter((task) => task.path === seen.task.path), { ...seen.task, revision: seen.revision });
}
