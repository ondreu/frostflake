import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor";
import { bootDone, bootFailed, bootReady } from "../../../packages/ui/src/boot-ui";
import { errorMessage } from "../../../packages/ui/src/host";
import { AtRestSection, checkingAtRest, type AtRestStatus } from "../../../packages/ui/src/at-rest";
import { TagRenameTool } from "../../../packages/ui/src/tag-rename-tool";
import { BackupGuidance } from "../../../packages/ui/src/backup-guidance";
import { VaultExport } from "../../../packages/ui/src/vault-export";
import { SafetySettings } from "../../../packages/ui/src/safety-settings";
import { t } from "../../../packages/ui/src/i18n";
import { setImportHost } from "../../../packages/ui/src/import-host";
import { openChatDisk } from "../../../packages/ui/src/ai-chat-disk";
import { SettingsProvider, useSettings } from "../../../packages/ui/src/settings";
import { Welcome } from "../../../packages/ui/src/welcome";
import { ConventionsPanel } from "../../../packages/ui/src/conventions-panel";
import { DefaultFolderSection } from "../../../packages/ui/src/vault-location";
import { SyncSettings, SyncStatusPill, tauriShare, useSyncChanges } from "./sync-panel";
import { allowNetwork, startPhoneShell } from "./phone-shell";
import { tauriSyncSetup } from "./tauri-sync-setup";
import { setupStart, type SetupStart } from "../../../packages/ui/src/sync-setup";
import type { WidgetNews } from "../../../packages/ui/src/tasks-widget";
import { tauriHost } from "./tauri-host";
import { collectCaptures, startPhoneNative, watchCaptures } from "./capture";
import { startReminders, tauriReminders } from "./reminders";
import { watchTasksWidget } from "./tasks-widget";
import { startUpdates } from "./tauri-updates";
import { offerMovements } from "./tauri-movements";
import { listenForFileDrop } from "./drop";
import { appPlatform, currentVault, mobileVaults, setVaultWritable, tauriVaults, vaultAtRest, type VaultInfo, phoneImportHost, tauriRestore } from "./tauri-vaults";
import { setRestoreHost } from "../../../packages/ui/src/restore-model.ts";
import { openLinksWith } from "../../../packages/ui/src/external-links.ts";
import { nativePaste } from "../../../packages/ui/src/menu-clipboard.ts";
import { setSystemLocale } from "../../../packages/ui/src/date-format.ts";
import { mayLeave } from "../../../packages/ui/src/open-files";
import { askBeforeClosing, WindowBar } from "./window-bar";
import { BatchPanel, SearchPanel } from "./vault-panel";
import { RecoveryPanel } from "./recovery-panel";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/phone.css";
import "../../../packages/ui/src/motion.css";
import "../../../packages/ui/src/movement.ts";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";

tauriHost.share = tauriShare;

void openChatDisk();
const root = createRoot(document.getElementById("root")!);

/** The host's read-only answer, loaded once when the vault settings open. */
function VaultAtRest({ vaultKey }: { vaultKey: string }) {
  const [status, setStatus] = useState<AtRestStatus>(checkingAtRest);
  useEffect(() => {
    let live = true;
    void vaultAtRest().then(
      (answer) => { if (live) setStatus(answer); },
      () => { if (live) setStatus({
        state: "unknown", method: "unavailable",
        reason: t("atRest.unavailable", "This device could not report its encryption state."),
      }); },
    );
    return () => { live = false; };
  }, []);
  return <AtRestSection status={status} vaultKey={vaultKey} />;
}

