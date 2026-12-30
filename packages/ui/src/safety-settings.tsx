// Settings → Safety. One panel on desktop, Android and web; the host decides
// whether "Back up now" writes a file or downloads one. All copy uses stable
// i18n keys with English defaults, and the shared settings rows inherit the
// Glacier light/dark themes and both density modes.

import { useEffect, useState } from "react";
import { t } from "./i18n";
import { mayLeave } from "./open-files";
import { RestoreBackup } from "./restore-backup";
import { getRestoreHost } from "./restore-model.ts";
import { NOTICE_CHANGED, Row, SetCard, Toggle } from "./settings";
import {
  backupSummary, downloadName, nativeSummary, noticeText, retentionChoices, shouldRemind,
  type BackupReportRow, type BackupStatus,
  type SafetySettings as SafetySettingsValues,
} from "./safety-backup-model";
import { errorMessage, type NoteHost } from "./host";
import { StorageSettings } from "./storage-settings";

const REMINDER_KEY = "pkm-backup-reminder";

/** Whether the browser keeps this app's storage (web only). */
export type PersistenceState = "persisted" | "best-effort" | "unsupported";
export type StoragePersistence = {
  state(): Promise<PersistenceState>;
  request(): Promise<PersistenceState>;
};

function PersistenceRow({ persistence }: { persistence: StoragePersistence }) {
  const [state, setState] = useState<PersistenceState | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    void persistence.state().then((value) => { if (live) setState(value); });
    return () => { live = false; };
  }, [persistence]);
  const hint = state === "persisted"
    ? t("safety.persistentOn", "The browser keeps this app's notebooks and will not clear them to free space. Clearing site data in the browser still removes them.")
    : state === "unsupported"
      ? t("safety.persistentUnsupported", "This browser cannot keep storage persistently; it may clear the notebooks when space runs low. Back up regularly.")
      : t("safety.persistentOff", "The browser may clear this app's notebooks when space runs low. Back up regularly.");
  return (
    <Row title={t("safety.persistent", "Persistent storage")} hint={state ? hint : undefined}>
      <span className="safety-persistence"><span role="status" data-persistence={state ?? "loading"}>{state === null ? ""
        : state === "persisted" ? t("safety.persistentGranted", "On")
          : state === "unsupported" ? t("safety.persistentNone", "Not available")
            : t("safety.persistentNotGranted", "Not granted")}</span>
      {state === "best-effort" && <button type="button" className="secondary" disabled={asking}
        onClick={() => void (async () => {
          setAsking(true);
          try { setState(await persistence.request()); } finally { setAsking(false); }
        })()}>{t("safety.persistentAsk", "Ask the browser")}</button>}
      </span>
    </Row>
  );
}

