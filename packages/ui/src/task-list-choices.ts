// What a new `tasks` block can show, from the tasks there are. Pure, so `node --test` runs it.
import type { VaultTask } from "./host.ts";
import { t } from "./i18n.ts";
import { isOpen } from "./tasks-model.ts";
import { titleOf } from "./note-names.ts";

export type TaskListChoice = { id: string; label: string; detail?: string; count: number; source: string };

const block = (title: string, ...lines: string[]) => ["```tasks", `# ${title}`, "not done", ...lines, "sort by due", "```"].join("\n");
const nameOf = (path: string) => titleOf(path) ?? path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
/** A title is one line and must not end the block. */
const said = (text: string) => text.replace(/[\r\n`#]+/g, " ").trim();

/**
 * The common lists first, then what tasks are kept under: a note, a folder of
 * task notes, a tag. Most open tasks first; words leave those that have them.
 */
export function taskListChoices(tasks: VaultTask[], note: string, today: string, words = ""): TaskListChoice[] {
  const live = tasks.filter(isOpen);
  const count = (keep: (task: VaultTask) => boolean) => live.filter(keep).length;
  const whole: TaskListChoice[] = [
    { id: "all", label: t("tasklist.all", "All open tasks"), count: live.length, source: block(t("tasklist.all", "All open tasks")) },
    { id: "today", label: t("tasklist.today", "Due today or late"), count: count((task) => !!task.due && task.due <= today), source: block(t("tasklist.today", "Due today or late"), "due on or before today") },
    { id: "week", label: t("tasklist.week", "Due in the next 7 days"), count: count((task) => !!task.due && task.due <= plusDays(today, 7)), source: block(t("tasklist.week", "Due in the next 7 days"), "due on or before in 7 days") },
    { id: "important", label: t("tasklist.important", "High priority"), count: count((task) => task.priority === "high" || task.priority === "highest"), source: block(t("tasklist.important", "High priority"), "priority is above medium") },
  ];
  const kept = new Map<string, TaskListChoice>();
  const add = (id: string, label: string, detail: string | undefined, source: string) => {
    const known = kept.get(id);
    if (known) known.count += 1; else kept.set(id, { id, label, detail, count: 1, source });
  };
  for (const task of live) {
    const folder = task.path.includes("/") ? task.path.slice(0, task.path.lastIndexOf("/")) : "";
    // A task with a note of its own belongs to that note's folder.
    if (!task.object) add(`note:${task.path}`, task.path === note ? t("tasklist.here", "This note") : nameOf(task.path), folder || undefined, block(said(nameOf(task.path)), task.path === note ? "path includes {{query.file.path}}" : `path includes ${task.path}`));
    if (folder) add(`folder:${folder}`, nameOf(folder), t("tasklist.folder", "Folder"), block(said(nameOf(folder)), `path includes ${folder}/`));
    for (const tag of new Set(task.tags)) add(`tag:${tag}`, `#${tag.replace(/^#/, "")}`, undefined, block(tag.replace(/^#/, ""), `tags include #${tag.replace(/^#/, "")}`));
  }
  const own = `note:${note}`;
  const rest = [...kept.values()].sort((a, b) => Number(b.id === own) - Number(a.id === own) || b.count - a.count || a.label.localeCompare(b.label));
  const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const asked = plain(words).split(/\s+/).filter(Boolean);
  return [...whole, ...rest].filter((choice) => asked.every((word) => plain(`${choice.label} ${choice.detail ?? ""}`).includes(word)));
}

function plusDays(day: string, by: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}
