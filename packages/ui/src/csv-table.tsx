import { useContext, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CsvCell, useCellMarkdown, useCellParts } from "./cell-markdown";
import { useCellSelection } from "./cell-selection";
import type { CellMark, Position } from "./cell-write";
import { unsavedText, useCsvSheet } from "./csv-sheet";
import { EmbedBar } from "./embed-frame";
import { FullScreen } from "./fullscreen";
import { amount } from "./grid-parity";
import { inPlaceCellEditable, selectsCell } from "./grid-tools";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth";
import type { NoteHost, Snapshot, TableEdit } from "./host";
import { t } from "./i18n";
import { PrintContext } from "./print-context";
import { PopMenu, pointBox, type MenuPoint, type PopItem } from "./pop-menu";
import type { PartsContext } from "./preview-parts";
import { EdgeAdd, LineHandle, lineItems, TableDock, useLineDrag, type Line } from "./table-parts";

// A CSV file or fence in a note: a table like any other, its cells edited in
// place, with the handles, menus and keys of a Markdown table. Formulas show
// their value; everything else (sorting, filtering, formulas, export) is in
// the Grid, one click away. Each edit is checked against the file (cell-write.ts).

const FIRST_ROWS = 10;
/** Beyond this the note would crawl; the Grid shows the rest. */
const MOST_ROWS = 200;

