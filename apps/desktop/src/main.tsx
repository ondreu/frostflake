import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor";
import { RecoveryPanel } from "./recovery-panel";
import { SyncSettings, SyncStatusPill } from "./sync-panel";
import { tauriHost } from "./tauri-host";
import { BatchPanel, SearchPanel } from "./vault-panel";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";

createRoot(document.getElementById("root")!).render(
  <Editor host={tauriHost}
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
  )} />,
);