export function SafetySettings({ host, onRecentlyDeleted, native = false, persistence }: {
  host: NoteHost;
  onRecentlyDeleted: () => void;
  native?: boolean;
  /** Web: the browser's persistent-storage state for this app's notebooks. */
  persistence?: StoragePersistence;
}) {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  /** "Restore a backup" is on the page. */
  const [shown, setShown] = useState(false);
  const [reminded, setReminded] = useState(false);
  const restoring = getRestoreHost();

  const refresh = async () => {
    if (!host.backupStatus) return;
    try { setStatus(await host.backupStatus()); } catch { setError(t("safety.statusFailed", "The backup status could not be read.")); }
  };

  useEffect(() => { void refresh(); }, [host]);

  // The dot beside "Safety" follows.
  const notice = status?.notice;
  useEffect(() => { if (notice !== undefined) dispatchEvent(new Event(NOTICE_CHANGED)); }, [notice]);

  const configure = async (change: Partial<SafetySettingsValues>): Promise<boolean> => {
    if (!host.backupConfigure || !status) return false;
    const next = {
      enabled: status.enabled, folder: status.folder, keep: status.keep,
      includeTrash: status.includeTrash, ...change,
    };
    setBusy(true);
    setError("");
    try { setStatus(await host.backupConfigure(next)); return true; }
    catch (problem) { setError(native ? errorMessage(problem) : t("safety.settingsFailed", "That setting could not be saved.")); return false; }
    finally { setBusy(false); }
  };

  const backUp = async () => {
    if (!host.backupNow) return;
    setBusy(true);
    setError("");
    try {
      const report: BackupReportRow = await host.backupNow();
      // The app's own line below says it already.
      if (!native) setMessage(t("safety.backupDone", "Backed up {entries} files · {name}", {
        entries: String(report.entries), name: report.name,
      }));
      if (!native) {
        const last = localStorage.getItem(REMINDER_KEY);
        if (shouldRemind(last === null ? null : Number(last), Date.now())) {
          localStorage.setItem(REMINDER_KEY, String(Date.now()));
          setReminded(true);
        }
      }
    } catch (problem) { setError(native ? errorMessage(problem) : t("safety.backupFailed", "The backup could not be completed.")); }
    finally { await refresh(); setBusy(false); }
  };

  const pick = async () => {
    if (!host.pickBackupFolder) return;
    try {
      const folder = await host.pickBackupFolder();
      // The first one at once: then the folder is known to work.
      if (folder && await configure({ folder, enabled: true })) await backUp();
    } catch (problem) { setError(errorMessage(problem)); }
  };

  const reminder = !native && (() => {
    const last = localStorage.getItem(REMINDER_KEY);
    return shouldRemind(last === null ? null : Number(last), Date.now()) && !reminded;
  })();

  if (shown && restoring) return <div className="settings-import-wrap"><RestoreBackup host={restoring} files={status?.files}
    mayOpen={mayLeave} onClose={() => setShown(false)} onDone={() => restoring.startOver()} /></div>;
  const said = native && status ? noticeText(status) : "";

  return (
    <div className="safety-settings">
      {said && <div className="safety-reminder" role="status" data-backup-notice={status?.notice}>
        <span>{said}</span>
        <span className="safety-reminder-do">
          {status?.notice === "off" && host.backupQuiet && <button type="button" className="ghost" disabled={busy}
            onClick={() => void host.backupQuiet!().then(refresh, (problem) => setError(errorMessage(problem)))}>{t("safety.fine", "That is fine")}</button>}
          <button type="button" className="secondary" disabled={busy} onClick={() => void pick()}>{status?.notice === "off" ? t("safety.setUp", "Set up") : t("safety.choose", "Choose folder")}</button>
        </span>
      </div>}
      {reminder && <p className="safety-reminder" role="status">
        {t("safety.weeklyReminder", "A local backup keeps your notes if sync carries a bad write to every device.")}
        <button type="button" onClick={() => setReminded(true)}>{t("safety.dismiss", "Dismiss")}</button>
      </p>}
      <SetCard title={t("safety.backups", "Backups")}>
      {persistence && <PersistenceRow persistence={persistence} />}
      <Row title={t("safety.dailyBackup", "Daily backup")}
        hint={native ? t("safety.dailyHint", "One checked ZIP a day, while the app is open.")
          : t("safety.webDailyHint", "A browser cannot schedule a file outside its storage; use Back up now and the weekly reminder.")}>
        {native
          ? <Toggle label={t("safety.dailyBackup", "Daily backup")} on={status?.enabled ?? false}
            onChange={(enabled) => void (enabled && !status?.folder ? pick() : configure({ enabled }))} />
          : <span>{t("safety.onDemand", "On demand")}</span>}
      </Row>
      <Row wide={native && !!status?.folder} title={t("safety.folder", "Backup folder")}
        hint={t("safety.folderHint", "Frostflake's own ZIPs only. Your other files are never deleted.")}>
        {native ? <span className="safety-place">
          {status?.folder && <output className="safety-folder">{status.folderName || t("safety.folderGone", "This folder cannot be reached")}</output>}
          <button type="button" className="secondary" disabled={busy || !status}
            onClick={() => void pick()}>{t("safety.choose", "Choose folder")}</button>
        </span> : <span>{t("safety.browserFolder", "Browser downloads (a browser cannot write to an arbitrary folder).")}</span>}
      </Row>
      <Row title={t("safety.retention", "Keep backups")}
        hint={t("safety.retentionHint", "Only Frostflake's oldest ZIPs are pruned; the newest stays.")}>
        <select aria-label={t("safety.retention", "Keep backups")} value={status?.keep ?? 14}
          onChange={(event) => void configure({ keep: Number(event.target.value) })}>
          {retentionChoices().map((count) => <option key={count} value={count}>{count}</option>)}
        </select>
      </Row>
      <Row title={t("safety.includeTrash", "Include Recently deleted")}
        hint={t("safety.includeTrashHint", "Add the vault's .trash entries to each backup.")}>
        <Toggle label={t("safety.includeTrash", "Include Recently deleted")} on={status?.includeTrash ?? false}
          onChange={(includeTrash) => void configure({ includeTrash })} />
      </Row>
      <div className="safety-actions">
        <button type="button" disabled={busy || !host.backupNow || native && !status?.enabled}
          onClick={() => void backUp()}>{t("safety.backUpNow", "Back up now")}</button>
        <span role="status" className="safety-status">{!status ? "" : busy ? t("safety.working", "Working…") : native ? nativeSummary(status) : backupSummary(status)}</span>
        {!native && status && status.sizeBytes > 0 && <span>{t("safety.storageUsed", "Storage used: {bytes} bytes", { bytes: String(status.sizeBytes) })}</span>}
      </div>
      {message && <p role="status" className="set-note">{message}</p>}
      {error && <p role="alert" className="set-note">{error}</p>}
      </SetCard>
      {native && restoring && <SetCard><Row title={t("restore.title", "Restore a backup")}
        hint={t("safety.restoreHint", "A daily backup or an export becomes a new notebook. This one is not changed.")}>
        <button type="button" className="secondary" data-restore-open onClick={() => setShown(true)}>{t("safety.restoreOpen", "Restore…")}</button>
      </Row></SetCard>}
      <StorageSettings host={host} />
      <SetCard>
        <Row title={t("safety.trash", "Trash")} hint={t("safety.trashHint", "Notes and files you deleted can be brought back from here.")}>
          <button type="button" className="secondary" onClick={onRecentlyDeleted}>{t("safety.recentlyDeleted", "Recently deleted")}</button>
        </Row>
      </SetCard>
      {!native && <p className="safety-note">{t("safety.webExport", "Downloads use a date-only name such as {name}; no vault name or token is included.", { name: downloadName(new Date("2026-12-15T12:00:00Z")) })}</p>}
    </div>
  );
}
