import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CellConflict, CellWriter, type CellMark, type Position, type Unsaved } from "./cell-write";
import { EmbedBar } from "./embed-frame";
import { FullScreen } from "./fullscreen";
import { inPlaceCellEditable, inferColumnType, selectsCell } from "./grid-tools";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import type { PopItem } from "./pop-menu";

// A CSV file or fence in a note: a table like any other, its cells edited in
// place. Formulas show their value; everything else (sorting, filtering,
// formulas, export) is in the Grid, one click away. Each edit is a one-cell
// write checked against the file (cell-write.ts).

const FIRST_ROWS = 10;
/** Beyond this the note would crawl; the Grid shows the rest. */
const MOST_ROWS = 200;

export function CsvTable({ host, note, canWrite, onNote, blockIndex, name, menu = [], grid, openWorkbook }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  /** A newer version of the file, and where this table's block is in it. */
  onNote: (note: Snapshot, blockIndex?: number) => void;
  blockIndex?: number;
  /** The file's name; none for a fence. */
  name?: string;
  menu?: PopItem[];
  /** The Grid itself, shown over the note. */
  grid: (onStatus: (status: string) => void) => ReactNode;
  /** Opens the table in the Grid's own tab instead, where it has one. */
  openWorkbook?: () => void;
}) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [values, setValues] = useState<(string | null)[][]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [cell, setCellState] = useState<Position & { before: string; mark: CellMark } | null>(null);
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const [all, setAll] = useState(false);
  const [large, setLarge] = useState(false);
  const [status, setStatus] = useState("");
  const token = useRef(0);
  const table = useRef<HTMLTableElement>(null);
  const adopted = useRef(onNote);
  adopted.current = onNote;
  const [writer] = useState(() => new CellWriter(host, { note, blockIndex }, {
    show: (change) => setRows((now) => now && change(now)),
    saved: (place) => adopted.current(place.note, place.blockIndex),
    unsaved: setUnsaved,
  }));
  // While a cell is open the table stays as it was opened: what is typed is
  // checked against that version, not written into whatever stands there now.
  const open = cell !== null;

  useEffect(() => {
    if (open) return;
    let live = true;
    const failed = (error: unknown) => { if (live) setProblem(errorMessage(error)); };
    if (blockIndex !== undefined) {
      host.csvBlock(note.source, blockIndex).then((next) => {
        if (!live) return;
        if ("error" in next.grid) { setProblem(next.grid.error); return; }
        setProblem(null);
        writer.adopt({ note, blockIndex });
        setRows(writer.over(next.grid.rows));
        setValues(next.values);
      }, failed);
    } else {
      host.sheet(note.source).then((next) => {
        if (!live) return;
        if ("error" in next) setProblem(next.error); else { setProblem(null); writer.adopt({ note, blockIndex }); setRows(writer.over(next.rows)); }
      }, failed);
      host.sheetFormulas(note.source).then((next) => { if (live && !("error" in next)) setValues(next.values); }, () => undefined);
    }
    return () => { live = false; };
  }, [host, writer, note, blockIndex, open]);

  if (!rows) return problem
    ? <p className="notice" role="alert">{t("csv.unreadable", "This table cannot be shown: {reason}", { reason: problem })}</p>
    : <p className="att-pending" role="status" style={{ minHeight: 120 }}>{t("csv.loading", "Loading table…")}</p>;

  const width = Math.max(1, ...rows.map((row) => row.length));
  const body = Math.max(0, rows.length - 1);
  const shown = all ? rows.length : Math.min(rows.length, FIRST_ROWS + 1);
  const complete = shown === rows.length;
  const raw = (at: Position) => rows[at.row]?.[at.column] ?? "";
  /** Opens a cell, keeping what it held then: a change from elsewhere meanwhile is noticed. */
  const setCell = (next: Position | null) => { token.current += 1; setCellState(next && { ...next, before: raw(next), mark: writer.mark() }); };
  const formula = (at: Position) => raw(at).startsWith("=");
  const visible = rows.map((row, r) => row.map((text, c) => text.startsWith("=") ? values[r]?.[c] ?? "" : text));
  const numeric = Array.from({ length: width }, (_, column) => inferColumnType(visible, column) === "number" && visible.slice(1).some((row) => row[column]?.trim()));

  /** What was not saved, where, and why. */
  function unsavedText({ at, value, error, undo }: Unsaved): string {
    const cell = t("csv.cell", "Row {row}, column {column}", { row: at.row || t("csv.header", "header"), column: at.column + 1 });
    if (error instanceof CellConflict) return undo
      ? t("csv.undoConflict", "{cell}: it changed elsewhere, so it was not taken back.", { cell })
      : t("csv.conflict", "{cell}: it changed elsewhere, so “{value}” was not saved.", { cell, value });
    return t("csv.unsaved", "{cell}: “{value}” was not saved. {reason}", { cell, value, reason: errorMessage(error) });
  }
  function move(at: Position, key: string, back: boolean) {
    let index = at.row * width + at.column + (key === "Tab" ? 1 : width) * (back ? -1 : 1);
    while (index >= 0 && index < rows!.length * width && formula({ row: Math.floor(index / width), column: index % width })) index += back ? -1 : 1;
    const next = { row: Math.floor(index / width), column: index % width };
    if (index < 0) return;
    if (next.row >= shown) {
      if (!complete) { if (rows!.length > MOST_ROWS) return; setAll(true); }
      else if (next.row > rows!.length) return;
    }
    setCell(next);
  }

  function cellView(at: Position) {
    const Tag = at.row === 0 ? "th" : "td";
    const label = t("csv.cell", "Row {row}, column {column}", { row: at.row || t("csv.header", "header"), column: at.column + 1 });
    const align = numeric[at.column] ? "num" : undefined;
    if (cell?.row === at.row && cell.column === at.column) {
      const opened = token.current;
      const { before, mark } = cell;
      const close = (element: HTMLElement) => {
        const next = element.textContent ?? "";
        setCell(null);
        if (next !== before) void writer.write(at, before, next, mark);
      };
      return <Tag key={at.column} className={align} aria-label={label} {...inPlaceCellEditable(true, canWrite)}
        ref={(node: HTMLTableCellElement | null) => {
          if (!node || document.activeElement === node) return;
          node.focus();
          window.getSelection()?.selectAllChildren(node);
          window.getSelection()?.collapseToEnd();
        }}
        onBlur={(event) => { if (opened === token.current) close(event.currentTarget); }}
        onKeyDown={(event: KeyboardEvent<HTMLTableCellElement>) => {
          event.stopPropagation();
          if (selectsCell(event)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            // The element stays for the closed cell, so what was typed is taken out of it here.
            event.currentTarget.textContent = before;
            setCell(null);
          }
          else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            close(event.currentTarget);
            move(at, event.key, event.shiftKey);
          }
        }}>{before}</Tag>;
    }
    const computed = formula(at) ? values[at.row]?.[at.column] ?? raw(at) : null;
    const start = () => { if (computed !== null) setLarge(true); else setCell(at); };
    return <Tag key={at.column} className={align} data-csv-cell={`${at.row}:${at.column}`} data-formula={computed !== null ? "" : undefined}
      title={computed !== null ? t("csv.formula", "{formula} – edit it in the Grid", { formula: raw(at) }) : undefined}
      tabIndex={canWrite ? 0 : undefined} aria-label={canWrite ? t("csv.editCell", "Edit {cell}: {value}", { cell: label, value: computed ?? raw(at) }) : undefined}
      onClick={canWrite ? start : undefined}
      onKeyDown={canWrite ? (event: KeyboardEvent) => {
        if (event.key === "Enter" || event.key === "F2") { event.preventDefault(); event.stopPropagation(); start(); }
        else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z" && writer.canUndo()) {
          event.preventDefault(); event.stopPropagation(); void writer.undo();
        }
      } : undefined}>{computed ?? raw(at)}</Tag>;
  }
  const line = (row: number) => <tr key={row}>{Array.from({ length: width }, (_, column) => cellView({ row, column }))}</tr>;

  // The open cell keeps its row, also a new one and one that is gone from the file.
  const lines = Array.from({ length: Math.max(0, shown - 1) }, (_, row) => row + 1);
  if (cell && cell.row >= Math.max(1, shown)) lines.push(cell.row);

  const label = name ?? t("csv.table", "CSV table");
  const adding = canWrite && complete;
  return <div className="note-table csv-table" data-csv-table={blockIndex ?? name} contentEditable={false}>
    {name && <div className="embed-head"><b>{name}</b><small>{t("csv.rows", "{count} rows", { count: body })}</small></div>}
    <EmbedBar name={label} className={name ? "" : "above"} items={menu}
      buttons={[{ label: t("table.openGrid", "Open in Grid"), icon: "table", text: t("table.grid", "Grid"), run: openWorkbook ? () => void writer.settled().then(openWorkbook) : () => setLarge(true) }]} />
    <div className="table-body" data-adding={adding ? "" : undefined}>
      <div className="u-table"><table ref={table}>
        <thead>{line(0)}</thead>
        <tbody>{lines.map(line)}</tbody>
      </table></div>
      {adding && <button type="button" className="table-edge-add row" aria-label={t("grid.addRow", "Add row")} title={t("grid.addRow", "Add row")}
        onClick={() => { setCell({ row: rows.length, column: 0 }); }}>+</button>}
    </div>
    {!complete && <button type="button" className="embed-more-rows" onClick={() => (rows.length > MOST_ROWS ? setLarge(true) : setAll(true))}>
      {rows.length > MOST_ROWS ? t("csv.allInGrid", "Open all {count} rows in the Grid", { count: body }) : t("csv.all", "Show all {count} rows", { count: body })}</button>}
    {problem && <p className="notice" role="alert">{problem}</p>}
    {unsaved.length > 0 && <div className="notice csv-unsaved" role="alert">
      <span>{unsaved.map((one) => <span key={`${one.at.row}:${one.at.column}`}>{unsavedText(one)}</span>)}</span>
      <button type="button" className="ghost" onClick={() => writer.dismiss()}>{t("csv.dismiss", "Dismiss")}</button>
    </div>}
    {large && <FullScreen title={label} onClose={() => { setLarge(false); setStatus(""); }} edgeToEdge>
      {grid(setStatus)}
      <p className="sr-only" role="status">{status}</p>
    </FullScreen>}
  </div>;
}
