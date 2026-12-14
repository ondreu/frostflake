import { useEffect, useState } from "react";
import { errorMessage, type NoteHost, type TrashEntry } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { formatTimestamp } from "./display-copy";

// The trash: files a delete moved to `.trash/` instead of removing.
// Restore puts a file back where it came from (numbered when that path
// is taken); delete forever is behind a confirmation and cannot be
// undone. `onRestored` tells the shell which path to open.

function when(ms: number): string {
  if (!ms) return "";
  // The app's language is English; the machine's locale must not leak in.
  return formatTimestamp(ms);
}

export function TrashView({ host, canWrite, refresh, onRestored, onStatus }: {
  host: NoteHost;
  canWrite: boolean;
  /** Changes when a delete or restore may have altered the trash. */
  refresh?: number;
  onRestored?: (path: string) => void;
  onStatus?: (message: string) => void;
}) {
  const [entries, setEntries] = useState<TrashEntry[] | null>(null);
  const [error, setError] = useState("");
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      if (!host.listTrash) {
        if (live) { setEntries([]); }
        return;
      }
      try {
        const listed = await host.listTrash();
        if (live) { setEntries(listed); setError(""); }
      } catch (cause) {
        if (live) setError(errorMessage(cause));
      }
    };
    void load();
    return () => { live = false; };
  }, [host, refresh]);

  async function restore(entry: TrashEntry) {
    if (!host.restoreFromTrash || busyPath) return;
    setBusyPath(entry.trashPath);
    try {
      const restored = await host.restoreFromTrash(entry.trashPath);
      setEntries((all) => (all ?? []).filter((item) => item.trashPath !== entry.trashPath));
      onStatus?.(
        restored.taken
          ? t("trash.restoredTaken", "Restored as {path} (the original name was taken).", { path: restored.path })
          : t("trash.restored", "Restored {path}.", { path: restored.path }),
      );
      onRestored?.(restored.path);
    } catch (cause) {
      onStatus?.(errorMessage(cause));
    } finally {
      setBusyPath(null);
    }
  }

  async function deleteForever(entry: TrashEntry) {
    if (!host.deleteForever || busyPath) return;
    setBusyPath(entry.trashPath);
    setConfirming(null);
    try {
      await host.deleteForever(entry.trashPath);
      setEntries((all) => (all ?? []).filter((item) => item.trashPath !== entry.trashPath));
      onStatus?.(t("trash.deletedForever", "Deleted forever: {path}.", { path: entry.originalPath }));
    } catch (cause) {
      onStatus?.(errorMessage(cause));
    } finally {
      setBusyPath(null);
    }
  }

  if (!host.listTrash) {
    return <p className="notice">{t("trash.unavailable", "Trash is not available on this device.")}</p>;
  }
  if (entries === null && !error) {
    return <p className="notice" role="status">{t("trash.loading", "Loading trash…")}</p>;
  }
  return (
    <section className="trash-view" aria-label={t("trash.title", "Trash")}>
      <h2>{t("trash.title", "Trash")}</h2>
      <p className="instruction">
        {t("trash.intro", "Deleted notes wait here until you restore or delete them forever.")}
      </p>
      {error && <p className="notice" role="alert">{error}</p>}
      {entries !== null && entries.length === 0 && !error && (
        <p className="notice">{t("trash.empty", "The trash is empty.")}</p>
      )}
      {entries !== null && entries.length > 0 && (
        <ul className="trash-list">
          {entries.map((entry) => (
            <li key={entry.trashPath} className="trash-row" data-trash-path={entry.trashPath}>
              <Icon name="trash" />
              <span className="trash-main">
                <span className="trash-name">{entry.name.replace(/\.(md|csv|tsv|base|canvas|excalidraw)$/i, "")}</span>
                <span className="trash-meta">
                  <span title={t("trash.rootFolderPrecise", "Vault root")}>{entry.originalFolder || t("trash.rootFolder", "Main notebook")}</span>
                  {entry.deletedAtMs ? ` · ${when(entry.deletedAtMs)}` : ""}
                </span>
              </span>
              {confirming === entry.trashPath ? (
                <span className="trash-confirm" role="alertdialog" aria-label={t("trash.confirmDelete", "Delete forever?")}>
                  <span>{t("trash.confirmDelete", "Delete forever?")}</span>
                  <button type="button" className="secondary danger" disabled={busyPath === entry.trashPath}
                    onClick={() => void deleteForever(entry)}>
                    {t("trash.deleteForever", "Delete forever")}
                  </button>
                  <button type="button" className="secondary" disabled={busyPath === entry.trashPath}
                    onClick={() => setConfirming(null)}>
                    {t("common.cancel", "Cancel")}
                  </button>
                </span>
              ) : (
                <>
                  <button type="button" className="secondary" disabled={!canWrite || busyPath === entry.trashPath}
                    onClick={() => void restore(entry)}>
                    {t("trash.restore", "Restore")}
                  </button>
                  <button type="button" className="secondary danger" disabled={!canWrite || busyPath === entry.trashPath}
                    onClick={() => setConfirming(entry.trashPath)}>
                    {t("trash.deleteForever", "Delete forever")}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
