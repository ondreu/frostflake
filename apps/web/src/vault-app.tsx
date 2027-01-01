import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor.tsx";
import { ConflictReview, conflictStore, reviewLabel, useConflicts, type ConflictStore } from "../../../packages/ui/src/conflict-review.tsx";
import { PendingConflictReview, usePendingConflicts } from "../../../packages/ui/src/pending-conflicts.tsx";
import type { NoteHost } from "../../../packages/ui/src/host.ts";
import { SetCard, useSettings } from "../../../packages/ui/src/settings.tsx";
import { meshOr, PauseSync, ServerAddDevice, ServerDevices, setupStart, SwitchSync, SyncSetup, useSetupState, type SetupStart } from "../../../packages/ui/src/sync-setup.tsx";
import { SyncPill } from "../../../packages/ui/src/shell.tsx";
import { otherMembers, type DeviceMap } from "../../../packages/ui/src/devices.ts";
import type { ShareHost } from "../../../packages/ui/src/share-host.ts";
import { SyncFold, SyncStatusCard, SyncWays } from "../../../packages/ui/src/sync-page.tsx";
import { SyncRules } from "../../../packages/ui/src/sync-rules.tsx";
import { browserSummary, offGlance, serverGlance, serverHost } from "../../../packages/ui/src/sync-view.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import { VaultExport } from "../../../packages/ui/src/vault-export.tsx";
import { SafetySettings } from "../../../packages/ui/src/safety-settings.tsx";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/phone.css";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";
import { browserHost } from "./browser-host.ts";
import { openWebSnapshots, withSnapshots } from "./snapshots.ts";
import { loadCore, type Core } from "./core.ts";
import { webImportHost } from "./import-host.ts";
import { setImportHost } from "../../../packages/ui/src/import-host.ts";
import { openStore, type NoteStore } from "./storage.ts";
import { emptyStoreRecoveryMessage, opfsFileCount } from "./note-open.ts";
import { webVaultHost } from "./vault-host.ts";
import {
  confirmDirectoryEditing, keepFolderAnswer, directoryById, directoryCanWrite, directoryStore, readOnlyStore,
  restoreDirectory, type PickedDirectory,
} from "./directory-fs.ts";
import { ConventionsPanel } from "../../../packages/ui/src/conventions-panel.tsx";
import { DefaultFolderSection } from "../../../packages/ui/src/vault-location.tsx";
import { AtRestSection, webAtRest } from "../../../packages/ui/src/at-rest.tsx";
import { TagRenameTool } from "../../../packages/ui/src/tag-rename-tool.tsx";
import { BackupGuidance } from "../../../packages/ui/src/backup-guidance.tsx";
import { rememberFolder, WELCOME_URL } from "./boot-choice.ts";
import { VaultList, type BrowserVault } from "./vaults.ts";
import { persistenceState, requestPersistence } from "./persistence.ts";
import { WebSync, workerRunner, DEFAULT_MAX_FILE_BYTES, rotationTiming, type SyncSettings, type SyncStatus } from "./sync.ts";
import { loadSyncConfig, loadSyncPublicConfig, saveSyncConfig } from "./server-config.ts";
import { wayStore, type WayStore } from "./sync-way.ts";
import { createStarter, type SyncStarter } from "./sync-start.ts";
import { webSetupHost } from "./setup-host.ts";
import { lazyJoinHost } from "./mesh-lazy.ts";
import { meshStore, useHasMesh, useMesh } from "./mesh-store.ts";
import type { MeshVault } from "./mesh-types.ts";

const MeshStatus = lazy(() => import("./mesh-settings.tsx").then((module) => ({ default: module.MeshStatus })));
const MeshPage = lazy(() => import("./mesh-settings.tsx").then((module) => ({ default: module.MeshPage })));

