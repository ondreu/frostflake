import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor";
import { SettingsProvider } from "../../../packages/ui/src/settings";
import { Welcome } from "../../../packages/ui/src/welcome";
import { RecoveryPanel } from "./recovery-panel";
import { SyncSettings, SyncStatusPill } from "./sync-panel";
import { tauriHost } from "./tauri-host";
import { currentVault, tauriVaults, type VaultInfo } from "./tauri-vaults";
import { BatchPanel, SearchPanel } from "./vault-panel";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";

const root = createRoot(document.getElementById("root")!);

/** The editor for the open vault. */
function App({ vault }: { vault: VaultInfo }) {
  return (
  <Editor host={tauriHost} subtitle={vault.writable ? vault.name : `${vault.name} · read-only`}
    status={(context) => <SyncStatusPill note={context.note} open={context.openPath} />}
    settings={(context) => [{
      id: "sync", name: "Sync", icon: "sync",
      render: () => <SyncSettings open={context.openPath} busy={context.busy} canWrite={context.capabilities.write}
        refreshFiles={context.refreshFiles} />,
    }]}
    panels={(context) => (
    <>
      {context.capabilities.search && <SearchPanel open={context.openPath} busy={context.busy} />}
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
// over with it, so nothing from the screen before lingers.
void currentVault().then((vault) => root.render(vault
  ? <App vault={vault} />
  : <SettingsProvider><Welcome host={tauriVaults} onOpened={() => window.location.reload()} /></SettingsProvider>));
