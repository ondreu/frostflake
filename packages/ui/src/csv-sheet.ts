import { useEffect, useRef, useState } from "react";
import { CellConflict, CellWriter, type Unsaved } from "./cell-write";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import { fileValues } from "./sheet-book";

/** The rows of a CSV file or block, what its formulas come to, and the writer that saves changes to it. */
export function useCsvSheet({ host, note, blockIndex, onNote, open }: {
  host: NoteHost; note: Snapshot; blockIndex?: number;
  /** A newer version of the file, and where this table's block is in it. */
  onNote: (note: Snapshot, blockIndex: number | undefined, written: boolean, followed?: string[]) => void;
  /** While a cell is open the table stays as it was opened: what is typed is checked against that version, not written into whatever stands there now. */
  open: boolean;
}) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [computed, setComputed] = useState<{ rows: string[][]; values: (string | null)[][] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const adopted = useRef(onNote);
  adopted.current = onNote;
  const [writer] = useState(() => new CellWriter(host, { note, blockIndex }, {
    show: (change) => setRows((now) => now && change(now)),
    saved: (place, written, followed) => adopted.current(place.note, place.blockIndex, written, followed),
    unsaved: setUnsaved,
  }));
  useEffect(() => {
    if (open) return;
    let live = true;
    const failed = (error: unknown) => { if (live) setProblem(errorMessage(error)); };
    const show = (next: string[][]) => { setProblem(null); writer.adopt({ note, blockIndex }); setRows(writer.over(next)); };
    if (blockIndex !== undefined) {
      host.csvBlock(note.source, blockIndex).then((next) => {
        if (!live) return;
        if ("error" in next.grid) { setProblem(next.grid.error); return; }
        show(next.grid.rows);
        setComputed({ rows: next.grid.rows, values: next.values });
      }, failed);
    } else {
      host.sheet(note.source).then(async (next) => {
        if (!live) return;
        if ("error" in next) { setProblem(next.error); return; }
        show(next.rows);
        const values = await fileValues(host, note.path, note.source, next.rows).catch((error: unknown) => ({ error: errorMessage(error) }));
        // Without values a formula shows as it is written.
        if (live && !("error" in values)) setComputed({ rows: next.rows, values: values.values });
      }, failed);
    }
    return () => { live = false; };
  }, [host, writer, note, blockIndex, open]);
  /** A formula's value, null for any other cell; not one computed for another formula that stood there before. */
  const valueAt = (row: number, column: number): string | null => {
    const raw = rows?.[row]?.[column];
    return raw?.startsWith("=") && computed?.rows[row]?.[column] === raw ? computed.values[row]?.[column] ?? null : null;
  };
  return { rows, computed, valueAt, problem, unsaved, writer };
}

/** What was not saved, where, and why. */
export function unsavedText({ at, value, error, undo, structure, count }: Unsaved): string {
  if (structure || count) {
    if (!(error instanceof CellConflict)) return t("csv.unsavedChange", "The change was not saved. {reason}", { reason: errorMessage(error) });
    return undo ? t("csv.undoChanged", "The table changed elsewhere, so the last change was not taken back.")
      : t("csv.changedElsewhere", "The table changed elsewhere, so your change was not saved. The latest version is shown.");
  }
  const cell = t("csv.cell", "Row {row}, column {column}", { row: at.row || t("csv.header", "header"), column: at.column + 1 });
  if (error instanceof CellConflict) return undo
    ? t("csv.undoConflict", "{cell}: it changed elsewhere, so it was not taken back.", { cell })
    : t("csv.conflict", "{cell}: it changed elsewhere, so “{value}” was not saved.", { cell, value });
  return t("csv.unsaved", "{cell}: “{value}” was not saved. {reason}", { cell, value, reason: errorMessage(error) });
}