const SYNC_FIELDS: { name: "server" | "vault_id" | "device" | "token" | "key"; label: string; hint: string; secret?: boolean; placeholder?: string }[] = [
  { name: "server", label: "Server address", hint: "The address of your sync server, for example https://sync.example.com.", placeholder: "https://sync.example.com" },
  { name: "vault_id", label: "Vault ID", hint: "The vault's ID from your other device's add-device step." },
  { name: "device", label: "Device name", hint: "How this browser appears to your other devices.", placeholder: "Browser" },
  { name: "token", label: "Device token", hint: "The token your other device gave you for this device.", secret: true },
  { name: "key", label: "Vault key", hint: "The vault's 64-character key, copied from one of your devices. It stays on this device.", secret: true },
];

/** Why the settings cannot start sync, in words; null when they can. */
function syncProblem(settings: SyncSettings): string | null {
  const missing = SYNC_FIELDS.filter((field) => !settings[field.name].trim()).map((field) => field.label.toLowerCase());
  if (missing.length) return `Enter the ${missing.join(", ")}.`;
  if (!/^https?:\/\/\S+$/i.test(settings.server.trim())) return "The server address starts with https:// (or http:// on this computer).";
  if (!/^[0-9a-f]{64}$/i.test(settings.key.trim())) return "The vault key is 64 characters (digits and the letters a to f). Paste the whole key from your other device.";
  return null;
}

const SYNC_STATES: Record<SyncStatus["state"], string> = {
  starting: "Starting…", syncing: "Syncing…", idle: "Up to date", retrying: "Offline, retrying", stopped: "Stopped",
};