export function CsvTable({ host, note, canWrite, onNote, blockIndex, name, menu: fileItems = [], grid, openWorkbook, openPath }: {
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
  openPath: PartsContext["openPath"];
}) {
  const [cell, setCellState] = useState<Position & { before: string; mark: CellMark } | null>(null);
  /** The open menu: of a row, of a column, or of both for a cell. */
  const [menu, setMenu] = useState<{ row?: number; column?: number; at: MenuPoint } | null>(null);
  const [all, setAll] = useState(useContext(PrintContext) !== null);
  const [large, setLarge] = useState(false);
  const [status, setStatus] = useState("");
  const token = useRef(0);
  const caret = useRef(-1);
  const { rows, valueAt, problem, unsaved, writer } = useCsvSheet({ host, note, blockIndex, onNote, open: cell !== null });
  const inline = useCellMarkdown(host, rows);
  const parts = useCellParts(host, note.path, openPath);
  const change = (edit: TableEdit) => { if (rows) void writer.structure(edit, rows); };
  const drag = useLineDrag(change);
  const width = Math.max(1, ...(rows ?? []).map((row) => row.length));
  const shown = !rows ? 0 : all ? rows.length : Math.min(rows.length, FIRST_ROWS + 1);
  const seen = useMemo(() => (rows ?? []).slice(0, shown).map((row) => Array.from({ length: width }, (_, column) => row[column] ?? "")), [rows, shown, width]);
  const picked = useCellSelection({ rows: seen, columns: width, csv: true, canWrite,
    // Rows that are not shown are not written over.
    room: { rows: shown === rows?.length ? GRID_MAX_ROWS : shown, columns: GRID_MAX_COLUMNS },
    write: (cells) => writer.cells(cells, rows ?? []),
    open: (at) => { if (rows?.[at.row]?.[at.column]?.startsWith("=")) setLarge(true); else setCell(at); },
    undo: writer.canUndo() ? () => void writer.undo() : undefined, redo: writer.canRedo() ? () => void writer.redo() : undefined });

  const raw = (at: Position) => rows?.[at.row]?.[at.column] ?? "";
  /** Opens a cell, keeping what it held then: a change from elsewhere meanwhile is noticed. */
  function setCell(next: Position | null) { token.current += 1; setCellState(next && { ...next, before: raw(next), mark: writer.mark() }); }

  if (!rows) return problem
    ? <p className="notice" role="alert">{t("csv.unreadable", "This table cannot be shown: {reason}", { reason: problem })}</p>
    : <p className="att-pending" role="status" style={{ minHeight: 120 }}>{t("csv.loading", "Loading table…")}</p>;

  const body = Math.max(0, rows.length - 1);
  const complete = shown === rows.length;
  const formula = (at: Position) => raw(at).startsWith("=");
  const visible = rows.map((row, r) => row.map((text, c) => text.startsWith("=") ? valueAt(r, c) ?? "" : text));
  const numeric = Array.from({ length: width }, (_, column) => {
    const cells = visible.slice(1).map((row) => row[column] ?? "").filter((cell) => cell.trim());
    return cells.length > 0 && cells.every((cell) => amount(cell) !== null);
  });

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

  const plan = (edit: TableEdit) => () => change(edit);
  const handle = (kind: Line, index: number) => <LineHandle kind={kind} index={index} open={menu?.[kind] === index} drag={drag}
    onMenu={(at) => setMenu({ [kind]: index, at })} />;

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
          // Once each time a cell opens, also in one that kept the focus: its text is a new node then.
          if (!node || caret.current === opened) return;
          caret.current = opened;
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
    const computed = formula(at) ? valueAt(at.row, at.column) ?? raw(at) : null;
    const start = () => { if (computed !== null) setLarge(true); else setCell(at); };
    return <Tag key={at.column} className={align} {...picked.cell(at)} data-csv-cell={`${at.row}:${at.column}`} data-formula={computed !== null ? "" : undefined}
      title={computed !== null ? t("csv.formula", "{formula} – edit it in the Grid", { formula: raw(at) }) : undefined}
      tabIndex={canWrite ? 0 : -1} aria-label={canWrite ? t("csv.editCell", "Edit {cell}: {value}", { cell: label, value: computed ?? raw(at) }) : undefined}
      data-marked={menu && (menu.row === at.row) !== (menu.column === at.column) && (menu.row === undefined || menu.column === undefined) ? "" : undefined}
      data-drop={drag.target(at.row, at.column, Math.min(shown, rows!.length), width)}
      onClick={canWrite ? (event) => { if (!(event.target as HTMLElement).closest("a, button, summary, details")) start(); } : undefined}
      onContextMenu={canWrite && at.row < rows!.length ? (event) => {
        event.preventDefault(); event.stopPropagation();
        setMenu({ ...at, at: pointBox(event.clientX, event.clientY) });
      } : undefined}
      onKeyDown={canWrite ? (event: KeyboardEvent) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault(); event.stopPropagation();
          setMenu({ ...at, at: event.currentTarget.getBoundingClientRect() });
        }
      } : undefined}>
      {canWrite && at.row === 0 && handle("column", at.column)}
      {canWrite && at.row > 0 && at.row < rows!.length && at.column === 0 && handle("row", at.row)}
      <CsvCell raw={raw(at)} value={computed} inline={inline} ctx={parts} />
      {picked.grip(at)}
    </Tag>;
  }
  const line = (row: number) => <tr key={row}>{Array.from({ length: width }, (_, column) => cellView({ row, column }))}</tr>;

  // The open cell keeps its row, also a new one and one that is gone from the file.
  const lines = Array.from({ length: Math.max(0, shown - 1) }, (_, row) => row + 1);
  if (cell && cell.row >= Math.max(1, shown)) lines.push(cell.row);

  const label = name ?? t("csv.table", "CSV table");
  const adding = canWrite && complete;
  return <div className="note-table csv-table" data-csv-table={blockIndex ?? name} contentEditable={false}>
    {name && <div className="embed-head"><b>{name}</b><small>{t("csv.rows", "{count} rows", { count: body })}</small></div>}
    <EmbedBar name={label} className={name ? "" : "above"} items={fileItems}
      buttons={[{ label: t("table.openGrid", "Open in Grid"), icon: "table", text: t("table.grid", "Grid"), run: openWorkbook ? () => void writer.settled().then(openWorkbook) : () => setLarge(true) }]} />
    <div className="table-body" data-adding={adding ? "" : undefined}>
      <div className="u-table"><table {...picked.table}>
        <thead>{line(0)}</thead>
        <tbody>{lines.map(line)}</tbody>
      </table></div>
      {canWrite && <EdgeAdd row={complete ? () => setCell({ row: rows.length, column: 0 }) : undefined} column={plan({ op: "insert_column", column: width })} />}
    </div>
    {!complete && <button type="button" className="embed-more-rows" onClick={() => (rows.length > MOST_ROWS ? setLarge(true) : setAll(true))}>
      {rows.length > MOST_ROWS ? t("csv.allInGrid", "Open all {count} rows in the Grid", { count: body }) : t("csv.all", "Show all {count} rows", { count: body })}</button>}
    {problem && <p className="notice" role="alert">{problem}</p>}
    {unsaved.length > 0 && <div className="notice csv-unsaved" role="alert">
      <span>{unsaved.map((one) => <span key={`${one.at.row}:${one.at.column}`}>{unsavedText(one)}</span>)}</span>
      <button type="button" className="ghost" onClick={() => writer.dismiss()}>{t("csv.dismiss", "Dismiss")}</button>
    </div>}
    {menu && <PopMenu at={menu.at} label={t("grid.actions", "Cell actions")} onClose={() => setMenu(null)}
      items={[...(menu.row !== undefined && menu.column !== undefined ? [...picked.items({ row: menu.row, column: menu.column }), "-" as const] : []),
        ...lineItems(menu, { rows: rows.length, columns: width }, plan)]} />}
    {picked.bar}
    {canWrite && cell && <TableDock onRow={(at) => setMenu({ row: cell.row, at })} onColumn={(at) => setMenu({ column: cell.column, at })}
      onGrid={openWorkbook ? () => void writer.settled().then(openWorkbook) : () => setLarge(true)} />}
    {large && <FullScreen title={label} onClose={() => { setLarge(false); setStatus(""); }} edgeToEdge>
      {grid(setStatus)}
      <p className="sr-only" role="status">{status}</p>
    </FullScreen>}
  </div>;
}