/** Settings for a vault and its editing permission. */
function VaultSettings({ vault }: { vault: VaultInfo }) {
  const [confirming, setConfirming] = useState(false);
  const { open } = useSettings();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const external = vault.kind === "external";
  const settingLabel = vault.writable ? t("vault.disableEditing", "Disable editing") : t("vault.allowEditing", "Allow editing");

  useEffect(() => {
    if (!confirming) return;
    dialog.current?.showModal();
  }, [confirming]);
  async function changePermission() {
    if (!await mayLeave()) return;
    setError("");
    setSaving(true);
    try {
      await setVaultWritable(!vault.writable);
      window.location.reload();
    } catch (problem) {
      setError(errorMessage(problem));
      setSaving(false);
    }
  }

  return (
    <section className="vault-settings-view" aria-label={t("vault.title", "Vault")}>
      <section className="vault-about">
        <h3>{vault.name}</h3>
        <p className="instruction"><code>{vault.path}</code></p>
        <p className="instruction">{vault.writable ? t("vault.editable", "Notes in this vault can be edited here.")
          : t("vault.opensReadOnly", "This folder comes from another app, so it opens read-only.")}</p>
        <div className="vault-settings-actions">
          {external && vault.id && <button type="button" className="secondary" onClick={() => setConfirming(true)}>{settingLabel}</button>}
          <button type="button" className="secondary" onClick={() => void mayLeave().then((leave) => leave ? tauriVaults.showWelcome!() : undefined).catch((problem) => setError(errorMessage(problem)))}>{t("vault.switchFromSettings", "Switch vault…")}</button>
        </div>
        {!confirming && error && <p role="alert">{error}</p>}
      </section>
      <VaultExport host={tauriHost} vaultName={vault.name} />
      <VaultAtRest vaultKey={vault.id ?? vault.path} />
      <TagRenameTool host={tauriHost} />
      <BackupGuidance onOpenKit={() => open("sync")} />
      {external && <ConventionsPanel host={tauriHost} canWrite={vault.writable} />}
      <DefaultFolderSection host={tauriVaults} />
      {confirming && <dialog ref={dialog} className="vault-permission" aria-label={settingLabel}
        onCancel={(event) => { if (saving) event.preventDefault(); }} onClose={() => setConfirming(false)}>
        <h3>{settingLabel}</h3>
        <p>{vault.writable ? t("vault.revokeConsequence", "Frostflake will reopen this vault read-only.")
          : t("vault.editConsequence", "Frostflake will edit files in this folder. Its folder structure stays in place.")}</p>
        {error && <p role="alert">{error}</p>}
        <div className="vault-settings-actions">
          <button type="button" autoFocus className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
          <button type="button" disabled={saving} onClick={() => void changePermission()}>{settingLabel}</button>
        </div>
      </dialog>}
    </section>
  );
}

/** The editor for the open vault. */
function App({ vault, mobile, setup, nativeChrome }: {
  vault: VaultInfo; mobile: boolean; setup?: SetupStart; nativeChrome: boolean;
}) {
  const syncChanges = useSyncChanges();
  useEffect(() => mobile ? undefined : askBeforeClosing(), [mobile]);
  const { id } = vault;
  const tasksWidget = useMemo(() => (heard: (news: WidgetNews) => void) => watchTasksWidget(id ?? "", mobile ? mobileVaults : tauriVaults, heard), [mobile, id]);
  return (
  <Editor host={tauriHost} subtitle={vault.name} vaultKey={vault.id ?? vault.path} vaultLocation={vault.path}
    vaultSwitcher={mobile ? mobileVaults : tauriVaults} onVaultOpened={() => window.location.reload()}
    externalVault={vault.kind === "external" && vault.id !== null} initialSettings={setup ? "sync" : undefined}
    nativeDesktop={!mobile} titleBar={mobile || nativeChrome ? undefined : <WindowBar />}
    searchExtras={(context) => <SearchPanel open={context.openPath} busy={context.busy} />}
    syncChanges={syncChanges} syncedVault={syncChanges !== undefined}
    status={(context) => <SyncStatusPill reread={context.reread} />}
    onCaptures={mobile ? watchCaptures : undefined} onTasksWidget={tasksWidget}
    onFileDrop={listenForFileDrop}
    settings={(context) => [{
      id: "vault", name: "Vault", icon: "folder",
      render: () => <VaultSettings vault={vault} />,
    }, {
      id: "sync", name: "Sync", icon: "sync", with: mobile ? [t("backgroundSync.on", "Sync while the app is closed")] : [],
      render: () => <SyncSettings notebook={vault.name} mobile={mobile} open={context.openPath} busy={context.busy} canWrite={context.capabilities.write}
        refreshFiles={context.refreshFiles} setup={setup} />,
    }, {
      id: "safety", name: t("safety.title", "Safety"), icon: "shield",
      render: () => <SafetySettings host={tauriHost} native onRecentlyDeleted={context.openTrash} />,
      notice: async () => Boolean((await tauriHost.backupStatus!()).notice),
    }]}
    attention={(context) => context.capabilities.recover && context.recoveryId && (
      <RecoveryPanel selected={context.recoveryId} select={context.setRecoveryId} />
    )}
    panels={(context) => context.capabilities.batch && context.view === "source" && (
      <BatchPanel queue={context.queue} setQueue={context.setQueue} note={context.note}
        busy={context.busy} setBusy={context.setBusy} review={context.setRecoveryId} />
    )}
  />
  );
}

