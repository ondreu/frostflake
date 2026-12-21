import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { EmbedBar } from "./embed-frame";
import { FullScreen } from "./fullscreen";
import { inPlaceCellEditable, inferColumnType, selectsCell } from "./grid-tools";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import type { PopItem } from "./pop-menu";

// A CSV file or fence in a note: a table like any other, its cells edited in
// place. Formulas show their value; everything else (sorting, filtering,
// formulas, export) is in the Grid, one click away. Each edit is the Grid's
// own one-cell write, given as `save`.

type Position = { row: number; column: number };
type Save = (host: NoteHost, note: Snapshot, at: Position, value: string, blockIndex?: number) => Promise<Snapshot>;

const FIRST_ROWS = 10;
/** Beyond this the note would crawl; the Grid shows the rest. */
const MOST_ROWS = 200;

export function CsvTable({ host, note, canWrite, onNote, blockIndex, name, save, menu = [], grid }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  onNote: (note: Snapshot) => void;
  blockIndex?: number;
  /** The file's name; none for a fence. */
  name?: string;
  save: Save;
  menu?: PopItem[];
  /** The Grid itself, shown over the note. */
  grid: (onStatus: (status: string) => void) => ReactNode;
}) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [values, setValues] = useState<(string | null)[][]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [cell, setCellState] = useState<Position | null>(null);
  const [all, setAll] = useState(false);
  const [large, setLarge] = useState(false);
  const [status, setStatus] = useState("");
  const token = useRef(0);
  const table = useRef<HTMLTableElement>(null);
  const latest = useRef(note);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const done = useRef<{ at: Position; before: string; after: string }[]>([]);
  latest.current = note;

  useEffect(() => {
    let live = true;
    const failed = (error: unknown) => { if (live) setProblem(errorMessage(error)); };
    if (blockIndex !== undefined) {
      host.csvBlock(note.source, blockIndex).then((next) => {
        if (!live) return;
        if ("error" in next.grid) { setProblem(next.grid.error); return; }
        setRows(next.grid.rows);
        setValues(next.values);
      }, failed);
    } else {
      host.sheet(note.source).then((next) => {
        if (!live) return;
        if ("error" in next) setProblem(next.error); else setRows(next.rows);
      }, failed);
      host.sheetFormulas(note.source).then((next) => { if (live && !("error" in next)) setValues(next.values); }, () => undefined);
    }
    return () => { live = false; };
  }, [host, note.source, blockIndex]);

  const setCell = (next: Position | null) => { token.current += 1; setCellState(next); };
  if (!rows) return problem
    ? <p className="notice" role="alert">{t("csv.unreadable", "This table cannot be shown: {reason}", { reason: problem })}</p>
    : <p className="att-pending" role="status" style={{ minHeight: 120 }}>{t("csv.loading", "Loading table…")}</p>;

  const width = Math.max(1, ...rows.map((row) => row.length));
  const body = Math.max(0, rows.length - 1);
  const shown = all ? rows.length : Math.min(rows.length, FIRST_ROWS + 1);
  const complete = shown === rows.length;
  const raw = (at: Position) => rows[at.row]?.[at.column] ?? "";
  const formula = (at: Position) => raw(at).startsWith("=");
  const visible = rows.map((row, r) => row.map((text, c) => text.startsWith("=") ? values[r]?.[c] ?? "" : text));
  const numeric = Array.from({ length: width }, (_, column) => inferColumnType(visible, column) === "number" && visible.slice(1).some((row) => row[column]?.trim()));

  function write(at: Position, before: string, after: string, record: boolean) {
    setRows((now) => now && put(now, at, after));
    queue.current = queue.current.then(async () => {
      try {
        const saved = await save(host, latest.current, at, after, blockIndex);
        latest.current = saved;
        if (record) done.current.push({ at, before, after });
        setProblem(null);
        onNote(saved);
      } catch (error) {
        setRows((now) => now && put(now, at, before));
        setProblem(errorMessage(error));
      }
    });
  }
  function commit(at: Position, next: string) {
    if (next !== raw(at)) write(at, raw(at), next, true);
  }
  /** Takes back the last cell written here, unless the cell has changed since. */
  function undo() {
    const last = done.current.pop();
    if (last && raw(last.at) === last.after) write(last.at, last.after, last.before, false);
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
      const close = (element: HTMLElement) => { setCell(null); commit(at, element.textContent ?? ""); };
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
          if (event.key === "Escape") { event.preventDefault(); setCell(null); }
          else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            close(event.currentTarget);
            move(at, event.key, event.shiftKey);
          }
        }}>{raw(at)}</Tag>;
    }
    const computed = formula(at) ? values[at.row]?.[at.column] ?? raw(at) : null;
    const start = () => { if (computed !== null) setLarge(true); else setCell(at); };
    return <Tag key={at.column} className={align} data-csv-cell={`${at.row}:${at.column}`} data-formula={computed !== null ? "" : undefined}
      title={computed !== null ? t("csv.formula", "{formula} – edit it in the Grid", { formula: raw(at) }) : undefined}
      tabIndex={canWrite ? 0 : undefined} aria-label={canWrite ? t("csv.editCell", "Edit {cell}: {value}", { cell: label, value: computed ?? raw(at) }) : undefined}
      onClick={canWrite ? start : undefined}
      onKeyDown={canWrite ? (event: KeyboardEvent) => {
        if (event.key === "Enter" || event.key === "F2") { event.preventDefault(); event.stopPropagation(); start(); }
        else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z" && done.current.length) {
          event.preventDefault(); event.stopPropagation(); undo();
        }
      } : undefined}>{computed ?? raw(at)}</Tag>;
  }
  const line = (row: number) => <tr key={row}>{Array.from({ length: width }, (_, column) => cellView({ row, column }))}</tr>;

  const label = name ?? t("csv.table", "CSV table");
  const adding = canWrite && complete;
  return <div className="note-table csv-table" data-csv-table={blockIndex ?? name} contentEditable={false}>
    {name && <div className="embed-head"><b>{name}</b><small>{t("csv.rows", "{count} rows", { count: body })}</small></div>}
    <EmbedBar name={label} className={name ? "" : "above"} items={menu}
      buttons={[{ label: t("table.openGrid", "Open in Grid"), icon: "table", text: t("table.grid", "Grid"), run: () => setLarge(true) }]} />
    <div className="table-body" data-adding={adding ? "" : undefined}>
      <div className="u-table"><table ref={table}>
        <thead>{line(0)}</thead>
        <tbody>{Array.from({ length: Math.max(0, shown - 1) }, (_, row) => line(row + 1))}{complete && cell?.row === rows.length && line(rows.length)}</tbody>
      </table></div>
      {adding && <button type="button" className="table-edge-add row" aria-label={t("grid.addRow", "Add row")} title={t("grid.addRow", "Add row")}
        onClick={() => { setCell({ row: rows.length, column: 0 }); }}>+</button>}
    </div>
    {!complete && <button type="button" className="embed-more-rows" onClick={() => (rows.length > MOST_ROWS ? setLarge(true) : setAll(true))}>
      {rows.length > MOST_ROWS ? t("csv.allInGrid", "Open all {count} rows in the Grid", { count: body }) : t("csv.all", "Show all {count} rows", { count: body })}</button>}
    {problem && <p className="notice" role="alert">{problem}</p>}
    {large && <FullScreen title={label} onClose={() => { setLarge(false); setStatus(""); }} edgeToEdge>
      {grid(setStatus)}
      <p className="sr-only" role="status">{status}</p>
    </FullScreen>}
  </div>;
}

/** `rows` with one cell changed, grown as far as the cell needs. */
function put(rows: string[][], at: Position, value: string): string[][] {
  if (at.row >= rows.length && !value) return rows;
  const next = rows.map((row) => row);
  while (next.length <= at.row) next.push([]);
  const row = [...next[at.row]];
  while (row.length <= at.column) row.push("");
  row[at.column] = value;
  next[at.row] = row;
  return next;
}
