import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { columnName, flattenCellText, gridDisplayShape, isLongCell, needsCsvForFormula, popoutEditorRows, reachAfterScroll, suggestGrid, type GridReach } from "./grid";
import { GRID_TOOLS, gridStatusMessage, inferColumnType } from "./grid-tools";
import { CellBar, csvText, downloadBytes, downloadGrid, gridAddress, type GridPosition } from "./grid-controls";
import { fillDownCells, fillSeriesCells } from "./grid-series";
import {
  applyConditionalFormatting, calculate, columnValues, displayedOrder, escapeCell, formatConditionalRule,
  gridCommand, inRange, joinCellComments, jumpFocus, moveFocus, normalizeRange, parseTsv, pasteCells,
  rangeCells, rangeValues, splitCellComments, toTsv, unescapeCell, usedBounds,
  type ConditionalFormat, type ConditionalOp, type FilterMode, type GridRange, type Position, type Stat,
} from "./grid-parity";
import type { TableEdit } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";

type Props = {
  rows: string[][];
  markdown: string;
  canWrite: boolean;
  render: (at: GridPosition) => ReactNode;
  edit: (at: GridPosition, value: string) => void | Promise<void>;
  /** Confirms that a completed edit is present before conversion can proceed. */
  verifyEdits?: (cells: { at: GridPosition; value: string }[]) => Promise<boolean>;
  sheets?: { label: string }[];
  notePaths?: string[];
  tags?: string[];
  activeSheet?: number;
  onSheetChange?: (index: number) => void;
  waitForWrites?: () => Promise<void>;
  /** Writes a whole pasted block as one undoable edit. */
  editCells: (cells: { at: GridPosition; value: string }[]) => void | Promise<void>;
  plan?: (edit: TableEdit) => void;
  undo?: () => void;
  redo?: () => void;
  /** Opens the table→CSV conversion dialog: Markdown tables cannot hold formulas. */
  onFormula?: () => void;
  /** Exports the grid as XLSX through the host (shown values only). */
  exportXlsx?: (name: string, rows: { text: string; formula: string | null }[][]) => Promise<Uint8Array>;
};

