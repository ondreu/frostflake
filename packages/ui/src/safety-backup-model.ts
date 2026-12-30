// Settings → Safety helper model. Kept free of host and DOM dependencies so
// the same rules are unit-tested on desktop, web and Android.
//
// Backup names are deliberately derived from the UTC date only: no vault
// name, folder, device id or token ever appears in a file name or a log.

import { t } from "./i18n.ts";

export type BackupStatus = {
  enabled: boolean;
  folder: string;
  keep: number;
  includeTrash: boolean;
  lastAt: string;
  lastResult: string;
  sizeBytes: number;
  files: { name: string; size: number }[];
};

export type BackupReportRow = {
  name: string;
  size: number;
  entries: number;
  verified: boolean;
  pruned: string[];
};

export type BackupPreview = {
  name: string;
  entries: { path: string; size: number }[];
  totalBytes: number;
};

export type SafetySettings = {
  enabled: boolean;
  folder: string;
  keep: number;
  includeTrash: boolean;
};

export const DEFAULT_SAFETY: SafetySettings = {
  enabled: false,
  folder: "",
  keep: 14,
  includeTrash: false,
};

export const WEEK_MS = 7 * 86_400_000;

/** Every version for `recentDays`, then one a day for `dailyDays`, then one a month; the oldest of those go first over `maxBytes`. */
export type SnapshotRetention = { recentDays: number; dailyDays: number; monthly: boolean; maxBytes: number; deletedDays: number };

/** What a choice keeps, in one sentence or two; null keeps everything. */
export function snapshotRetentionText(retention: SnapshotRetention | null): string {
  if (!retention) return t("safety.keepsAll", "Every version stays on this device, however much room they take.");
  const cap = retention.maxBytes < 1_000_000_000
    ? `${Math.round(retention.maxBytes / 1_000_000)} MB` : `${Math.round(retention.maxBytes / 1_000_000_000)} GB`;
  return t("safety.keeps", "Every version of the last {recent} days, then one a day for {daily} days, then one a month, up to about {cap}. Deleted files can be brought back for {deleted} days.",
    { recent: String(retention.recentDays), daily: String(retention.dailyDays), cap, deleted: String(retention.deletedDays) });
}

/** Counts shown in Settings; 14 keeps two weeks of daily ZIPs. */
export function retentionChoices(): number[] {
  return [7, 14, 30];
}

/** One status sentence; the chosen folder is deliberately not echoed. */
export function backupSummary(status: BackupStatus): string {
  if (!status.enabled) return "Backup is off. Choose a folder to start daily backups.";
  if (!status.lastAt) return "No backup yet. Back up now to create the first one.";
  const files = status.files.length;
  const noun = files === 1 ? "backup" : "backups";
  return `Last backup ${status.lastAt} · ${status.lastResult} · ${files} ${noun} kept.`;
}

/** The web reminder is weekly; it never nags twice in one week. */
export function shouldRemind(lastPromptAt: number | null, now: number): boolean {
  return lastPromptAt === null || now - lastPromptAt >= WEEK_MS;
}

/** A UTC date-based name, safe to show, log and download. */
export function downloadName(now: Date): string {
  const year = now.getUTCFullYear();
  const month = `${now.getUTCMonth() + 1}`.padStart(2, "0");
  const day = `${now.getUTCDate()}`.padStart(2, "0");
  return `frostflake-backup-${year}-${month}-${day}.zip`;
}

/** Exactly what a restore would write, before a folder is created. */
export function previewNote(preview: BackupPreview): string {
  const count = preview.entries.length;
  const noun = count === 1 ? "file" : "files";
  const names = preview.entries.slice(0, 3).map((entry) => entry.path).join(", ");
  const more = count > 3 ? ` and ${count - 3} more` : "";
  return `Restore ${count} ${noun} (${names}${more}) into a new folder. The current vault stays untouched.`;
}
