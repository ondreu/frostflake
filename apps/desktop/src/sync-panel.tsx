import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BackgroundSync } from "../../../packages/ui/src/background-sync";
import { ConflictReview, conflictStore, reviewLabel, useConflicts } from "../../../packages/ui/src/conflict-review";
import { PendingConflictReview, usePendingConflicts } from "../../../packages/ui/src/pending-conflicts";
import { DeviceMapView, meshSummary, type DeviceMap } from "../../../packages/ui/src/device-map";
import { errorMessage } from "../../../packages/ui/src/host";
import { SyncPill } from "../../../packages/ui/src/shell";
import { t } from "../../../packages/ui/src/i18n";
import { OutsideNetwork } from "../../../packages/ui/src/outside-network";
import { OwnServer } from "../../../packages/ui/src/own-server";
import { mailboxWorks, type MailboxView } from "../../../packages/ui/src/mailbox-view";
import { SyncFold, SyncStatusCard, SyncWays } from "../../../packages/ui/src/sync-page";
import { SyncRules } from "../../../packages/ui/src/sync-rules";
import {
  AddDevice, meshOr, PauseSync, ServerAddDevice, ServerDevices, SwitchSync, SyncSetup, useSetupState, type SetupStart,
} from "../../../packages/ui/src/sync-setup";
import { meshGlance, offGlance, serverGlance } from "../../../packages/ui/src/sync-view";
import { SetCard, useSettings } from "../../../packages/ui/src/settings";
import { phoneBackground } from "./background-sync";
import type { ShareHost } from "../../../packages/ui/src/share-host";
import { tauriHost } from "./tauri-host";
import { endGuest, tauriLinks, phoneSyncSetup, tauriMailbox, tauriRelay, tauriSyncSetup } from "./tauri-sync-setup";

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

type SyncView = { status: SyncStatus | null; mesh: DeviceMap | null; mailbox: MailboxView | null; error: string };

/** Conflict copies in the vault, read again after each sync round and each review. */
export const conflicts = conflictStore(() => tauriHost.listConflicts());

/** Moves with every mesh round, session and written file: each may change which conflicts there are. */
function meshMoves(mesh: DeviceMap): number {
  return (mesh.last_round_at ?? 0) + mesh.writes + mesh.devices.reduce((sum, device) => sum + device.sessions, 0);
}

