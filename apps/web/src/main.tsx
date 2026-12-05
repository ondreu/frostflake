import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import fixture from "../../../scripts/fixtures/web_fixture.json";
import { Editor } from "../../desktop/src/editor.tsx";
import "../../desktop/src/style.css";
import { browserHost } from "./browser-host.ts";
import { loadCore } from "./core.ts";
import { openStore, type NoteStore } from "./storage.ts";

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
  const host = browserHost(store);
  root.render(
    <Editor host={host} subtitle={subtitle} panels={(context) => (
      <NotesPanel store={store} open={context.openPath} busy={context.busy} />
    )} />,
  );
  // Test hooks for the automated spike check; the UI above is the primary path.
  Object.assign(window, { pkmSpike: { core, store, fallbackReason, persisted } });
} catch (error) {
  root.render(
    <main>
      <h1>Rust PKM</h1>
      <p role="alert">This browser does not allow local note storage here. {String(error)}</p>
    </main>,
  );
}
