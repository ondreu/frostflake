import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import fixture from "../../../scripts/fixtures/web_fixture.json";
import { Editor } from "../../../packages/ui/src/editor.tsx";
import { ConflictReview, conflictStore, reviewLabel, useConflicts, type ConflictStore } from "../../../packages/ui/src/conflict-review.tsx";
import type { NoteHost } from "../../../packages/ui/src/host.ts";
import { SettingsProvider, useSettings } from "../../../packages/ui/src/settings.tsx";
import { ServerAddDevice, ServerDevices, SyncSetup } from "../../../packages/ui/src/sync-setup.tsx";
import { SyncPill } from "../../../packages/ui/src/shell.tsx";
import { SyncRules } from "../../../packages/ui/src/sync-rules.tsx";
import { Welcome } from "../../../packages/ui/src/welcome.tsx";
import { t } from "../../../packages/ui/src/i18n.ts";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";
import { browserHost } from "./browser-host.ts";
import { loadCore } from "./core.ts";
import { openStore, type NoteStore } from "./storage.ts";
import { webVaultHost } from "./vault-host.ts";
import { VaultList, type BrowserVault } from "./vaults.ts";
import { WebSync, workerRunner, DEFAULT_MAX_FILE_BYTES, rotationTiming, type SyncSettings, type SyncStatus } from "./sync.ts";
import { loadSyncConfig, loadSyncPublicConfig, saveSyncConfig } from "./server-config.ts";
import { createStarter, type SyncStarter } from "./sync-start.ts";
import { webSetupHost } from "./setup-host.ts";

type SyncFieldName = "server" | "vault_id" | "device" | "token" | "key";
const syncFields = (): { name: SyncFieldName; label: string; hint: string; secret?: boolean; placeholder?: string }[] => [
  { name: "server", label: t("web.sync.field.server.label"), hint: t("web.sync.field.server.hint"), placeholder: t("web.sync.field.server.placeholder") },
  { name: "vault_id", label: t("web.sync.field.vaultId.label"), hint: t("web.sync.field.vaultId.hint") },
  { name: "device", label: t("web.sync.field.device.label"), hint: t("web.sync.field.device.hint"), placeholder: t("web.sync.field.device.placeholder") },
  { name: "token", label: t("web.sync.field.token.label"), hint: t("web.sync.field.token.hint"), secret: true },
  { name: "key", label: t("web.sync.field.key.label"), hint: t("web.sync.field.key.hint"), secret: true },
];

/** Why the settings cannot start sync, in words; null when they can. */
function syncProblem(settings: SyncSettings): string | null {
  const missing = syncFields().filter((field) => !settings[field.name].trim()).map((field) => field.label.toLowerCase());
  if (missing.length) return t("web.sync.problem.missing", { fields: missing.join(", ") });
  if (!/^https?:\/\/\S+$/i.test(settings.server.trim())) return t("web.sync.problem.serverScheme");
  if (!/^[0-9a-f]{64}$/i.test(settings.key.trim())) return t("web.sync.problem.keyShape");
  return null;
}

const syncStates = (): Record<SyncStatus["state"], string> => ({
  starting: t("web.sync.state.starting"), syncing: t("web.sync.state.syncing"), idle: t("web.sync.state.idle"),
  retrying: t("web.sync.state.retrying"), stopped: t("web.sync.state.stopped"),
});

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
      next.subscribe(() => { status = next.current(); emit(); });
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
  return <Editor {...props} syncChanges={status ? status.pulled + status.pushed : undefined} />;
}

function syncSummary(status: SyncStatus): string {
  if (status.other_tab) return t("web.sync.otherTab");
  return syncStates()[status.state] ?? status.state;
}

/** The top-bar pill: synced or not, and the error when there is one. */
function WebSyncPill({ note, open, conflicts }: {
  note: { path: string } | undefined; open: (path: string) => Promise<void>;
  conflicts: ConflictStore;
}) {
  const status = useWebSync();
  const copies = useConflicts(conflicts);
  const seen = useRef<{ pulled: number; sequence: number } | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  useEffect(() => {
    if (!status) return;
    const before = seen.current;
    seen.current = { pulled: status.pulled, sequence: status.server_sequence };
    // The file list reloads from the applied-write marker in SyncedEditor;
    // this only refreshes conflict copies, which can appear on any round.
    if (!before || before.sequence !== status.server_sequence) void conflicts.refresh();
    if (before && status.pulled > before.pulled && noteRef.current) void open(noteRef.current.path);
  }, [status, open, conflicts]);
  if (!status) return null;
  const trouble = status.state === "retrying" || status.state === "stopped" || Boolean(status.last_error);
  const tone = trouble || copies.length ? "trouble"
    : status.other_tab || (status.state === "idle" && !status.pending) ? "ok" : "busy";
  const label = copies.length && !trouble ? reviewLabel(copies.length) : syncSummary(status);
  return <SyncPill tone={tone} label={label} detail={status.last_error || undefined} state={status.state} />;
}