/** The Markdown grid shows the same table as the note and edits it through the shared planners. */
export function MarkdownGrid({ rows, markdown, canWrite, render, edit, verifyEdits, editCells, plan, undo, redo, onFormula, exportXlsx,
  sheets, notePaths, tags, activeSheet, onSheetChange, waitForWrites }: Props) {
  const [at, setAt] = useState<GridPosition>({ row: 0, column: 0 });
  const [anchor, setAnchor] = useState<Position>({ row: 0, column: 0 });
  const [query, setQuery] = useState("");
  const [filterColumn, setFilterColumn] = useState(-1);
  const [filterMode, setFilterMode] = useState<FilterMode>("contains");
  const [sort, setSort] = useState<boolean | null>(null);
  const [freeze, setFreeze] = useState(false);
  const [status, setStatus] = useState("");
  const [formulaHint, setFormulaHint] = useState(false);
  const [converting, setConverting] = useState(false);
  const [rangeMode, setRangeMode] = useState(false);
  const [typing, setTyping] = useState<{ value: string; id: number } | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<number, number>>({});
  const [popout, setPopout] = useState<{ at: GridPosition; draft: string } | null>(null);
  const [conditionalOpen, setConditionalOpen] = useState(false);
  const [conditionalOp, setConditionalOp] = useState<ConditionalOp>(">");
  const [conditionalValue, setConditionalValue] = useState("1000");
  const [conditionalFormat, setConditionalFormat] = useState<ConditionalFormat>("bold");
  const typingId = useRef(0);
  const resizing = useRef<{ column: number; pointer: number; x: number; width: number } | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const pendingEdit = useRef<Promise<boolean>>(Promise.resolve(true));
  const pendingClipboard = useRef<Promise<void>>(Promise.resolve());
  const lastEdits = useRef<{ at: GridPosition; draft: string; value: string }[]>([]);
  const filling = useRef<GridRange | null>(null);
  const actions = useRef<HTMLDetailsElement>(null);
  const width = rows[0]?.length ?? 0;
  const viewActive = sort !== null || query.trim() !== "";
  const [reach, setReach] = useState<GridReach>({ row: 0, column: 0 });
  const shape = gridDisplayShape(rows, viewActive, reach);
  const bounds = viewActive ? usedBounds(rows) : shape;
  const active = { row: Math.min(at.row, Math.max(0, shape.rows - 1)), column: Math.min(at.column, Math.max(0, shape.columns - 1)) };
  const raw = rows[active.row]?.[active.column] ?? "";
  const input = unescapeCell(raw);
  const selection = normalizeRange(anchor, active);
  const view = useMemo(() => ({
    sort: sort === null ? null : { column: active.column, direction: sort ? "descending" as const : "ascending" as const },
    filter: query.trim() ? { column: filterColumn, mode: filterMode, query } : null,
  }), [sort, active.column, filterColumn, filterMode, query]);
  const shownRows = useMemo(() => displayedOrder(rows, view), [rows, view]);
  const multi = selection.bottom !== selection.top || selection.right !== selection.left;
  const values = multi ? rangeValues(rows, selection) : columnValues(rows, shownRows, active.column);
  const selectedValues = rangeValues(rows, selection);
  const sum = calculate(values, "sum");
  function trackEdit(run: () => void | Promise<void>) {
    try { pendingEdit.current = Promise.resolve(run()).then(() => true, () => false); }
    catch { pendingEdit.current = Promise.resolve(false); }
  }
  /** Cells changed by a rule pass after this edit, in existing editCells batches. */
  function conditionalCells(cells: { at: GridPosition; value: string }[]): { at: GridPosition; value: string }[] {
    if (!cells.length) return cells;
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
    lastEdits.current = cells.map(({ at, value }) => ({ at, value, draft: unescapeCell(value) }));
    trackEdit(() => editCells(cells));
  }
  /** Writes a cell value already in Markdown storage form (pipes escaped). */
  function writeStored(at: GridPosition, stored: string, status?: string) {
    if (!canWrite) return;
    const cells = conditionalCells([{ at, value: stored }]);
    const single = cells.length === 1 && cells[0].at.row === at.row && cells[0].at.column === at.column && cells[0].value === stored;
    if (single) {
      lastEdits.current = [{ at, draft: unescapeCell(stored), value: stored }];
      trackEdit(() => edit(at, stored));
    } else commitCells(cells);
    if (status) setStatus(status);
  }
  function writeAt(at: GridPosition, value: string) {
    writeStored(at, escapeCell(value));
  }
  function write(value: string) {
    if (!canWrite) return;
    writeAt(active, flattenCellText(value));
  }
  function writeCells(cells: { at: GridPosition; value: string }[]) {
    if (!canWrite || !cells.length) return;
    commitCells(conditionalCells(cells));
  }
  function openPopout(at: GridPosition) {
    if (!canWrite) return;
    setPopout({ at, draft: unescapeCell(rows[at.row]?.[at.column] ?? "") });
    setTyping(null);
  }
  function commitPopout() {
    if (!popout) return;
    const at = popout.at;
    const value = flattenCellText(popout.draft);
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
  function afterPendingEdit(action: () => void, switching: boolean) {
    if (converting) return;
    setConverting(true);
    void (async () => {
      await pendingClipboard.current;
      await waitForWrites?.();
      const last = lastEdits.current;
      if (!await pendingEdit.current || (last.length && verifyEdits && !await verifyEdits(last))) throw new Error("save failed");
      action();
      setConverting(false);
    })().catch(() => {
      setConverting(false);
      const last = lastEdits.current;
      if (last.length === 1) {
        const [cell] = last;
        setAt(cell.at);
        setTyping({ value: cell.draft, id: ++typingId.current });
        setFormulaHint(needsCsvForFormula(cell.draft));
      }
      setStatus(switching
        ? t("grid.saveBeforeSwitchFailed", "Could not save the cells. Try again before switching tables.")
        : last.length > 1
          ? t("grid.saveCellsBeforeConvertFailed", "Could not save the cells. Try again before converting.")
          : t("grid.saveBeforeConvertFailed", "Could not save the cell. Try again before converting."));
    });
  }
  function requestConversion() { if (onFormula) afterPendingEdit(onFormula, false); }
  // An undo/redo changes the order again, so a message from the earlier action
  // (such as "Writing this order to the note.") must not linger (R9).
  function actUndo() { setStatus(""); undo?.(); }
  function actRedo() { setStatus(""); redo?.(); }
  function select(next: GridPosition, extend = false) {
    setFormulaHint(false);
    setTyping(null);
    setAt(next);
    setReach((current) => next.row > current.row || next.column > current.column
      ? { row: Math.max(current.row, next.row), column: Math.max(current.column, next.column) } : current);
    if (!extend) setAnchor(next);
    table.current?.querySelector<HTMLElement>(`[data-grid-cell="${gridAddress(next)}"]`)?.focus();
  }
  async function clipboard(mode: "copy" | "cut" | "paste") {
    if (!canWrite && mode !== "copy") return;
    try {
      if (mode === "paste") {
        const pasted = parseTsv(await navigator.clipboard.readText());
        const cells = pasteCells(bounds, { row: selection.top, column: selection.left }, pasted);
        const batch = cells.map((at) => ({
          at,
          value: escapeCell(pasted[at.row - selection.top]?.[at.column - selection.left] ?? ""),
        }));
        if (!canWrite || !batch.length) return;
        const applied = conditionalCells(batch);
        lastEdits.current = applied.map(({ at, value }) => ({ at, value, draft: unescapeCell(value) }));
        trackEdit(() => editCells(applied));
        setStatus(t("grid.pasted", "Pasted {count} cells.", { count: cells.length }));
        return;
      }
      const lines: string[][] = [];
      for (let row = selection.top; row <= selection.bottom; row += 1) {
        const line: string[] = [];
        for (let column = selection.left; column <= selection.right; column += 1) {
          line.push(unescapeCell(rows[row]?.[column] ?? ""));
        }
        lines.push(line);
      }
      await navigator.clipboard.writeText(toTsv(lines));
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
    if (ctrl && ["c", "x", "v"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      const name = event.key.toLowerCase();
      runClipboard(name === "v" ? "paste" : name === "x" ? "cut" : "copy");
      return;
    }
    if (canWrite && ctrl && event.key.toLowerCase() === "d") {
      event.preventDefault();
      writeCells(fillDownCells(rows, selection));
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
    if (ctrl && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      select(jumpFocus(event.key as "Home" | "End", bounds), event.shiftKey);
      return;
    }
    if (canWrite && !ctrl && !event.altKey && !event.nativeEvent.isComposing && event.key.length === 1) {
      event.preventDefault();
      setTyping({ value: event.key, id: ++typingId.current });
      setFormulaHint(needsCsvForFormula(event.key));
      return;
    }
    const next = moveFocus(position, event.key, { shift: event.shiftKey, jump: ctrl }, bounds);
    if (next) {
      event.preventDefault();
      select(next, event.shiftKey);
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
  ] as const;
  const items: { edit: TableEdit; label: string; disabled?: boolean }[] = [
    { edit: { op: "insert_row", row: Math.max(1, row) }, label: t("grid.rowAbove", "Insert row above") },
    { edit: { op: "insert_row", row: row + 1 }, label: t("grid.rowBelow", "Insert row below") },
    { edit: { op: "insert_column", column }, label: t("grid.columnLeft", "Insert column left") },
    { edit: { op: "insert_column", column: column + 1 }, label: t("grid.columnRight", "Insert column right") },
    { edit: { op: "delete_row", row }, label: t("grid.removeRow", "Remove row"), disabled: row === 0 },
    { edit: { op: "delete_column", column }, label: t("grid.removeColumn", "Remove column"), disabled: width < 2 },
    { edit: { op: "duplicate_row", row }, label: t("grid.duplicateRow", "Duplicate row"), disabled: row === 0 },
    { edit: { op: "duplicate_column", column }, label: t("grid.duplicateColumn", "Duplicate column") },
    { edit: { op: "move_row", from: row, to: row - 1 }, label: t("grid.moveRowUp", "Move row up"), disabled: row < 2 },
    { edit: { op: "move_row", from: row, to: row + 1 }, label: t("grid.moveRowDown", "Move row down"), disabled: row === 0 || row + 1 >= rows.length },
    { edit: { op: "move_column", from: column, to: column - 1 }, label: t("grid.moveColumnLeft", "Move column left"), disabled: column < 1 },
    { edit: { op: "move_column", from: column, to: column + 1 }, label: t("grid.moveColumnRight", "Move column right"), disabled: column + 1 >= width },
    { edit: { op: "fill_down", column, from_row: row, to_row: rows.length - 1 }, label: t("grid.fillDown", "Fill to last row"),
      disabled: row === 0 || row + 1 >= rows.length },
  ];
  const typeHint = inferColumnType(rows, column);
  const statusMessage = gridStatusMessage({
    query, count: Math.max(0, shownRows.length - 1), total: Math.max(0, rows.length - 1), status,
    label: (count, total) => t("grid.filteredCount", "Showing {count} of {total} rows.", { count, total }),
  });

  return <div className={`markdown-grid${freeze ? " sheet-freeze" : ""}`} aria-busy={converting}
    onKeyDownCapture={(event) => { if (converting) { event.preventDefault(); event.stopPropagation(); } }}>
    <div className="grid-toolbar" role="toolbar" aria-label={t("grid.toolbar", "Grid formatting")}>
      <div className="toolgroup">
        {canWrite && tool("undo", undefined, actUndo, undefined, !undo)}
        {canWrite && tool("redo", undefined, actRedo, undefined, !redo)}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        {canWrite && marks.map(({ marker, icon, label }) => <button key={icon} type="button" className="icobtn"
          aria-label={label} title={label} disabled={!input} onClick={() => {
            const wrapped = input.startsWith(marker) && input.endsWith(marker) && input.length > 2 * marker.length;
            write(wrapped ? input.slice(marker.length, -marker.length) : `${marker}${input}${marker}`);
          }}><Icon name={icon} /></button>)}
        {canWrite && (onFormula || !exportXlsx) && tool("formula", undefined, () => {
          if (onFormula) requestConversion();
          else table.current?.closest(".markdown-grid")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus();
        })}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        {canWrite && plan && tool("addRow", undefined, () => plan({ op: "insert_row", row: row + 1 }))}
        {canWrite && plan && tool("addColumn", undefined, () => plan({ op: "insert_column", column: column + 1 }))}
        {canWrite && plan && <details className="grid-actions">
          <summary className="icobtn" aria-label={t("grid.delete", "Delete row or column")}
            title={t("grid.delete", "Delete row or column")}><Icon name="trash" /></summary>
          <div className="grid-action-menu">
            <button type="button" className="secondary" disabled={row === 0}
              onClick={() => plan({ op: "delete_row", row })}>{t("grid.removeRow", "Remove row")}</button>
            <button type="button" className="secondary" disabled={width < 2}
              onClick={() => plan({ op: "delete_column", column })}>{t("grid.removeColumn", "Remove column")}</button>
          </div>
        </details>}
        {tool("sort", t("grid.sortViewAscending", "Sort column ascending (view only)"), () => {
          setSort(sort === false ? null : false);
          setStatus(sort === false ? "" : t("grid.sortViewOnly", "Sorted in the view; the note is unchanged."));
        }, sort === false)}
        {tool("sortDesc", t("grid.sortViewDescending", "Sort column descending (view only)"), () => {
          setSort(sort === true ? null : true);
          setStatus(sort === true ? "" : t("grid.sortViewOnly", "Sorted in the view; the note is unchanged."));
        }, sort === true)}
        {canWrite && plan && sort !== null && <button type="button" className="secondary" data-keep-sort
          onClick={() => {
            plan({ op: "sort", column, direction: sort ? "descending" : "ascending" });
            setSort(null);
            setStatus(t("grid.keepSaved", "Writing this order to the note."));
          }}>{t("grid.keepOrder", "Keep this order")}</button>}
        {tool("freeze", undefined, () => setFreeze(!freeze), freeze)}
        <output className="grid-column-type" title={t("grid.columnTypeHint", "Display hint; plain text is stored")}
          aria-label={t("grid.columnType", "Column type")}>{t(`grid.type.${typeHint}`, typeHint)}</output>
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <label className="grid-filter">
        <span className="sr-only">{t("grid.filter", "Filter rows")}</span>
        <select aria-label={t("grid.filterColumn", "Filter column")} value={filterColumn}
          onChange={(event) => setFilterColumn(Number(event.currentTarget.value))}>
          {Array.from({ length: width }, (_, index) => <option key={index} value={index}>{columnName(index)}</option>)}
          <option value={-1}>{t("grid.allColumns", "All columns")}</option>
        </select>
        <select aria-label={t("grid.filterMode", "Filter condition")} value={filterMode}
          onChange={(event) => setFilterMode(event.currentTarget.value as FilterMode)}>
          <option value="contains">{t("grid.contains", "Contains")}</option>
          <option value="equals">{t("grid.equals", "Equals")}</option>
          <option value="greater">{t("grid.greater", "Greater than")}</option>
          <option value="less">{t("grid.less", "Less than")}</option>
        </select>
        <input type="search" value={query} placeholder={t("grid.filter", "Filter rows")}
          aria-label={t("grid.filter", "Filter rows")} onChange={(event) => setQuery(event.currentTarget.value)} />
      </label>
      {canWrite && <details className="grid-actions" data-calculate>
        <summary className="icobtn" aria-label={t("grid.calculate", "Calculate")}
          title={t("grid.calculate", "Calculate")}><Icon name="matrix" /></summary>
        <div className="grid-action-menu">
          <p>{multi ? t("grid.selectionStats", "Selected cells") : t("grid.columnStats", "Column {column}", { column: columnName(column) })}</p>
          {(["sum", "average", "count", "min", "max"] as Stat[]).map((id) => <button key={id} type="button" className="secondary"
            data-stat={id} onClick={() => setStatus(`${t(`grid.stat.${id}`, id)}: ${calculate(values, id) || "—"}`)}>
            {t(`grid.stat.${id}`, id)}</button>)}
          <button type="button" className="secondary" data-insert-calculation disabled={!sum}
            onClick={() => { write(sum); setStatus(t("grid.insertedValue", "Inserted {value} as a plain value.", { value: sum })); }}>
            {t("grid.insertResult", "Insert total into this cell")}</button>
        </div>
      </details>}
      {canWrite && plan && <details ref={actions} className="grid-actions">
        <summary className="icobtn" aria-label={t("grid.actions", "Cell actions")}
          title={t("grid.actions", "Cell actions")}><Icon name="dots" /></summary>
        <div className="grid-action-menu">
          <button type="button" className="secondary" data-conditional-open onClick={() => {
            if (actions.current) actions.current.open = false;
            setConditionalOpen(true);
          }}>{t("grid.cf.open", "Conditional formatting…")}</button>
          {items.map((item) => <button key={item.label} type="button" className="secondary" disabled={item.disabled} onClick={() => {
            if (actions.current) { actions.current.open = false; actions.current.querySelector("summary")?.focus(); }
            plan(item.edit);
          }}>{item.label}</button>)}
          <label>{t("grid.alignment", "Column alignment")}
            <select aria-label={t("grid.alignment", "Column alignment")} value="" onChange={(event) => {
              const alignment = event.currentTarget.value as "left" | "center" | "right" | "none";
              plan({ op: "set_alignment", column, alignment });
            }}>
              <option value="" disabled>{t("grid.alignment", "Column alignment")}</option>
              <option value="none">{t("grid.unsetAlignment", "Default")}</option>
              <option value="left">{t("grid.left", "Left")}</option>
              <option value="center">{t("grid.center", "Center")}</option>
              <option value="right">{t("grid.right", "Right")}</option>
            </select>
          </label>
        </div>
      </details>}
      <span className="grow" />
      <details className="grid-actions">
        <summary className="icobtn" aria-label={t("grid.export", "Export")} title={t("grid.export", "Export")}><Icon name="file" /></summary>
        <div className="grid-action-menu">
          <button type="button" className="secondary" onClick={() => downloadGrid("table.csv", "text/csv", csvText(rows.map((cells) =>
            cells.map((cell) => cell.replace(/\\\|/g, "|")))))}>
            {t("grid.exportCsv", "Export CSV")}
          </button>
          <button type="button" className="secondary" data-grid-copy
            onClick={() => runClipboard("copy")}>{t("grid.copy", "Copy selection as TSV")}</button>
          <button type="button" className="secondary" data-grid-paste
            disabled={!canWrite} onClick={() => runClipboard("paste")}>{t("grid.paste", "Paste TSV")}</button>
          <button type="button" className="secondary" onClick={() => downloadGrid("table.md", "text/markdown", markdown)}>{t("grid.exportMarkdown", "Export Markdown")}</button>
          {exportXlsx && <button type="button" className="secondary" onClick={() => {
            const cells = rows.map((line) => line.map((cell) => ({
              text: unescapeCell(cell), formula: null,
            })));
            void exportXlsx("table.xlsx", cells).then((bytes) =>
              downloadBytes("table.xlsx", bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
          }}>{t("grid.exportXlsx", "Export XLSX")}</button>}
        </div>
      </details>
      {statusMessage && <span className="grid-status" role="status">{statusMessage}</span>}
    </div>
    <CellBar key={`${gridAddress(active)}:${typing?.id ?? 0}`} at={active} value={input} canWrite={canWrite} onCommit={write}
      onPopout={() => openPopout(active)}
      initialDraft={typing?.value}
      suggest={(value, caret, forced) => suggestGrid(value, caret, {
        paths: notePaths ?? [], tags: tags ?? [],
        columnValues: columnValues(rows, viewActive ? shownRows : rows.map((_, index) => index), active.column),
      }, forced)}
      onFill={(value) => writeCells(rangeCells(selection).map((at) => ({ at, value: escapeCell(value) })))}
      onDraftChange={(draft) => setFormulaHint(needsCsvForFormula(draft))} />
    {formulaHint && <p className="grid-formula-hint" role="status">
      {t("grid.markdownFormulaLiteral", "Markdown tables store this as text. Formulas work in CSV.")}{" "}
      {onFormula && <button type="button" className="grid-convert-link" onClick={requestConversion}>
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
    <div className="base-scroll fullscreen-table" onScroll={viewActive ? undefined : (event) => {
      const box = event.currentTarget;
      setReach((current) => reachAfterScroll(current, shape, {
        top: box.scrollTop, left: box.scrollLeft, height: box.clientHeight, width: box.clientWidth,
        scrollHeight: box.scrollHeight, scrollWidth: box.scrollWidth,
      }));
    }}>
      <table className="base-grid sheet-grid" role="grid" aria-label={t("grid.table", "Table")} aria-readonly={!canWrite} ref={table}>
        <colgroup><col className="grid-row-label" />{Array.from({ length: shape.columns }, (_, index) =>
          <col className="grid-column" key={index} style={columnWidths[index] ? { width: columnWidths[index] } : undefined} />)}</colgroup>
        <thead><tr><th className="sheet-corner" aria-hidden="true" />
          {Array.from({ length: shape.columns }, (_, index) => <th key={index} className="sheet-letter" scope="col"
            draggable={canWrite && !!plan} data-column-header={index}
            onDragStart={(event) => {
              if ((event.target as HTMLElement).closest(".grid-column-resizer")) return;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-frostflake-grid-column", String(index));
            }}
            onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-grid-column")) event.preventDefault(); }}
            onDrop={(event) => {
              const from = Number(event.dataTransfer.getData("application/x-frostflake-grid-column"));
              if (!Number.isInteger(from) || from === index || from < 0) return;
              event.preventDefault(); event.stopPropagation();
              plan?.({ op: "move_column", from, to: index });
            }}>{columnName(index)}
            <span className="grid-column-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
              aria-label={t("grid.resizeColumn", "Resize column {column}", { column: columnName(index) })}
              aria-valuemin={72} aria-valuemax={640} aria-valuenow={Math.round(columnWidths[index] ?? 164)}
              onPointerDown={(event) => {
                event.preventDefault(); event.stopPropagation();
                const measured = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 164;
                resizing.current = { column: index, pointer: event.pointerId, x: event.clientX, width: measured };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const drag = resizing.current;
                if (!drag || drag.pointer !== event.pointerId || drag.column !== index) return;
                setColumnWidths((old) => ({ ...old, [index]: Math.max(72, Math.min(640, drag.width + event.clientX - drag.x)) }));
              }}
              onPointerUp={() => { resizing.current = null; }} onPointerCancel={() => { resizing.current = null; }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault(); event.stopPropagation();
                const measured = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 164;
                setColumnWidths((old) => ({ ...old, [index]: Math.max(72, Math.min(640, measured + (event.key === "ArrowRight" ? 16 : -16))) }));
              }} />
          </th>)}
        </tr></thead>
        <tbody>
          {(viewActive ? shownRows : Array.from({ length: shape.rows }, (_, index) => index)).map((rowIndex) => {
            const cells = rows[rowIndex] ?? [];
            return <tr key={rowIndex} className={rowIndex === 0 ? "sheet-head" : undefined}>
              <th className="sheet-number" scope="row" draggable={rowIndex > 0 && canWrite && !!plan}
                data-row-header={rowIndex}
                onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("application/x-frostflake-grid-row", String(rowIndex)); }}
                onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-grid-row")) event.preventDefault(); }}
                onDrop={(event) => {
                  const from = Number(event.dataTransfer.getData("application/x-frostflake-grid-row"));
                  if (!Number.isInteger(from) || from < 1 || from === rowIndex || rowIndex < 1) return;
                  event.preventDefault(); event.stopPropagation();
                  plan?.({ op: "move_row", from, to: rowIndex });
                }}>{rowIndex + 1}</th>
              {Array.from({ length: shape.columns }, (_, columnIndex) => {
                const position = { row: rowIndex, column: columnIndex };
                const address = gridAddress(position);
                return <td key={columnIndex} role="gridcell" data-grid-cell={address}
                  aria-label={t("grid.cell", "{address}: {value}", { address, value: cells[columnIndex] || t("grid.empty", "empty") })}
                  aria-selected={inRange(position, selection)} tabIndex={rowIndex === row && columnIndex === column ? 0 : -1}
                  onFocus={() => { setAt(position); setTyping(null); setFormulaHint(false); }}
                  onClick={() => select(position, rangeMode)} onKeyDown={(event) => key(event, position)}
                  onDoubleClick={canWrite ? (event) => {
                    event.preventDefault();
                    select(position);
                    if (isLongCell(unescapeCell(cells[columnIndex] ?? ""))) openPopout(position);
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
                    if (actions.current) { actions.current.open = true; actions.current.querySelector("summary")?.focus(); }
                  } : undefined}>
                  {render(position)}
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
    {sheets && sheets.length > 1 && <div className="grid-sheet-tabs" role="tablist" aria-label={t("grid.tablesInNote", "Tables in this note")}>
      {sheets.map((sheet, index) => <button key={index} type="button" role="tab" aria-selected={index === activeSheet}
        onClick={() => { if (index !== activeSheet && onSheetChange) afterPendingEdit(() => onSheetChange(index), true); }}>
        {sheet.label}</button>)}
    </div>}
    <div className="grid-touchbar" role="toolbar" aria-label={t("grid.touchActions", "Grid actions")}
      onPointerDown={(event) => event.preventDefault()}>
      <button type="button" disabled={!canWrite} onClick={() => {
        if (isLongCell(input)) openPopout(active);
        else table.current?.closest(".markdown-grid")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus();
      }}><Icon name="drawing" /><span>{t("grid.touchEdit", "Edit")}</span></button>
      <button type="button" aria-pressed={rangeMode} onClick={() => setRangeMode(!rangeMode)}>
        <Icon name="matrix" /><span>{t("grid.touchRange", "Range")}</span></button>
      <button type="button" disabled={!canWrite || !undo} onClick={actUndo}>
        <Icon name="undo" /><span>{t("grid.undo", "Undo")}</span></button>
      <button type="button" disabled={!canWrite || !redo} onClick={actRedo}>
        <Icon name="redo" /><span>{t("grid.redo", "Redo")}</span></button>
      <button type="button" onClick={() => runClipboard("copy")}>
        <Icon name="file" /><span>{t("grid.touchCopy", "Copy")}</span></button>
      <button type="button" disabled={!canWrite} onClick={() => runClipboard("paste")}>
        <Icon name="file" /><span>{t("grid.touchPaste", "Paste")}</span></button>
      <button type="button" disabled={!canWrite || !plan} onClick={() => plan?.({ op: "insert_row", row: row + 1 })}>
        <Icon name="plus" /><span>{t("grid.addRow", "Add row")}</span></button>
      <details className="grid-touch-more">
        <summary role="button" aria-label={t("grid.touchMore", "More")}><Icon name="dots" /><span>{t("grid.touchMore", "More")}</span></summary>
        <div className="grid-action-menu">
          <button type="button" disabled={!canWrite} onClick={(event) => {
            writeCells(fillDownCells(rows, selection)); event.currentTarget.closest("details")?.removeAttribute("open");
          }}>{t("grid.touchFillDown", "Fill down")}</button>
          {([[-24, "grid.narrowColumn", "Narrow column"], [24, "grid.widenColumn", "Widen column"]] as const).map(([step, key, label]) =>
            <button key={key} type="button" onClick={(event) => {
              const measured = table.current?.querySelectorAll<HTMLElement>("th.sheet-letter")[column]?.getBoundingClientRect().width ?? 164;
              setColumnWidths((old) => ({ ...old, [column]: Math.max(72, Math.min(640, measured + step)) }));
              event.currentTarget.closest("details")?.removeAttribute("open");
            }}>{t(key, label)}</button>)}
          {plan && items.map((item) => <button key={item.label} type="button" disabled={!canWrite || item.disabled}
            onClick={(event) => { plan(item.edit); event.currentTarget.closest("details")?.removeAttribute("open"); }}>{item.label}</button>)}
        </div>
      </details>
    </div>
  </div>;
}
