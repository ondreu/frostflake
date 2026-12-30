import { shortDate } from "./date-format.ts";
import { t } from "./i18n.ts";
import { sizeText, type ExportProgress } from "./vault-export-model.ts";

// "Restore a backup" on the start screen and in Settings → Safety: its words,
// and what the app has to be able to do for it. A browser has no such host.

export type FoundBackup = { name: string; files: number; notes: number; bytes: number; /** When the newest file was changed, in Unix seconds. */ newest: number };
export type RestoredBackup = { path: string; files: number; leftOut: string[] };
type Watch = { onProgress: (progress: ExportProgress) => void; signal: AbortSignal };

export interface RestoreHost {
  /** The system's dialog for a ZIP; null when none was chosen. */
  pick(): Promise<string | null>;
  /** Reads the whole ZIP; a damaged one is refused. Never writes. */
  check(source: string, watch: Watch): Promise<FoundBackup>;
  /** Makes a new notebook; a name that is taken gets a number. */
  restore(source: string, folder: string, watch: Watch): Promise<RestoredBackup>;
  open(path: string): Promise<void>;
  /** The page starts over with the notebook that is open now. */
  startOver(): void;
  /** Where new notebooks go; missing where the app keeps them itself, as on a phone. */
  folders?: { usual(): Promise<string | null>; pick(title: string): Promise<string | null>; join(parent: string, name: string): string };
}

let current: RestoreHost | null = null;
export const setRestoreHost = (host: RestoreHost | null): void => { current = host; };
export const getRestoreHost = (): RestoreHost | null => current;

/** What the notebook was called, as far as the file says: `Notes 2026-12-30.zip`, `frostflake-backup-notes-1a2b3c4d-2026-12-30.zip`. */
export function restoredName(file: string): string {
  const base = file.replace(/^.*[\\/]/, "").replace(/\.zip$/i, "").replace(/ ?\(\d+\)$/, "");
  const daily = /^frostflake-backup-(?:(.*)-)?[0-9a-f]{8}-\d{4}-\d\d-\d\d(?:-\d+)?$/.exec(base);
  const name = daily ? (daily[1] ?? "").replace(/-/g, " ") : /^frostflake-backup-/.test(base) ? "" : base.replace(/ \d{4}-\d\d-\d\d$/, "");
  return name.trim() ? name.trim().replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()) : t("welcome.defaultName", "Notes");
}

/** "482 notes, 1,203 files in all, 340 MB. Last changed Dec 28." */
export function foundText({ files, notes, bytes, newest }: FoundBackup): string {
  const count = (value: number) => value.toLocaleString("en");
  const what = [
    notes === 1 ? t("restore.note1", "1 note") : t("restore.notes", "{count} notes", { count: count(notes) }),
    files === 1 ? t("restore.file1", "1 file in all") : t("restore.files", "{count} files in all", { count: count(files) }),
    sizeText(bytes),
  ].join(", ");
  if (newest <= 0) return `${what}.`;
  const day = new Date(newest * 1000).toISOString().slice(0, 10);
  return `${what}. ${t("restore.newest", "Last changed {day}.", { day: shortDate(day, true) })}`;
}

/** A backup in the list of this notebook's own: its day, and its number where a day has more. */
export function backupLabel(name: string): string {
  const found = /-(\d{4}-\d\d-\d\d)(?:-(\d+))?\.zip$/.exec(name);
  return found ? shortDate(found[1], true) + (found[2] ? ` (${found[2]})` : "") : name;
}

export function restoreProgress({ files, totalFiles, bytes, totalBytes }: ExportProgress): string {
  return totalFiles ? t("restore.progress", "File {files} of {total}, {size} of {all}",
    { files: files.toLocaleString("en"), total: totalFiles.toLocaleString("en"), size: sizeText(bytes), all: sizeText(totalBytes) })
    : t("restore.starting", "Reading the backup…");
}
