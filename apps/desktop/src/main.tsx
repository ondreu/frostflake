import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor";
import { SettingsProvider } from "../../../packages/ui/src/settings";
import { Welcome } from "../../../packages/ui/src/welcome";
import { RecoveryPanel } from "./recovery-panel";
import { SyncSettings, SyncStatusPill, useSyncChanges } from "./sync-panel";
import { tauriHost } from "./tauri-host";
import { listenForSharedText } from "./share";
import { listenForFileDrop } from "./drop";
import { appPlatform, closeVault, currentVault, mobileVaults, tauriVaults, type VaultInfo } from "./tauri-vaults";
import { WindowBar } from "./window-bar";
import { BatchPanel, SearchPanel } from "./vault-panel";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";

const root = createRoot(document.getElementById("root")!);

/** Settings → Vault: where the open vault is, and a way to another one. */
function VaultSettings({ vault }: { vault: VaultInfo }) {
  return (
    <section className="vault-settings-view" aria-label="Vault">
      <h3>{vault.name}</h3>
      <p className="instruction"><code>{vault.path}</code></p>
      <p className="instruction">
        {vault.writable
          ? "Notes in this vault can be edited here."
          : "This folder comes from another app, so it opens read-only."}
      </p>
      <button type="button" className="secondary"
        onClick={() => void closeVault().then(() => window.location.reload())}>
        Switch vault…
      </button>
      <p className="instruction">Sync for this vault stops until you open it again.</p>
    </section>
  );
}

/** The editor for the open vault. */
function App({ vault, mobile }: { vault: VaultInfo; mobile: boolean }) {
  const syncChanges = useSyncChanges();
  return (
  <Editor host={tauriHost} subtitle={vault.name} vaultKey={vault.id ?? vault.path} vaultLocation={vault.path}
    vaultSwitcher={mobile ? mobileVaults : tauriVaults} onVaultOpened={() => window.location.reload()}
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
        refreshFiles={context.refreshFiles} />,
    }]}
    panels={(context) => (
    <>
      {context.capabilities.batch && (
        <BatchPanel queue={context.queue} setQueue={context.setQueue} note={context.note}
          busy={context.busy} setBusy={context.setBusy} review={context.setRecoveryId} />
      )}
      {context.capabilities.recover && (
        <RecoveryPanel selected={context.recoveryId} select={context.setRecoveryId} />
      )}
    </>
  )} />
  );
}

// Without an open vault the welcome screen opens one; the page then starts
// over with it, so nothing from the screen before lingers. Mobile uses the
// app-storage host (no folder picker); desktop keeps the system picker.
void Promise.all([currentVault(), appPlatform()]).then(([vault, platform]) => root.render(vault
  ? <App vault={vault} mobile={platform.mobile} />
  : <SettingsProvider>{!platform.mobile && <WindowBar />}<Welcome host={platform.mobile ? mobileVaults : tauriVaults} onOpened={() => window.location.reload()} /></SettingsProvider>));