/** The browser's one sync session, shared by the top-bar pill and Settings → Sync. */
const syncStore = (() => {
  let sync: WebSync | null = null;
  let status: SyncStatus | null = null;
  let problem: string | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  return {
    get: () => status,
    sync: () => sync,
    problem: () => problem,
    report(next: string | null) {
      problem = next;
      emit();
    },
    set(next: WebSync) {
      if (sync && sync !== next) sync.stop();
      sync = next;
      problem = null;
      next.subscribe(() => { if (sync === next) { status = next.current(); emit(); } });
    },
    /** The vault goes another way now, or none. */
    end() {
      if (!sync) return;
      sync.stop();
      sync = null;
      status = null;
      emit();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();

function useWebSync() {
  return useSyncExternalStore(syncStore.subscribe, syncStore.get);
}

function useSyncProblem() {
  return useSyncExternalStore(syncStore.subscribe, syncStore.problem);
}

/** The one place the browser feeds its applied-write counter to the shared editor. */
function SyncedEditor(props: ComponentProps<typeof Editor>) {
  const status = useWebSync();
  const mesh = useMesh();
  return <Editor {...props} syncedVault={!!status || !!mesh} syncChanges={mesh ? mesh.map.writes : status ? status.pulled + status.pushed : undefined} />;
}

function syncSummary(status: SyncStatus): string {
  if (status.other_tab) return "Another tab is syncing this vault";
  return SYNC_STATES[status.state] ?? status.state;
}

/** Moves with every round, session and written file: each may change which conflicts there are. */
/** What a vault asks of the other devices of its group, whenever it has one. */
const meshVersions: Pick<NoteHost, "historyDevices" | "listDeviceVersions" | "readDeviceVersion" | "ownSync"> = {
  async historyDevices() {
    const map = meshStore.get()?.map;
    return map ? otherMembers(map) : [];
  },
  listDeviceVersions: async (device, path) => (await meshStore.mesh()!.deviceVersions(device, path)).map((row) => ({ ...row, device: "" })),
  readDeviceVersion: (device, path, revision) => meshStore.mesh()!.deviceVersion(device, path, revision),
  ownSync: {
    devices: async () => await meshStore.mesh()?.ownSync.devices() ?? null,
    put: async (own, changed) => { await meshStore.mesh()?.ownSync.put(own, changed); },
    take: async () => await meshStore.mesh()?.ownSync.take() ?? null,
  },
};

const meshShare: ShareHost = {
  map: () => meshStore.get()?.map ?? null,
  subscribe: meshStore.subscribe,
  make: async (...asked) => (await meshStore.ready()).makeLink(...asked),
  address: async (fingerprint) => (await meshStore.ready()).linkAddress(fingerprint),
  answer: async (fingerprint, yes) => (await meshStore.ready()).answerKnock(fingerprint, yes),
};

const meshMoves = (map: DeviceMap) =>
  (map.last_round_at ?? 0) + map.writes + map.devices.reduce((sum, device) => sum + device.sessions, 0);

/** The top-bar pill: synced or not, and the error when there is one. */
function WebSyncPill(props: { host: NoteHost; reread: () => void; conflicts: ConflictStore }) {
  return useHasMesh() ? <MeshPill {...props} /> : <ServerSyncPill {...props} />;
}

function MeshPill({ host, reread, conflicts }: { host: NoteHost; reread: () => void; conflicts: ConflictStore }) {
  const status = useMesh();
  const map = status?.map ?? null;
  const copies = useConflicts(conflicts);
  const pending = usePendingConflicts(host, map && meshMoves(map)).records;
  const reviewCount = copies.length + pending.length;
  const latest = useRef(reread);
  latest.current = reread;
  const writes = map?.writes ?? 0;
  useEffect(() => {
    // 0 is a mesh that has just started, not one that wrote something.
    if (!writes) return;
    void conflicts.refresh();
    latest.current();
  }, [writes, conflicts]);
  if (!map) return null;
  const summary = browserSummary(map, status?.relay ?? null, status?.mailbox ?? null);
  const review = reviewCount > 0 && summary.tone !== "trouble";
  return <SyncPill tone={review ? "trouble" : summary.tone} label={review ? reviewLabel(reviewCount) : summary.label} state={map.state} />;
}

function ServerSyncPill({ host, reread, conflicts }: {
  host: NoteHost;
  /** Shows the open notes again after sync changed them. */
  reread: () => void;
  conflicts: ConflictStore;
}) {
  const status = useWebSync();
  const copies = useConflicts(conflicts);
  const pending = usePendingConflicts(host, status?.rounds).records;
  const reviewCount = copies.length + pending.length;
  const seen = useRef<{ pulled: number; sequence: number } | null>(null);
  const latest = useRef(reread);
  latest.current = reread;
  useEffect(() => {
    if (!status) return;
    const before = seen.current;
    seen.current = { pulled: status.pulled, sequence: status.server_sequence };
    // The file list reloads from the applied-write marker in SyncedEditor;
    // this only refreshes conflict copies, which can appear on any round.
    if (!before || before.sequence !== status.server_sequence) void conflicts.refresh();
    if (before && status.pulled > before.pulled) latest.current();
  }, [status, conflicts]);
  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped" || Boolean(status.last_error);
  const tone = trouble || reviewCount ? "trouble"
    : status.other_tab || (status.state === "idle" && !status.pending) ? "ok" : "busy";
  const label = reviewCount && !trouble ? reviewLabel(reviewCount) : syncSummary(status);
  return <SyncPill tone={tone} label={label} detail={status.last_error || undefined} state={status.state} />;
}

/** Settings → Sync: a form, then the state in words. */
/** Settings → Vault: which vault is open, where it is kept, and the way back to the list. */
function VaultSettings({ vault, detail, host, directory, canWrite }: {
  vault: BrowserVault | null; detail: string; host: NoteHost;
  directory: PickedDirectory | null; canWrite: boolean;
}) {
  const { open } = useSettings();
  const [editMessage, setEditMessage] = useState("");
  return (
    <section className="vault-settings-view" aria-label="Vault">
      <section className="vault-about">
        <h3>{directory?.name ?? vault?.name ?? "Browser vault"}</h3>
        <p className="instruction">{detail}</p>
        {(vault || directory) && (
          <button type="button" className="secondary" onClick={() => location.assign(WELCOME_URL)}>
            Switch vault…
          </button>
        )}
      </section>
      <VaultExport host={host} vaultName={directory?.name ?? vault?.name ?? "Vault"} />
      <AtRestSection status={webAtRest()} vaultKey={vault?.id ?? directory?.id ?? "browser"} />
      <TagRenameTool host={host} />
      <BackupGuidance onOpenKit={() => open("sync")} />
      {directory && (
        <section>
          <p className="instruction">{canWrite ? "Frostflake can edit files in this folder."
            : "This folder comes from another app, so it opens read-only and nothing is changed. Choose Allow editing to make changes in this folder."}</p>
          {!canWrite && <button type="button" className="secondary"
            onClick={() => void (async () => {
              // The URL flag alone is not consent: the browser must grant
              // readwrite on this handle before the folder is reopened for edits.
              if (await confirmDirectoryEditing(directory.handle)) {
                await keepFolderAnswer(directory.handle, true);
                location.assign(`?dir=${encodeURIComponent(directory.id)}&write=1`);
              } else {
                setEditMessage(t("vault.folderEditDenied", "This browser did not allow editing. Nothing was changed; choose Allow editing again and approve the prompt."));
              }
            })()}>
            Allow editing this folder…
          </button>}
          {editMessage && <p role="alert">{editMessage}</p>}
        </section>
      )}
      {directory && <ConventionsPanel host={host} canWrite={canWrite} />}
      <DefaultFolderSection host={vault ? webVaultHost(new VaultList(localStorage)) : vaultHostStub} />
    </section>
  );
}

/** The browser has no folder preference: say so instead of pretending. */
const vaultHostStub = { defaultFolder: async () => null };

function SyncSettingsView({ host, conflicts, open, busy, canWrite, refreshFiles, reread, statePrefix, syncStart, setup, meshVault, vaultName, way }: {
  host: NoteHost; conflicts: ConflictStore; open: (path: string) => void; busy: boolean; canWrite: boolean;
  refreshFiles: () => void;
  /** Shows the open notes again. */
  reread: () => void;
  /** The vault, when it can join a device group. */
  meshVault: MeshVault | null;
  vaultName: string;
  /** Which way the vault syncs, in every tab. */
  way: WayStore;
  /** The sync state's name, before the server's vault ID. */
  statePrefix: string;
  setup?: SetupStart;
  /** Starts (and reports a failure to start) the one sync session. */
  syncStart: SyncStarter<WebSync>;
}) {
  const { close } = useSettings();
  const [settings, setSettings] = useState<SyncSettings>({ server: "", vault_id: "", device: "Browser", token: "", key: "" });
  const status = useWebSync();
  const problem = useSyncProblem();
  // The form waits for the saved settings: filling it in while they load
  // would put the saved value under the caret and double what was typed.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    setLoaded(false);
    void loadSyncConfig(statePrefix).then((saved) => {
      if (!live) return;
      if (saved) setSettings(saved);
      setLoaded(true);
    }, () => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [statePrefix]);
  const [message, setMessage] = useState("");
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [devicesRefresh, setDevicesRefresh] = useState(0);
  useEffect(() => {
    setConfigured(loadSyncPublicConfig(statePrefix) !== null);
  }, [statePrefix]);
  const hasMesh = useHasMesh();
  const mesh = useMesh();
  // Joining writes the first notes before the mesh here runs and can say so.
  const joined = useRef(() => {});
  joined.current = () => { refreshFiles(); reread(); };
  const setupHost = useMemo(() => {
    const joining = meshVault ? lazyJoinHost(() =>
      import("./mesh-join.ts").then(({ webJoinHost }) => webJoinHost(new VaultList(localStorage), () => {}, meshVault,
        () => { joined.current(); way.choose("mesh"); }))) : undefined;
    return webSetupHost(statePrefix, way, joining && meshVault ? { vault: meshVault, name: vaultName, joining } : undefined);
  }, [statePrefix, way, meshVault, vaultName]);
  const chosen = useSyncExternalStore(way.subscribe, way.get);
  useEffect(() => { setConfigured(loadSyncPublicConfig(statePrefix) !== null); }, [chosen, status, statePrefix]);
  async function start() {
    const trimmed = Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, value.trim()])) as SyncSettings;
    const problem = syncProblem(trimmed);
    if (problem) {
      setMessage(problem);
      return;
    }
    try {
      await saveSyncConfig(statePrefix, trimmed);
      way.choose("server");
      const sync = await syncStart.start();
      if (!sync) {
        setMessage(syncStart.problem() ?? "Sync could not start.");
        return;
      }
      setConfigured(true);
      setMessage("");
    } catch (error) {
      setMessage("Sync could not start. Check the settings, then try again.");
    }
  }
  // The countdown and "last synced" move on between sync rounds.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!status) return;
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [!status]);
  const live = status && (syncStore.sync()?.current() ?? status);
  const server = serverHost(loadSyncPublicConfig(statePrefix)?.server);
  const rules = <SyncRules host={host} onSaved={refreshFiles} />;
  const reviews = <>
      <ConflictReview host={host} store={conflicts} canWrite={canWrite} busy={busy}
        open={(path) => { close(); open(path); }} onChanged={refreshFiles} />
      <PendingConflictReview host={host} refresh={mesh ? meshMoves(mesh.map) : status?.rounds} canWrite={canWrite && !busy}
        open={(path) => { close(); open(path); }} onChanged={refreshFiles} />
  </>;
  const running = !!(status || syncStore.sync());
  const [changes, setChanges] = useState(0);
  const now = chosen === "mesh" && hasMesh ? "mesh" : chosen === "server" && (running || configured) ? "server" : null;
  const off = useSetupState(setupHost, `${chosen} ${now} ${changes}`);
  const changed = () => setChanges((count) => count + 1);
  const isSetUp = (one: "mesh" | "server") => off.state?.set_up?.includes(one) ?? false;
  const change = (one: "mesh" | "server") => <SwitchSync host={setupHost} way={one} now={now} setUp={isSetUp(one)} onChanged={changed} />;
  const pause = <PauseSync host={setupHost} onChanged={changed} />;
  const page = now === "mesh" ? change("server") : now === null && isSetUp("server") ? <>{change("server")}{rules}</> : <>
    {running ? configured && <SetCard title={t("sync.devices", "Devices")}>
      <ServerDevices host={setupHost} refreshKey={devicesRefresh} thisDevice={live?.device} />
      <ServerAddDevice host={setupHost} onAdded={() => setDevicesRefresh((value) => value + 1)} />
    </SetCard> : !loaded ? <p className="sync-summary" role="status">Loading sync settings…</p> : <>
      <SyncSetup host={setupHost} way="server" setup={off} start={setup} onStarted={() => { setConfigured(true); setMessage(""); changed(); }} />
      <SyncFold className="sync-card" title={t("sync.manual", "Enter the values by hand (advanced)")}>
        <form className="sync-form" onSubmit={(event) => { event.preventDefault(); void start(); }}>
          {SYNC_FIELDS.map((field) => (
            <label key={field.name}>
              {field.label}
              <input type={field.secret ? "password" : field.name === "server" ? "url" : "text"} name={field.name}
                autoComplete="off" spellCheck={false} placeholder={field.placeholder} value={settings[field.name]}
                onChange={(event) => setSettings({ ...settings, [field.name]: event.currentTarget.value })} />
              <small>{field.hint}</small>
            </label>
          ))}
          <button type="submit">Start sync</button>
          {message && <p role="alert">{message}</p>}
        </form>
      </SyncFold>
    </>}
    {rules}
    {live && <SyncFold className="sync-card" title={t("sync.details", "Details")}>
      <dl className="sync-details">
        <dt>{t("sync.details.device", "This device")}</dt><dd>{live.device}</dd>
        {server && <><dt>{t("sync.details.server", "Server")}</dt><dd>{server}</dd></>}
        <dt>{t("sync.details.received", "Received since the app started")}</dt><dd>{live.pulled}</dd>
        <dt>{t("sync.details.sent", "Sent since the app started")}</dt><dd>{live.pushed}</dd>
        {live.key_rotation_pending && <><dt>{t("sync.details.key", "Vault key")}</dt><dd>{t("sync.details.keyPending", "Switching to a new key")}</dd></>}
      </dl>
    </SyncFold>}
    {now === "server" && pause}
  </>;
  const meshPage = now === "mesh" && meshVault ? <Suspense fallback={null}><MeshPage rules={rules} setup={setupHost} pause={pause} sharing={{ host, notebook: vaultName }} /></Suspense>
    : now === "server" || isSetUp("mesh") ? <>{change("mesh")}{now === null && rules}</>
    : <><SyncSetup host={setupHost} way="mesh" setup={off} onStarted={changed} />{rules}</>;
  return (
    <div className="sync-settings-view">
      <SyncWays ready={now !== null || !!off.state || !!off.failed} now={now} start={setup ? "server" : null}
        mesh={meshOr(setupHost, meshPage)}
        server={{ page }}
        status={<>
          {problem && <p className="sync-start-problem" role="alert">{problem}</p>}
          {now === "mesh" && meshVault ? <Suspense fallback={null}><MeshStatus vault={meshVault} /></Suspense>
            : live ? <SyncStatusCard glance={serverGlance(live, server)} tooLarge={live.too_large} restore={live.restore_notice}
              onConfirmRestore={() => void syncStore.sync()?.confirmRestore()} />
            : now === "server" ? <p className="sync-summary" role="status">{SYNC_STATES.starting}</p>
            : off.state && <SyncStatusCard glance={offGlance(off.state?.problem)} />}
          {reviews}
        </>} />
    </div>
  );
}

