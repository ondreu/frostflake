import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { errorMessage, type Snapshot } from "../../../packages/ui/src/host";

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

/**
 * Sync status, conflict copies, and a notice when sync changed the open
 * note. Renders nothing when the app runs without `--sync`.
 */
export function SyncPanel({ note, open, busy }: {
  note: Snapshot | undefined;
  open: (path: string) => Promise<void>;
  busy: boolean;
}) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [conflicts, setConflicts] = useState<ConflictCopy[]>([]);
  const [changed, setChanged] = useState(false);
  const [message, setMessage] = useState("");
  const pulled = useRef<number | null>(null);
  const rounds = useRef<number | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  useEffect(() => setChanged(false), [note?.path, note?.revision]);

  useEffect(() => {
    let current = true;
    async function poll() {
      try {
        const next = await invoke<SyncStatus | null>("sync_status");
        if (!current) return;
        setStatus(next);
        if (!next) return;
        if (rounds.current !== next.rounds) {
          rounds.current = next.rounds;
          setConflicts(await invoke<ConflictCopy[]>("sync_conflicts"));
        }
        // Sync pulled something: did it change the open note?
        const open = noteRef.current;
        if (pulled.current !== null && next.pulled > pulled.current && open) {
          const latest = await invoke<Snapshot>("read_note", { path: open.path });
          if (current && latest.revision !== noteRef.current?.revision) setChanged(true);
        }
        pulled.current = next.pulled;
        setMessage("");
      } catch (error) {
        if (current) setMessage(errorMessage(error));
      }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped";
  return (
    <section className="vault-panel sync-panel" aria-labelledby="sync-heading">
      <h2 id="sync-heading">Sync</h2>
      <p className={trouble ? "sync-state trouble" : "sync-state"} role="status"
        data-state={status.state} data-pending={status.pending}>
        {syncSummary(status)}
      </p>
      <dl className="sync-details">
        <dt>Device</dt><dd>{status.device}</dd>
        <dt>Last synced</dt><dd>{ago(status.last_success_seconds_ago)}</dd>
        {status.last_error && <><dt>Last error</dt><dd>{status.last_error}</dd></>}
      </dl>
      {status.state === "stopped" && (
        <p className="sync-warning">
          Changes stay on this device until sync works again. Restart the app after fixing
          the error above.
        </p>
      )}
      {status.rewound && (
        <p className="sync-warning">
          The sync server was restored from an older backup. This device sent back what it had;
          check the conflict copies below.
        </p>
      )}
      {changed && note && (
        <p className="sync-warning sync-changed">
          Sync changed this note.{" "}
          <button type="button" className="secondary" disabled={busy}
            onClick={() => void open(note.path)}>Reload the note</button>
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
          <h3>Conflict copies</h3>
          <p>
            Two devices changed the same text. The note keeps one version and the copy keeps the
            other. Compare them and keep what you need; nothing is deleted for you.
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
      {message && <p className="status">{message}</p>}
    </section>
  );
}
