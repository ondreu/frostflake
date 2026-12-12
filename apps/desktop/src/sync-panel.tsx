import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ConflictReview, conflictStore, reviewLabel, useConflicts } from "../../../packages/ui/src/conflict-review";
import { DeviceMapView, meshSummary, type DeviceMap } from "../../../packages/ui/src/device-map";
import { errorMessage, type Snapshot } from "../../../packages/ui/src/host";
import { SyncPill } from "../../../packages/ui/src/shell";
import { SyncRules } from "../../../packages/ui/src/sync-rules";
import {
  AddDevice, ServerAddDevice, ServerCreate, ServerDevices, SyncSetup,
} from "../../../packages/ui/src/sync-setup";
import { useSettings } from "../../../packages/ui/src/settings";
import { tauriHost } from "./tauri-host";
import { tauriSyncSetup } from "./tauri-sync-setup";
import { t } from "../../../packages/ui/src/i18n";

/** Mirrors `pkm_sync_native::SyncStatus`. */
export type SyncStatus = {
  state: "starting" | "syncing" | "idle" | "retrying" | "stopped";
  device: string;
  server_sequence: number;
  pending: boolean;
  last_success_seconds_ago: number | null;
  last_error: string | null;
  removed: boolean;
  retry_in_seconds: number | null;
  rewound: boolean;
  rounds: number;
  pulled: number;
  pushed: number;
  recent_conflicts: { copy: string; note: string; seconds_ago: number }[];
  too_large: string[];
};

const POLL_MS = 2000;

const stateLabel = (): Record<SyncStatus["state"], string> => ({
  starting: t("desktop.sync.state.starting"),
  syncing: t("desktop.sync.state.syncing"),
  idle: t("desktop.sync.state.idle"),
  retrying: t("desktop.sync.state.retrying"),
  stopped: t("desktop.sync.state.stopped"),
});

/** One line that says whether this device's changes are on the server. */
export function syncSummary(status: SyncStatus): string {
  const label = status.removed ? t("desktop.sync.removed") : stateLabel()[status.state];
  if (status.state === "idle") {
    return status.pending ? t("desktop.sync.changesWaiting") : label;
  }
  if (status.state === "retrying") {
    const retry = status.retry_in_seconds === null ? "" : t("desktop.sync.retryIn", { seconds: status.retry_in_seconds });
    return `${label}${retry}${status.pending ? t("desktop.sync.savedOnDevice") : ""}`;
  }
  return label;
}

function ago(seconds: number | null): string {
  if (seconds === null) return t("desktop.sync.notYet");
  if (seconds < 60) return t("desktop.sync.agoSeconds", { seconds });
  if (seconds < 3600) return t("desktop.sync.agoMinutes", { minutes: Math.floor(seconds / 60) });
  return t("desktop.sync.agoHours", { hours: Math.floor(seconds / 3600) });
}

type SyncView = { status: SyncStatus | null; mesh: DeviceMap | null; error: string };

/** Conflict copies in the vault, read again after each sync round and each review. */
export const conflicts = conflictStore(() => tauriHost.listConflicts());