/** Renders the open vault. The welcome screen and the first paint live in main.tsx. */
export async function startVaultApp(options: { root: Root; core?: Core; onReady?: () => void }) {
  const root = options.root;
  try {
    await start(options);
  } catch (error) {
    root.render(<main><h1>Frostflake</h1>
      <p role="alert">This browser does not allow local note storage here.</p>
      <p><a href={WELCOME_URL}>{t("app.boot.choose", "Choose a vault")}</a></p>
    </main>);
    throw error;
  }
}

async function start(options: { root: Root; core?: Core; onReady?: () => void }) {
  performance.mark("ff:vault:start");
  const root = options.root;
  const core = options.core ?? await loadCore();
  performance.mark("ff:vault:core");
  const params = new URLSearchParams(location.search);
  const vaults = new VaultList(localStorage);
  // Covers the Welcome wizard and Settings in an open vault. Server mode has
  // its own entry point and registers no host (storage guard forbids storage).
  setImportHost(webImportHost(core, vaults, (url) => location.assign(url)));
  const dirId = params.get("dir");
  const directory = dirId ? await restoreDirectory(dirId) : null;
  const writeRequested = params.get("write") === "1";
  // A URL flag cannot grant write access to an external folder: only the
  // browser's readwrite permission on the restored handle can.
  const canWriteDirectory = writeRequested && directory ? await directoryCanWrite(directory.handle) : false;
  if (writeRequested && directory && !canWriteDirectory) {
    params.delete("write");
    history.replaceState(history.state, "", `${location.pathname}?${params}`);
  }
  if (dirId && !directory) {
    root.render(<main><h1>Frostflake</h1>
      <p role="alert">That folder is no longer open in this tab. Choose the folder again to see its notes.</p>
      <p><a href={WELCOME_URL}>{t("app.boot.choose", "Choose a vault")}</a></p>
    </main>);
    return;
  }
  const setup = setupStart(params.get("setup"));
  if (setup) {
    params.delete("setup");
    history.replaceState(history.state, "", `?${params}`);
  }
  // `?store=` opens the spike's store, for the automated checks.
  const legacy = params.get("store");
  const vault = legacy === null ? vaults.touch(params.get("vault") ?? "") : null;
  if (directory) rememberFolder(localStorage, directory);
  const openedDirectory = directory ? await directoryStore(directory, core) : null;
  const { store: rawStore, fallbackReason } = directory
    ? { store: canWriteDirectory ? openedDirectory! : readOnlyStore(openedDirectory!), fallbackReason: null }
    : vault ? await openStore(core, vault.store, vault.location)
      : await openStore(core, legacy);
  // Storage fallback can open a different, empty store for a vault whose
  // notes are still in its own store. Say so instead of showing an empty
  // notebook; the probe never creates or deletes anything.
  const recovery = vault && fallbackReason && (await rawStore.list()).length === 0
    ? emptyStoreRecoveryMessage(vault.store, rawStore.kind, await opfsFileCount(vault.location))
    : null;
  if (recovery) {
    root.render(
      <main>
        <h1>Frostflake</h1>
        <p role="alert">{t(recovery.key, recovery.defaultText, { kind: "OPFS" })}</p>
        <p><a href={WELCOME_URL}>{t("app.boot.choose", "Choose a vault")}</a></p>
      </main>,
    );
    return;
  }
  // Private history beside the vault, never inside it. Wrapping the store
  // means every host write, including a restore, snapshots what it replaced.
  const snapshots = !directory
    ? await openWebSnapshots(rawStore.name, rawStore.kind)
    : null;
  const store = snapshots ? withSnapshots(rawStore, snapshots) : rawStore;
  if (vault) document.title = `${vault.name} – Frostflake`;
  // Ask the browser to keep the notebook's storage (eviction under pressure).
  // Not awaited: Firefox may prompt, and the notebook opens regardless.
  // Settings → Safety shows the browser's answer.
  const persisted = (await persistenceState()) === "persisted";
  if (vault) void requestPersistence();
  const persistence = directory ? undefined : { state: () => persistenceState(), request: () => requestPersistence() };
  const name = store.kind === "opfs" ? "OPFS" : "IndexedDB";
  // The sidebar header carries the vault's name; where the notes are kept
  // (and why, when the primary storage was unavailable) is a Settings detail.
  const storageDetail = `Storage: ${name}${fallbackReason ? ` (fallback: ${fallbackReason})` : ""}. ` +
    (persisted ? "The browser keeps this storage persistently." : "The browser may clear this storage under pressure.");
  const vaultName = vault?.name ?? "Browser vault";
  const spike: { core: typeof core; store: NoteStore; fallbackReason: string | null; persisted: boolean; sync?: WebSync; reread?: () => void } =
    { core, store, fallbackReason, persisted };
  const host = browserHost(core, store, () => { syncStore.sync()?.notifyWrite(); meshStore.mesh()?.notifyWrite(); }, {},
    () => syncStore.sync() ?? meshStore.mesh(),
    directory?.id ?? vault?.id ?? store.name, !!directory && !canWriteDirectory, snapshots);
  const conflicts = conflictStore(() => host.listConflicts());
  Object.defineProperty(spike, "sync", { get: () => syncStore.sync() ?? undefined, enumerable: true });
  Object.defineProperty(spike, "mesh", { get: () => meshStore.mesh() ?? undefined, enumerable: true });
  Object.defineProperty(spike, "host", { value: host, enumerable: true });
  // Only the notebook's own storage: a stand-in for it has other files.
  const meshVault: MeshVault | null = vault && store.kind === vault.store
    ? { id: vault.id, kind: vault.store, name: store.name } : null;
  if (meshVault) Object.assign(host, meshVersions, { share: meshShare });
  const statePrefix = vault ? `${vault.id}-` : "vault-";
  const way = wayStore(statePrefix);
  const syncStart = createStarter<SyncSettings, WebSync>({
    async load() {
      const saved = way.get() === "server" ? await loadSyncConfig(statePrefix) : null;
      return way.get() === "server" ? saved : null;
    },
    current: () => syncStore.sync(),
    create: (saved) => new WebSync(saved, workerRunner({
      kind: store.kind === "memory" ? "opfs" : store.kind, vault: store.name, state: `${statePrefix}${saved.vault_id}`,
      maxFileBytes: DEFAULT_MAX_FILE_BYTES, secrets: statePrefix,
    }), rotationTiming(location.search), (signal) => way.hold("server", signal)),
    set: (sync) => syncStore.set(sync),
    start: (sync) => sync.start(),
    report: (problem) => syncStore.report(problem),
  });
  // Sync and conflict refresh are not needed for the first Explorer listing.
  // They start once the editor has painted; this keeps a slow server or a
  // large conflict history out of the path to a usable vault.
  const defer = (run: () => void) => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => run(), { timeout: 2000 });
    else window.setTimeout(run, 1200);
  };
  /** Runs the way that was chosen, here or in another tab, and ends the other. */
  const follow = () => {
    const now = way.get();
    if (now !== "server") syncStore.end();
    if (now !== "mesh") meshStore.pause();
    if (now === "server") {
      // An attempt from before the choice finds nothing to start.
      void syncStart.start().then((sync) => { if (!sync && way.get() === "server") return syncStart.start(); });
    } else if (now === "mesh" && meshVault && "locks" in navigator) {
      void meshStore.start(meshVault, way).then(() => meshStore.start(meshVault, way)).catch(() => undefined);
    }
  };
  way.subscribe(follow);
  defer(() => { performance.mark("ff:vault:sync-start"); follow(); });
  defer(() => { performance.mark("ff:vault:conflicts-start"); void conflicts.refresh(); });
  root.render(
    <SyncedEditor host={host} subtitle={vaultName} initialSettings={setup ? "sync" : undefined} vaultKey={vault?.id ?? directory?.id ?? `spike-${store.kind}`}
      externalVault={!!directory} vaultLocation={directory ? directory.name : vault?.location}
      vaultSwitcher={vault || directory ? webVaultHost(vaults, undefined, core, vault ?? undefined) : undefined}
      status={(context) => (
        spike.reread = context.reread,
        <WebSyncPill host={host} reread={context.reread} conflicts={conflicts} />
      )}
      settings={(context) => [
        { id: "vault", name: "Vault", icon: "folder" as const, render: () => <VaultSettings vault={vault} detail={storageDetail}
          host={host} directory={directory} canWrite={!directory || canWriteDirectory} /> },
        {
          id: "sync", name: "Sync", icon: "sync",
          render: () => <SyncSettingsView host={host} conflicts={conflicts}
            open={(path) => void context.openPath(path)} busy={context.busy} canWrite={context.capabilities.write} refreshFiles={context.refreshFiles} reread={context.reread}
            statePrefix={statePrefix} syncStart={syncStart} setup={setup} meshVault={meshVault} vaultName={vaultName} way={way} />,
        },
        {
          id: "safety", name: t("safety.title", "Safety"), icon: "shield" as const,
          render: () => <SafetySettings host={host} onRecentlyDeleted={context.openTrash}
            persistence={persistence} />,
        },
      ]} />,
  );
  // Test hooks for the automated checks; the UI above is the primary path.
  Object.assign(window, { pkmSpike: spike });
  performance.mark("ff:vault:rendered");
  options.onReady?.();
}
