// Import preview shapes and plain formatting shared by the wizard and its
// unit tests. Self-contained (no imports from React or a host), like
// units.ts, so `node --test` loads it directly. The field names are the
// JSON names from `pkm_import` (snake_case on the wire).

import { t } from "./i18n.ts";

export type SourceKind =
  | "obsidian_vault" | "plain_markdown" | "notion_folder" | "notion_zip"
  | "bear_markdown" | "empty";

export type Counts = {
  notes: number; attachments: number; folders: number; frontmatter: number;
  links_resolved: number; links_broken: number; skipped: number;
};

export type Skip = { path: string; reason: string };
export type PlannedFile = { source: string; destination: string; kind: string; changed: boolean; changes: string[] };
export type Probe = { source: string; kind: SourceKind; counts: Counts; skipped: Skip[]; limits: string[] };
export type Plan = {
  source: string; destination: string; kind: SourceKind; counts: Counts;
  skipped: Skip[]; limits: string[]; files: PlannedFile[];
  broken_links: string[]; report_path: string;
};
export type Preview = { probe: Probe; plan?: Plan };
export type RunResult = {
  destination: string; notes_written: number; attachments_written: number;
  skipped: Skip[]; report_path: string; report_text: string;
};

/** The only operations the UI is allowed to ask a host to perform. */
export interface ImportHost {
  /** The system folder/zip picker, or null when cancelled. */
  pickSource?(title?: string): Promise<string | null>;
  /** A Notion ZIP picker, offered by web hosts alongside the folder picker. */
  pickZip?(title?: string): Promise<string | null>;
  /** True when the source can only be set by a picker (web), so the field is read-only. */
  sourceNeedsPicker?: boolean;
  /** `vault` selects the browser-storage wording; `folder` (default) is desktop. */
  destinationKind?: "folder" | "vault";
  /** Read-only: never writes, never runs the import. */
  preview(source: string, destination?: string): Promise<Preview>;
  /** Writes only into the given, not-yet-existing destination. */
  run(source: string, destination: string): Promise<RunResult>;
  /** Opens the new destination as a vault after the run. */
  open?(destination: string): Promise<void>;
}

/** A destination must be a new folder, never an existing one or a traversal. */
export function safeDestination(raw: string): string | null {
  const value = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!value || value === "." || value === "..") return null;
  if (value.split("/").includes("..")) return null;
  return value;
}

export function sourceLabel(kind: SourceKind): string {
  switch (kind) {
    case "obsidian_vault": return t("import.kind.obsidian", "Obsidian vault");
    case "plain_markdown": return t("import.kind.markdown", "Folder of Markdown notes");
    case "notion_folder": return t("import.kind.notionFolder", "Notion Markdown and CSV export folder");
    case "notion_zip": return t("import.kind.notionZip", "Notion Markdown and CSV export ZIP");
    case "bear_markdown": return t("import.kind.bear", "Bear or Apple Notes Markdown export");
    default: return t("import.kind.empty", "No notes found");
  }
}

export function countSummary(counts: Counts): string {
  return t("import.counts",
    "{notes} notes, {attachments} attachments, {folders} folders, {frontmatter} with frontmatter, {resolved} links resolve, {broken} links break, {skipped} skipped",
    { ...counts, resolved: counts.links_resolved, broken: counts.links_broken });
}

/** Every skip is named, with its reason, in the preview and in the report. */
export function skipLines(items: Skip[]): string[] {
  return items.map((item) => `${item.path} — ${item.reason}`);
}

/** Every changed file is named with the reason the byte was rewritten. */
export function changeLines(files: PlannedFile[]): string[] {
  return files.filter((file) => file.changed)
    .map((file) => `${file.destination} — ${file.changes.join("; ")}`);
}

export const UNAVAILABLE = t("import.unavailable",
  "Import is not available in this app build.");

/** Browser-vault wording; desktop keeps the folder wording as the default. */
export const NEW_VAULT = t("import.newVault", "New vault name");
export const INTRO_VAULT = t("import.introVault",
  "Preview before you write. The source is never changed; everything lands in one new vault in this browser.");
export function exactVault(name: string): string {
  return t("import.exactVault", "New vault: {name}", { name });
}
export function doneVault(run: RunResult): string {
  return t("import.doneVault",
    "Wrote {notes} notes and {attachments} attachments. Report: {report}. Undo by deleting the new vault in this browser.",
    { notes: run.notes_written, attachments: run.attachments_written, report: run.report_path });
}