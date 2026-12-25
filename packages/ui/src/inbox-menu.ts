import type { InboxDone } from "./host";
import type { PopItem } from "./pop-menu";
import { t } from "./i18n.ts";

export type InboxMenuRuns = {
  open: () => void; beside?: () => void; details: () => void; task: () => void; make: () => void; append: () => void;
  finish: (how?: InboxDone) => void;
};

/** Everything "More" offers for one capture: what the row shows, and the ways to deal with it that it has no room for. */
export function inboxMenu(capture: { canWrite: boolean; drawing: boolean; objects: boolean; done: InboxDone; archive: string }, run: InboxMenuRuns): PopItem[] {
  const { canWrite, drawing, objects, done, archive } = capture;
  return [
    { id: "open", icon: "file", label: t("common.open", "Open"), run: run.open },
    ...(run.beside ? [{ id: "beside", icon: "panel" as const, label: t("explorer.openBeside", "Open in side panel"), run: run.beside }] : []),
    { id: "details", icon: "eye", label: t("inbox.showDetails", "Show details"), run: run.details },
    ...(canWrite && !drawing ? ["-" as const,
      { id: "task", icon: "tasks" as const, label: t("inbox.menuTask", "Convert to a task…"), run: run.task },
      { id: "make", icon: objects ? "objects" as const : "file" as const, label: objects ? t("inbox.menuObject", "Convert to an object…") : t("inbox.menuNote", "Convert to a note…"), run: run.make },
      { id: "append", icon: "plus" as const, label: t("inbox.menuAppend", "Append to a note…"), run: run.append }] : []),
    ...(canWrite ? ["-" as const,
      { id: "process", icon: "check" as const, label: t("inbox.process", "Process"), run: () => run.finish() },
      ...(done.to === "folder" ? [] : [{ id: "archive", icon: "folder" as const, label: t("inbox.menuArchive", "Archive in {folder}", { folder: archive }),
        run: () => run.finish({ to: "folder", folder: archive, set: { property: "processed", value: "true" } }) }]),
      ...(done.to === "trash" ? [] : [{ id: "trash", icon: "trash" as const, danger: true, label: t("explorer.moveToTrash", "Delete (to Trash)"), run: () => run.finish({ to: "trash" }) }])] : []),
  ];
}
