import { useEffect, useState, type FormEvent, type ReactNode, type SyntheticEvent } from "react";
import { errorMessage, type Capabilities, type NoteHost, type Snapshot } from "./host";
import { byteRange, visibleSource, type Selection } from "./selection";
import { item, type DraftItem } from "./batch-item";

export type PanelContext = {
  capabilities: Capabilities;
  openPath: (path: string) => Promise<void>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  note: Snapshot | undefined;
  queue: DraftItem[];
  setQueue: (queue: DraftItem[]) => void;
  recoveryId: string | null;
  setRecoveryId: (id: string | null) => void;
};

export type EditorProps = {
  host: NoteHost;
  /** Shown under the title, for example the storage in use. */
  subtitle?: string;
  panels?: (context: PanelContext) => ReactNode;
};

export function Editor({ host, subtitle, panels }: EditorProps) {
  const [capabilities, setCapabilities] = useState<Capabilities>({
    write: false, batch: false, recover: false, search: false,
  });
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
    void host.capabilities().then(setCapabilities, (error) => setStatus(errorMessage(error)));
  }, [host]);
  const canWrite = capabilities.write;
  const canBatch = capabilities.batch;

  async function loadNote(notePath: string) {
    setBusy(true);
    try {
      const current = await host.readNote(notePath);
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
      const current = await host.editNote({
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
        {subtitle && <p className="subtitle">{subtitle}</p>}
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
      {panels?.({
        capabilities, openPath, busy, setBusy, note, queue, setQueue, recoveryId, setRecoveryId,
      })}
    </main>
  );
}

