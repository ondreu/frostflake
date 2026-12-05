import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent, type SyntheticEvent } from "react";
import { createRoot } from "react-dom/client";
import { byteRange, visibleSource, type Selection } from "./selection";
import { Batch, Search, errorMessage } from "./workflow";
import "./style.css";

type Snapshot = { path: string; source: string; revision: string };
type CommandError = { kind: "conflict"; current_revision: string } | { kind: "failed"; message: string };

function App() {
  const [canWrite, setCanWrite] = useState(false);
  const [canApplyBatch, setCanApplyBatch] = useState(false);
  const [path, setPath] = useState("");
  const [note, setNote] = useState<Snapshot>();
  const [selection, setSelection] = useState<Selection>();
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    void invoke<boolean>("can_write").then(setCanWrite, (error) => setStatus(errorMessage(error)));
    void invoke<boolean>("can_apply_batch").then(setCanApplyBatch, (error) => setStatus(errorMessage(error)));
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
    await openPath(path);
  }

  async function openPath(notePath: string) {
    if (busy) return;
    if (notePath !== note?.path && replacement && !window.confirm("Zahodit návrh náhrady a otevřít jinou poznámku?")) return;
    setPath(notePath);
    await loadNote(notePath);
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
      <Search open={openPath} />
      {canApplyBatch && <Batch />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
