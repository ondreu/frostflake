// The note host connects the shared editor to its platform: Tauri commands on
// desktop and mobile, browser storage on the web.

export type Snapshot = { path: string; source: string; revision: string; recovery_id?: string };

export type EditRequest = {
  path: string;
  revision: string;
  startByte: number;
  endByte: number;
  replacement: string;
};

export type Capabilities = { write: boolean; batch: boolean; recover: boolean; search: boolean };

/** Errors are thrown with the same shape on every host. */
export type CommandError =
  | { kind: "conflict"; current_revision: string }
  | { kind: "recovery_required"; recovery_id: string }
  | { kind: "failed"; code: string; message: string };

export type UnitKind =
  | "bom" | "frontmatter" | "blank" | "heading" | "paragraph" | "list_item" | "list_paragraph"
  | "quote" | "table" | "fence" | "indented_code" | "html" | "rule" | "reference";

/**
 * An edit unit from the Rust core: the units tile the note exactly, offsets
 * are UTF-8 bytes, and `hash` names the unit's bytes so an edit can find its
 * unit again after the note changed elsewhere.
 */
export type Unit = {
  kind: UnitKind;
  start: number;
  end: number;
  content_start: number;
  content_end: number;
  level: number;
  ordered: boolean;
  task: { offset: number; checked: boolean } | null;
  hash: string;
};

export interface NoteHost {
  capabilities(): Promise<Capabilities>;
  readNote(path: string): Promise<Snapshot>;
  editNote(request: EditRequest): Promise<Snapshot>;
  /** The note's edit units, computed by the shared core. */
  blocks(source: string): Promise<Unit[]>;
}

export function errorMessage(error: unknown): string {
  const result = error as CommandError | null;
  if (result?.kind === "failed") {
    if (result.code === "cursor_expired") return "The results have changed. Search again.";
    if (result.code === "storage_full") {
      return "The disk is full. Nothing was changed. Free some space and try again.";
    }
    if (result.code === "sync_failed") {
      return "The change was saved but could not be confirmed on disk, so it may not survive a crash. "
        + "Reopen the note to check it.";
    }
    if (result.code === "damaged_state") {
      return "A saved recovery or batch file is damaged, so it was not used. Nothing was changed. "
        + `Run pkm-mcp with --check for details. (${result.message})`;
    }
    return result.message;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
