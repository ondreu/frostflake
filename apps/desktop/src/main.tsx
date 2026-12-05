import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent, type SyntheticEvent } from "react";
import { createRoot } from "react-dom/client";
import { byteRange, visibleSource, type Selection } from "./selection";
import { BatchPanel, SearchPanel, errorMessage, item, type DraftItem, type Snapshot } from "./vault-panel";
import { RecoveryPanel } from "./recovery-panel";
import "./style.css";

function App() {
  const [canWrite, setCanWrite] = useState(false);
  const [canBatch, setCanBatch] = useState(false);
  const [canRecover, setCanRecover] = useState(false);
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [queue, setQueue] = useState<DraftItem[]>([]);
  const [path, setPath] = useState("");
  const [note, setNote] = useState<Snapshot>();
  const [selection, setSelection] = useState<Selection>();
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    void invoke<boolean>("can_write").then(setCanWrite, (error) => setStatus(errorMessage(error)));
    void invoke<boolean>("can_recover").then(setCanRecover, (error) => setStatus(errorMessage(error)));
    void invoke<boolean>("can_batch").then(setCanBatch, (error) => setStatus(errorMessage(error)));
  }, []);

  async function loadNote(notePath: string) {
    setBusy(true);
    try {
      const current = await invoke<Snapshot>("read_note", { path: notePath });
      if (current.path !== note?.path) setReplacement("");
      setNote(current);
      setSelection(undefined);
      setConflict(false);
      setStatus("Note loaded.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function openPath(nextPath: string) {
    if (nextPath !== note?.path && replacement &&
      !window.confirm("Discard the draft replacement and open another note?")) return;
    setPath(nextPath);
    await loadNote(nextPath);
  }

  function enqueueEdit() {
    if (!note || !selection || !canSave || queue.length >= 6) return;
    const { startByte, endByte } = byteRange(note.source, selection);
    setQueue([...queue, item(note.path, {
      kind: "edit", expected_revision: note.revision,
      start_byte: startByte, end_byte: endByte, replacement,
    })]);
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
      if (current.recovery_id) setRecoveryId(current.recovery_id);
      setStatus("Change saved.");
    } catch (error) {
      const result = error as { kind?: string; recovery_id?: string } | null;
      if (result?.kind === "conflict") {
        setConflict(true);
        setStatus("The note changed outside this editor. Reload the latest version and select the range again. Your draft replacement is still available.");
      } else if (result?.kind === "recovery_required" && result.recovery_id) {
        setConflict(true);
        setRecoveryId(result.recovery_id);
        setStatus("Review the saved recovery versions before editing again.");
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
        <p>{canWrite ? "Test writes enabled" : "Read-only"}</p>
      </header>

      <form className="open-note" onSubmit={(event) => {
        event.preventDefault();
        void openPath(path);
      }}>
        <label>
          Note path in the vault
          <input required value={path} onChange={(event) => setPath(event.currentTarget.value)}
            placeholder="Daily/Today.md" disabled={busy} />
        </label>
        <button disabled={busy}>Open</button>
      </form>

      <p className="status" role="status">{status}</p>
      {recoveryId && <a href="#recovery">Review recovery record</a>}

      {note && (
        <section>
          <div className="note-header">
            <h2>{note.path}</h2>
            <button type="button" className="secondary" disabled={busy}
              onClick={() => void loadNote(note.path)}>Reload latest version</button>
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
                      ? "Text will be inserted at the cursor."
                      : "Selected text"
                    : "Select text or place the cursor in the Markdown source."}
                </p>
                {selectedText && <pre className="selection">{selectedText}</pre>}
                <label>
                  Replacement
                  <textarea value={replacement} onChange={(event) => setReplacement(event.currentTarget.value)}
                    disabled={busy} spellCheck={false} />
                </label>
                <div className="actions">
                  <button disabled={!canSave}>Save change</button>
                  {canBatch && (
                    <button type="button" className="secondary" disabled={!canSave || queue.length >= 6}
                      onClick={enqueueEdit}>Add edit to batch</button>
                  )}
                </div>
              </form>
            )}
          </div>
        </section>
      )}
      <SearchPanel open={openPath} busy={busy} />
      {canBatch && <BatchPanel queue={queue} setQueue={setQueue} note={note} busy={busy} setBusy={setBusy} review={setRecoveryId} />}
      {canRecover && <RecoveryPanel selected={recoveryId} select={setRecoveryId} />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