/** Polls the embedded sync service once for the whole window. */
const store = (() => {
  let view: SyncView = { status: null, mesh: null, error: "" };
  const listeners = new Set<() => void>();
  let timer: number | undefined;
  let rounds: number | null = null;
  let meshRound: number | null = null;
  const set = (next: Partial<SyncView>) => {
    view = { ...view, ...next };
    for (const listener of listeners) listener();
  };
  async function poll() {
    try {
      const [status, mesh] = await Promise.all([
        invoke<SyncStatus | null>("sync_status"), invoke<DeviceMap | null>("mesh_devices"),
      ]);
      // Conflict copies can appear after any round.
      if ((status && rounds !== status.rounds) || (mesh && meshRound !== mesh.last_round_at)) {
        rounds = status?.rounds ?? null;
        meshRound = mesh?.last_round_at ?? null;
        await conflicts.refresh();
      }
      set({ status, mesh, error: "" });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  }
  return {
    /** Reads the status now (after sync was set up, say). */
    refresh: () => poll(),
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
 * Advances only when a round actually writes notes. `rounds`, mesh
 * `last_round_at` and `server_sequence` move on idle rounds too, so they
 * cannot be used to decide whether the file list needs reloading.
 */
export function useSyncChanges(): number | undefined {
  const { status, mesh } = useSync();
  if (mesh) return Math.max(0, ...mesh.devices.map((device) => device.last_session_at ?? 0));
  return status ? status.pulled + status.pushed : undefined;
}

/**
 * Sync at a glance in the top bar. When sync changes the open note, the
 * note reloads by itself (an open edit stays anchored to its text). Renders
 * nothing when the app runs without `--sync`.
 */
export function SyncStatusPill({ note, open }: { note: Snapshot | undefined; open: (path: string) => Promise<void> }) {
  const { status, mesh, error } = useSync();
  const copies = useConflicts(conflicts);
  const pulled = useRef<number | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  useEffect(() => {
    if (!status && !mesh) return;
    // A server round that pulled something, or any mesh round, may have
    // changed the open note.
    const marker = status ? status.pulled : mesh?.last_round_at ?? 0;
    const before = pulled.current;
    pulled.current = marker;
    const current = noteRef.current;
    if (before === null || marker <= before || !current) return;
    void invoke<Snapshot>("read_note", { path: current.path }).then((latest) => {
      if (latest.revision !== noteRef.current?.revision) void open(current.path);
    }, () => {});
  }, [status, mesh, open]);

  if (mesh) {
    const summary = meshSummary(mesh);
    const tone = error || (copies.length && summary.tone !== "trouble") ? "trouble" : summary.tone;
    const label = copies.length && summary.tone !== "trouble" ? reviewLabel(copies.length) : summary.label;
    return <SyncPill tone={tone} label={label} detail={error || undefined} state={mesh.state} />;
  }
  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped";
  const tone = copies.length || trouble || error ? "trouble" : status.state === "idle" && !status.pending ? "ok" : "busy";
  const detail = error || status.last_error || undefined;
  const label = copies.length && !trouble ? reviewLabel(copies.length) : syncSummary(status);
  return <SyncPill tone={tone} label={label} detail={detail} state={status.state} />;
}

/** Settings → Sync: the details, files that stay here, and conflict copies. */
export function SyncSettings({ open: openNote, busy, canWrite, refreshFiles }: {
  open: (path: string) => Promise<void>; busy: boolean; canWrite: boolean; refreshFiles: () => void;
}) {
  const { status, mesh, error } = useSync();
  const { close } = useSettings();
  const [server, setServer] = useState(false);
  const [serverRefresh, setServerRefresh] = useState(0);
  const refreshServer = () => setServerRefresh((value) => value + 1);
  useEffect(() => {
    let live = true;
    void tauriSyncSetup.serverConfigured().then((value) => live && setServer(value), () => {});
    return () => { live = false; };
  }, [status]);
  const open = (path: string) => { close(); return openNote(path); };
  if (mesh && !server) {
    return (
      <div className="sync-settings-view">
      <SyncRules host={tauriHost} canWrite={canWrite} onSaved={refreshFiles} />
        <p className="sync-summary" role="status" data-state={mesh.state}>{meshSummary(mesh).label}</p>
        {mesh.state === "error" && (
          <p className="sync-warning">
            {t("desktop.sync.meshError")}
          </p>
        )}
        {error && <p className="sync-warning">{error}</p>}
        <DeviceMapView map={mesh} />
        <AddDevice host={tauriSyncSetup} />
        <details className="sync-server-setup">
          <summary>{t("desktop.sync.serverSummary")}</summary>
          <ServerCreate host={tauriSyncSetup} suggested={t("desktop.sync.suggestedDevice")}
            onDone={() => void store.refresh()} onBack={() => undefined} />
        </details>
        <ConflictReview host={tauriHost} store={conflicts} canWrite={canWrite} busy={busy}
          open={(path) => void open(path)} onChanged={refreshFiles} />
      </div>
    );
  }
  if (!status && server) {
    return (
      <div className="sync-settings-view">
      <SyncRules host={tauriHost} canWrite={canWrite} onSaved={refreshFiles} />
        {error && <p className="sync-warning">{error}</p>}
        <ServerDevices host={tauriSyncSetup} refreshKey={serverRefresh} />
        <ServerAddDevice host={tauriSyncSetup} onAdded={refreshServer} />
      </div>
    );
  }
  if (!status) {
    return (
      <div className="sync-settings-view">
        <SyncSetup host={tauriSyncSetup} onStarted={() => void store.refresh()} />
        <SyncRules host={tauriHost} canWrite={canWrite} onSaved={refreshFiles} />
      </div>
    );
  }
  return (
    <div className="sync-settings-view">
      <SyncRules host={tauriHost} canWrite={canWrite} onSaved={refreshFiles} />
      <p className="sync-summary" role="status" data-state={status.state}>{syncSummary(status)}</p>
      <dl className="sync-details">
        <dt>{t("desktop.sync.thisDevice")}</dt><dd>{status.device}</dd>
        <dt>{t("desktop.sync.lastSynced")}</dt><dd>{ago(status.last_success_seconds_ago)}</dd>
        {(status.last_error || error) && <><dt>{t("desktop.sync.problem")}</dt><dd>{status.last_error ?? error}</dd></>}
      </dl>
      {status.removed && (
        <p className="sync-warning">
          {t("desktop.sync.removedWarning")}
        </p>
      )}
      {status.state === "stopped" && !status.removed && (
        <p className="sync-warning">
          {t("desktop.sync.stoppedWarning")}
        </p>
      )}
      {status.rewound && (
        <p className="sync-warning">
          {t("desktop.sync.rewoundWarning")}
        </p>
      )}
      {status.too_large.length > 0 && (
        <details className="sync-too-large">
          <summary>{status.too_large.length === 1 ? t("desktop.sync.tooLargeOne") : t("desktop.sync.tooLargeMany", { count: status.too_large.length })}{" "}
            {t("desktop.sync.tooLargeSuffix")}</summary>
          <ul>{status.too_large.map((path) => <li key={path}>{path}</li>)}</ul>
        </details>
      )}
      {server && <ServerDevices host={tauriSyncSetup} refreshKey={serverRefresh} />}
      {server && <ServerAddDevice host={tauriSyncSetup} onAdded={refreshServer} />}
      <ConflictReview host={tauriHost} store={conflicts} canWrite={canWrite} busy={busy}
        open={(path) => void open(path)} onChanged={refreshFiles} />
    </div>
  );
}
