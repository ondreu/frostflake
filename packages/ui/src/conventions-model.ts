// Applying detected conventions never rewrites notes: the app only records
// which conventions it adopted in the vault's own `.frostflake/` config and
// uses them for notes it creates from now on.

import type { Conventions, DailySettings } from "./host";

export const APPLIED_CONVENTIONS_PATH = ".frostflake/conventions.json";

export type TaskSyntax = "none" | "plain" | "dataview" | "tasks_plugin";

export type AppliedConventions = {
  version: 1;
  daily_folder: string | null;
  daily_format: string | null;
  daily_template: string | null;
  templates_folder: string | null;
  task_syntax: TaskSyntax;
  object_types: string[];
  bases: string[];
};

/** The syntax with the most evidence, with the core's tie break rules. */
export function detectedTaskSyntax(found: Conventions): TaskSyntax {
  const { tasks_plugin: plugin, dataview, checkboxes } = found.tasks;
  if (plugin > dataview || (plugin === dataview && plugin > 0)) return "tasks_plugin";
  if (dataview > plugin) return "dataview";
  return checkboxes > 0 ? "plain" : "none";
}

/** The settings that make new notes follow this vault's own structure. */
export function fromDetected(found: Conventions): AppliedConventions {
  return {
    version: 1,
    daily_folder: found.daily?.folder ?? null,
    daily_format: found.daily?.date_format ?? null,
    daily_template: found.daily?.template ?? null,
    templates_folder: found.templates_folder,
    task_syntax: detectedTaskSyntax(found),
    object_types: found.object_candidates.map((candidate) => candidate.name),
    bases: [...found.bases],
  };
}

/** Reads the stored config. Malformed content is ignored, never applied. */
export function parseApplied(text: string | null | undefined): AppliedConventions | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<AppliedConventions>;
    if (value?.version !== 1 || typeof value.daily_folder !== "string" && value.daily_folder !== null
      || typeof value.daily_format !== "string" && value.daily_format !== null
      || typeof value.daily_template !== "string" && value.daily_template !== null
      || typeof value.templates_folder !== "string" && value.templates_folder !== null
      || !["none", "plain", "dataview", "tasks_plugin"].includes(value.task_syntax ?? "")
      || !Array.isArray(value.object_types) || !Array.isArray(value.bases)) return null;
    return { ...value, version: 1 } as AppliedConventions;
  } catch {
    return null;
  }
}

/** Exact config text; one trailing newline, as the other `.frostflake` files. */
export function appliedText(applied: AppliedConventions): string {
  return `${JSON.stringify(applied, null, 2)}\n`;
}

/** Daily settings for notes this app creates after applying the conventions. */
export function appliedDailySettings(applied: AppliedConventions): DailySettings | null {
  if (!applied.daily_folder && !applied.daily_format && !applied.daily_template) return null;
  return {
    folder: applied.daily_folder ?? "Daily",
    format: applied.daily_format ?? "YYYY-MM-DD",
    template: applied.daily_template,
    carryOver: false,
  };
}

/** One preview line: a stable key plus its English default, for any locale. */
export type PreviewLine = { key: string; english: string; values: Record<string, string> };

/** A short, stable preview shown before anything is written. */
export function changePreview(found: Conventions, current: AppliedConventions | null): PreviewLine[] {
  const next = fromDetected(found);
  const lines: PreviewLine[] = [];
  const daily = next.daily_folder && next.daily_format
    ? `${next.daily_folder}/ · ${next.daily_format}` : null;
  if (daily && (current?.daily_folder !== next.daily_folder || current?.daily_format !== next.daily_format)) {
    lines.push({ key: "conventions.previewDaily", english: "New daily notes: {daily}", values: { daily } });
  }
  if (next.daily_template && current?.daily_template !== next.daily_template) {
    lines.push({ key: "conventions.previewTemplate", english: "New daily notes from: {template}", values: { template: next.daily_template } });
  }
  if (next.templates_folder && current?.templates_folder !== next.templates_folder) {
    lines.push({ key: "conventions.previewTemplates", english: "New notes from templates in: {folder}", values: { folder: next.templates_folder } });
  }
  if (next.task_syntax !== "none" && current?.task_syntax !== next.task_syntax) {
    lines.push({ key: "conventions.previewTasks", english: "New tasks: {syntax}", values: { syntax: next.task_syntax } });
  }
  if (next.object_types.length && current?.object_types.join() !== next.object_types.join()) {
    lines.push({ key: "conventions.previewObjects", english: "Object types: {types}", values: { types: next.object_types.join(", ") } });
  }
  if (next.bases.length && current?.bases.join() !== next.bases.join()) {
    lines.push({ key: "conventions.previewBases", english: "Bases: {bases}", values: { bases: next.bases.join(", ") } });
  }
  return lines;
}