/** Settings → Sync: a form, then the state in words. */
/** Settings → Vault: which vault is open, where it is kept, and the way back to the list. */
function VaultSettings({ vault, detail }: { vault: BrowserVault | null; detail: string }) {
  return (
    <section className="vault-settings-view" aria-label={t("web.vault.label")}>
      <h3>{vault?.name ?? t("web.vault.browserVault")}</h3>
      <p className="instruction">{detail}</p>
      {vault && (
        <button type="button" className="secondary" onClick={() => location.assign(location.pathname)}>
          {t("web.vault.switch")}
        </button>
      )}
    </section>
  );
}

function SyncSettingsView({ host, conflicts, open, busy, refreshFiles, statePrefix, syncStart }: {
  host: NoteHost; conflicts: ConflictStore; open: (path: string) => void; busy: boolean;
  refreshFiles: () => void;
  /** The sync state's name, before the server's vault ID. */
  statePrefix: string;
  /** Starts (and reports a failure to start) the one sync session. */
  syncStart: SyncStarter<WebSync>;
}) {
  const { close } = useSettings();
  const [settings, setSettings] = useState<SyncSettings>({ server: "", vault_id: "", device: t("web.sync.field.device.placeholder"), token: "", key: "" });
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
  async function startSaved() {
    const sync = await syncStart.start();
    if (!sync) return;
    setConfigured(true);
    setMessage("");
  }
  const setupHost = useMemo(() => webSetupHost(statePrefix, () => { void startSaved(); }), [statePrefix, syncStart]);
  useEffect(() => {
    if (!configured || syncStore.sync()) return;
    let live = true;
    void syncStart.start().then((sync) => { if (live && sync) setConfigured(true); });
    return () => { live = false; };
  }, [configured, syncStart]);
  async function start() {
    const trimmed = Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, value.trim()])) as SyncSettings;
    const problem = syncProblem(trimmed);
    if (problem) {
      setMessage(problem);
      return;
    }
    try {
      await saveSyncConfig(statePrefix, trimmed);
      const sync = await syncStart.start();
      if (!sync) {
        setMessage(syncStart.problem() ?? t("web.sync.couldNotStart"));
        return;
      }
      setConfigured(true);
      setMessage("");
    } catch (error) {
      setMessage(t("web.sync.couldNotStartError", { error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return (
    <div className="sync-settings-view">
        <SyncRules host={host} onSaved={refreshFiles} />
      {problem && <p className="sync-start-problem" role="alert">{problem}</p>}
      {status || syncStore.sync() ? (
        <>
          <p className="sync-summary" role="status" data-state={status?.state ?? "starting"} data-pending={status?.pending ?? 0}>
            {status ? syncSummary(status) : syncStates().starting}
            {status?.last_error ? `: ${status.last_error}` : ""}
          </p>
          {status && (
            <dl className="sync-details">
              <dt>{t("web.sync.thisDevice")}</dt><dd>{status.device}</dd>
              <dt>{t("web.sync.waitingToSend")}</dt><dd>{status.pending}</dd>
              <dt>{t("web.sync.received")}</dt><dd>{status.pulled}</dd>
              <dt>{t("web.sync.sent")}</dt><dd>{status.pushed}</dd>
            </dl>
          )}
          {configured && <ServerAddDevice host={setupHost} onAdded={() => setDevicesRefresh((value) => value + 1)} />}
          {configured && <ServerDevices host={setupHost} refreshKey={devicesRefresh} />}
        </>
      ) : !loaded ? (
        <p className="sync-summary" role="status">{t("web.sync.loading")}</p>
      ) : (
        <>
        <SyncSetup host={setupHost} onStarted={() => { void startSaved(); }} />
        <form className="sync-form" onSubmit={(event) => { event.preventDefault(); void start(); }}>
          {syncFields().map((field) => (
            <label key={field.name}>
              {field.label}
              <input type={field.secret ? "password" : field.name === "server" ? "url" : "text"} name={field.name}
                autoComplete="off" spellCheck={false} placeholder={field.placeholder} value={settings[field.name]}
                onChange={(event) => setSettings({ ...settings, [field.name]: event.currentTarget.value })} />
              <small>{field.hint}</small>
            </label>
          ))}
          <button type="submit">{t("web.sync.start")}</button>
        </form>
        </>
      )}
      {message && <p role="alert">{message}</p>}
      <ConflictReview host={host} store={conflicts} canWrite busy={busy}
        open={(path) => { close(); open(path); }} onChanged={refreshFiles} />
    </div>
  );
}

/** Synthetic data for trying the app; the notes appear in the file explorer. */
function SampleData({ store, refresh, busy }: { store: NoteStore; refresh: () => void; busy: boolean }) {
  const [status, setStatus] = useState("");
  async function importFixture() {
    try {
      for (const [path, text] of Object.entries(fixture.files)) await store.put(path, new TextEncoder().encode(text));
      refresh();
      setStatus(t("web.sample.imported"));
    } catch (error) {
      setStatus(t("web.sample.importFailed", { error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return (
    <section className="notes" aria-labelledby="sample-heading">
      <h2 id="sample-heading" className="cap">{t("web.sample.heading")}</h2>
      <button type="button" className="secondary" disabled={busy} onClick={() => void importFixture()}>
        {t("web.sample.import")}
      </button>
      <p role="status">{status}</p>
    </section>
  );
}

const root = createRoot(document.getElementById("root")!);

/** Shows the welcome screen, or the vault the address names. */
async function start() {
  const core = await loadCore();
  const params = new URLSearchParams(location.search);
  const vaults = new VaultList(localStorage);
  // `?store=` opens the spike's store, for the automated checks.
  const legacy = params.get("store");
  const vault = legacy === null ? vaults.touch(params.get("vault") ?? "") : null;
  if (legacy === null && !vault) {
    root.render(
      <SettingsProvider>
        <Welcome host={webVaultHost(vaults, () => core.presets(), undefined, core)} onOpened={() => {}} />
      </SettingsProvider>,
    );
    return;
  }
  const { store, fallbackReason } = vault
    ? await openStore(core, vault.store, vault.location)
    : await openStore(core, legacy);
  if (vault) document.title = `${vault.name}${t("web.title.suffix")}`;
  const persisted = (await navigator.storage?.persisted?.()) ?? false;
  const name = store.kind === "opfs" ? "OPFS" : "IndexedDB";
  // The sidebar header carries the vault's name; where the notes are kept
  // (and why, when the primary storage was unavailable) is a Settings detail.
  const storageDetail = t("web.storage.detail", { name, fallback: fallbackReason ? t("web.storage.fallback", { reason: fallbackReason }) : "" }) +
    (persisted ? t("web.storage.persisted") : t("web.storage.notPersisted"));
  const vaultName = vault?.name ?? t("web.vault.browserVault");
  const spike: { core: typeof core; store: NoteStore; fallbackReason: string | null; persisted: boolean; sync?: WebSync } =
    { core, store, fallbackReason, persisted };
  const host = browserHost(core, store, () => syncStore.sync()?.notifyWrite(), {}, () => syncStore.sync());
  const conflicts = conflictStore(() => host.listConflicts());
  void conflicts.refresh();
  Object.defineProperty(spike, "sync", { get: () => syncStore.sync() ?? undefined, enumerable: true });
  Object.defineProperty(spike, "host", { value: host, enumerable: true });
  const statePrefix = vault ? `${vault.id}-` : "vault-";
  const syncStart = createStarter<SyncSettings, WebSync>({
    load: () => loadSyncConfig(statePrefix),
    current: () => syncStore.sync(),
    create: (saved) => new WebSync(saved, workerRunner({
      kind: store.kind === "memory" ? "opfs" : store.kind, vault: store.name, state: `${statePrefix}${saved.vault_id}`,
      maxFileBytes: DEFAULT_MAX_FILE_BYTES, secrets: statePrefix,
    }), rotationTiming(location.search)),
    set: (sync) => syncStore.set(sync),
    start: (sync) => sync.start(),
    report: (problem) => syncStore.report(problem),
  });
  void syncStart.start();
  root.render(
    <SyncedEditor host={host} subtitle={vaultName}
      sidebar={(context) => <SampleData store={store} refresh={context.refreshFiles} busy={context.busy} />}
      status={(context) => (
        <WebSyncPill note={context.note} open={context.openPath} conflicts={conflicts} />
      )}
      settings={(context) => [
        { id: "vault", name: t("web.settings.vault.name"), icon: "folder" as const, render: () => <VaultSettings vault={vault} detail={storageDetail} /> },
        {
          id: "sync", name: t("web.settings.sync.name"), icon: "sync",
          render: () => <SyncSettingsView host={host} conflicts={conflicts}
            open={(path) => void context.openPath(path)} busy={context.busy} refreshFiles={context.refreshFiles}
            statePrefix={statePrefix} syncStart={syncStart} />,
        },
      ]} />,
  );
  // Test hooks for the automated checks; the UI above is the primary path.
  Object.assign(window, { pkmSpike: spike });
}

try {
  await start();
} catch (error) {
  root.render(
    <main>
      <h1>{t("app.name")}</h1>
      <p role="alert">{t("web.noStorage")}{String(error)}</p>
    </main>,
  );
}
