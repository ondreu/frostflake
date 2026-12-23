import { useId, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { columnName, flattenCellText, GRID_COLUMN_WIDTH, gridDisplayShape, gridViewportColumns, gridViewportRows, isLongCell, needsCsvForFormula, popoutEditorRows, reachAfterScroll, suggestGrid, type GridReach } from "./grid";
import { GRID_TOOLS, gridStatusMessage, inferColumnType } from "./grid-tools";
import { clipboardCells, clipboardHtml, clipboardMarkdown, readGridClipboard } from "./grid-clipboard";
import { CellBar, closeMenu, csvText, GridMenu, GridMenuItem, downloadGrid, gridAddress, type CellBarHandle, type GridPosition } from "./grid-controls";
import { fillDownCells, fillSeriesCells } from "./grid-series";
import {
  applyConditionalFormatting, calculate, columnValues, displayedOrder, escapeCell, formatConditionalRule,
  gridCommand, inRange, joinCellComments, jumpEdge, jumpFocus, moveFocus, normalizeRange, onShownRows, pasteCells,
  rangeCells, rangeValues, shownRow, splitCellComments, toTsv, unescapeCell, usedBounds,
  type Bounds, type ConditionalFormat, type ConditionalOp, type FilterMode, type GridRange, type Position, type Stat,
} from "./grid-parity";
import type { TableEdit } from "./host";
import { cellEdge, followDrag, gapAt, landing } from "./drop-gap";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";

export type GridHandle = { flush: () => Promise<boolean> };

type Props = {
  rows: string[][];
  markdown: string;
  canWrite: boolean;
  render: (at: GridPosition) => ReactNode;
  edit: (at: GridPosition, value: string) => void | Promise<void>;
  csv?: boolean;
  handle?: Ref<GridHandle>;
  notePaths?: string[];
  tags?: string[];
  /** Writes a whole pasted block as one undoable edit. */
  editCells: (cells: { at: GridPosition; value: string }[]) => void | Promise<void>;
  plan?: (edit: TableEdit) => Promise<void>;
  undo?: () => void;
  redo?: () => void;
  /** Opens the table→CSV conversion dialog: Markdown tables cannot hold formulas. */
  onFormula?: () => void;
  workbookActions?: ReactNode;
  importAction?: { onClick: () => void; disabled: boolean };
};

/** The Markdown grid shows the same table as the note and edits it through the shared planners. */
export function MarkdownGrid({ rows, markdown, canWrite, csv, handle, render, edit, editCells, plan, undo, redo, onFormula,
  workbookActions, importAction, notePaths, tags }: Props) {
  const [at, setAt] = useState<GridPosition>({ row: 0, column: 0 });
  const [anchor, setAnchor] = useState<Position>({ row: 0, column: 0 });
  const [query, setQuery] = useState("");
  const [columnMenu, setColumnMenu] = useState<{ index: number; trigger: HTMLButtonElement } | null>(null);
  const [filterDraft, setFilterDraft] = useState({ all: false, mode: "contains" as FilterMode, query: "" });
  const columnPopover = useRef<HTMLDivElement>(null);
  const filterId = useId();

  const [filterColumn, setFilterColumn] = useState(-1);
  const [filterMode, setFilterMode] = useState<FilterMode>("contains");
  const [sort, setSort] = useState<{ column: number; direction: "ascending" | "descending" } | null>(null);
  const [freeze, setFreeze] = useState(false);
  const [status, setStatus] = useState("");
  const [formulaHint, setFormulaHint] = useState(false);
  const [converting, setConverting] = useState(false);
  const [rangeMode, setRangeMode] = useState(false);
  const [typed, setTyping] = useState<{ at: GridPosition; value: string; id: number; caret?: number } | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<number, number>>({});
  const [popout, setPopout] = useState<{ at: GridPosition; draft: string } | null>(null);
  const [conditionalOpen, setConditionalOpen] = useState(false);
  const [conditionalOp, setConditionalOp] = useState<ConditionalOp>(">");
  const [conditionalValue, setConditionalValue] = useState("1000");
  const [conditionalFormat, setConditionalFormat] = useState<ConditionalFormat>("bold");
  const typingId = useRef(0);
  const resizing = useRef<{ column: number; pointer: number; x: number; width: number } | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLTableCellElement>(null);
  const [viewport, setViewport] = useState({ width: 0, rows: 0 });
  const cellBar = useRef<CellBarHandle>(null);
  const movingFocus = useRef(false);
  const pendingEdit = useRef<Promise<boolean>>(Promise.resolve(true));
  const pendingClipboard = useRef<Promise<void>>(Promise.resolve());
  const lastEdits = useRef<{ at: GridPosition; draft: string; value: string }[]>([]);
  /** The gap a dragged row or column would land in, counted among the shown ones. */
  const [dropGap, setDropGap] = useState<{ kind: "row" | "column"; gap: number } | null>(null);
  const filling = useRef<GridRange | null>(null);
  /** The cell under the mouse while it drags a selection. */
  const dragged = useRef<GridPosition | null>(null);
  const actions = useRef<HTMLDetailsElement>(null);
  const wideActions = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const box = scroller.current;
    const sheet = table.current;
    const label = corner.current;
    if (!box || !sheet || !label) return;
    const measure = () => {
      const { width } = label.getBoundingClientRect();
      const body = sheet.tBodies[0]?.rows;
      const rowCount = body?.length ?? 0;
      const rowHeight = body?.[rowCount - 1]?.getBoundingClientRect().height ?? 0;
      // Use a trailing empty row as the growth height and retain any extra height in the populated rows.
      const fixedHeight = sheet.getBoundingClientRect().height - rowCount * rowHeight;
      const next = {
        width: box.clientWidth - width,
        rows: gridViewportRows(box.clientHeight - fixedHeight, rowHeight),
      };
      setViewport((current) => current.width === next.width && current.rows === next.rows ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);
  const width = csv ? rows.reduce((largest, line) => Math.max(largest, line.length), 0) : rows[0]?.length ?? 0;
  const toStored = csv ? (value: string) => value : escapeCell;
  const fromStored = csv ? (value: string) => value : unescapeCell;
  const viewActive = sort !== null || query.trim() !== "";
  const [reach, setReach] = useState<GridReach>({ row: 0, column: 0 });
  const display = gridDisplayShape(rows, viewActive, reach);
  const viewportColumns = viewActive ? 0 : gridViewportColumns(viewport.width, columnWidths);
  const shape = {
    rows: viewActive ? display.rows : Math.max(display.rows, viewport.rows),
    columns: Math.max(display.columns, width, viewportColumns),
  };
  const bounds = viewActive ? { ...usedBounds(rows), columns: shape.columns } : shape;
  const displayedWidths = Array.from({ length: shape.columns }, (_, column) => columnWidths[column] ?? GRID_COLUMN_WIDTH);
  const columnTotal = displayedWidths.reduce((total, width) => total + width, 0);
  const view = useMemo(() => ({
    sort,
    filter: query.trim() ? { column: filterColumn, mode: filterMode, query } : null,
  }), [sort, filterColumn, filterMode, query]);
  const shownRows = useMemo(() => displayedOrder(rows, view), [rows, view]);
  const shownNow = useRef<number[] | null>(null);
  shownNow.current = viewActive ? shownRows : null;
  // The view may hide the row that was active; nothing may be written to a row nobody sees.
  const activeRow = viewActive ? shownRow(shownRows, at.row) : at.row;
  const active = { row: Math.min(activeRow, Math.max(0, shape.rows - 1)), column: Math.min(at.column, Math.max(0, shape.columns - 1)) };
  // A draft belongs to the cell it was typed in and never shows in another one.
  const typing = typed && typed.at.row === active.row && typed.at.column === active.column ? typed : null;
  useEffect(() => {
    if (activeRow === at.row) return;
    setTyping(null);
    setAt({ row: activeRow, column: at.column });
    setAnchor({ row: activeRow, column: at.column });
  }, [activeRow, at]);
  const raw = rows[active.row]?.[active.column] ?? "";
  const input = fromStored(raw);
  // A sorted or filtered view shows rows out of order or not at all, so a range
  // over several rows could change rows nobody sees selected: it stays in one row.
  const selection = normalizeRange(viewActive && anchor.row !== active.row ? active : anchor, active);
  const multi = selection.bottom !== selection.top || selection.right !== selection.left;
  const values = multi ? rangeValues(rows, selection) : columnValues(rows, shownRows, active.column);
  const selectedValues = rangeValues(rows, selection);
  const sum = calculate(values, "sum");
  function restoreDraft(edits: typeof lastEdits.current) {
    if (edits.length !== 1 || lastEdits.current !== edits) return;
    const [cell] = edits;
    // The draft belongs to that cell alone: a view that hides it ends.
    if (shownNow.current && !shownNow.current.includes(cell.at.row)) { setSort(null); setQuery(""); }
    setAt(cell.at);
    setAnchor(cell.at);
    setTyping({ at: cell.at, value: cell.draft, id: ++typingId.current });
  }
  function trackEdit(run: () => void | Promise<void>) {
    const edits = lastEdits.current;
    const failed = () => { restoreDraft(edits); return false; };
    try { pendingEdit.current = Promise.resolve(run()).then(() => true, failed); }
    catch { pendingEdit.current = Promise.resolve(failed()); }
  }
  /** The rows on screen, top to bottom, as rows of the sheet. */
  const rowOrder = viewActive ? shownRows : Array.from({ length: shape.rows }, (_, index) => index);
  function dropMark(kind: "row" | "column", index: number): string | undefined {
    if (dropGap?.kind !== kind) return undefined;
    const edge = kind === "row" ? cellEdge(rowOrder.indexOf(index), rowOrder.length, dropGap.gap) : cellEdge(index, shape.columns, dropGap.gap);
    return edge ? `${kind}-${edge}` : undefined;
  }
  /** Follows a dragged row or column header; it lands where the line is, whatever cell the pointer is over. */
  function startMove(kind: "row" | "column", from: number) {
    // The empty rows and columns the Grid adds around the data are no place in it.
    const last = kind === "row" ? rowOrder.filter((index) => index < rows.length).length : Math.max(0, ...rows.map((each) => each.length));
    if (from >= (kind === "row" ? rows.length : last)) return;
    let to: number | null = null;
    followDrag({
      over: (x, y) => {
        const near = scroller.current?.getBoundingClientRect();
        if (!near || !table.current || x < near.left || x > near.right || y < near.top || y > near.bottom) { to = null; setDropGap(null); return false; }
        const heads = Array.from(table.current.querySelectorAll(`[data-${kind}-header]`), (each) => {
          const { left, right, top, bottom } = each.getBoundingClientRect();
          return kind === "row" ? { start: top, end: bottom } : { start: left, end: right };
        });
        let gap = Math.min(last, gapAt(heads, kind === "row" ? y : x));
        if (kind === "column") to = landing(from, gap);
        else {
          // The header row stays first.
          if (rowOrder[gap] === 0) gap += 1;
          const place = rowOrder.indexOf(from);
          const after = landing(place, gap);
          // A sorted or filtered view shows other neighbours: the row goes next to the one it was dropped on.
          to = after === null ? null : after < place ? landing(from, rowOrder[gap]) : landing(from, rowOrder[gap - 1] + 1);
          if (to !== null) to = Math.max(1, to);
        }
        setDropGap((shown) => to === null ? null : shown?.kind === kind && shown.gap === gap ? shown : { kind, gap });
        return true;
      },
      drop: () => {
        if (to === null) return;
        const target = to;
        lastEdits.current = [];
        trackEdit(() => plan?.({ op: kind === "row" ? "move_row" : "move_column", from, to: target }));
      },
      end: () => setDropGap(null),
    });
  }
  /** Cells changed by a rule pass after this edit, in existing editCells batches. */
  function conditionalCells(cells: { at: GridPosition; value: string }[]): { at: GridPosition; value: string }[] {
    if (csv || !cells.length) return cells;
    const hasRule = rows.some((row) => row.some((cell) => (cell ?? "").includes("%%cf")))
      || cells.some((cell) => cell.value.includes("%%cf"));
    if (!hasRule) return cells;
    const next = rows.map((row) => [...row]);
    for (const { at, value } of cells) {
      while (next.length <= at.row) next.push([]);
      if (!next[at.row]) next[at.row] = [];
      next[at.row]![at.column] = value;
    }
    const applied = applyConditionalFormatting(next);
    const merged = new Map<string, { at: GridPosition; value: string }>();
    for (const cell of cells) merged.set(`${cell.at.row}:${cell.at.column}`, cell);
    for (const changed of applied.changed) {
      merged.set(`${changed.row}:${changed.column}`, {
        at: { row: changed.row, column: changed.column }, value: applied.rows[changed.row]?.[changed.column] ?? "",
      });
    }
    for (const [key, cell] of merged) {
      const value = applied.rows[cell.at.row]?.[cell.at.column];
      if (value !== undefined) merged.set(key, { ...cell, value });
    }
    return [...merged.values()];
  }
  function commitCells(cells: { at: GridPosition; value: string }[]) {
    if (!canWrite || !cells.length) return;
    lastEdits.current = cells.map(({ at, value }) => ({ at, value, draft: fromStored(value) }));
    trackEdit(() => editCells(cells));
  }
  /** Writes a cell value already in Markdown storage form (pipes escaped). */
  function writeStored(at: GridPosition, stored: string, status?: string) {
    if (!canWrite) return;
    const cells = conditionalCells([{ at, value: stored }]);
    const single = cells.length === 1 && cells[0].at.row === at.row && cells[0].at.column === at.column && cells[0].value === stored;
    if (single) {
      lastEdits.current = [{ at, draft: fromStored(stored), value: stored }];
      trackEdit(() => edit(at, stored));
    } else commitCells(cells);
    if (status) setStatus(status);
  }
  function writeAt(at: GridPosition, value: string) {
    writeStored(at, toStored(value));
  }
  function write(value: string) {
    if (!canWrite) return;
    writeAt(active, csv ? value : flattenCellText(value));
  }
  function writeCells(cells: { at: GridPosition; value: string }[]) {
    if (!canWrite || !cells.length) return;
    commitCells(conditionalCells(cells));
  }
  function openPopout(at: GridPosition) {
    if (!canWrite) return;
    setPopout({ at, draft: fromStored(rows[at.row]?.[at.column] ?? "") });
    setTyping(null);
  }
  function commitPopout() {
    if (!popout) return;
    const at = popout.at;
    const value = csv ? popout.draft : flattenCellText(popout.draft);
    setPopout(null);
    setAt(at);
    writeAt(at, value);
  }
  function applyConditionalRule() {
    if (!canWrite) return;
    const range = { r1: selection.top, c1: selection.left, r2: selection.bottom, c2: selection.right };
    const comment = formatConditionalRule({ ...range, op: conditionalOp, value: conditionalValue.trim(), format: conditionalFormat });
    const at = { row: range.r1, column: range.c1 };
    const rawCell = rows[at.row]?.[at.column] ?? "";
    const { display, comments } = splitCellComments(rawCell);
    const body = comment.replace(/^%%/, "").replace(/%%$/, "");
    const nextRaw = joinCellComments(display, [...comments, body]);
    setConditionalOpen(false);
    writeStored(at, nextRaw, t("grid.cf.applied", "Conditional formatting applied."));
  }
  async function flush() {
    if (popout) commitPopout();
    else cellBar.current?.commit();
    await pendingClipboard.current;
    if (await pendingEdit.current) return true;
    restoreDraft(lastEdits.current);
    setStatus(t("grid.saveBeforeLeaving", "Could not save your edit. Review it before leaving this sheet."));
    return false;
  }
  useImperativeHandle(handle, () => ({ flush }));
  function requestConversion() {
    if (!onFormula || converting) return;
    setConverting(true);
    void flush().then((saved) => {
      if (saved) onFormula();
    }).finally(() => setConverting(false));
  }
  // An undo/redo changes the order again, so a message from the earlier action
  // (such as "Writing this order to the note.") must not linger (R9).
  function actUndo() { setStatus(""); undo?.(); }
  function actRedo() { setStatus(""); redo?.(); }
  function updateSelection(next: GridPosition, extend: boolean) {
    setFormulaHint(false);
    setTyping(null);
    setAt(next);
    setReach((current) => next.row > current.row || next.column > current.column
      ? { row: Math.max(current.row, next.row), column: Math.max(current.column, next.column) } : current);
    if (!extend) setAnchor(next);
  }
  function select(next: GridPosition, extend = false) {
    updateSelection(next, extend);
    movingFocus.current = true;
    table.current?.querySelector<HTMLElement>(`[data-grid-cell="${gridAddress(next)}"]`)?.focus();
    movingFocus.current = false;
  }
  /** Where a key leads, by the rows as they are shown. */
  function travel(from: GridPosition, key: string, shift: boolean, ctrl = false): GridPosition | null {
    const shown = viewActive ? shownRows.map((index) => rows[index] ?? []) : rows;
    const at = viewActive ? { row: Math.max(0, shownRows.indexOf(from.row)), column: from.column } : from;
    const limit = viewActive ? { rows: Math.max(1, shownRows.length), columns: shape.columns } : bounds;
    const page = Math.max(1, viewport.rows - 1) * (key === "PageUp" ? -1 : 1);
    const next = ctrl && (key === "Home" || key === "End") ? jumpFocus(key, usedBounds(shown))
      : key === "End" ? { row: at.row, column: usedBounds(rows).columns - 1 }
        : key === "PageUp" || key === "PageDown" ? { row: Math.max(0, Math.min(limit.rows - 1, at.row + page)), column: at.column }
          : (ctrl ? jumpEdge(shown, at, key) : null) ?? moveFocus(at, key, { shift }, limit);
    return next && viewActive ? { row: shownRows[next.row] ?? from.row, column: next.column } : next;
  }
  /** Selects from `start`, which becomes the active cell, to `end`. */
  function selectRange(start: GridPosition, end: GridPosition) {
    select(start, true);
    setAnchor(end);
  }
  const selectColumn = (index: number) => selectRange({ row: 0, column: index }, { row: usedBounds(rows).rows - 1, column: index });
  const selectRow = (index: number) => selectRange({ row: index, column: 0 }, { row: index, column: usedBounds(rows).columns - 1 });
  function startDrag(position: GridPosition) {
    dragged.current = position;
    window.addEventListener("mouseup", () => {
      const end = dragged.current;
      dragged.current = null;
      // Keys go on from the cell the drag ended on.
      if (end && end !== position) select(end, true);
    }, { once: true });
  }
  function pasteSelection(pasted: string[][]) {
    const put = (target: Bounds, top: number) => pasteCells(target, { row: top, column: selection.left }, pasted).map((at) => {
      const value = pasted[at.row - top]?.[at.column - selection.left] ?? "";
      return { ...at, value: toStored(csv ? value : flattenCellText(value)) };
    });
    // In a sorted or filtered view the lines go to the rows shown one under another, never to a hidden one.
    const cells = viewActive ? onShownRows(rows, shownRows, selection.top, (shown, top) => put({ rows: shown.length, columns: bounds.columns }, top))
      : put(bounds, selection.top);
    const batch = cells.map(({ row, column, value }) => ({ at: { row, column }, value }));
    if (!canWrite || !batch.length) return;
    commitCells(conditionalCells(batch));
    setStatus(t("grid.pasted", "Pasted {count} cells.", { count: cells.length }));
  }
  /** Fills from the row above, as it is shown. */
  function fillDown() {
    if (!viewActive) { writeCells(fillDownCells(rows, selection)); return; }
    const cells = onShownRows(rows, shownRows, selection.top, (shown, top) => fillDownCells(shown, { ...selection, top, bottom: top })
      .map(({ at, value }) => ({ ...at, value })));
    writeCells(cells.map(({ row, column, value }) => ({ at: { row, column }, value })));
  }
  async function clipboard(mode: "copy" | "cut" | "paste", format: "tsv" | "markdown" | "html" = "tsv") {
    if (!canWrite && mode !== "copy") return;
    try {
      if (mode === "paste") {
        pasteSelection(await readGridClipboard(navigator.clipboard));
        return;
      }
      const lines: string[][] = [];
      for (let row = selection.top; row <= selection.bottom; row += 1) {
        const line: string[] = [];
        for (let column = selection.left; column <= selection.right; column += 1) {
          line.push(fromStored(rows[row]?.[column] ?? ""));
        }
        lines.push(line);
      }
      if (format === "html") {
        await navigator.clipboard.write([new ClipboardItem({
          "text/html": new Blob([clipboardHtml(lines, selection.top === 0)], { type: "text/html" }),
          "text/plain": new Blob([toTsv(lines)], { type: "text/plain" }),
        })]);
      } else {
        await navigator.clipboard.writeText(format === "markdown" ? clipboardMarkdown(lines) : toTsv(lines));
      }
      if (mode === "cut") writeCells(rangeCells(selection).map((at) => ({ at, value: "" })));
      setStatus(t("grid.copied", "Copied {count} cells.", { count: rangeCells(selection).length }));
    } catch {
      setStatus(t("grid.clipboardBlocked", "The browser blocked clipboard access; use the cell bar instead."));
    }
  }
  function runClipboard(mode: "copy" | "cut" | "paste") {
    const operation = clipboard(mode);
    if (mode !== "copy") pendingClipboard.current = operation;
  }
  function key(event: KeyboardEvent, position: GridPosition) {
    const ctrl = event.ctrlKey || event.metaKey;
    const command = ctrl ? gridCommand(event.key, {
      ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }) : null;
    if (command) {
      event.preventDefault();
      if (command === "undo") actUndo(); else actRedo();
      return;
    }
    if (ctrl && ["c", "x"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      const name = event.key.toLowerCase();
      runClipboard(name === "x" ? "cut" : "copy");
      return;
    }
    if (canWrite && ctrl && event.key.toLowerCase() === "d") {
      event.preventDefault();
      fillDown();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // The cell bar protects its own Escape. A focused cell must do the same,
      // or the key reaches FullScreen and closes the whole table (N3).
      event.stopPropagation();
      select(position);
      return;
    }
    if (ctrl && event.key.toLowerCase() === "a") {
      event.preventDefault();
      const used = usedBounds(rows);
      selectRange({ row: 0, column: 0 }, { row: used.rows - 1, column: used.columns - 1 });
      return;
    }
    if (event.key === " " && (ctrl || event.shiftKey)) {
      event.preventDefault();
      if (ctrl) selectColumn(position.column); else selectRow(position.row);
      return;
    }
    if (canWrite && !ctrl && !event.altKey && !event.nativeEvent.isComposing && event.key.length === 1) {
      event.preventDefault();
      setTyping({ at: position, value: event.key, id: ++typingId.current });
      setFormulaHint(!csv && needsCsvForFormula(event.key));
      return;
    }
    const next = travel(position, event.key, event.shiftKey, ctrl);
    if (next) {
      event.preventDefault();
      select(next, event.shiftKey && event.key !== "Tab" && event.key !== "Enter");
      return;
    }
    if (canWrite && (event.key === "Enter" || event.key === "F2")) {
      event.preventDefault();
      if (isLongCell(input)) openPopout(position);
      else table.current?.closest(".markdown-grid")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus();
    }
    if (canWrite && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      writeCells(rangeCells(selection).map((at) => ({ at, value: "" })));
      setStatus(t("grid.cleared", "Cleared {count} cells.", { count: rangeCells(selection).length }));
    }
  }
  const row = active.row;
  const column = active.column;
  const tool = (id: string, label?: string, onClick?: () => void, pressed?: boolean, disabled?: boolean) => {
    const def = GRID_TOOLS.find((item) => item.id === id)!;
    const name = label ?? t(def.key, def.english);
    return <button key={id} type="button" className="icobtn" aria-label={name} title={name}
      aria-pressed={pressed} disabled={disabled} onClick={onClick}><Icon name={def.icon as "undo"} /></button>;
  };
  const marks = [
    { marker: "**", icon: "bold", label: t("format.bold", "Bold") },
    { marker: "*", icon: "italic", label: t("format.italic", "Italic") },
    { marker: "~~", icon: "strike", label: t("format.strike", "Strikethrough") },
    { marker: "`", icon: "code", label: t("format.code", "Code") },
  ] as const;
  const items: { icon: IconName; edit: TableEdit; label: string; disabled?: boolean }[] = [
    { icon: "arrowUp", edit: { op: "insert_row", row: Math.max(1, row) }, label: t("grid.rowAbove", "Insert row above") },
    { icon: "arrowDown", edit: { op: "insert_row", row: row + 1 }, label: t("grid.rowBelow", "Insert row below") },
    { icon: "arrowLeft", edit: { op: "insert_column", column }, label: t("grid.columnLeft", "Insert column left") },
    { icon: "arrowRight", edit: { op: "insert_column", column: column + 1 }, label: t("grid.columnRight", "Insert column right") },
    { icon: "trash", edit: { op: "delete_row", row }, label: t("grid.removeRow", "Remove row"), disabled: row === 0 },
    { icon: "trash", edit: { op: "delete_column", column }, label: t("grid.removeColumn", "Remove column"), disabled: width < 2 },
    { icon: "copy", edit: { op: "duplicate_row", row }, label: t("grid.duplicateRow", "Duplicate row"), disabled: row === 0 },
    { icon: "copy", edit: { op: "duplicate_column", column }, label: t("grid.duplicateColumn", "Duplicate column") },
    { icon: "arrowUp", edit: { op: "move_row", from: row, to: row - 1 }, label: t("grid.moveRowUp", "Move row up"), disabled: row < 2 },
    { icon: "arrowDown", edit: { op: "move_row", from: row, to: row + 1 }, label: t("grid.moveRowDown", "Move row down"), disabled: row === 0 || row + 1 >= rows.length },
    { icon: "arrowLeft", edit: { op: "move_column", from: column, to: column - 1 }, label: t("grid.moveColumnLeft", "Move column left"), disabled: column < 1 },
    { icon: "arrowRight", edit: { op: "move_column", from: column, to: column + 1 }, label: t("grid.moveColumnRight", "Move column right"), disabled: column + 1 >= width },
    { icon: "arrowDown", edit: { op: "fill_down", column, from_row: row, to_row: rows.length - 1 }, label: t("grid.fillDown", "Fill to last row"),
      // Its last row and those on the way may be hidden in a sorted or filtered view.
      disabled: viewActive || row === 0 || row + 1 >= rows.length },
  ];
  function structureActions(entries: typeof items) {
    return entries.map((item) => <GridMenuItem key={item.label} icon={item.icon} disabled={item.disabled}
      onClick={(event) => { lastEdits.current = []; trackEdit(() => plan?.(item.edit)); closeMenu(event.currentTarget); }}>{item.label}</GridMenuItem>);
  }
  function formatActions(showLabel: boolean) {
    return marks.map(({ marker, icon, label }) => <button key={icon} type="button" className={showLabel ? undefined : "icobtn"}
      aria-label={label} title={label} onClick={(event) => {
        if (showLabel) closeMenu(event.currentTarget);
        if (!input) {
          setTyping({ at: active, value: marker + marker, caret: marker.length, id: ++typingId.current });
          return;
        }
        const wrapped = input.startsWith(marker) && input.endsWith(marker) && input.length >= 2 * marker.length;
        write(wrapped ? input.slice(marker.length, -marker.length) : `${marker}${input}${marker}`);
      }}><Icon name={icon} />{showLabel && label}</button>);
  }
  function changeSort(index: number, direction: "ascending" | "descending") {
    setSort({ column: index, direction });
    setStatus(t("grid.sortViewOnly", "Sorted in the view; the note is unchanged."));
  }
  function toggleColumnMenu(index: number, trigger: HTMLButtonElement) {
    if (columnMenu?.index === index && columnPopover.current?.matches(":popover-open")) {
      columnPopover.current.hidePopover();
      return;
    }
    const editingFilter = filterColumn === index || filterColumn === -1;
    setFilterDraft({ all: query.trim() !== "" && filterColumn === -1, mode: editingFilter ? filterMode : "contains",
      query: editingFilter ? query : "" });
    setColumnMenu({ index, trigger });
  }
  function closeColumnMenu() {
    columnPopover.current?.hidePopover();
    columnMenu?.trigger.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const popup = columnPopover.current;
    if (!popup || !columnMenu) return;
    const anchor = columnMenu.trigger.getBoundingClientRect();
    if (!popup.matches(":popover-open")) popup.showPopover();
    const viewport = document.documentElement;
    popup.style.left = `${Math.max(8, Math.min(anchor.left, viewport.clientWidth - popup.offsetWidth - 8))}px`;
    const below = anchor.bottom + 4;
    popup.style.top = `${below + popup.offsetHeight <= viewport.clientHeight - 8
      ? below : Math.max(8, anchor.top - popup.offsetHeight - 4)}px`;
    popup.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const dismiss = () => { if (popup.matches(":popover-open")) popup.hidePopover(); };
    window.addEventListener("resize", dismiss);
    return () => window.removeEventListener("resize", dismiss);
  }, [columnMenu]);
  const typeHint = inferColumnType(rows, column);
  const statusMessage = gridStatusMessage({
    query, count: Math.max(0, shownRows.length - 1), total: Math.max(0, rows.length - 1), status,
    label: (count, total) => t("grid.filteredCount", "Showing {count} of {total} rows.", { count, total }),
  });

  const exportLabel = t("grid.export", "Export");
  const exportActions = <>
    <GridMenuItem icon="download" onClick={() => downloadGrid("table.csv", "text/csv", csvText(rows.map((cells) => cells.map(fromStored))))}>
      {t("grid.exportCsv", "Export CSV")}
    </GridMenuItem>
    {!csv && <GridMenuItem icon="download" onClick={() => downloadGrid("table.md", "text/markdown", markdown)}>
      {t("grid.exportMarkdown", "Export Markdown")}
    </GridMenuItem>}
    {workbookActions}
  </>;
  const calculateLabel = t("grid.calculate", "Calculate");
  const calculateActions = <>
    <p className="grid-menu-note">{multi ? t("grid.selectionStats", "Selected cells") : t("grid.columnStats", "Column {column}", { column: columnName(column) })}</p>
    {(["sum", "average", "count", "min", "max"] as Stat[]).map((id) => <GridMenuItem key={id} icon="matrix"
      data-stat={id} onClick={() => setStatus(`${t(`grid.stat.${id}`, id)}: ${calculate(values, id) || "—"}`)}>
      {t(`grid.stat.${id}`, id)}</GridMenuItem>)}
    <GridMenuItem icon="plus" type="button" data-insert-calculation disabled={!sum}
      onClick={() => { write(sum); setStatus(t("grid.insertedValue", "Inserted {value} as a plain value.", { value: sum })); }}>
      {t("grid.insertResult", "Insert total into this cell")}</GridMenuItem>
  </>;
  const copyLabel = t("grid.copy", "Copy selection as TSV");
  const pasteLabel = t("grid.pasteFormats", "Paste from clipboard");

  const clipboardLabel = t("grid.clipboardFormats", "Clipboard formats");
  const importLabel = t("grid.importWorkbook", "Import CSV or XLSX…");
  const clipboardActions = <>
    <GridMenuItem icon="code" onClick={(event) => {
      closeMenu(event.currentTarget);
      void clipboard("copy", "markdown");
    }}>{t("grid.copyMarkdown", "Copy as Markdown")}</GridMenuItem>
    <GridMenuItem icon="table" onClick={(event) => {
      closeMenu(event.currentTarget);
      void clipboard("copy", "html");
    }}>{t("grid.copyHtml", "Copy as HTML")}</GridMenuItem>
  </>;
  const columnDescription = (
    <div className="grid-column-description"><Icon name="type" />{t("grid.columnType", "Column type")}
      <output title={t("grid.columnTypeHint", "Display hint; plain text is stored")}
        aria-label={t("grid.columnType", "Column type")}>{t(`grid.type.${typeHint}`, typeHint)}</output>
    </div>
  );
  const freezeLabel = t("grid.freeze", "Freeze first column");
  const rangeLabel = t("grid.touchRange", "Range");
  const editLabel = t("grid.touchEdit", "Edit");
  const conditionalLabel = t("grid.cf.open", "Conditional formatting…");
  const viewActions = (onToolbar = false) => <>
    <GridMenuItem icon="pin" className={onToolbar ? "icobtn grid-icon-tool" : "grid-menu-group-start"}
      aria-pressed={freeze} aria-label={freezeLabel} title={freezeLabel} onClick={(event) => {
      setFreeze(!freeze);
      closeMenu(event.currentTarget);
    }}>{freezeLabel}</GridMenuItem>
    <GridMenuItem icon="square" className={onToolbar ? "icobtn grid-icon-tool" : undefined}
      aria-pressed={rangeMode} aria-label={rangeLabel} title={rangeLabel} onClick={(event) => {
      setRangeMode(!rangeMode);
      closeMenu(event.currentTarget);
    }}>{rangeLabel}</GridMenuItem>
  </>;
  const editAndFormatActions = (onToolbar = false) => canWrite && <>
    <GridMenuItem icon="drawing" className={onToolbar ? "icobtn grid-icon-tool" : "grid-roomiest-menu-item"}
      aria-label={editLabel} title={editLabel} onClick={(event) => {
      closeMenu(event.currentTarget);
      if (isLongCell(input)) openPopout(active);
      else table.current?.closest(".markdown-grid")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus();
    }}>{editLabel}</GridMenuItem>
    {!csv && <GridMenuItem icon="palette" className={onToolbar ? "icobtn grid-icon-tool" : "grid-roomiest-menu-item grid-menu-group-start"}
      aria-label={conditionalLabel} title={conditionalLabel} data-conditional-open onClick={(event) => {
      closeMenu(event.currentTarget);
      setConditionalOpen(true);
    }}>{conditionalLabel}</GridMenuItem>}
  </>;
  const cellActions = <>
    {editAndFormatActions()}
    {canWrite && onFormula && <GridMenuItem icon="table" type="button" onClick={(event) => {
      closeMenu(event.currentTarget);
      requestConversion();
    }}>{t("grid.convertToCsv", "Convert to CSV")}</GridMenuItem>}
  </>;
  const structureMenu = canWrite && plan && <details className="grid-menu-section">
      <summary><Icon name="table" />{t("grid.structure", "Rows and columns")}</summary>
      <div className="grid-menu-items">
        {structureActions(items.slice(6))}
        <GridMenuItem icon="arrowDown" type="button" onClick={(event) => {
          fillDown(); closeMenu(event.currentTarget);
        }}>{t("grid.touchFillDown", "Fill down")}</GridMenuItem>
        {([[-24, "grid.narrowColumn", "Narrow column"], [24, "grid.widenColumn", "Widen column"]] as const).map(([step, key, label]) =>
          <GridMenuItem key={key} icon="resize" onClick={(event) => {
            const measured = table.current?.querySelectorAll<HTMLElement>("th.sheet-letter")[column]?.getBoundingClientRect().width ?? GRID_COLUMN_WIDTH;
            setColumnWidths((old) => ({ ...old, [column]: Math.max(72, Math.min(640, measured + step)) }));
            closeMenu(event.currentTarget);
          }}>{t(key, label)}</GridMenuItem>)}
        {!csv && <label>{t("grid.alignment", "Column alignment")}
          <select aria-label={t("grid.alignment", "Column alignment")} value="" onChange={(event) => {
            const alignment = event.currentTarget.value as "left" | "center" | "right" | "none";
            lastEdits.current = [];
            trackEdit(() => plan({ op: "set_alignment", column, alignment }));
          }}>
            <option value="" disabled>{t("grid.alignment", "Column alignment")}</option>
            <option value="none">{t("grid.unsetAlignment", "Default")}</option>
            <option value="left">{t("grid.left", "Left")}</option>
            <option value="center">{t("grid.center", "Center")}</option>
            <option value="right">{t("grid.right", "Right")}</option>
          </select>
        </label>}
      </div>
    </details>;

  return <div className={`markdown-grid${freeze ? " sheet-freeze" : ""}`} aria-busy={converting}
    onKeyDownCapture={(event) => { if (converting) { event.preventDefault(); event.stopPropagation(); } }}>
    <div className="grid-toolbar workbook-toolbar" role="toolbar" aria-label={t("grid.toolbar", "Grid formatting")}>
      {canWrite && <div className="grid-toolgroup" role="group" aria-label={t("grid.history", "History")}>
        {tool("undo", undefined, actUndo, undefined, !undo)}
        {tool("redo", undefined, actRedo, undefined, !redo)}
      </div>}
      <div className="grid-toolgroup" role="group" aria-label={t("grid.clipboard", "Clipboard")}>
        <button type="button" className="icobtn grid-labelled-tool" aria-label={copyLabel} title={copyLabel}
          data-grid-copy onClick={() => runClipboard("copy")}><Icon name="copy" /><span>{t("grid.copyShort", "Copy")}</span></button>
        {canWrite && <button type="button" className="icobtn grid-labelled-tool" aria-label={pasteLabel} title={pasteLabel}
          data-grid-paste onClick={() => runClipboard("paste")}><Icon name="paste" /><span>{t("grid.pasteShort", "Paste")}</span></button>}
      </div>
      {canWrite && <div className="grid-toolgroup grid-wide-only" role="group" aria-label={t("grid.format", "Format")}>
        {formatActions(false)}
      </div>}
      {canWrite && plan && <div className="grid-toolgroup" role="group" aria-label={t("grid.structure", "Rows and columns")}>
        <GridMenu label={t("grid.insert", "Insert")} icon="plus">
          {structureActions(items.slice(0, 4))}
        </GridMenu>
        <GridMenu label={t("grid.deleteMenu", "Delete")} icon="trash" wideOnly>
          {structureActions(items.slice(4, 6))}
        </GridMenu>
      </div>}
      <div className="grid-toolgroup">
        {canWrite && <GridMenu label={calculateLabel} icon="matrix" wideOnly alignEnd>{calculateActions}</GridMenu>}
        <GridMenu label={exportLabel} icon="download" wideOnly alignEnd>{exportActions}</GridMenu>
        <div className="grid-roomy-tools">
          <GridMenu label={clipboardLabel} icon="copy" alignEnd>{clipboardActions}</GridMenu>
          {viewActions(true)}
          {canWrite ? <GridMenu label={t("grid.cells", "Cells")} icon="table" alignEnd menuRef={wideActions}>
            {columnDescription}
            {cellActions}
            {structureMenu}
          </GridMenu> : <GridMenu label={t("grid.view", "View")} icon="sidebar" alignEnd>{columnDescription}</GridMenu>}
          {canWrite && <div className="grid-roomiest-tools">{editAndFormatActions(true)}</div>}
          {importAction && <button type="button" className="icobtn grid-labelled-tool" aria-label={importLabel} title={importLabel}
            {...importAction}><Icon name="upload" /><span>{t("grid.importShort", "Import")}</span></button>}
        </div>
        <div className="grid-overflow-tools">
          <GridMenu label={t("grid.more", "More")} icon="dots" menuRef={actions} alignEnd>
            <details className="grid-menu-section">
              <summary><Icon name="copy" />{clipboardLabel}</summary>
              <div className="grid-menu-items">{clipboardActions}</div>
            </details>
            {canWrite && <details className="grid-menu-section grid-narrow-only">
              <summary><Icon name="type" />{t("grid.format", "Format")}</summary>
              <div className="grid-menu-items">{formatActions(true)}</div>
            </details>}
            {canWrite && plan && <details className="grid-menu-section grid-narrow-only">
              <summary><Icon name="trash" />{t("grid.deleteMenu", "Delete")}</summary>
              <div className="grid-menu-items">{structureActions(items.slice(4, 6))}</div>
            </details>}
            {columnDescription}
            {importAction && <GridMenuItem icon="upload" className="grid-menu-group-start" {...importAction}>{importLabel}</GridMenuItem>}
            <details className="grid-menu-section grid-narrow-only">
              <summary><Icon name="download" />{exportLabel}</summary>
              <div className="grid-menu-items">{exportActions}</div>
            </details>
            {viewActions()}
            {cellActions}
            {canWrite && <details className="grid-menu-section grid-narrow-only" data-calculate>
              <summary><Icon name="matrix" />{calculateLabel}</summary>
              <div className="grid-menu-items">{calculateActions}</div>
            </details>}
            {structureMenu}

          </GridMenu>
        </div>
      </div>
    </div>
    <div ref={columnPopover} popover="auto" className="grid-column-popover"
      role="dialog" aria-label={t("grid.columnOptions", "Sort and filter column {column}", { column: columnName(columnMenu?.index ?? 0) })}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        closeColumnMenu();
      }}
      onToggle={() => {
        if (!columnPopover.current?.matches(":popover-open")) setColumnMenu(null);
      }}>
      {columnMenu && <>
        <div className="grid-column-popup-title">
          {rows[0]?.[columnMenu.index]?.trim()
            ? fromStored(rows[0][columnMenu.index])
            : t("grid.columnNumber", "Column {column}", { column: columnName(columnMenu.index) })}
        </div>
        <GridMenuItem icon="arrowUp" aria-pressed={sort?.column === columnMenu.index && sort.direction === "ascending"} onClick={() => {
          changeSort(columnMenu.index, "ascending"); closeColumnMenu();
        }}>{t("grid.sortAscending", "A → Z")}</GridMenuItem>
        <GridMenuItem icon="arrowDown" aria-pressed={sort?.column === columnMenu.index && sort.direction === "descending"} onClick={() => {
          changeSort(columnMenu.index, "descending"); closeColumnMenu();
        }}>{t("grid.sortDescendingShort", "Z → A")}</GridMenuItem>
        {sort?.column === columnMenu.index && <>
          <GridMenuItem icon="x" onClick={() => {
            setSort(null); setStatus(""); closeColumnMenu();
          }}>{t("grid.clearSort", "Clear sort")}</GridMenuItem>
          {canWrite && plan && <GridMenuItem icon="check" data-keep-sort onClick={() => {
            lastEdits.current = [];
            trackEdit(() => plan({ op: "sort", ...sort }));
            setSort(null);
            setStatus(t("grid.keepSaved", "Writing this order to the note."));
            closeColumnMenu();
          }}>{t("grid.keepOrder", "Keep this order")}</GridMenuItem>}
        </>}
        <form className="grid-column-filter" onSubmit={(event) => {
          event.preventDefault();
          setFilterColumn(filterDraft.all ? -1 : columnMenu.index);
          setFilterMode(filterDraft.mode);
          setQuery(filterDraft.query);
          closeColumnMenu();
        }}>
          <label htmlFor={filterId}><Icon name="filter" />{t("grid.toggleFilter", "Filter")}</label>
          <select aria-label={t("grid.filterMode", "Filter condition")} value={filterDraft.mode}
            onChange={(event) => setFilterDraft({ ...filterDraft, mode: event.currentTarget.value as FilterMode })}>
            <option value="contains">{t("grid.contains", "Contains")}</option>
            <option value="equals">{t("grid.equals", "Equals")}</option>
            <option value="greater">{t("grid.greater", "Greater than")}</option>
            <option value="less">{t("grid.less", "Less than")}</option>
          </select>
          <input id={filterId} type="search" value={filterDraft.query}
            placeholder={t("grid.filter", "Filter rows")} aria-label={t("grid.filter", "Filter rows")}
            onChange={(event) => setFilterDraft({ ...filterDraft, query: event.currentTarget.value })} />
          <label><input type="checkbox" checked={filterDraft.all}
            onChange={(event) => setFilterDraft({ ...filterDraft, all: event.currentTarget.checked })} />
            {t("grid.allColumns", "All columns")}</label>
          <div className="grid-column-filter-actions">
            {query.trim() !== "" && <button type="button" className="secondary" onClick={() => {
              setQuery(""); closeColumnMenu();
            }}>{t("grid.clearFilter", "Clear filter")}</button>}
            <button type="submit">{t("grid.applyFilter", "Apply filter")}</button>
          </div>
        </form>
      </>}
    </div>
    {statusMessage && <span className="grid-status" role="status">{statusMessage}</span>}
    <CellBar key={`${gridAddress(active)}:${typing?.id ?? 0}`} at={active} value={input} canWrite={canWrite} formula={csv} handle={cellBar} onCommit={write}
      onNavigate={(key, shift) => {
        const next = travel(active, key, shift);
        if (!next) return false;
        select(next);
        return true;
      }}
      onPopout={() => openPopout(active)}
      initialDraft={typing?.value} initialCaret={typing?.caret}
      suggest={(value, caret, forced) => suggestGrid(value, caret, {
        paths: notePaths ?? [], tags: tags ?? [],
        columnValues: columnValues(rows, viewActive ? shownRows : rows.map((_, index) => index), active.column),
      }, forced)}
      onFill={(value) => writeCells(rangeCells(selection).map((at) => ({ at, value: toStored(value) })))}
      onDraftChange={(draft) => {
        if (draft === "" && lastEdits.current.length === 1 && typing?.value === lastEdits.current[0]?.draft) {
          lastEdits.current = [];
          pendingEdit.current = Promise.resolve(true);
        }
        setFormulaHint(!csv && needsCsvForFormula(draft));
      }} />
    {formulaHint && <p className="grid-formula-hint" role="status">
      {t("grid.markdownFormulaLiteral", "Markdown tables store this as text. Formulas work in CSV.")}{" "}
      {onFormula && <button type="button" className="grid-convert-link"
        onPointerDown={(event) => event.preventDefault()} onClick={requestConversion}>
        {t("grid.convertToCsv", "Convert to CSV")}</button>}
    </p>}
    {canWrite && conditionalOpen && <form className="grid-cf-form" aria-label={t("grid.cf.title", "Conditional formatting")}
      onSubmit={(event) => { event.preventDefault(); applyConditionalRule(); }}>
      <strong>{t("grid.cf.title", "Conditional formatting")}</strong>
      <span>{t("grid.cf.range", "Range")}: {gridAddress({ row: selection.top, column: selection.left })}
        {selection.top === selection.bottom && selection.left === selection.right ? ""
          : `:${gridAddress({ row: selection.bottom, column: selection.right })}`}</span>
      <select aria-label={t("grid.cf.condition", "Condition")} value={conditionalOp}
        onChange={(event) => setConditionalOp(event.currentTarget.value as ConditionalOp)}>
        {([">", ">=", "<", "<=", "=", "<>", "contains"] as ConditionalOp[]).map((op) =>
          <option key={op} value={op}>{op}</option>)}
      </select>
      <input aria-label={t("grid.cf.value", "Value")} value={conditionalValue}
        onChange={(event) => setConditionalValue(event.currentTarget.value)} />
      <select aria-label={t("grid.cf.format", "Format")} value={conditionalFormat}
        onChange={(event) => setConditionalFormat(event.currentTarget.value as ConditionalFormat)}>
        {(["bold", "italic", "strike", "code", "highlight"] as ConditionalFormat[]).map((format) =>
          <option key={format} value={format}>{t(`grid.cf.format.${format}`, format)}</option>)}
      </select>
      <button type="submit">{t("grid.cf.apply", "Apply rule")}</button>
      <button type="button" className="secondary" onClick={() => setConditionalOpen(false)}>
        {t("grid.cf.cancel", "Cancel")}</button>
    </form>}
    {popout && <div className="grid-popout" role="dialog" aria-modal="false"
      aria-label={t("grid.popoutTitle", "Edit cell {address}", { address: gridAddress(popout.at) })}>
      <textarea aria-label={t("grid.popoutText", "Cell text")} autoFocus rows={popoutEditorRows(popout.draft)}
        value={popout.draft} onChange={(event) => setPopout({ ...popout, draft: event.currentTarget.value })}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setPopout(null); }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commitPopout(); }
        }} />
      <div className="grid-popout-actions">
        <button type="button" className="secondary" onClick={() => setPopout(null)}>{t("grid.cancel", "Cancel")}</button>
        <button type="button" onClick={() => commitPopout()}>{t("grid.popoutSave", "Save cell")}</button>
      </div>
    </div>}
    {rows.every((cells) => cells.every((cell) => !cell.trim())) && <p className="grid-empty-hint">
      {t("grid.emptyHint", "Click a cell and type. Enter: next row. Tab: next column.")}
    </p>}
    <div ref={scroller} className="base-scroll fullscreen-table" onScroll={(event) => {
      if (columnPopover.current?.matches(":popover-open")) columnPopover.current.hidePopover();
      if (viewActive) return;
      const box = event.currentTarget;
      setReach((current) => reachAfterScroll(current, shape, {
        top: box.scrollTop, left: box.scrollLeft, height: box.clientHeight, width: box.clientWidth,
        scrollHeight: box.scrollHeight, scrollWidth: box.scrollWidth,
      }));
    }}>
      <table className="base-grid sheet-grid" role="grid" aria-label={t("grid.table", "Table")} aria-readonly={!canWrite}
        ref={table} style={{ width: `calc(3em + ${columnTotal}px)` }}>
        <colgroup><col className="grid-row-label" />{displayedWidths.map((width, index) =>
          <col key={index} style={{ width }} />)}</colgroup>
        <thead><tr><th ref={corner} className="sheet-corner" aria-hidden="true" />
          {Array.from({ length: shape.columns }, (_, index) => <th key={index} className="sheet-letter" scope="col"
            draggable={canWrite && !!plan} data-column-header={index} data-drop={dropMark("column", index)}
            onClick={(event) => { if (!(event.target as HTMLElement).closest(".grid-column-resizer")) selectColumn(index); }}
            onDragStart={(event) => {
              if ((event.target as HTMLElement).closest(".grid-column-resizer")) return;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-frostflake-grid-column", String(index));
              startMove("column", index);
            }}>{columnName(index)}
            <span className="grid-column-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
              aria-label={t("grid.resizeColumn", "Resize column {column}", { column: columnName(index) })}
              aria-valuemin={72} aria-valuemax={640} aria-valuenow={Math.round(columnWidths[index] ?? GRID_COLUMN_WIDTH)}
              onPointerDown={(event) => {
                event.preventDefault(); event.stopPropagation();
                const measured = event.currentTarget.parentElement?.getBoundingClientRect().width ?? GRID_COLUMN_WIDTH;
                resizing.current = { column: index, pointer: event.pointerId, x: event.clientX, width: measured };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const drag = resizing.current;
                if (!drag || drag.pointer !== event.pointerId || drag.column !== index) return;
                setColumnWidths((old) => ({ ...old, [index]: Math.max(72, Math.min(640, drag.width + event.clientX - drag.x)) }));
              }}
              onDoubleClick={(event) => {
                event.preventDefault();
                const context = document.createElement("canvas").getContext("2d");
                const cell = table.current?.querySelector<HTMLElement>('td[data-grid-cell]');
                if (!context || !cell) return;
                const font = getComputedStyle(cell);
                context.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
                const contentWidth = rows.reduce((largest, line) =>
                  Math.max(largest, context.measureText(fromStored(line[index] ?? "")).width), 0);
                setColumnWidths((old) => ({ ...old, [index]: Math.max(72, Math.min(640, contentWidth + 32)) }));
              }}
              onPointerUp={() => { resizing.current = null; }} onPointerCancel={() => { resizing.current = null; }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault(); event.stopPropagation();
                const measured = event.currentTarget.parentElement?.getBoundingClientRect().width ?? GRID_COLUMN_WIDTH;
                setColumnWidths((old) => ({ ...old, [index]: Math.max(72, Math.min(640, measured + (event.key === "ArrowRight" ? 16 : -16))) }));
              }} />
          </th>)}
        </tr></thead>
        <tbody>
          {rowOrder.map((rowIndex) => {
            const cells = rows[rowIndex] ?? [];
            return <tr key={rowIndex} className={rowIndex === 0 ? "sheet-head" : undefined}>
              <th className="sheet-number" scope="row" draggable={rowIndex > 0 && canWrite && !!plan}
                data-row-header={rowIndex} data-drop={dropMark("row", rowIndex)} onClick={() => selectRow(rowIndex)}
                onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("application/x-frostflake-grid-row", String(rowIndex)); startMove("row", rowIndex); }}>{rowIndex + 1}</th>
              {Array.from({ length: shape.columns }, (_, columnIndex) => {
                const position = { row: rowIndex, column: columnIndex };
                const address = gridAddress(position);
                return <td key={columnIndex} role="gridcell" data-grid-cell={address}
                  aria-label={t("grid.cell", "{address}: {value}", { address, value: cells[columnIndex] || t("grid.empty", "empty") })}
                  aria-selected={inRange(position, selection)} tabIndex={rowIndex === row && columnIndex === column ? 0 : -1}
                  onFocus={(event) => {
                    if (event.target === event.currentTarget && !movingFocus.current) updateSelection(position, rangeMode);
                  }}
                  onMouseDown={(event) => {
                    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
                    if (event.shiftKey) { event.preventDefault(); select(position, true); }
                    startDrag(position);
                  }}
                  onMouseEnter={(event) => {
                    if (!dragged.current || !(event.buttons & 1)) return;
                    dragged.current = position;
                    updateSelection(position, true);
                    event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                  }}
                  onClick={(event) => select(position, rangeMode || event.shiftKey)} onKeyDown={(event) => key(event, position)}
                  onPaste={(event) => {
                    if (!canWrite || event.target !== event.currentTarget) return;
                    event.preventDefault();
                    pasteSelection(clipboardCells(event.clipboardData.getData("text/plain"), event.clipboardData.getData("text/html")));
                  }}
                  onDoubleClick={canWrite ? (event) => {
                    if ((event.target as HTMLElement).closest(".grid-column-trigger")) return;
                    event.preventDefault();
                    select(position);
                    if (isLongCell(fromStored(cells[columnIndex] ?? ""))) openPopout(position);
                    else table.current?.closest(".markdown-grid")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus();
                  } : undefined}
                  onDragOver={(event) => { if (filling.current) event.preventDefault(); }}
                  onDrop={(event) => {
                    const source = filling.current;
                    if (!source) return;
                    event.preventDefault(); event.stopPropagation(); filling.current = null;
                    const cells = fillSeriesCells(rows, source, position);
                    if (!cells.length) return;
                    writeCells(cells);
                    setAnchor({ row: source.top, column: source.left });
                    select(position, true);
                  }}
                  onContextMenu={plan && canWrite ? (event) => {
                    event.preventDefault();
                    select(position);
                    const menu = wideActions.current?.getClientRects().length ? wideActions.current : actions.current;
                    if (menu) { menu.open = true; menu.querySelector("summary")?.focus(); }
                  } : undefined}>
                  {render(position)}
                  {rowIndex === 0 && columnIndex < width && <button type="button" className="grid-column-trigger"
                    data-filtered={query.trim() !== "" && filterColumn === columnIndex}
                    data-sorted={sort?.column === columnIndex}
                    aria-haspopup="dialog" aria-expanded={columnMenu?.index === columnIndex}
                    aria-label={t("grid.columnOptions", "Sort and filter column {column}", { column: columnName(columnIndex) })}
                    title={t("grid.columnOptions", "Sort and filter column {column}", { column: columnName(columnIndex) })}
                    onKeyDown={(event) => event.stopPropagation()}
                    onClick={(event) => { event.stopPropagation(); toggleColumnMenu(columnIndex, event.currentTarget); }}>
                    {query.trim() !== "" && filterColumn === columnIndex && <Icon name="filter" />}
                    {sort?.column === columnIndex && <Icon name={sort.direction === "ascending" ? "arrowUp" : "arrowDown"} />}
                    <Icon name="chevron" className="grid-menu-caret" />
                  </button>}
                  {canWrite && sort === null && !query.trim() && rowIndex === selection.bottom && columnIndex === selection.right &&
                    <button type="button" className="grid-fill-handle" draggable
                      aria-label={t("grid.fillHandle", "Fill selection")}
                      title={t("grid.fillHandle", "Fill selection")}
                      onClick={(event) => event.stopPropagation()}
                      onDragStart={(event) => {
                        event.stopPropagation(); filling.current = selection;
                        event.dataTransfer.effectAllowed = "copy";
                        event.dataTransfer.setData("text/plain", "fill");
                      }}
                      onDragEnd={() => { filling.current = null; }} />}
                </td>;
              })}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <div className="grid-selection-status" role="status">
      <span aria-label={t("grid.selectionSum", "Selection sum")}>{t("grid.sum", "Sum")}: {calculate(selectedValues, "sum") || "0"}</span>
      <span aria-label={t("grid.selectionCount", "Selection count")}>{t("grid.count", "Count")}: {calculate(selectedValues, "count")}</span>
    </div>
  </div>;
}
