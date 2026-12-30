// Settings → Safety helper model. Kept free of host and DOM dependencies so
// the same rules are unit-tested on desktop, web and Android.
//
// A browser's download is named by the UTC date only. The app's own files
// carry the notebook's name, so that a folder with several can be read; no
// path, device id or token ever appears in a file name or a log.

import { lastTime } from "./date-format.ts";
import { t } from "./i18n.ts";
import { sizeText } from "./vault-export-model.ts";

export type BackupStatus = {
  enabled: boolean;
  folder: string;
  keep: number;
  includeTrash: boolean;
  lastAt: string;
  lastResult: string;
  sizeBytes: number;
  files: BackupFile[];
  /** What to call the folder on the screen (app only). */
  folderName?: string;
  /** Whether the app has something to say about it (app only): there is none, or none succeeded for days. */
  notice?: "" | "off" | "failing";
};
/** `source` is what a restore takes. */
export type BackupFile = { name: string; size: number; source?: string };

export type BackupReportRow = {
  name: string;
  size: number;
  entries: number;
  verified: boolean;
  pruned: string[];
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

/** Why the app says something about the backups in Settings, in one line; empty when all is well. */
export function noticeText(status: BackupStatus, now = Date.now()): string {
  if (status.notice === "off") return t("safety.noBackup", "This notebook has no backup.");
  if (status.notice !== "failing") return "";
  const at = Date.parse(status.lastAt);
  return Number.isNaN(at) ? t("safety.neverWorked", "No backup could be made so far. Choose the folder again.")
    : t("safety.stoppedWorking", "Backups do not work any more. The last good one: {when}. Choose the folder again.", { when: lastTime(at, now) });
}

/** The state of the daily backup in the app, in one line. */
export function nativeSummary(status: BackupStatus, now = Date.now()): string {
  const at = Date.parse(status.lastAt);
  const kept = status.files.length === 0 ? "" : status.files.length === 1 ? t("safety.kept1", "1 backup, {size}", { size: sizeText(status.sizeBytes) })
    : t("safety.keptMany", "{count} backups, {size}", { count: status.files.length, size: sizeText(status.sizeBytes) });
  const last = !Number.isNaN(at) ? t("safety.lastBackup", "Last backup: {when}", { when: lastTime(at, now) })
    : status.enabled ? t("safety.noneYet", "No backup yet") : "";
  return [last, status.enabled && status.lastResult === "Failed" ? t("safety.lastFailed", "The last try did not succeed") : "", kept].filter(Boolean).join(". ");
}
