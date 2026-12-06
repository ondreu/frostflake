import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import fixture from "../../../scripts/fixtures/web_fixture.json";
import { Editor } from "../../desktop/src/editor.tsx";
import "../../desktop/src/style.css";
import { browserHost } from "./browser-host.ts";
import { loadCore } from "./core.ts";
import { OpfsStore, openStore, type NoteStore } from "./storage.ts";
import { OpfsSyncState, WebSync, syncHost, DEFAULT_MAX_FILE_BYTES, type SyncSettings, type SyncStatus } from "./sync.ts";

/** Provisional sync settings and status until the designed UI replaces it. */
function SyncPanel({ store, onStart }: { store: NoteStore; onStart: (sync: WebSync) => void }) {
  const [settings, setSettings] = useState("");
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [message, setMessage] = useState("");
  if (!(store instanceof OpfsStore)) {
    return <section className="vault-panel"><h2>Sync</h2><p>Sync needs OPFS in this browser.</p></section>;
  }
  async function start() {
    try {
      const parsed = JSON.parse(settings) as SyncSettings;
      const state = await OpfsSyncState.open(`vault-${parsed.vault_id}`);
      const sync = new WebSync(parsed, syncHost(store as OpfsStore, state, DEFAULT_MAX_FILE_BYTES));
      sync.subscribe(() => setStatus(sync.current()));
      sync.start();
      onStart(sync);
      setMessage("");
    } catch (error) {
      setMessage(`Sync could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return (
    <section className="vault-panel sync-panel" aria-labelledby="sync-heading">
      <h2 id="sync-heading">Sync</h2>
      {status ? (
        <p className="sync-state" role="status" data-state={status.state} data-pending={status.pending}>
          {status.other_tab ? "Another tab is syncing this vault" : status.state}
          {status.last_error ? `: ${status.last_error}` : ""}
        </p>
      ) : (
        <>
          <label>Settings (JSON: server, vault_id, device, token, key)
            <textarea className="sync-settings" value={settings} onChange={(event) => setSettings(event.target.value)} />
          </label>
          <button type="button" onClick={() => void start()}>Start sync</button>
        </>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}

function NotesPanel({ store, open, busy }: { store: NoteStore; open: (path: string) => Promise<void>; busy: boolean }) {
  const [paths, setPaths] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const refresh = () => store.list().then((all) => setPaths(all.filter((path) => path.endsWith(".md"))));
  useEffect(() => void refresh(), [store]);

  async function importFixture() {
    try {
      for (const [path, text] of Object.entries(fixture.files)) await store.put(path, new TextEncoder().encode(text));
      await refresh();
      setStatus("Imported the synthetic fixture.");
    } catch (error) {
      setStatus(`The fixture could not be stored: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return (
    <section className="notes" aria-labelledby="notes-heading">
      <h2 id="notes-heading">Notes in this browser</h2>
      <button type="button" className="secondary" disabled={busy} onClick={() => void importFixture()}>
        Import synthetic fixture
      </button>
      <p role="status">{status}</p>
      <ul>
        {paths.map((path) => (
          <li key={path}>
            <button type="button" className="secondary" disabled={busy} onClick={() => void open(path)}>{path}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const root = createRoot(document.getElementById("root")!);
try {
  const core = await loadCore();
  const { store, fallbackReason } = await openStore(core, new URLSearchParams(location.search).get("store"));
  const persisted = (await navigator.storage?.persisted?.()) ?? false;
  const name = store.kind === "opfs" ? "OPFS" : "IndexedDB";
  const subtitle = `Storage: ${name}${fallbackReason ? ` (fallback: ${fallbackReason})` : ""}. ` +
    (persisted ? "The browser keeps this storage persistently." : "The browser may clear this storage under pressure.");
  const spike: { core: typeof core; store: NoteStore; fallbackReason: string | null; persisted: boolean; sync?: WebSync } =
    { core, store, fallbackReason, persisted };
  const host = browserHost(store, () => spike.sync?.notifyWrite());
  root.render(
    <Editor host={host} subtitle={subtitle} panels={(context) => (
      <>
        <NotesPanel store={store} open={context.openPath} busy={context.busy} />
        <SyncPanel store={store} onStart={(sync) => (spike.sync = sync)} />
      </>
    )} />,
  );
  // Test hooks for the automated checks; the UI above is the primary path.
  Object.assign(window, { pkmSpike: spike });
} catch (error) {
  root.render(
    <main>
      <h1>Rust PKM</h1>
      <p role="alert">This browser does not allow local note storage here. {String(error)}</p>
    </main>,
  );
}
