import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import fixture from "../../../scripts/fixtures/web_fixture.json";
import { Editor } from "../../../packages/ui/src/editor.tsx";
import { Icon } from "../../../packages/ui/src/icons.tsx";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import { browserHost } from "./browser-host.ts";
import { loadCore } from "./core.ts";
import { OpfsStore, openStore, type NoteStore } from "./storage.ts";
import { WebSync, workerRunner, DEFAULT_MAX_FILE_BYTES, type SyncSettings, type SyncStatus } from "./sync.ts";

const SYNC_FIELDS: { name: keyof SyncSettings; label: string; hint: string; secret?: boolean; placeholder?: string }[] = [
  { name: "server", label: "Server address", hint: "The address of your sync server.", placeholder: "https://sync.example.com" },
  { name: "vault_id", label: "Vault ID", hint: "From the server's add-device step." },
  { name: "device", label: "Device name", hint: "How this browser appears to your other devices.", placeholder: "Browser" },
  { name: "token", label: "Device token", hint: "From the server's add-device step.", secret: true },
  { name: "key", label: "Vault key", hint: "The vault's 64-character key from one of your devices.", secret: true },
];

/** Why the settings cannot start sync, in words; null when they can. */
function syncProblem(settings: SyncSettings): string | null {
  const missing = SYNC_FIELDS.filter((field) => !settings[field.name].trim()).map((field) => field.label.toLowerCase());
  if (missing.length) return `Enter the ${missing.join(", ")}.`;
  if (!/^https?:\/\/\S+$/i.test(settings.server.trim())) return "The server address starts with https:// (or http:// on this computer).";
  if (!/^[0-9a-f]{64}$/i.test(settings.key.trim())) return "The vault key is 64 characters, digits and the letters a to f.";
  return null;
}

const SYNC_STATES: Record<SyncStatus["state"], string> = {
  starting: "Starting…", syncing: "Syncing…", idle: "Up to date", retrying: "Offline, retrying", stopped: "Stopped",
};

/** Sync with a server: a form, then the state in words. */
function SyncPanel({ store, onStart }: { store: NoteStore; onStart: (sync: WebSync) => void }) {
  const [settings, setSettings] = useState<SyncSettings>({ server: "", vault_id: "", device: "Browser", token: "", key: "" });
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [message, setMessage] = useState("");
  if (!(store instanceof OpfsStore)) {
    return <section className="vault-panel"><h2>Sync</h2><p>Sync needs this browser's private file storage (OPFS), which it does not offer here.</p></section>;
  }
  async function start() {
    const trimmed = Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, value.trim()])) as SyncSettings;
    const problem = syncProblem(trimmed);
    if (problem) {
      setMessage(problem);
      return;
    }
    try {
      const sync = new WebSync(trimmed, workerRunner({
        vault: (store as OpfsStore).name, state: `vault-${trimmed.vault_id}`, maxFileBytes: DEFAULT_MAX_FILE_BYTES,
      }));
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
          {status.other_tab ? "Another tab is syncing this vault" : SYNC_STATES[status.state] ?? status.state}
          {status.last_error ? `: ${status.last_error}` : ""}
        </p>
      ) : (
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
        </form>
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
      <h2 id="notes-heading" className="cap">Notes in this browser</h2>
      <button type="button" className="secondary" disabled={busy} onClick={() => void importFixture()}>
        Import synthetic fixture
      </button>
      <p role="status">{status}</p>
      <ul>
        {paths.map((path) => (
          <li key={path}>
            <button type="button" className="row" title={path} disabled={busy} onClick={() => void open(path)}>
              <Icon name="file" /><span>{path}</span>
            </button>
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
  const host = browserHost(core, store, () => spike.sync?.notifyWrite());
  root.render(
    <Editor host={host} subtitle={subtitle}
      sidebar={(context) => <NotesPanel store={store} open={context.openPath} busy={context.busy} />}
      panels={() => <SyncPanel store={store} onStart={(sync) => (spike.sync = sync)} />} />,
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
