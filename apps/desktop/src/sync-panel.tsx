import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { errorMessage, type Snapshot } from "../../../packages/ui/src/host";
import { SyncPill } from "../../../packages/ui/src/shell";
import { useSettings } from "../../../packages/ui/src/settings";

/** Mirrors `pkm_sync_native::SyncStatus`. */
export type SyncStatus = {
  state: "starting" | "syncing" | "idle" | "retrying" | "stopped";
  device: string;
  server_sequence: number;
  pending: boolean;
  last_success_seconds_ago: number | null;
  last_error: string | null;
  retry_in_seconds: number | null;
  rewound: boolean;
  rounds: number;
  pulled: number;
  pushed: number;
  recent_conflicts: { copy: string; note: string; seconds_ago: number }[];
  too_large: string[];
};

type ConflictCopy = { copy: string; note: string; note_exists: boolean };

const POLL_MS = 2000;

const stateLabel: Record<SyncStatus["state"], string> = {
  starting: "Connecting",
  syncing: "Syncing",
  idle: "Synced",
  retrying: "Offline, retrying",
  stopped: "Sync stopped",
};

/** One line that says whether this device's changes are on the server. */
export function syncSummary(status: SyncStatus): string {
  const label = stateLabel[status.state];
  if (status.state === "idle") {
    return status.pending ? "Changes waiting to sync" : label;
  }
  if (status.state === "retrying") {
    const retry = status.retry_in_seconds === null ? "" : ` in ${status.retry_in_seconds} s`;
    return `${label}${retry}${status.pending ? "; changes are saved on this device" : ""}`;
  }
  return label;
}

function ago(seconds: number | null): string {
  if (seconds === null) return "not yet";
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return `${Math.floor(seconds / 3600)} h ago`;
}

type SyncView = { status: SyncStatus | null; conflicts: ConflictCopy[]; error: string };

/** Polls the embedded sync service once for the whole window. */
const store = (() => {
  let view: SyncView = { status: null, conflicts: [], error: "" };
  const listeners = new Set<() => void>();
  let timer: number | undefined;
  let rounds: number | null = null;
  const set = (next: Partial<SyncView>) => {
    view = { ...view, ...next };
    for (const listener of listeners) listener();
  };
  async function poll() {
    try {
      const status = await invoke<SyncStatus | null>("sync_status");
      if (status && rounds !== status.rounds) {
        rounds = status.rounds;
        set({ status, conflicts: await invoke<ConflictCopy[]>("sync_conflicts"), error: "" });
      } else {
        set({ status, error: "" });
      }
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        void poll();
        timer = window.setInterval(() => void poll(), POLL_MS);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) window.clearInterval(timer);
      };
    },
    get: () => view,
  };
})();

const useSync = () => useSyncExternalStore(store.subscribe, store.get);

/**
 * Sync at a glance in the top bar. When sync changes the open note, the
 * note reloads by itself (an open edit stays anchored to its text). Renders
 * nothing when the app runs without `--sync`.
 */
export function SyncStatusPill({ note, open }: { note: Snapshot | undefined; open: (path: string) => Promise<void> }) {
  const { status, conflicts, error } = useSync();
  const pulled = useRef<number | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  useEffect(() => {
    if (!status) return;
    const before = pulled.current;
    pulled.current = status.pulled;
    const current = noteRef.current;
    if (before === null || status.pulled <= before || !current) return;
    void invoke<Snapshot>("read_note", { path: current.path }).then((latest) => {
      if (latest.revision !== noteRef.current?.revision) void open(current.path);
    }, () => {});
  }, [status, open]);

  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped";
  const tone = conflicts.length || trouble || error ? "trouble" : status.state === "idle" && !status.pending ? "ok" : "busy";
  const detail = error || status.last_error || undefined;
  const label = conflicts.length && !trouble
    ? `${conflicts.length === 1 ? "1 change" : `${conflicts.length} changes`} to review`
    : syncSummary(status);
  return <SyncPill tone={tone} label={label} detail={detail} state={status.state} />;
}

/** Settings → Sync: the details, files that stay here, and conflict copies. */
export function SyncSettings({ open: openNote, busy }: { open: (path: string) => Promise<void>; busy: boolean }) {
  const { status, conflicts, error } = useSync();
  const { close } = useSettings();
  const open = (path: string) => { close(); return openNote(path); };
  if (!status) {
    return <p className="instruction">Sync is off. Start the app with a sync settings file to turn it on.</p>;
  }
  return (
    <div className="sync-settings-view">
      <p className="sync-summary" role="status" data-state={status.state}>{syncSummary(status)}</p>
      <dl className="sync-details">
        <dt>This device</dt><dd>{status.device}</dd>
        <dt>Last synced</dt><dd>{ago(status.last_success_seconds_ago)}</dd>
        {(status.last_error || error) && <><dt>Problem</dt><dd>{status.last_error ?? error}</dd></>}
      </dl>
      {status.state === "stopped" && (
        <p className="sync-warning">
          Changes stay on this device until sync works again. Restart the app after fixing the problem above.
        </p>
      )}
      {status.rewound && (
        <p className="sync-warning">
          The sync server was restored from an older backup. This device sent back what it had.
        </p>
      )}
      {status.too_large.length > 0 && (
        <details className="sync-too-large">
          <summary>{status.too_large.length === 1 ? "1 file is" : `${status.too_large.length} files are`}{" "}
            too large to sync and stay on this device</summary>
          <ul>{status.too_large.map((path) => <li key={path}>{path}</li>)}</ul>
        </details>
      )}
      {conflicts.length > 0 && (
        <>
          <h3>Changes to review</h3>
          <p>
            Two devices changed the same words at the same time. The note keeps one version and a copy
            keeps the other; nothing is deleted for you.
          </p>
          <ul className="sync-conflicts">
            {conflicts.map((conflict) => (
              <li key={conflict.copy}>
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => void open(conflict.copy)}>{conflict.copy}</button>
                {" of "}
                {conflict.note_exists ? (
                  <button type="button" className="secondary" disabled={busy}
                    onClick={() => void open(conflict.note)}>{conflict.note}</button>
                ) : <span>{conflict.note} (no longer exists)</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
