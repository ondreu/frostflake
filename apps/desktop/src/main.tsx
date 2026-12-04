import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent, type SyntheticEvent } from "react";
import { createRoot } from "react-dom/client";
import { byteRange, visibleSource, type Selection } from "./selection";
import "./style.css";

type Snapshot = { path: string; source: string; revision: string };
type CommandError = { kind: "conflict"; current_revision: string } | { kind: "failed"; message: string };
type Citation = { path: string; revision: string; start_byte: number; end_byte: number; quote_sha256: string };
type SearchHit = { path: string; snippet: string; citation: Citation };
type SearchPage = { hits: SearchHit[]; next_cursor: string | null };

function errorMessage(error: unknown): string {
  const result = error as CommandError | null;
  if (result?.kind === "failed") return result.message;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "code" in error) return String(error.code);
  return String(error);
}

function App() {
  const [canWrite, setCanWrite] = useState(false);
  const [canBatch, setCanBatch] = useState(false);
  const [path, setPath] = useState("");
  const [note, setNote] = useState<Snapshot>();
  const [selection, setSelection] = useState<Selection>();
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [page, setPage] = useState<SearchPage>();
  const [batch, setBatch] = useState("");
  const [batchResult, setBatchResult] = useState("");

  useEffect(() => {
    void invoke<boolean>("can_write").then(setCanWrite, (error) => setStatus(errorMessage(error)));
    void invoke<boolean>("can_apply_batch").then(setCanBatch, (error) => setStatus(errorMessage(error)));
  }, []);

  async function loadNote(notePath: string) {
    setBusy(true);
    try {
      const current = await invoke<Snapshot>("read_note", { path: notePath });
      if (current.path !== note?.path) setReplacement("");
      setNote(current);
      setSelection(undefined);
      setConflict(false);
      setStatus("Poznámka načtena.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function openNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (path !== note?.path && replacement && !window.confirm("Zahodit návrh náhrady a otevřít jinou poznámku?")) return;
    await loadNote(path);
  }

  async function search(cursor?: string) {
    setBusy(true);
    try {
      setPage(await invoke<SearchPage>("search", { request: { query, folder: folder || null, cursor } }));
      setStatus("");
    } catch (error) {
      setPage(undefined);
      setStatus(errorMessage(error) === "cursor_expired"
        ? "Výsledky se změnily. Spusťte hledání znovu."
        : errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function openResult(hit: SearchHit) {
    if (hit.path !== note?.path && replacement && !window.confirm("Zahodit návrh náhrady a otevřít jinou poznámku?")) return;
    setBusy(true);
    try {
      const citation = await invoke<{ status: "valid" | "stale" }>("resolve_citation", { citation: hit.citation });
      if (citation.status === "stale") {
        setStatus("Citovaný text se změnil. Spusťte hledání znovu.");
        return;
      }
      setPath(hit.path);
      await loadNote(hit.path);
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function applyBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setBatchResult("");
    try {
      const request: unknown = JSON.parse(batch);
      const result = await invoke("apply_batch", { request });
      setBatchResult(JSON.stringify(result, null, 2));
      setStatus("Dávka vyhodnocena.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function select(event: SyntheticEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd } = event.currentTarget;
    setSelection({ start: selectionStart, end: selectionEnd });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note || !selection || !canSave) return;

    setBusy(true);
    try {
      const current = await invoke<Snapshot>("edit_note", {
        path: note.path,
        revision: note.revision,
        ...byteRange(note.source, selection),
        replacement,
      });
      setNote(current);
      setReplacement("");
      setSelection(undefined);
      setStatus("Změna uložena.");
    } catch (error) {
      const result = error as CommandError | null;
      if (result?.kind === "conflict") {
        setConflict(true);
        setStatus("Poznámka se změnila mimo editor. Načtěte aktuální verzi a znovu vyberte místo úpravy. Návrh náhrady zůstal zachován.");
      } else {
        setStatus(errorMessage(error));
      }
    } finally {
      setBusy(false);
    }
  }

  const source = note ? visibleSource(note.source) : "";
  const selectedText = selection ? source.slice(selection.start, selection.end) : "";
  const canSave = canWrite && selection && !busy && !conflict &&
    (selection.start !== selection.end || replacement.length > 0);

  return (
    <main>
      <header>
        <h1>Rust PKM</h1>
        <p>{canWrite ? "Testovací zápis povolen" : "Pouze pro čtení"}</p>
      </header>

      <form className="open-note" onSubmit={openNote}>
        <label>
          Cesta k poznámce ve vaultu
          <input required value={path} onChange={(event) => setPath(event.currentTarget.value)}
            placeholder="Deník/Dnes.md" disabled={busy} />
        </label>
        <button disabled={busy}>Otevřít</button>
      </form>

      <p className="status" role="status">{status}</p>

      <form className="open-note search-form" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <label>
          Hledat v poznámkách
          <input required value={query} onChange={(event) => { setQuery(event.currentTarget.value); setPage(undefined); }} disabled={busy} />
        </label>
        <label>
          Složka (volitelná)
          <input value={folder} onChange={(event) => { setFolder(event.currentTarget.value); setPage(undefined); }} disabled={busy} />
        </label>
        <button disabled={busy}>Hledat</button>
      </form>

      {page && (
        <section aria-label="Výsledky hledání" className="search-results">
          {page.hits.length === 0 && <p>Žádné výsledky.</p>}
          {page.hits.length > 0 && <ul>
            {page.hits.map((hit) => (
              <li key={hit.path + ":" + hit.citation.start_byte}>
                <button type="button" className="secondary" disabled={busy} onClick={() => void openResult(hit)}>{hit.path}</button>
                <p>{hit.snippet}</p>
              </li>
            ))}
          </ul>}
          {page.next_cursor && <button type="button" className="secondary" disabled={busy}
            onClick={() => void search(page.next_cursor ?? undefined)}>Další výsledky</button>}
        </section>
      )}

      {canBatch && <details className="batch">
        <summary>Dávkový zápis</summary>
        <form onSubmit={applyBatch}>
          <label>
            Požadavek dávky (JSON)
            <textarea required value={batch} onChange={(event) => setBatch(event.currentTarget.value)} disabled={busy} spellCheck={false} />
          </label>
          <button disabled={busy}>Odeslat dávku</button>
        </form>
        {batchResult && <pre aria-label="Výsledek dávky">{batchResult}</pre>}
      </details>}

      {note && (
        <section>
          <div className="note-header">
            <h2>{note.path}</h2>
            <button type="button" className="secondary" disabled={busy}
              onClick={() => void loadNote(note.path)}>Načíst aktuální verzi</button>
          </div>
          <div className={canWrite ? "editor with-replacement" : "editor"}>
            <label>
              Markdown
              <textarea key={note.path + ":" + note.revision} value={source}
                readOnly spellCheck={false} onSelect={select} onClick={select} onKeyUp={select} />
            </label>
            {canWrite && (
              <form className="replacement" onSubmit={save}>
                <p className="instruction">
                  {selection
                    ? selection.start === selection.end
                      ? "Text se vloží na pozici kurzoru."
                      : "Vybraný text"
                    : "V Markdownu vyberte text nebo umístěte kurzor."}
                </p>
                {selectedText && <pre className="selection">{selectedText}</pre>}
                <label>
                  Náhrada
                  <textarea value={replacement} onChange={(event) => setReplacement(event.currentTarget.value)}
                    disabled={busy} spellCheck={false} />
                </label>
                <button disabled={!canSave}>Uložit změnu</button>
              </form>
            )}
          </div>
        </section>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
