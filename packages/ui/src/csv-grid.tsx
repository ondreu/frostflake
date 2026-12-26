import { useCallback, useEffect, useMemo, useState } from "react";
import { tryFormula, type CellMark } from "./cell-write";
import { CsvCell, useCellMarkdown, useCellParts } from "./cell-markdown";
import { unsavedText, useCsvSheet } from "./csv-sheet";
import { EditMark } from "./edit-mark";
import { GridMenuItem, type GridPosition } from "./grid-controls";
import type { DraggedCells, NoteHost, Snapshot } from "./host";
import { t } from "./i18n";
import { MarkdownGrid } from "./markdown-grid";
import type { PartsContext } from "./preview-parts";
import { blockBook, fileBook } from "./sheet-book";
import { useSheetFiles } from "./sheet-files";

/** A CSV file, or a CSV block of a note, in the Grid that Markdown tables open in too. */
export default function CsvGrid({ host, note, canWrite, onNote, onStatus, blockIndex, onConvertBack, openPath }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  onNote: (note: Snapshot, blockIndex?: number) => void;
  onStatus?: (status: string) => void;
  /** Present when the grid is a `csv`/`tsv` fence in the note, not a file. */
  blockIndex?: number;
  onConvertBack?: () => void;
  openPath: PartsContext["openPath"];
}) {
  const [editing, setEditing] = useState(false);
  const [suggestions, setSuggestions] = useState({ paths: [] as string[], tags: [] as string[] });
  const saved = (next: Snapshot, index: number | undefined, written: boolean, followed: string[] = []) => {
    onNote(next, index);
    if (written) onStatus?.(followed.length ? t("csv.savedFollowed", "Saved. Formulas in {files} follow.", { files: followed.map((path) => path.slice(path.lastIndexOf("/") + 1)).join(", ") })
      : t("editor.saved", "Saved."));
  };
  const { rows, computed, problem, unsaved, writer } = useCsvSheet({ host, note, blockIndex, onNote: saved, open: editing });
  const inline = useCellMarkdown(host, rows);
  const parts = useCellParts(host, note.path, openPath);
  const files = useSheetFiles(host, (text) => onStatus?.(text));
  const [mark] = useState(() => new EditMark<CellMark>());
  const onEditing = useCallback((next: boolean) => {
    mark.editing(next, () => writer.mark());
    setEditing(next);
  }, [mark, writer]);
  useEffect(() => {
    let live = true;
    const paths = host.listPaths?.().catch(() => [] as string[]) ?? [];
    const tags = host.tagTree?.().then((tree) => tree.tags.map((tag) => tag.name)).catch(() => [] as string[]) ?? [];
    void Promise.all([paths, tags]).then(([paths, tags]) => { if (live) setSuggestions({ paths, tags }); });
    return () => { live = false; };
  }, [host]);
  const values = useMemo(() => rows?.map((row, r) => row.map((raw, c) =>
    raw.startsWith("=") && computed?.rows[r]?.[c] === raw ? computed.values[r]?.[c] ?? null : null)), [rows, computed]);
  const render = useCallback(({ row, column }: GridPosition) =>
    <CsvCell raw={rows?.[row]?.[column] ?? ""} value={values?.[row]?.[column]} inline={inline} ctx={parts} />, [rows, values, inline, parts]);

  if (!rows || !values) return problem
    ? <p className="notice" role="alert">{t("csv.unreadable", "This table cannot be shown: {reason}", { reason: problem })}</p>
    : <p className="att-pending" role="status">{t("csv.loading", "Loading table…")}</p>;

  const name = note.path.split("/").at(-1)!.replace(/\.(csv|md)$/i, "");
  async function exportXlsx() {
    const book = blockIndex === undefined ? await fileBook(host, note.path, rows!) : await blockBook(host, note.source, blockIndex);
    await files.exportXlsx(`${name}.xlsx`, book);
  }
  const write = (cells: { at: GridPosition; value: string }[], moved?: DraggedCells) => writer.cells(cells, rows, mark.current ?? undefined, moved).then(() => undefined);
  return <div className="csv-grid" data-csv-block={blockIndex}>
    {problem && <p className="notice" role="alert">{problem}</p>}
    {unsaved.length > 0 && <div className="notice csv-unsaved" role="alert">
      <span>{unsaved.map((one) => <span key={`${one.at.row}:${one.at.column}`}>{unsavedText(one)}</span>)}</span>
      <button type="button" className="ghost" onClick={() => writer.dismiss()}>{t("csv.dismiss", "Dismiss")}</button>
    </div>}
    <MarkdownGrid csv rows={rows} values={values} markdown="" canWrite={canWrite} render={render} onEditing={onEditing}
      edit={(at, value) => write([{ at, value }])} editCells={write}
      plan={canWrite ? (edit) => writer.structure(edit, rows) : undefined}
      undo={writer.canUndo() ? () => void writer.undo() : undefined} redo={writer.canRedo() ? () => void writer.redo() : undefined}
      preview={(at, formula) => tryFormula(host, { note, blockIndex }, at, formula)}
      notePaths={suggestions.paths} tags={suggestions.tags}
      onExportCsv={() => void files.exportCsv(`${name}.csv`, rows, values)}
      workbookActions={<>
        {host.sheetExchange && <GridMenuItem icon="download" onClick={() => void exportXlsx()}>{t("grid.exportXlsx", "Export XLSX")}</GridMenuItem>}
        {onConvertBack && canWrite && <GridMenuItem icon="table" data-convert-back onClick={onConvertBack}>
          {t("csv.toMarkdown", "Convert back to Markdown table")}</GridMenuItem>}
      </>} />
    {files.dialog}
  </div>;
}