// Without an open vault the welcome screen opens one; the page then starts
// over with it, so nothing from the screen before lingers. Mobile uses the
// app-storage host (no folder picker); desktop keeps the system picker.
const url = new URL(location.href);
const setup = setupStart(url.searchParams.get("setup"));
const welcomeRequested = url.searchParams.get("welcome") === "1" || sessionStorage.getItem("pkm-welcome") === "1";
if (welcomeRequested) sessionStorage.removeItem("pkm-welcome");
if (setup || welcomeRequested) {
  url.searchParams.delete("setup");
  url.searchParams.delete("welcome");
  history.replaceState(history.state, "", url);
}
// The system webview opens no window for a link of its own.
openLinksWith(document, (address) => tauriHost.openUrl(address));
nativePaste.current = () => invoke<boolean>("paste");
// The window has the same colour before the page is there, next time.
addEventListener("pkm-canvas", (event) => void invoke("remember_canvas", { color: (event as CustomEvent<string>).detail }).catch(() => undefined));
void Promise.all([currentVault(), appPlatform()]).then(async ([current, platform]) => {
  setSystemLocale(platform.date_locale);
  if (platform.mobile) setImportHost(phoneImportHost());
  setRestoreHost(tauriRestore(platform.mobile));
  tauriHost.reminders = tauriReminders(platform);
  let vault = current;
  if (platform.mobile) {
    // Android has no such command and keeps its own way to paste.
    nativePaste.current = null;
    startPhoneNative();
    startPhoneShell();
  }
  // Open the most recent vault at launch; the welcome screen is for none.
  if (!vault && !setup && !welcomeRequested) {
    try {
      const known = await tauriVaults.listVaults();
      if (known[0]) {
        await tauriVaults.openFolder(known[0].location);
        vault = await currentVault();
      }
    } catch { /* fall through to the welcome screen */ }
  }
  if (!vault && platform.mobile) void collectCaptures().catch(() => undefined);
  // Asked again for a notebook that syncs: the permission can be taken back, and older versions never asked.
  if (vault && platform.mobile) void tauriSyncSetup.state().then((sync) => { if (sync.mode !== "off") void allowNetwork(); }, () => undefined);
  root.render(vault
  ? <App vault={vault} mobile={platform.mobile} setup={setup}
      nativeChrome={platform.native_window_chrome} />
  : <SettingsProvider>{!platform.mobile && !platform.native_window_chrome && <WindowBar />}
    <Welcome host={platform.mobile ? mobileVaults : tauriVaults} onOpened={(intent) => {
      if (intent && intent !== "create") {
        const next = new URL(location.href);
        next.searchParams.set("setup", intent);
        location.assign(next);
      } else location.reload();
    }} />
  </SettingsProvider>);
  // From here on a click is for the app, also while the start screen fades.
  bootReady();
  requestAnimationFrame(() => requestAnimationFrame(() => bootDone(true)));
  // After the first picture: a new version is never worth a slower start.
  void startUpdates().catch(() => undefined);
  offerMovements();
  startReminders(platform.mobile);
}).catch(bootFailed);
