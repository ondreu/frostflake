import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor";
import { errorMessage, type Conventions } from "../../../packages/ui/src/host";
import { t } from "../../../packages/ui/src/i18n";
import { SettingsProvider } from "../../../packages/ui/src/settings";
import { Welcome } from "../../../packages/ui/src/welcome";

import { SyncSettings, SyncStatusPill, useSyncChanges } from "./sync-panel";
import { tauriHost } from "./tauri-host";
import { listenForSharedText } from "./share";
import { listenForFileDrop } from "./drop";
import { appPlatform, closeVault, currentVault, mobileVaults, setVaultWritable, tauriVaults, type VaultInfo } from "./tauri-vaults";
import { WindowBar } from "./window-bar";
import { BatchPanel, SearchPanel } from "./vault-panel";
import { RecoveryPanel } from "./recovery-panel";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";

const root = createRoot(document.getElementById("root")!);

/** Settings for a vault and its editing permission. */
function VaultSettings({ vault }: { vault: VaultInfo }) {
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conventions, setConventions] = useState<Conventions>();
  const [detectionError, setDetectionError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const external = vault.kind === "external";
  const settingLabel = vault.writable ? t("vault.disableEditing", "Disable editing") : t("vault.allowEditing", "Allow editing");

  useEffect(() => {
    if (!confirming) return;
    dialog.current?.showModal();
  }, [confirming]);
  useEffect(() => {
    if (!external) return;
    let live = true;
    tauriHost.detectConventions().then((found) => { if (live) setConventions(found); },
      (problem) => { if (live) setDetectionError(errorMessage(problem)); });
    return () => { live = false; };
  }, [external, vault.id]);

  async function changePermission() {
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
      <h3>{vault.name}</h3>
      <p className="instruction"><code>{vault.path}</code></p>
      <p className="instruction">{vault.writable ? t("vault.editable", "Notes in this vault can be edited here.")
        : t("vault.opensReadOnly", "This folder comes from another app, so it opens read-only.")}</p>
      <div className="vault-settings-actions">
        {external && vault.id && <button type="button" className="secondary" onClick={() => setConfirming(true)}>{settingLabel}</button>}
        <button type="button" className="secondary" onClick={() => void closeVault().then(() => {
          sessionStorage.setItem("pkm-welcome", "1");
          const next = new URL(location.href);
          next.searchParams.set("welcome", "1");
          location.assign(next);
        }, (problem) => setError(errorMessage(problem)))}>{t("vault.switchFromSettings", "Switch vault…")}</button>
      </div>
      {!confirming && error && <p role="alert">{error}</p>}
      {external && <section className="vault-conventions" aria-label={t("vault.detectedConventions", "Detected in this vault")}>
        <h3>{t("vault.detectedConventions", "Detected in this vault")}</h3>
        {detectionError ? <p role="alert">{detectionError}</p> : conventions ? <>
          <dl>
            <dt>{t("vault.detectedDaily", "Daily notes")}</dt>
            <dd>{conventions.daily ? `${conventions.daily.folder || vault.name} · ${conventions.daily.date_format}` : t("vault.noDaily", "None detected")}</dd>
            <dt>{t("vault.detectedTasks", "Tasks")}</dt>
            <dd>{t("vault.detectedCheckboxes", "{count} checkboxes", { count: conventions.tasks.checkboxes })}</dd>
            <dt>{t("vault.detectedObjects", "Object types")}</dt>
            <dd>{conventions.object_candidates.map((candidate) => candidate.name).join(", ") || t("vault.noObjects", "None detected")}</dd>
          </dl>
          <p className="planned-feature">{t("vault.conventionsPlanned", "Apply detected conventions · Planned")}</p>
        </> : <p role="status">{t("vault.detecting", "Reading vault conventions…")}</p>}
      </section>}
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
function App({ vault, mobile, joining }: { vault: VaultInfo; mobile: boolean; joining: boolean }) {
  const syncChanges = useSyncChanges();
  return (
  <Editor host={tauriHost} subtitle={vault.name} vaultKey={vault.id ?? vault.path} vaultLocation={vault.path}
    vaultSwitcher={mobile ? mobileVaults : tauriVaults} onVaultOpened={() => window.location.reload()}
    externalVault={vault.kind === "external" && vault.id !== null} initialSettings={joining ? "sync" : undefined}
    nativeDesktop={!mobile} titleBar={mobile ? undefined : <WindowBar />}
    searchExtras={(context) => <SearchPanel open={context.openPath} busy={context.busy} />}
    syncChanges={syncChanges} syncedVault={syncChanges !== undefined}
    status={(context) => <SyncStatusPill note={context.note} open={context.openPath} />}
    onShare={listenForSharedText}
    onFileDrop={listenForFileDrop}
    settings={(context) => [{
      id: "vault", name: "Vault", icon: "folder",
      render: () => <VaultSettings vault={vault} />,
    }, {
      id: "sync", name: "Sync", icon: "sync",
      render: () => <SyncSettings open={context.openPath} busy={context.busy} canWrite={context.capabilities.write}
        refreshFiles={context.refreshFiles} joining={joining} />,
    }]}
    panels={(context) => <>
      {context.capabilities.batch && context.view === "source" && (
        <BatchPanel queue={context.queue} setQueue={context.setQueue} note={context.note}
          busy={context.busy} setBusy={context.setBusy} review={context.setRecoveryId} />
      )}
      {context.capabilities.recover && context.recoveryId && (
        <RecoveryPanel selected={context.recoveryId} select={context.setRecoveryId} />
      )}
    </>}
  />
  );
}

// Without an open vault the welcome screen opens one; the page then starts
// over with it, so nothing from the screen before lingers. Mobile uses the
// app-storage host (no folder picker); desktop keeps the system picker.
const url = new URL(location.href);
const joining = url.searchParams.get("setup") === "join";
const welcomeRequested = url.searchParams.get("welcome") === "1" || sessionStorage.getItem("pkm-welcome") === "1";
if (welcomeRequested) sessionStorage.removeItem("pkm-welcome");
if (joining || welcomeRequested) {
  url.searchParams.delete("setup");
  url.searchParams.delete("welcome");
  history.replaceState(history.state, "", url);
}
void Promise.all([currentVault(), appPlatform()]).then(async ([current, platform]) => {
  let vault = current;
  // Open the most recent vault at launch; the welcome screen is for none.
  if (!vault && !platform.mobile && !joining && !welcomeRequested) {
    try {
      const known = await tauriVaults.listVaults();
      if (known[0]) {
        await tauriVaults.openFolder(known[0].location);
        vault = await currentVault();
      }
    } catch { /* fall through to the welcome screen */ }
  }
  root.render(vault
  ? <App vault={vault} mobile={platform.mobile} joining={joining} />
  : <SettingsProvider>{!platform.mobile && <WindowBar />}
    <Welcome host={platform.mobile ? mobileVaults : tauriVaults} onOpened={(intent) => {
      if (intent === "join") {
        const next = new URL(location.href);
        next.searchParams.set("setup", "join");
        location.assign(next);
      } else location.reload();
    }} />
  </SettingsProvider>);
});
