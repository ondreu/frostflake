import { useEffect, useState } from "react";
import { errorMessage, type DeletedEntry, type NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { formatTimestamp } from "./display-copy";
import { displayDeletedRow, mergeDeleted } from "./deleted-model";

// Vault-level Recently deleted: `.trash/` entries plus private snapshot
// tombstones, including files removed outside the app. Internal bookkeeping
// paths are hidden and a restore re-reads the list so nothing is left over.

function when(ms: number): string {
  if (!ms) return "";
  // The app's language is English; the machine's locale must not leak in.
  return formatTimestamp(ms);
}

export function TrashView({ host, canWrite, refresh, onRestored, onStatus }: {
  host: NoteHost;
  canWrite: boolean;
  /** Changes when a delete or restore may have altered the list. */
  refresh?: number;
  onRestored?: (path: string) => void;
  onStatus?: (message: string) => void;
}) {
  const [rows, setRows] = useState<DeletedEntry[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    if (!host.listTrash && !host.listRecentlyDeleted) {
      if (live) setRows([]);
      return;
    }
    void Promise.all([
      host.listRecentlyDeleted?.() ?? Promise.resolve([]),
      host.listTrash?.() ?? Promise.resolve([]),
    ]).then(([deleted, trash]) => {
      if (live) { setRows(mergeDeleted(deleted, trash)); setError(""); }
    }, (cause) => {
      if (live) setError(errorMessage(cause));
    });
    return () => { live = false; };
  }, [host, refresh]);

  // After a restore the snapshot sidecar tombstone can still be listed by the
  // host, so read the authoritative lists again instead of trusting the old row.
  async function loadRows() {
    const [deleted, trash] = await Promise.all([
      host.listRecentlyDeleted?.() ?? Promise.resolve([]),
      host.listTrash?.() ?? Promise.resolve([]),
    ]);
    setRows(mergeDeleted(deleted, trash));
  }

  async function restore(row: DeletedEntry) {
    if (!canWrite || busyId) return;
    setBusyId(row.id);
    try {
      const restored = row.source === "trash" && host.restoreFromTrash
        ? await host.restoreFromTrash(row.id)
        : await host.restoreDeleted?.(row.path, row.id);
      if (!restored) throw new Error("This host cannot restore deleted files.");
      setRows((all) => (all ?? []).filter((item) => item.id !== row.id));
      onStatus?.(
        restored.taken
          ? t("trash.restoredTaken", "Restored as {path} (the original name was taken).", { path: restored.path })
          : t("trash.restored", "Restored {path}.", { path: restored.path }),
      );
      onRestored?.(restored.path);
      void loadRows().catch(() => { /* The optimistic removal above still holds. */ });
    } catch (cause) {
      onStatus?.(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function deleteForever(row: DeletedEntry) {
    if (!host.deleteForever || busyId) return;
    setBusyId(row.id);
    setConfirming(null);
    try {
      await host.deleteForever(row.id);
      setRows((all) => (all ?? []).filter((item) => item.id !== row.id));
      onStatus?.(t("trash.deletedForever", "Deleted forever: {path}.", { path: row.path }));
    } catch (cause) {
      onStatus?.(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }

  if (!host.listTrash && !host.listRecentlyDeleted) {
    return <p className="notice">{t("trash.unavailable", "Deleted-file recovery is not available on this device.")}</p>;
  }
  if (error && rows === null) {
    return <p className="notice" role="alert">{error}</p>;
  }
  if (rows === null) {
    return <p className="notice" role="status">{t("trash.loading", "Loading deleted files…")}</p>;
  }
  return (
    <section className="trash-view" aria-label={t("trash.title", "Recently deleted")}>
      <h2>{t("trash.title", "Recently deleted")}</h2>
      <p className="instruction">
        {t("trash.intro", "Deleted notes wait here until you restore them, including files deleted outside the app.")}
      </p>
      {error && <p className="notice" role="alert">{error}</p>}
      {rows.length === 0 && <p className="notice">{t("trash.empty", "No recently deleted files.")}</p>}
      <ul className="trash-list">
        {rows.map((row) => {
          const shown = displayDeletedRow(row);
          return (
          <li key={row.id} className="trash-row" data-trash-path={row.id} data-deleted-source={row.source}>
            <Icon name="trash" />
            <span className="trash-main">
              <span className="trash-name">{shown.name}</span>
              <span className="trash-meta">
                <span title={t("trash.rootFolderPrecise", "Vault root")}>{shown.folder || t("trash.rootFolder", "Main notebook")}</span>
                {row.time ? ` · ${when(Date.parse(row.time)) || row.time}` : ""}
                {" · "}{row.source === "trash"
                  ? t("trash.sourceTrash", "Vault trash")
                  : t("trash.sourceSnapshot", "Local snapshot")}
              </span>
            </span>
            {confirming === row.id ? (
              <span className="trash-confirm" role="alertdialog" aria-label={t("trash.confirmDelete", "Delete forever?")}>
                <span>{t("trash.confirmDelete", "Delete forever?")}</span>
                <button type="button" className="secondary danger" disabled={busyId === row.id}
                  onClick={() => void deleteForever(row)}>
                  {t("trash.deleteForever", "Delete forever")}
                </button>
                <button type="button" className="secondary" disabled={busyId === row.id}
                  onClick={() => setConfirming(null)}>
                  {t("common.cancel", "Cancel")}
                </button>
              </span>
            ) : (
              <>
                <button type="button" className="secondary" disabled={!canWrite || !!busyId}
                  onClick={() => void restore(row)}>
                  {t("trash.restore", "Restore")}
                </button>
                {row.source === "trash" && host.deleteForever && (
                  <button type="button" className="secondary danger" disabled={!!busyId}
                    onClick={() => setConfirming(row.id)}>
                    {t("trash.deleteForever", "Delete forever")}
                  </button>
                )}
              </>
            )}
          </li>
          );
        })}
      </ul>
    </section>
  );
}
