import { useEffect, useState, useSyncExternalStore } from "react";
import { foldUnchanged, reviewLabel, type ConflictStore } from "./conflicts";
import { errorMessage, type ComparedLine, type ConflictComparison, type ConflictCopy, type NoteHost } from "./host";

export { conflictStore, reviewLabel, type ConflictStore } from "./conflicts";

// Conflict copies under review: the note beside the copy, line by line,
// and what to keep. The version not kept goes to `Conflicts/Resolved/`, a
// visible folder that syncs like any other, so a review never loses text;
// copies there are not counted. Shared by every app.

export const useConflicts = (store: ConflictStore) => useSyncExternalStore(store.subscribe, store.get);

function Comparison({ lines }: { lines: ComparedLine[] }) {
  if (!lines.some((line) => line.side !== "same")) {
    return <p className="instruction">The copy has the same text as the note.</p>;
  }
  return (
    <ol className="compare" aria-label="Differences">
      {foldUnchanged(lines).map((row, index) => row.kind === "gap" ? (
        <li key={index} className="compare-gap">{row.count === 1 ? "1 unchanged line" : `${row.count} unchanged lines`}</li>
      ) : (
        <li key={index} className={`compare-${row.line.side}`}>
          {row.line.side !== "same" && (
            <span className="compare-side">{row.line.side === "note" ? "Note" : "Copy"}</span>
          )}
          <span className="compare-text">{row.line.text || " "}</span>
        </li>
      ))}
    </ol>
  );
}

function Review({ host, conflict, canWrite, busy, open, onResolved }: {
  host: NoteHost; conflict: ConflictCopy; canWrite: boolean; busy: boolean;
  open: (path: string) => void; onResolved: (message: string) => void;
}) {
  const [comparison, setComparison] = useState<ConflictComparison | null>(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const load = () => host.compareConflict(conflict.copy).then(setComparison, (error) => setMessage(errorMessage(error)));
  useEffect(() => { void load(); }, [conflict.copy]);

  async function resolve(keep: "note" | "copy" | "restore") {
    if (!comparison) return;
    setWorking(true);
    setMessage("");
    try {
      const { resolved_to } = await host.resolveConflict(
        conflict.copy, comparison.copy_revision, keep, keep === "restore" ? undefined : comparison.note_revision ?? undefined);
      onResolved(keep === "note"
        ? `Kept ${conflict.note}. The copy's version is in ${resolved_to}.`
        : keep === "copy"
          ? `${conflict.note} now has the copy's version. Its previous version is in ${resolved_to}.`
          : `Restored ${conflict.note} from the copy.`);
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind === "conflict") {
        setMessage("The note or the copy changed since they were compared. Here they are again.");
        await load();
      } else {
        setMessage(errorMessage(error));
      }
    } finally {
      setWorking(false);
    }
  }

  const disabled = busy || working || !comparison || !canWrite;
  return (
    <div className="conflict-review">
      {comparison === null && !message && <p className="instruction">Comparing…</p>}
      {comparison && (!comparison.text
        ? <p className="notice">These files are not text, so they are not compared here. Open both to compare them.</p>
        : comparison.lines === null
          ? <p className="notice">These files are too long to compare here. Open both to compare them.</p>
          : <Comparison lines={comparison.lines} />)}
      <div className="conflict-actions">
        {comparison?.note_revision != null ? (
          <>
            <button type="button" disabled={disabled} onClick={() => void resolve("note")}>Keep the note</button>
            <button type="button" className="secondary" disabled={disabled}
              onClick={() => void resolve("copy")}>Use the copy</button>
          </>
        ) : comparison && (
          <>
            <button type="button" disabled={disabled} onClick={() => void resolve("restore")}>Restore as the note</button>
            <button type="button" className="secondary" disabled={disabled} onClick={() => void resolve("note")}>
              Move to Conflicts/Resolved
            </button>
          </>
        )}
        <button type="button" className="secondary" disabled={busy} onClick={() => open(conflict.copy)}>Open the copy</button>
        {conflict.note_exists && (
          <button type="button" className="secondary" disabled={busy} onClick={() => open(conflict.note)}>Open the note</button>
        )}
      </div>
      {!canWrite && <p className="instruction">This app opened the vault read-only, so nothing can be changed here.</p>}
      {message && <p role="alert">{message}</p>}
    </div>
  );
}

/**
 * Settings → Sync, "Changes to review": each conflict copy with its note,
 * compared on request, and what to keep. To merge by hand, edit the note,
 * then keep it.
 */
export function ConflictReview({ host, store, canWrite, busy, open, onChanged }: {
  host: NoteHost; store: ConflictStore; canWrite: boolean; busy: boolean; open: (path: string) => void;
  /** After a copy is resolved, so the file explorer can drop it. */
  onChanged?: () => void;
}) {
  const copies = useConflicts(store);
  const [selected, setSelected] = useState<string | null>(null);
  const [done, setDone] = useState("");
  if (copies.length === 0) return done ? <p role="status">{done}</p> : null;
  return (
    <section className="conflicts" aria-labelledby="conflicts-heading">
      <h3 id="conflicts-heading">{reviewLabel(copies.length).replace(/^./, (c) => c.toUpperCase())}</h3>
      <p>
        Two devices changed the same words at the same time. The note keeps one version and a copy keeps the
        other. Compare them and choose what stays; to combine them, edit the note, then keep it. The version
        not kept is moved to Conflicts/Resolved, so nothing is deleted.
      </p>
      {done && <p role="status">{done}</p>}
      <ul className="sync-conflicts">
        {copies.map((conflict) => (
          <li key={conflict.copy}>
            <button type="button" className="conflict-name" aria-expanded={selected === conflict.copy}
              onClick={() => setSelected(selected === conflict.copy ? null : conflict.copy)}>
              <span>{conflict.note_exists ? conflict.note : `${conflict.note} (no longer exists)`}</span>
              <small>{conflict.copy}</small>
            </button>
            {selected === conflict.copy && (
              <Review host={host} conflict={conflict} canWrite={canWrite} busy={busy} open={open}
                onResolved={(message) => {
                  setDone(message);
                  setSelected(null);
                  void store.refresh();
                  onChanged?.();
                }} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