/** Polls the embedded sync service once for the whole window. */
const store = (() => {
  let view: SyncView = { status: null, mesh: null, mailbox: null, error: "" };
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
      const [status, mesh, mailbox] = await Promise.all([
        invoke<SyncStatus | null>("sync_status"), invoke<DeviceMap | null>("mesh_devices"), tauriMailbox.mailbox(),
      ]);
      // Conflict copies can appear after any round.
      if ((status && rounds !== status.rounds) || (mesh && meshRound !== meshMoves(mesh))) {
        rounds = status?.rounds ?? null;
        meshRound = mesh && meshMoves(mesh);
        await conflicts.refresh();
      }
      set({ status, mesh, mailbox, error: "" });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  }
  /** Asks the mesh to say when it has written a file, so that shows at once and not at the next poll. */
  let listening = false;
  async function listen() {
    if (listening) return;
    listening = true;
    let writes: number | null = null;
    while (listeners.size) {
      const asked = Date.now();
      const now: number | null = await invoke<number | null>("mesh_writes", { seen: writes }).catch(() => null);
      if (now !== null && writes !== null && now !== writes) await poll();
      writes = now;
      // Without a device group there is nothing to wait for; one that is stopping answers at once.
      const pause = now === null ? POLL_MS : asked + 50 - Date.now();
      if (pause > 0) await new Promise((done) => window.setTimeout(done, pause));
    }
    listening = false;
  }
  return {
    /** Reads the status now (after sync was set up, say). */
    refresh: () => poll(),
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        void poll();
        void listen();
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

/** Links for the shared UI, over the same watch. */
export const tauriShare: ShareHost = { map: () => store.get().mesh, subscribe: store.subscribe, ...tauriLinks };

const useSync = () => useSyncExternalStore(store.subscribe, store.get);

/**
 * Advances only when a round actually writes notes. `rounds`, mesh
 * `last_round_at` and `server_sequence` move on idle rounds too, so they
 * cannot be used to decide whether the file list needs reloading.
 */
export function useSyncChanges(): number | undefined {
  const { status, mesh } = useSync();
  if (mesh) return mesh.writes + Math.max(0, ...mesh.devices.map((device) => device.last_session_at ?? 0));
  return status ? status.pulled + status.pushed : undefined;
}

/**
 * Sync at a glance in the top bar. When sync changes an open note, `reread`
 * shows it in place: the caret, the selection and open edits stay with their
 * text. Renders nothing when the app runs without `--sync`.
 */
export function SyncStatusPill({ reread }: { reread: () => void }) {
  const { status, mesh, mailbox, error } = useSync();
  const copies = useConflicts(conflicts);
  const pending = usePendingConflicts(tauriHost, status?.rounds ?? (mesh && meshMoves(mesh))).records;
  const reviewCount = copies.length + pending.length;
  const seen = useRef<string | null>(null);
  const latest = useRef(reread);
  latest.current = reread;

  useEffect(() => {
    if (!status && !mesh) return;
    // A server round that pulled something, a file the mesh wrote, or a mesh
    // round (it notices other programs' edits) may have changed the open note.
    const marker = status ? `${status.pulled}` : `${mesh?.writes}/${mesh?.last_round_at}`;
    const before = seen.current;
    seen.current = marker;
    if (before !== null && before !== marker) latest.current();
  }, [status, mesh]);

  if (mesh) {
    const summary = meshSummary(mesh, mailboxWorks(mailbox));
    const tone = error || (reviewCount && summary.tone !== "trouble") ? "trouble" : summary.tone;
    const label = reviewCount && summary.tone !== "trouble" ? reviewLabel(reviewCount) : summary.label;
    return <SyncPill tone={tone} label={label} detail={error || undefined} state={mesh.state} review={!error && !!reviewCount && summary.tone !== "trouble"} />;
  }
  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped";
  const tone = reviewCount || trouble || error ? "trouble" : status.state === "idle" && !status.pending ? "ok" : "busy";
  const detail = error || status.last_error || undefined;
  const label = reviewCount && !trouble ? reviewLabel(reviewCount) : syncSummary(status);
  return <SyncPill tone={tone} label={label} detail={detail} state={status.state} review={!error && !!reviewCount && !trouble} />;
}

/** Settings → Sync: the details, files that stay here, and conflict copies. */
export function SyncSettings({ open: openNote, busy, canWrite, refreshFiles, setup, mobile, notebook }: {
  /** The open notebook's name. */
  notebook: string;
  open: (path: string) => Promise<void>; busy: boolean; canWrite: boolean; refreshFiles: () => void; setup?: SetupStart; mobile: boolean;
}) {
  const { status, mesh, mailbox, error } = useSync();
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
  const problem = error && <p className="sync-warning" role="alert">{error}</p>;
  const setupHost = mobile ? phoneSyncSetup : tauriSyncSetup;
  const now = server || status ? "server" : mesh ? "mesh" : null;
  const [changes, setChanges] = useState(0);
  const off = useSetupState(setupHost, `${now} ${changes}`);
  const started = () => {
    setChanges((count) => count + 1);
    void tauriSyncSetup.serverConfigured().then(setServer, () => {});
    void store.refresh();
  };
  const isSetUp = (way: "mesh" | "server") => off.state?.set_up?.includes(way) ?? false;
  const change = (way: "mesh" | "server") => <SwitchSync host={setupHost} way={way} now={now} setUp={isSetUp(way)} onChanged={started} />;
  const pause = <PauseSync host={setupHost} onChanged={started} />;
  const rules = <SyncRules host={tauriHost} canWrite={canWrite} onSaved={refreshFiles} between={now === "mesh"} />;
  const serverPage = <>
    {server && (
      <SetCard title={t("sync.devices", "Devices")}>
        <ServerDevices host={tauriSyncSetup} refreshKey={serverRefresh} thisDevice={status?.device} />
        <ServerAddDevice host={tauriSyncSetup} onAdded={refreshServer} />
      </SetCard>
    )}
    {now === "mesh" || now === null && isSetUp("server") ? change("server")
      : now === null && <SyncSetup host={setupHost} way="server" setup={off} start={setup} onStarted={started} />}
    {now !== "mesh" && rules}
    {status && <SyncFold className="sync-card" title={t("sync.details", "Details")}>
      <dl className="sync-details">
        <dt>{t("sync.details.device", "This device")}</dt><dd>{status.device}</dd>
        <dt>{t("sync.details.received", "Received since the app started")}</dt><dd>{status.pulled}</dd>
        <dt>{t("sync.details.sent", "Sent since the app started")}</dt><dd>{status.pushed}</dd>
      </dl>
    </SyncFold>}
    {now === "server" && pause}
  </>;
  const meshPage = <>
    {mesh ? <>
      <SetCard title={t("sync.devices", "Devices")}>
        <DeviceMapView map={mesh} onRemove={(fingerprints) => tauriSyncSetup.removeDevices(fingerprints).finally(() => store.refresh())}
          onEndGuest={(fingerprint) => endGuest(fingerprint).finally(() => store.refresh())} sharing={{ host: tauriHost, notebook }} />
        {!mesh.this_removed && <AddDevice host={setupHost} />}
      </SetCard>
      {mobile && !mesh.this_removed && <BackgroundSync host={phoneBackground} />}
      {!mesh.this_removed && (
        <SetCard title={t("sync.outside", "Outside your home network")}>
          <OutsideNetwork host={tauriRelay} refresh={mesh} />
        </SetCard>
      )}
      {!mesh.this_removed && (
        <SetCard title={t("sync.mailbox.title", "Your own server")}>
          <OwnServer host={tauriMailbox} refresh={mesh} />
        </SetCard>
      )}
    </> : now === "server" || isSetUp("mesh") ? change("mesh") : <SyncSetup host={setupHost} way="mesh" setup={off} onStarted={started} />}
    {now !== "server" && rules}
    {now === "mesh" && pause}
  </>;
  return (
    <div className="sync-settings-view">
      <SyncWays ready={now !== null || !!off.state || !!off.failed} now={now} start={setup ? "server" : null}
        mesh={meshOr(setupHost, meshPage)}
        server={{ page: serverPage }}
        status={<>
          {problem}
          {status ? <SyncStatusCard glance={serverGlance(status)} tooLarge={status.too_large} restore={status.restore_notice}
            onConfirmRestore={() => void invoke("sync_confirm_restore", { notice: status.restore_notice }).then(() => store.refresh())} />
            : now === "mesh" && mesh ? <SyncStatusCard glance={meshGlance(mesh, mailbox)} />
            : (off.state || off.failed) && <SyncStatusCard glance={offGlance(off.state?.problem)} />}
          {status ? reviews(status.rounds) : now === "mesh" && mesh && reviews(meshMoves(mesh))}
        </>} />
    </div>
  );
}
