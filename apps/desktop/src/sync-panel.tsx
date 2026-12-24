import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ConflictReview, conflictStore, reviewLabel, useConflicts } from "../../../packages/ui/src/conflict-review";
import { PendingConflictReview, usePendingConflicts } from "../../../packages/ui/src/pending-conflicts";
import { DeviceMapView, meshSummary, type DeviceMap } from "../../../packages/ui/src/device-map";
import { errorMessage, type Snapshot } from "../../../packages/ui/src/host";
import { SyncPill } from "../../../packages/ui/src/shell";
import { t } from "../../../packages/ui/src/i18n";
import { OutsideNetwork } from "../../../packages/ui/src/outside-network";
import { SyncFold, SyncStatusCard } from "../../../packages/ui/src/sync-page";
import { SyncRules } from "../../../packages/ui/src/sync-rules";
import {
  AddDevice, ServerAddDevice, ServerCreate, ServerDevices, SyncSetup, type SetupStart,
} from "../../../packages/ui/src/sync-setup";
import { meshGlance, serverGlance } from "../../../packages/ui/src/sync-view";
import { SetCard, useSettings } from "../../../packages/ui/src/settings";
import { tauriHost } from "./tauri-host";
import { phoneSyncSetup, tauriRelay, tauriSyncSetup } from "./tauri-sync-setup";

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
  restore_notice?: { code: string; old_sequence: number; new_sequence: number } | null;
  rounds: number;
  pulled: number;
  pushed: number;
  recent_conflicts: { copy: string; note: string; seconds_ago: number }[];
  too_large: string[];
};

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
  const label = status.removed ? "This device was removed" : stateLabel[status.state];
  if (status.state === "idle") {
    return status.pending ? "Changes waiting to sync" : label;
  }
  if (status.state === "retrying") {
    const retry = status.retry_in_seconds === null ? "" : ` in ${status.retry_in_seconds} s`;
    return `${label}${retry}${status.pending ? "; changes are saved on this device" : ""}`;
  }
  return label;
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
  const pending = usePendingConflicts(tauriHost, status?.rounds ?? mesh?.last_round_at).records;
  const reviewCount = copies.length + pending.length;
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
    const tone = error || (reviewCount && summary.tone !== "trouble") ? "trouble" : summary.tone;
    const label = reviewCount && summary.tone !== "trouble" ? reviewLabel(reviewCount) : summary.label;
    return <SyncPill tone={tone} label={label} detail={error || undefined} state={mesh.state} />;
  }
  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped";
  const tone = reviewCount || trouble || error ? "trouble" : status.state === "idle" && !status.pending ? "ok" : "busy";
  const detail = error || status.last_error || undefined;
  const label = reviewCount && !trouble ? reviewLabel(reviewCount) : syncSummary(status);
  return <SyncPill tone={tone} label={label} detail={detail} state={status.state} />;
}

/** Settings → Sync: the details, files that stay here, and conflict copies. */
export function SyncSettings({ open: openNote, busy, canWrite, refreshFiles, setup, mobile }: {
  open: (path: string) => Promise<void>; busy: boolean; canWrite: boolean; refreshFiles: () => void; setup?: SetupStart; mobile: boolean;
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
  const reviews = (refresh: unknown) => <>
    <ConflictReview host={tauriHost} store={conflicts} canWrite={canWrite} busy={busy}
      open={(path) => void open(path)} onChanged={refreshFiles} />
    <PendingConflictReview host={tauriHost} refresh={refresh} canWrite={canWrite && !busy}
      open={(path) => void open(path)} onChanged={refreshFiles} />
  </>;
  const rules = <SyncRules host={tauriHost} canWrite={canWrite} onSaved={refreshFiles} />;
  const problem = error && <p className="sync-warning" role="alert">{error}</p>;
  const serverDevices = server && (
    <SetCard title={t("sync.devices", "Devices")}>
      <ServerDevices host={tauriSyncSetup} refreshKey={serverRefresh} thisDevice={status?.device} />
      <ServerAddDevice host={tauriSyncSetup} onAdded={refreshServer} />
    </SetCard>
  );
  if (mesh && !server) {
    return (
      <div className="sync-settings-view">
        {problem}
        <SyncStatusCard glance={meshGlance(mesh)} />
        {reviews(mesh.last_round_at)}
        <SetCard title={t("sync.devices", "Devices")}>
          <DeviceMapView map={mesh} onRemove={(fingerprints) => tauriSyncSetup.removeDevices(fingerprints).finally(() => store.refresh())} />
          {!mesh.this_removed && <AddDevice host={tauriSyncSetup} />}
        </SetCard>
        {!mesh.this_removed && (
          <SetCard title={t("sync.outside", "Outside your home network")}>
            <OutsideNetwork host={tauriRelay} refresh={mesh} />
          </SetCard>
        )}
        {rules}
        <SyncFold className="sync-card sync-server-setup" title={t("sync.serverToo", "Use a sync server")}>
          <ServerCreate host={tauriSyncSetup} suggested="This device" onDone={() => void store.refresh()} />
        </SyncFold>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="sync-settings-view">
        {problem}
        {server ? serverDevices : <SyncSetup host={mobile ? phoneSyncSetup : tauriSyncSetup} start={setup} onStarted={() => void store.refresh()} />}
        {rules}
      </div>
    );
  }
  return (
    <div className="sync-settings-view">
      {problem}
      <SyncStatusCard glance={serverGlance(status)} tooLarge={status.too_large} restore={status.restore_notice}
        onConfirmRestore={() => void invoke("sync_confirm_restore", { notice: status.restore_notice }).then(() => store.refresh())} />
      {reviews(status.rounds)}
      {serverDevices}
      {rules}
      <SyncFold className="sync-card" title={t("sync.details", "Details")}>
        <dl className="sync-details">
          <dt>{t("sync.details.device", "This device")}</dt><dd>{status.device}</dd>
          <dt>{t("sync.details.received", "Received since the app started")}</dt><dd>{status.pulled}</dd>
          <dt>{t("sync.details.sent", "Sent since the app started")}</dt><dd>{status.pushed}</dd>
        </dl>
      </SyncFold>
    </div>
  );
}
