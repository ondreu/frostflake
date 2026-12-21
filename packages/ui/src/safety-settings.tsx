// Settings → Safety. One panel on desktop, Android and web; the host decides
// whether "Back up now" writes a file or downloads one. All copy uses stable
// i18n keys with English defaults, and the shared settings rows inherit the
// Glacier light/dark themes and both density modes.

import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { Row, SetCard, Toggle } from "./settings";
import {
  backupSummary, downloadName, previewNote, retentionChoices, shouldRemind,
  DEFAULT_SNAPSHOT_RETENTION, snapshotRetentionText,
  type BackupPreview, type BackupReportRow, type BackupStatus,
  type SafetySettings as SafetySettingsValues,
} from "./safety-backup-model";
import type { NoteHost } from "./host";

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

export function SafetySettings({ host, onRecentlyDeleted, native = false, canPick = false, persistence }: {
  host: NoteHost;
  onRecentlyDeleted: () => void;
  native?: boolean;
  canPick?: boolean;
  /** Web: the browser's persistent-storage state for this app's notebooks. */
  persistence?: StoragePersistence;
}) {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [reminded, setReminded] = useState(false);
  const lastAttempt = useRef("");

  const refresh = async () => {
    if (!host.backupStatus) return;
    try { setStatus(await host.backupStatus()); } catch { setError(t("safety.statusFailed", "The backup status could not be read.")); }
  };

  useEffect(() => { void refresh(); }, [host]);

  const configure = async (change: Partial<SafetySettingsValues>) => {
    if (!host.backupConfigure || !status) return;
    const next = {
      enabled: status.enabled, folder: status.folder, keep: status.keep,
      includeTrash: status.includeTrash, ...change,
    };
    setBusy(true);
    setError("");
    try { setStatus(await host.backupConfigure(next)); }
    catch { setError(t("safety.settingsFailed", "That setting could not be saved.")); }
    finally { setBusy(false); }
  };

  const backUp = async () => {
    if (!host.backupNow) return;
    setBusy(true);
    setError("");
    try {
      const report: BackupReportRow = await host.backupNow();
      setMessage(t("safety.backupDone", "Backed up {entries} files · {name}", {
        entries: String(report.entries), name: report.name,
      }));
      if (!native) {
        const last = localStorage.getItem(REMINDER_KEY);
        if (shouldRemind(last === null ? null : Number(last), Date.now())) {
          localStorage.setItem(REMINDER_KEY, String(Date.now()));
          setReminded(true);
        }
      }
      await refresh();
    } catch { setError(t("safety.backupFailed", "The backup could not be completed.")); }
    finally { setBusy(false); }
  };

  // Desktop and Android open the app daily: one backup per UTC day while the
  // app is running, and one as soon as it opens if today's is missing.
  useEffect(() => {
    if (!native || !status?.enabled || !host.backupNow) return;
    const due = () => {
      const day = new Date().toISOString().slice(0, 10);
      if (lastAttempt.current === day) return;
      if (status.lastAt && status.lastAt.slice(0, 10) === day) return;
      lastAttempt.current = day;
      void backUp();
    };
    due();
    const timer = window.setInterval(due, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [native, status?.enabled, status?.lastAt, host]);

  const pick = async () => {
    if (!host.pickBackupFolder) return;
    const folder = await host.pickBackupFolder();
    if (folder) await configure({ folder, enabled: true });
  };

  const showPreview = async () => {
    if (!host.backupPreview || !chosen) return;
    setError("");
    setPreview(null);
    try { setPreview(await host.backupPreview(chosen)); }
    catch { setError(t("safety.badBackup", "That backup is damaged and cannot be restored.")); }
  };

  const restore = async () => {
    if (!host.backupRestore || !chosen) return;
    setBusy(true);
    setError("");
    try {
      await host.backupRestore(chosen);
      setMessage(t("safety.restored", "A copy was restored into a new folder."));
      setPreview(null);
    } catch { setError(t("safety.restoreFailed", "The copy could not be restored.")); }
    finally { setBusy(false); }
  };

  const trim = host.trimSnapshots;
  const reminder = !native && (() => {
    const last = localStorage.getItem(REMINDER_KEY);
    return shouldRemind(last === null ? null : Number(last), Date.now()) && !reminded;
  })();

  return (
    <div className="safety-settings">
      {reminder && <p className="safety-reminder" role="status">
        {t("safety.weeklyReminder", "A local backup keeps your notes if sync carries a bad write to every device.")}
        <button type="button" onClick={() => setReminded(true)}>{t("safety.dismiss", "Dismiss")}</button>
      </p>}
      <SetCard title={t("safety.backups", "Backups")}>
      {persistence && <PersistenceRow persistence={persistence} />}
      <Row title={t("safety.dailyBackup", "Daily backup")}
        hint={native ? t("safety.dailyHint", "A verified ZIP of this vault, written outside it. Off until you choose a folder.")
          : t("safety.webDailyHint", "A browser cannot schedule a file outside its storage; use Back up now and the weekly reminder.")}>
        {native
          ? <Toggle label={t("safety.dailyBackup", "Daily backup")} on={status?.enabled ?? false}
            onChange={(enabled) => void configure({ enabled })} />
          : <span>{t("safety.onDemand", "On demand")}</span>}
      </Row>
      <Row title={t("safety.folder", "Backup folder")}
        hint={t("safety.folderHint", "Frostflake's own ZIPs only. Your other files are never deleted.")}>
        {native ? <>
          <input className="safety-folder" aria-label={t("safety.folder", "Backup folder")} value={status?.folder ?? ""}
            onChange={(event) => setStatus(status ? { ...status, folder: event.target.value } : status)}
            onBlur={(event) => void configure({ folder: event.target.value })} />
          {canPick && <button type="button" className="secondary" disabled={busy}
            onClick={() => void pick()}>{t("safety.choose", "Choose folder")}</button>}
        </> : <span>{t("safety.browserFolder", "Browser downloads (a browser cannot write to an arbitrary folder).")}</span>}
      </Row>
      <Row title={t("safety.retention", "Keep backups")}
        hint={t("safety.retentionHint", "Only Frostflake's oldest ZIPs are pruned; the newest stays.")}>
        <select aria-label={t("safety.retention", "Keep backups")} value={status?.keep ?? 14}
          onChange={(event) => void configure({ keep: Number(event.target.value) })}>
          {retentionChoices().map((count) => <option key={count} value={count}>{count}</option>)}
        </select>
      </Row>
      <Row title={t("safety.snapshotRetention", "Local version retention")}
        hint={snapshotRetentionText(DEFAULT_SNAPSHOT_RETENTION)}>
        {trim
          ? <button type="button" className="secondary" disabled={busy}
            onClick={() => void (async () => {
              setBusy(true); setError("");
              try { const row = await trim(); setMessage(t("safety.trimmed", "Removed {count} old local versions.", { count: String(row.removed) })); }
              catch { setError(t("safety.trimFailed", "Local versions could not be trimmed.")); }
              finally { setBusy(false); }
            })()}>{t("safety.trim", "Trim old versions")}</button>
          : <span>{t("safety.automaticTrim", "Automatic")}</span>}
      </Row>
      <Row title={t("safety.includeTrash", "Include Recently deleted")}
        hint={t("safety.includeTrashHint", "Add the vault's .trash entries to each backup.")}>
        <Toggle label={t("safety.includeTrash", "Include Recently deleted")} on={status?.includeTrash ?? false}
          onChange={(includeTrash) => void configure({ includeTrash })} />
      </Row>
      <div className="safety-actions">
        <button type="button" disabled={busy || !host.backupNow}
          onClick={() => void backUp()}>{t("safety.backUpNow", "Back up now")}</button>
        <span role="status" className="safety-status">{status ? backupSummary(status) : ""}</span>
        {status && status.sizeBytes > 0 && <span>{t("safety.storageUsed", "Storage used: {bytes} bytes", { bytes: String(status.sizeBytes) })}</span>}
      </div>
      {message && <p role="status" className="set-note">{message}</p>}
      {error && <p role="alert" className="set-note">{error}</p>}
      </SetCard>
      {native && <div className="safety-restore">
        <h3>{t("safety.restoreTitle", "Restore a copy")}</h3>
        <p>{t("safety.restoreHint", "A copy is written into a new folder. The open vault is never changed.")}</p>
        <div className="safety-actions">
          <select aria-label={t("safety.restoreTitle", "Restore a copy")} value={chosen}
            onChange={(event) => { setChosen(event.target.value); setPreview(null); }}>
            <option value="">{t("safety.chooseBackup", "Choose a backup")}</option>
            {(status?.files ?? []).map((file) => <option key={file.name} value={file.name}>{file.name}</option>)}
          </select>
          <button type="button" className="secondary" disabled={!chosen || !host.backupPreview}
            onClick={() => void showPreview()}>{t("safety.preview", "Preview")}</button>
          <button type="button" disabled={!chosen || !preview || busy || !host.backupRestore}
            onClick={() => void restore()}>{t("safety.restore", "Restore into a new folder")}</button>
        </div>
        {preview && <p role="status">{previewNote(preview)}</p>}
      </div>}
      <SetCard>
        <Row title={t("safety.trash", "Trash")} hint={t("safety.trashHint", "Notes and files you deleted can be brought back from here.")}>
          <button type="button" className="secondary" onClick={onRecentlyDeleted}>{t("safety.recentlyDeleted", "Recently deleted")}</button>
        </Row>
      </SetCard>
      {!native && <p className="safety-note">{t("safety.webExport", "Downloads use a date-only name such as {name}; no vault name or token is included.", { name: downloadName(new Date("2026-12-15T12:00:00Z")) })}</p>}
    </div>
  );
}
