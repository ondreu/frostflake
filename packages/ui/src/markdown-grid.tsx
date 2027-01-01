import { lazy, Suspense, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties,
  type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type Ref, type SyntheticEvent } from "react";
import { PathFinder } from "./vault-paths.ts";
import { flushSync } from "react-dom";
import { acceptSuggestion, columnName, flattenCellText, GRID_COLUMN_WIDTH, gridDisplayShape, gridViewportColumns, gridViewportRows, isLongCell, needsCsvForFormula, popoutEditorRows, reachAfterScroll, suggestGrid, type GridReach, type GridSuggestion } from "./grid";
import { GRID_TOOLS, gridStatusMessage, inferColumnType } from "./grid-tools";
import { CopiedCells, type Held } from "./grid-copied";
import { blockLines, clipboardCells, readGridClipboard, writeGridClipboard } from "./grid-clipboard";
import { CellBar, closeMenu, csvText, FieldHelp, GridMenu, GridMenuItem, downloadGrid, gridAddress, type GridPosition } from "./grid-controls";
import { GridDialog } from "./grid-dialog";
import { helperFormula, openHelper, pickReferenceInto, type HelperState } from "./formula-args";
import { closeFormula, cycleFixed, functionHint, isFormula, moveCells, rangeReference, referencedRanges, referencePlace, shiftFormula, suggestFunctions } from "./grid-formula";
import { GridRow, type RowLook } from "./grid-row";
import { followCells } from "./cell-drag";
import { cellSelection, fillTarget, selectionGrip, selectedCells, selectionRange, selectLine, tilePasted, totalPlan, travelCells, type GridSelection, type TotalPlan } from "./grid-selection";
import { fillDownCells, fillSeriesCells } from "./grid-series";
import {
  applyConditionalFormatting, calculate, columnValues, displayedOrder, escapeCell, formatConditionalRule,
  gridCommand, inRange, joinCellComments, normalizeRange, onShownRows, pasteCells,
  rangeCells, shownRow, splitCellComments, toTsv, unescapeCell, usedBounds,
  type Bounds, type ConditionalFormat, type ConditionalOp, type FilterMode, type GridRange, type Stat,
} from "./grid-parity";
import type { DraggedCells, NoteHost, TableEdit } from "./host";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { PopMenu, pointBox, type MenuPoint, type PopItem } from "./pop-menu";
import { lineItems } from "./table-parts";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth";

let HelperPanel: typeof import("./formula-helper").default | null = null;
const loadHelper = () => import("./formula-helper").then((module) => { HelperPanel = module.default; return module; });
const LazyHelper = lazy(loadHelper);

export type GridHandle = { flush: () => Promise<boolean> };

type CellWrite = { at: GridPosition; value: string };
type Props = {
  rows: string[][];
  markdown: string;
  canWrite: boolean;
  render: (at: GridPosition) => ReactNode;
  edit: (at: GridPosition, value: string) => void | Promise<void>;
  /** A CSV sheet: values are stored as they are, and formulas work. */
  csv?: boolean;
  /** What the formulas of a CSV sheet come to; null for any other cell. */
  values?: (string | null)[][];
  handle?: Ref<GridHandle>;
  /** Whose notes a `[[` in a cell offers. */
  noteHost?: NoteHost;
  tags?: string[];
  /** Writes a whole pasted block as one undoable edit. */
  /** `moved`: the cells were dragged from there. */
  editCells: (cells: CellWrite[], moved?: DraggedCells) => void | Promise<void>;
  plan?: (edit: TableEdit) => Promise<void>;
  undo?: () => void;
  redo?: () => void;
  /** Opens the table→CSV conversion dialog: Markdown tables cannot hold formulas. */
  onFormula?: () => void;
  /** What a formula would come to in a cell of a CSV sheet, without writing it. */
  preview?: (at: GridPosition, formula: string) => Promise<string>;
  /** A cell is open or being dragged: new rows from elsewhere wait. */
  onEditing?: (editing: boolean) => void;
  workbookActions?: ReactNode;
  /** Saves the table as a CSV file, after saying what that leaves out. */
  onExportCsv?: () => void;
  importAction?: { onClick: () => void; disabled: boolean };
};

/** What is being typed, in the cell or in the bar above; both show it. */
type Draft = {
  at: GridPosition;
  value: string;
  where: "cell" | "bar";
  caret: number;
  /** Changes when the text or caret was set for the user, so the field takes it over. */
  id: number;
  /** Typed over the cell: the arrow keys then finish it, as in a spreadsheet. */
  over?: boolean;
  /** Could not be written: only the user's own Enter tries again, nothing else does. */
  failed?: boolean;
  /** The reference the pointer wrote last: another click changes it. */
  picked?: { start: number; end: number; from: GridPosition };
};
/** A total waiting for its cell. */
type Placing = TotalPlan & { value: string; formula: string | null };

const NO_CELLS: string[] = [];
const HEAD_HEIGHT = 32;
const NUMBER_WIDTH = "3em";
const FIELD = "[data-grid-field]";

/** The Grid: a Markdown table, or a CSV block or file with formulas. It works as a spreadsheet does and edits through the shared planners. */
export function MarkdownGrid({ rows, markdown, canWrite, csv = false, values, handle, render, edit, editCells, plan, undo, redo, onFormula, preview,
  onEditing, workbookActions, onExportCsv, importAction, noteHost, tags }: Props) {
  const [selection, setSelection] = useState<GridSelection>(() => cellSelection({ row: 0, column: 0 }));
  const [query, setQuery] = useState("");
  const [columnMenu, setColumnMenu] = useState<{ index: number; trigger: HTMLButtonElement } | null>(null);
  const [filterDraft, setFilterDraft] = useState({ all: false, mode: "contains" as FilterMode, query: "" });
  const columnPopover = useRef<HTMLDivElement>(null);
  const filterId = useId();

  const [filterColumn, setFilterColumn] = useState(-1);
  const [filterMode, setFilterMode] = useState<FilterMode>("contains");
  const [sort, setSort] = useState<{ column: number; direction: "ascending" | "descending" } | null>(null);
  /** The rows above and the columns left of this cell stay in view. */
  const [freeze, setFreeze] = useState<GridPosition | null>(null);
  const [frozenTops, setFrozenTops] = useState<number[]>([]);
  const [status, setStatus] = useState("");
  const [converting, setConverting] = useState(false);
  const [rangeMode, setRangeMode] = useState(false);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const [picker, setPicker] = useState<{ items: GridSuggestion[]; index: number } | null>(null);
  const [placing, setPlacing] = useState<Placing | null>(null);
  /** Where a dragged block or fill would land. */
  const [goal, setGoal] = useState<GridRange | null>(null);
  const [lineGoal, setLineGoal] = useState<{ kind: "columns" | "rows"; to: number; edge: "before" | "after" } | null>(null);
  const [replacing, setReplacing] = useState<{ count: number; run: () => void } | null>(null);
  const [menu, setMenu] = useState<{ at: MenuPoint; row?: number; column?: number } | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<number, number>>({});
  const [popout, setPopout] = useState<{ at: GridPosition; draft: string } | null>(null);
  const [conditionalOpen, setConditionalOpen] = useState(false);
  const [conditionalOp, setConditionalOp] = useState<ConditionalOp>(">");
  const [conditionalValue, setConditionalValue] = useState("1000");
  const [conditionalFormat, setConditionalFormat] = useState<ConditionalFormat>("bold");
  /** The formula helper: while it asks for an argument, a press on cells fills that in. */
  const [helper, setHelper] = useState<HelperState | null>(null);
  const helperField = useRef<HTMLInputElement>(null);
  const draftNow = useRef<Draft | null>(null);
  const draftId = useRef(0);
  const resizing = useRef<{ column: number; pointer: number; x: number; width: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLTableCellElement>(null);
  const barField = useRef<HTMLInputElement>(null);
  const cellField = useRef<HTMLInputElement>(null);
  const [viewport, setViewport] = useState({ width: 0, rows: 0, label: 0 });
  const movingFocus = useRef(false);
  /** The press a click belongs to: a mouse did its work on the way down, a finger does it here. */
  const press = useRef<{ touch: boolean; done: boolean } | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const pendingEdit = useRef<Promise<boolean>>(Promise.resolve(true));
  /** Writes not yet in the file. */
  const saving = useRef(0);
  const pendingClipboard = useRef<Promise<void>>(Promise.resolve());
  const lastEdits = useRef<{ at: GridPosition; draft: string; value: string }[]>([]);
  const [copied] = useState(() => new CopiedCells());
  const frozenRows = useRef(0);
  useEffect(() => () => stopDrag.current?.(), []);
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
        label: width,
        rows: gridViewportRows(box.clientHeight - fixedHeight, rowHeight),
      };
      setViewport((current) => current.width === next.width && current.rows === next.rows && current.label === next.label ? current : next);
      let top = HEAD_HEIGHT;
      const tops = Array.from({ length: frozenRows.current }, (_, row) => {
        const at = top;
        top += body?.[row]?.getBoundingClientRect().height ?? 0;
        return at;
      });
      tops.push(top);
      setFrozenTops((current) => current.join() === tops.join() ? current : tops);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [freeze]);
  const width = csv ? rows.reduce((largest, line) => Math.max(largest, line.length), 0) : rows[0]?.length ?? 0;
  const toStored = csv ? (value: string) => value : escapeCell;
  const fromStored = csv ? (value: string) => value : unescapeCell;
  /** The table as it is read: formulas by their values. Sorting, filtering and sums go by this. */
  const seen = useMemo(() => !csv || !values ? rows
    : rows.map((line, row) => line.map((value, column) => values[row]?.[column] ?? value)), [csv, rows, values]);
  const viewActive = sort !== null || query.trim() !== "";
  const [reach, setReach] = useState<GridReach>({ row: 0, column: 0 });
  const display = gridDisplayShape(rows, viewActive, reach);
  const viewportColumns = viewActive ? 0 : gridViewportColumns(viewport.width, columnWidths);
  const shape = {
    // A longer CSV file shows whole; the limits are for growing it here.
    rows: viewActive ? display.rows : Math.max(display.rows, viewport.rows, rows.length),
    columns: Math.max(display.columns, width, viewportColumns),
  };
  const used = usedBounds(rows);
  const bounds = viewActive ? { ...used, columns: shape.columns } : shape;
  const displayedWidths = Array.from({ length: shape.columns }, (_, column) => columnWidths[column] ?? GRID_COLUMN_WIDTH);
  const columnTotal = displayedWidths.reduce((total, width) => total + width, 0);
  const view = useMemo(() => ({
    sort,
    filter: query.trim() ? { column: filterColumn, mode: filterMode, query } : null,
  }), [sort, filterColumn, filterMode, query]);
  const shownRows = useMemo(() => displayedOrder(seen, view), [seen, view]);
  const shownNow = useRef<number[] | null>(null);
  shownNow.current = viewActive ? shownRows : null;
  // The view may hide the row that was active; nothing may be written to a row nobody sees.
  const at = selection.active;
  const activeRow = viewActive ? shownRow(shownRows, at.row) : at.row;
  const active = { row: Math.min(activeRow, Math.max(0, shape.rows - 1)), column: Math.min(at.column, Math.max(0, shape.columns - 1)) };
  useEffect(() => {
    if (activeRow === at.row) return;
    setDraft(null);
    setSelection(cellSelection({ row: activeRow, column: at.column }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRow, at]);
  const raw = rows[active.row]?.[active.column] ?? "";
  const input = fromStored(raw);
  // A sorted or filtered view shows rows out of order or not at all, so a range
  // over several rows could change rows nobody sees selected: it stays in one row.
  const block = viewActive && (selection.kind === "columns" || selection.kind === "all" || selection.extent.row !== active.row)
    ? normalizeRange(active, active) : selectionRange({ ...selection, active }, used);
  const ranges = [...selection.extra, block];
  const multi = selection.extra.length > 0 || block.bottom !== block.top || block.right !== block.left;
  const chosen = useMemo(() => selectedCells(ranges), [JSON.stringify(ranges)]); // eslint-disable-line react-hooks/exhaustive-deps
  // The names over whole columns are not among their values.
  const selectedValues = chosen.filter(({ row }) => row > 0 || selection.kind === "cells" || selection.kind === "rows")
    .map(({ row, column }) => seen[row]?.[column] ?? "").filter((value) => value.trim() !== "");
  const numbers = multi ? selectedValues : columnValues(seen, shownRows, active.column);
  const sum = calculate(numbers, "sum");
  const single = !selection.extra.length;
  const canMove = canWrite && !viewActive && single && !draft && !placing;
  const frozenColumns = Math.min(freeze?.column ?? 0, shape.columns);
  // The row of names stays in view anyway; a sorted or filtered view keeps only that one.
  frozenRows.current = Math.max(1, viewActive ? 1 : freeze?.row ?? 1);

  const helping = helper !== null;
  const helpingNow = useRef(helping);
  helpingNow.current = helping;
  // Ready before it is asked for: what is typed next is meant for it.
  useEffect(() => { if (csv && canWrite) void loadHelper(); }, [csv, canWrite]);
  const asking = helper?.fn != null && helper.fn.args.length > 0;
  useEffect(() => {
    if (!helping) return;
    // The cells stay as they are while a formula is made of them.
    onEditing?.(true);
    return () => onEditing?.(draftNow.current !== null);
  }, [helping, onEditing]);
  // Until an argument is asked for, the formula goes to the cell that is chosen.
  useEffect(() => {
    if (!asking) setHelper((now) => now && (now.at.row !== active.row || now.at.column !== active.column)
      ? { ...now, at: { row: active.row, column: active.column } } : now);
  }, [asking, active.row, active.column]);
  function setDraft(next: Draft | null) {
    draftNow.current = next;
    setDraftState(next);
    if (!next) setPicker(null);
    else setHelper(null);
    onEditing?.(next !== null || helpingNow.current);
  }
  function restoreDraft(edits: typeof lastEdits.current) {
    if (edits.length !== 1 || lastEdits.current !== edits) return;
    const [cell] = edits;
    // The draft belongs to that cell alone: a view that hides it ends.
    if (shownNow.current && !shownNow.current.includes(cell.at.row)) { setSort(null); setQuery(""); }
    setSelection(cellSelection(cell.at));
    setDraft({ at: cell.at, value: cell.draft, where: "cell", caret: cell.draft.length, id: ++draftId.current, failed: true });
  }
  function trackEdit(run: () => void | Promise<void>) {
    const edits = lastEdits.current;
    const failed = () => { restoreDraft(edits); return false; };
    saving.current += 1;
    try { pendingEdit.current = Promise.resolve(run()).then(() => true, failed); }
    catch { pendingEdit.current = Promise.resolve(failed()); }
    void pendingEdit.current.finally(() => { saving.current -= 1; });
  }
  /** Cells changed by a rule pass after this edit, in existing editCells batches. */
  function conditionalCells(cells: CellWrite[]): CellWrite[] {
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
    const merged = new Map<string, CellWrite>();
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
  function commitCells(cells: CellWrite[], moved?: DraggedCells) {
    if (!canWrite || !cells.length) return;
    lastEdits.current = cells.map(({ at, value }) => ({ at, value, draft: fromStored(value) }));
    trackEdit(() => editCells(cells, moved));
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
  function writeCells(cells: CellWrite[], moved?: DraggedCells) {
    if (!canWrite || !cells.length) return;
    commitCells(conditionalCells(cells), moved);
  }

  // ---------- Typing: one draft, shown in the cell and in the bar ----------

  /** Opens a cell. `over` is text that takes the place of what it holds. */
  function open(where: "cell" | "bar", over?: string, caret?: number) {
    if (!canWrite) return;
    const value = over ?? input;
    setDraft({ at: active, value, where, caret: caret ?? value.length, id: ++draftId.current, over: over !== undefined && caret === undefined });
    if (over !== undefined) refresh(value, caret ?? value.length);
  }
  const linked = useRef<PathFinder | null>(null);
  function refresh(value: string, caret: number, forced = false) {
    const link = csv && isFormula(value) ? null : /\[\[([^\[\]|#^]*)$/.exec(value.slice(0, caret));
    if (link && noteHost) {
      linked.current ??= new PathFinder(noteHost, {});
      // More came than what is offered already, and the same words are still there.
      void linked.current.find(link[1]).then((other) => { if (other && draftNow.current?.value === value) refresh(value, caret, forced); }, () => {});
    }
    const items = csv && isFormula(value) ? suggestFunctions(value, caret) : suggestGrid(value, caret, {
      paths: linked.current?.paths ?? [], tags: tags ?? [],
      columnValues: columnValues(seen, viewActive ? shownRows : rows.map((_, index) => index), active.column),
    }, forced);
    setPicker(items.length ? { items, index: 0 } : null);
  }
  /** `asked`: by Enter, Tab or a choice, not because the cell was left. */
  function commitDraft(asked = false) {
    const done = draftNow.current;
    if (!done) return;
    setDraft(null);
    if (done.failed && !asked) {
      lastEdits.current = [];
      pendingEdit.current = Promise.resolve(true);
      setStatus(t("grid.notWritten", "“{value}” was not written to {cell}.", { value: done.value, cell: gridAddress(done.at) }));
      return;
    }
    const value = csv ? closeFormula(done.value) : flattenCellText(done.value);
    if (value !== fromStored(rows[done.at.row]?.[done.at.column] ?? "")) writeAt(done.at, value);
  }
  /** Enters what is typed, and says whether anything is still on its way to the file. */
  const leave = useRef<() => boolean>(() => false);
  leave.current = () => {
    if (draftNow.current?.failed) return true;
    commitDraft();
    const long = popout && popout.draft !== fromStored(rows[popout.at.row]?.[popout.at.column] ?? "");
    return saving.current > 0 || !!long;
  };
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (!leave.current()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const hide = () => { leave.current(); };
    window.addEventListener("beforeunload", guard);
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("beforeunload", guard);
      window.removeEventListener("pagehide", hide);
      // Taken off the page without a blur: what was typed is still entered.
      leave.current();
    };
  }, []);
  function cancelDraft() {
    const left = draftNow.current;
    // Leaving a draft that could not be saved gives it up.
    if (left && lastEdits.current.length === 1 && (left.failed || lastEdits.current[0].draft === left.value)) {
      lastEdits.current = [];
      pendingEdit.current = Promise.resolve(true);
    }
    setDraft(null);
  }
  function pick(item: GridSuggestion) {
    const now = draftNow.current;
    if (!now) return;
    const value = acceptSuggestion(now.value, item);
    const caret = item.from + item.insert.length;
    setPicker(null);
    setDraft({ ...now, value, caret, id: ++draftId.current, picked: undefined });
    if (item.commits) { commitDraft(true); select(now.at); }
  }
  /** Takes the caret, and the focus, over into the open field. */
  const placed = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const field = draft?.where === "bar" ? barField.current : draft ? cellField.current : null;
    if (!draft || !field) return;
    const here = document.activeElement === field;
    // The user went to the other field of the same draft: what they selected there stays.
    if (here && placed.current === draft.id) return;
    placed.current = draft.id;
    if (!here) field.focus({ preventScroll: draft.where === "bar" });
    field.setSelectionRange(draft.caret, draft.caret);
    // Only when the caret was set here: while the user types it is where they put it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id, draft?.where]);

  function fieldKey(event: KeyboardEvent<HTMLInputElement>) {
    // The table's own keys are for a cell that is only selected.
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    if (!canWrite || event.nativeEvent.isComposing) return;
    const field = event.currentTarget;
    if (event.key === "ArrowDown" && event.altKey) {
      take();
      if (!draftNow.current) open("bar");
      refresh(field.value, field.selectionStart ?? field.value.length, true);
      return;
    }
    if (csv && event.key === "F4" && draftNow.current) {
      const next = cycleFixed(field.value, field.selectionStart ?? field.value.length);
      if (!next) return;
      take();
      setPicker(null);
      setDraft({ ...draftNow.current, ...next, picked: undefined, id: ++draftId.current });
      return;
    }
    if (picker) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        take();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setPicker({ ...picker, index: (picker.index + step + picker.items.length) % picker.items.length });
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.ctrlKey && !event.metaKey) {
        take();
        pick(picker.items[picker.index]);
        return;
      }
      if (event.key === "Escape") {
        take();
        setPicker(null);
        return;
      }
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      take();
      const value = field.value;
      setDraft(null);
      writeCells(chosen.map((cell) => ({ at: cell,
        value: toStored(csv ? shiftFormula(value, cell.row - active.row, cell.column - active.column) : flattenCellText(value)) })));
      focusCell(active);
      return;
    }
    const arrow = event.key.startsWith("Arrow") && draftNow.current?.over && !isFormula(field.value) && !event.shiftKey && !event.ctrlKey && !event.metaKey;
    if (event.key === "Enter" || event.key === "Tab" || arrow) {
      const next = travel(active, event.key, event.shiftKey);
      take();
      commitDraft(true);
      if (next) select(next);
      return;
    }
    if (event.key === "Escape") {
      take();
      cancelDraft();
      focusCell(active);
      return;
    }
    if (field.closest("table")) event.stopPropagation();
  }
  const field = (where: "cell" | "bar") => ({
    "data-grid-field": where,
    value: draft?.value ?? input,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.currentTarget;
      const caret = event.currentTarget.selectionStart ?? value.length;
      const now = draftNow.current;
      setDraft(now ? { ...now, value, caret, where, picked: undefined }
        : { at: active, value, caret, where, id: draftId.current });
      refresh(value, caret);
    },
    onSelect: (event: SyntheticEvent<HTMLInputElement>) => {
      const caret = event.currentTarget.selectionStart ?? 0;
      const now = draftNow.current;
      if (now && now.where === where && now.caret !== caret) setDraft({ ...now, caret });
    },
    onFocus: () => {
      const now = draftNow.current;
      if (now && now.where !== where) setDraft({ ...now, where, over: false, caret: now.value.length });
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      const to = event.relatedTarget;
      // From the cell to the bar and back it stays the same draft.
      if (to instanceof HTMLElement && to.matches(FIELD) && root.current?.contains(to)) return;
      // The window lost the focus, not the field: what could not be written waits in it.
      if (draftNow.current?.failed && document.activeElement === event.currentTarget) return;
      // What could not be written waits in its cell until another cell is chosen: a click on Close or on another
      // tab must not take it along.
      if (draftNow.current?.failed && !scroller.current?.contains(event.relatedTarget)) return;
      commitDraft();
    },
    onKeyDown: fieldKey,
  });

  // ---------- A reference written with the pointer ----------

  function startHelper(at = active) {
    if (!canWrite) return;
    if (!csv) { requestConversion(); return; }
    commitDraft();
    if (draftNow.current) return;
    setPlacing(null);
    setHelper(openHelper(at));
  }
  function endHelper() {
    setHelper(null);
    focusCell(active);
  }
  function insertFormula(formula: string) {
    if (!helper) return;
    const { at } = helper;
    setHelper(null);
    select(at);
    writeAt(at, formula);
    setStatus(t("grid.insertedFormula", "Inserted {formula} into {address}.", { formula, address: gridAddress(at) }));
  }
  const place = csv && draft ? referencePlace(draft.value, draft.caret, draft.picked ?? null) : null;
  function writeReference(from: GridPosition, to: GridPosition, whole: boolean) {
    if (asking) { setHelper((now) => now && pickReferenceInto(now, from, to, whole)); return; }
    const now = draftNow.current;
    const where = now && referencePlace(now.value, now.caret, now.picked ?? null);
    if (!now || !where) return;
    const text = rangeReference(from, to, whole);
    const end = where.start + text.length;
    setPicker(null);
    setDraft({ ...now, value: now.value.slice(0, where.start) + text + now.value.slice(where.end), caret: end,
      picked: { start: where.start, end, from }, id: ++draftId.current });
  }
  function pickReference(event: PointerEvent, at: GridPosition, line?: "columns" | "rows") {
    const lastColumn = Math.max(0, used.columns - 1);
    const last = (asking ? helper?.picked : draft?.picked)?.from;
    const from = event.shiftKey && last ? last : line === "rows" ? { ...at, column: 0 } : at;
    const write = (to: GridPosition) => writeReference(from, line === "rows" ? { ...to, column: lastColumn } : to, line === "columns");
    write(at);
    follow(event, write, () => undefined);
  }

  function openPopout(at: GridPosition) {
    if (!canWrite) return;
    // What is being typed in the cell moves along.
    const typed = draftNow.current;
    const here = typed?.at.row === at.row && typed.at.column === at.column;
    if (typed && !here) commitDraft();
    setDraft(null);
    onEditing?.(true);
    setPopout({ at, draft: here ? typed.value : fromStored(rows[at.row]?.[at.column] ?? "") });
  }
  function closePopout() {
    setPopout(null);
    onEditing?.(false);
  }
  function commitPopout() {
    if (!popout) return;
    const at = popout.at;
    const value = csv ? closeFormula(popout.draft) : flattenCellText(popout.draft);
    closePopout();
    select(at);
    writeAt(at, value);
  }
  /** Enter, F2, a double click or a second tap: the cell opens where it is, or in the larger editor when it is long. */
  function openCell(at: GridPosition) {
    if (!canWrite) return;
    const value = fromStored(rows[at.row]?.[at.column] ?? "");
    if (isLongCell(value)) { openPopout(at); return; }
    setDraft({ at, value, where: "cell", caret: value.length, id: ++draftId.current });
  }
  function applyConditionalRule() {
    if (!canWrite) return;
    const range = { r1: block.top, c1: block.left, r2: block.bottom, c2: block.right };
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
    const stay = () => {
      setStatus(t("grid.saveBeforeLeaving", "Could not save your edit. Review it before leaving this sheet."));
      return false;
    };
    if (draftNow.current?.failed) return stay();
    if (popout) commitPopout();
    else commitDraft();
    await pendingClipboard.current;
    if (await pendingEdit.current) return true;
    restoreDraft(lastEdits.current);
    return stay();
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
  function actUndo() { setHelper(null); setStatus(""); undo?.(); }
  function actRedo() { setHelper(null); setStatus(""); redo?.(); }

  // ---------- Selecting ----------

  function focusCell(at: GridPosition) {
    movingFocus.current = true;
    table.current?.querySelector<HTMLElement>(`[data-grid-cell="${gridAddress(at)}"]`)?.focus();
    movingFocus.current = false;
  }
  function reached(at: GridPosition) {
    setReach((current) => at.row > current.row || at.column > current.column
      ? { row: Math.max(current.row, at.row), column: Math.max(current.column, at.column) } : current);
  }
  function select(next: GridPosition, extra: GridRange[] = []) {
    commitDraft();
    setSelection(cellSelection(next, extra));
    reached(next);
    focusCell(next);
  }
  /** Moves the other corner; the active cell stays. */
  function extendTo(next: GridPosition) {
    commitDraft();
    if (viewActive && next.row !== active.row) { select(next); return; }
    setSelection((current) => ({ active: current.active, extent: next, kind: "cells", extra: current.extra }));
    reached(next);
    focusCell(active);
    table.current?.querySelector(`[data-grid-cell="${gridAddress(next)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function selectWhole(kind: "columns" | "rows" | "all", index = 0, mode: "new" | "extend" | "add" = "new") {
    commitDraft();
    const next = selectLine({ ...selection, active }, kind, index, mode, used);
    setSelection(next);
    movingFocus.current = true;
    table.current?.querySelector<HTMLElement>(`[data-grid-cell="${gridAddress(next.active)}"]`)?.focus({ preventScroll: true });
    movingFocus.current = false;
  }
  /** The columns that get their width together with this one: all that are selected with it. */
  function sizedWith(column: number): number[] {
    if (selection.kind === "all") return Array.from({ length: used.columns }, (_, index) => index).concat(column < used.columns ? [] : column);
    const whole = selection.kind === "columns" ? ranges : [];
    return whole.some((range) => column >= range.left && column <= range.right)
      ? [...new Set(whole.flatMap((range) => Array.from({ length: range.right - range.left + 1 }, (_, index) => range.left + index)))] : [column];
  }
  /** Where a key leads, by the rows as they are shown. */
  function travel(from: GridPosition, key: string, shift: boolean, ctrl = false): GridPosition | null {
    const shown = viewActive ? shownRows.map((index) => rows[index] ?? []) : rows;
    const at = viewActive ? { row: Math.max(0, shownRows.indexOf(from.row)), column: from.column } : from;
    const limit = viewActive ? { rows: Math.max(1, shownRows.length), columns: shape.columns } : bounds;
    const next = travelCells(shown, at, key, { shift, ctrl, page: viewport.rows - 1 }, limit);
    return next && viewActive ? { row: shownRows[next.row] ?? from.row, column: next.column } : next;
  }

  // ---------- Dragging ----------

  /** The cell under a point; outside the cells the nearest one in view. */
  function cellAt(x: number, y: number): GridPosition | null {
    const box = scroller.current?.getBoundingClientRect();
    const head = corner.current?.getBoundingClientRect();
    if (!box || !head) return null;
    const inside = (value: number, from: number, to: number) => Math.max(from + 2, Math.min(to - 2, value));
    const under = document.elementsFromPoint(inside(x, head.right, box.left + scroller.current!.clientWidth), inside(y, head.bottom, box.top + scroller.current!.clientHeight))
      .map((element) => element.closest<HTMLElement>("[data-grid-cell]")).find((cell) => cell && table.current?.contains(cell));
    return under ? { row: Number(under.dataset.row), column: Number(under.dataset.column) } : null;
  }
  /** Follows a drag from cell to cell, scrolling at the edges. `end` gets the last cell, or null when the pointer never left its place or Escape ended it. */
  function follow(event: PointerEvent, over: (at: GridPosition) => void, end: (at: GridPosition | null, clicked: boolean) => void) {
    stopDrag.current?.();
    stopDrag.current = followCells(event, { scrollers: () => scroller.current ? [scroller.current] : [], cellAt, over, end: (at, clicked) => {
      stopDrag.current = null;
      onEditing?.(draftNow.current !== null || helpingNow.current);
      setGoal(null);
      setLineGoal(null);
      end(at, clicked);
    } });
    onEditing?.(true);
  }
  /** `from` is the cell of the selection that is held, `pressed` the one under the pointer. */
  function dragMove(event: PointerEvent, from: GridPosition, pressed = from) {
    const source = block;
    const target = (to: GridPosition) => ({
      row: Math.max(0, Math.min(GRID_MAX_ROWS - 1 - source.bottom + source.top, source.top + to.row - from.row)),
      column: Math.max(0, Math.min(GRID_MAX_COLUMNS - 1 - source.right + source.left, source.left + to.column - from.column)),
    });
    const landing = ({ row, column }: GridPosition) => ({ top: row, left: column, bottom: row + source.bottom - source.top, right: column + source.right - source.left });
    follow(event, (to) => { const at = target(to); setGoal(landing(at)); reached({ row: landing(at).bottom, column: landing(at).right }); }, (to, clicked) => {
      // A press on the edge without a drag is a click on that cell.
      if (!to) { if (clicked && event.pointerType === "mouse") select(pressed); return; }
      const at = target(to);
      const moved = moveCells(rows, source, at, csv);
      if (!moved) return;
      const run = () => {
        writeCells(moved.cells, moved.moved);
        const { bottom, right } = landing(at);
        setSelection({ active: at, extent: { row: bottom, column: right }, kind: "cells", extra: [] });
        focusCell(at);
        setStatus(t("grid.moved", "Moved to {address}.", { address: gridAddress(at) }));
      };
      if (moved.replaced) setReplacing({ count: moved.replaced, run });
      else run();
    });
  }
  function dragFill(event: PointerEvent) {
    const source = block;
    const landing = (to: GridPosition) => ({ top: Math.min(source.top, to.row), bottom: Math.max(source.bottom, to.row),
      left: Math.min(source.left, to.column), right: Math.max(source.right, to.column) });
    follow(event, (to) => {
      const target = fillTarget(source, to);
      setGoal(target && landing(target));
      reached(to);
    }, (to) => {
      const target = to && fillTarget(source, to);
      if (!target) return;
      writeCells(fillSeriesCells(rows, source, target, csv));
      const { top, left, bottom, right } = landing(target);
      setSelection({ active, extent: { row: active.row === top ? bottom : top, column: active.column === left ? right : left }, kind: "cells", extra: [] });
      if (active.row !== top && active.row !== bottom) setSelection({ active: { row: top, column: left }, extent: { row: bottom, column: right }, kind: "cells", extra: [] });
    });
  }

  // ---------- A total goes where the user points ----------

  function startTotal() {
    setHelper(null);
    const plan = totalPlan(seen, { ...selection, active });
    const formula = csv && !viewActive ? `=SUM(${plan.ranges.map((range) =>
      rangeReference({ row: range.top, column: range.left }, { row: range.bottom, column: range.right })).join(",")})` : null;
    setPlacing({ ...plan, value: sum, formula });
    setStatus("");
    // A sorted or filtered view has no room of its own under the numbers.
    if (!viewActive) select(plan.offer);
  }
  function putTotal(at: GridPosition) {
    if (!placing) return;
    if (rows[at.row]?.[at.column]?.trim()) {
      select(at);
      setStatus(t("grid.totalNotEmpty", "{address} is not empty. Choose an empty cell.", { address: gridAddress(at) }));
      return;
    }
    // The row of names holds no formulas, and a formula among its own numbers would go round in a circle.
    const formula = at.row > 0 ? placing.formula : null;
    if (formula && placing.ranges.some((range) => inRange(at, range))) {
      select(at);
      setStatus(t("grid.totalInside", "{address} is among the cells being added. Choose another empty cell.", { address: gridAddress(at) }));
      return;
    }
    const value = formula ?? placing.value;
    setPlacing(null);
    select(at);
    writeAt(at, value);
    setStatus(formula ? t("grid.insertedFormula", "Inserted {formula} into {address}.", { formula, address: gridAddress(at) })
      : t("grid.insertedValue", "Inserted {value} as a plain value.", { value }));
  }
  function endTotal() { setPlacing(null); setStatus(""); focusCell(active); }

  // ---------- The pointer ----------

  /** What a press or click in the table is on. */
  function target(event: SyntheticEvent) {
    const element = event.target as HTMLElement;
    if (element.closest(`${FIELD}, .grid-column-resizer, .grid-column-trigger`)) return null;
    const cell = element.closest<HTMLElement>("[data-grid-cell]");
    if (cell) {
      return { kind: "cell" as const, cell, at: { row: Number(cell.dataset.row), column: Number(cell.dataset.column) },
        handle: element.closest("[data-grid-fill]") ? "fill" as const : element.closest("[data-grid-move]") ? "move" as const : null };
    }
    const column = element.closest<HTMLElement>("[data-column-header]");
    if (column) return { kind: "columns" as const, index: Number(column.dataset.columnHeader) };
    const row = element.closest<HTMLElement>("[data-row-header]");
    if (row) return { kind: "rows" as const, index: Number(row.dataset.rowHeader) };
    return element.closest(".sheet-corner") ? { kind: "all" as const, index: 0 } : null;
  }
  function pointerDown(event: PointerEvent<HTMLTableElement>) {
    if (event.button !== 0) return;
    const on = target(event);
    const touch = event.pointerType !== "mouse";
    press.current = { touch, done: false };
    if (!on) return;
    const line = on.kind === "cell" ? on.at : on.kind === "columns" ? { row: 0, column: on.index } : { row: on.index, column: 0 };
    if (asking) {
      press.current.done = true;
      // Its own cell would only go round in a circle.
      const own = on.kind === "cell" && on.at.row === helper!.at.row && on.at.column === helper!.at.column;
      if (on.kind !== "all" && !own) pickReference(event, line, on.kind === "cell" ? undefined : on.kind);
      return;
    }
    if (place && on.kind !== "all" && !(on.kind === "cell" && on.at.row === draft!.at.row && on.at.column === draft!.at.column)) {
      press.current.done = true;
      pickReference(event, line, on.kind === "cell" ? undefined : on.kind);
      return;
    }
    if (on.kind === "cell" && on.handle) {
      press.current.done = true;
      if (on.handle === "fill") dragFill(event); else dragMove(event, on.at);
      return;
    }
    // A finger scrolls; what it chooses is known when it is lifted.
    if (touch) { hold(event, on); return; }
    press.current.done = true;
    const add = event.ctrlKey || event.metaKey;
    if (on.kind === "cell") {
      const { at } = on;
      if (placing) { putTotal(at); return; }
      const held = canMove ? gripAt(on.cell, at, event) : null;
      if (event.shiftKey || rangeMode) extendTo(at);
      else if (held && !add) { dragMove(event, held, at); return; }
      else select(at, add ? ranges : []);
      follow(event, extendFrom(event.shiftKey || rangeMode ? active : at), () => undefined);
      return;
    }
    if (on.kind === "all") { selectWhole("all"); return; }
    const { kind, index } = on;
    if (!event.shiftKey && !add && canReorder(kind, index)) {
      const landing = (to: GridPosition) => kind === "columns" ? Math.min(width - 1, to.column) : Math.max(1, Math.min(rows.length - 1, to.row));
      // It takes the place of the line under the pointer: the mark stands on the side where it lands.
      follow(event, (to) => {
        const goal = landing(to);
        setLineGoal(goal === index ? null : { kind, to: goal, edge: goal > index ? "after" : "before" });
      }, (to) => {
        if (!to || !plan) return;
        const goal = landing(to);
        if (goal === index) return;
        restructure({ op: kind === "columns" ? "move_column" : "move_row", from: index, to: goal });
        selectWhole(kind, goal);
      });
      return;
    }
    selectWhole(kind, index, event.shiftKey ? "extend" : add ? "add" : "new");
    follow(event, (to) => {
      reached(to);
      setSelection((current) => ({ ...current, extent: kind === "columns" ? { row: 0, column: to.column } : { row: to.row, column: 0 } }));
    }, () => undefined);
  }
  /** Drags the other corner of a selection that starts at `from`. */
  const extendFrom = (from: GridPosition) => (to: GridPosition) => {
    reached(to);
    setSelection((current) => ({ ...current, kind: "cells", active: from, extent: viewActive ? { ...to, row: from.row } : to }));
  };
  function gripAt(cell: HTMLElement, at: GridPosition, event: { clientX: number; clientY: number }) {
    const box = cell.getBoundingClientRect();
    return selectionGrip(at, block, box, event.clientX - box.left, event.clientY - box.top);
  }
  /** A line that is selected alone moves when it is dragged again. */
  function canReorder(kind: "columns" | "rows", index: number): boolean {
    if (!canWrite || !plan || viewActive || !single || selection.kind !== kind) return false;
    if (kind === "columns") return block.left === index && block.right === index && index < width;
    return block.top === index && block.bottom === index && index > 0 && index < rows.length;
  }
  function pointerMove(event: PointerEvent<HTMLTableElement>) {
    if (event.pointerType !== "mouse" || event.buttons) return;
    const on = target(event);
    const grab = on?.kind === "cell" ? canMove && !on.handle && !!gripAt(on.cell, on.at, event)
      : on?.kind === "columns" || on?.kind === "rows" ? canReorder(on.kind, on.index) : false;
    event.currentTarget.toggleAttribute("data-grab", grab);
  }
  function mouseDown(event: MouseEvent) {
    // The focus goes where the press put it, and stays in a formula that takes a reference.
    if (target(event)) event.preventDefault();
  }
  function click(event: MouseEvent) {
    const on = target(event);
    const pressed = press.current;
    press.current = null;
    if (!on || pressed?.done) return;
    if (on.kind !== "cell") { selectWhole(on.kind, on.index, rangeMode || event.shiftKey ? "extend" : "new"); return; }
    const { at } = on;
    if (placing) { putTotal(at); return; }
    if (rangeMode || event.shiftKey) { extendTo(at); return; }
    const again = !multi && !draft && at.row === active.row && at.column === active.column;
    if (pressed?.touch && again && canWrite && !(event.target as HTMLElement).closest("a")) {
      // The keyboard only comes up for a field that takes the focus within the tap.
      flushSync(() => openCell(at));
      return;
    }
    select(at);
  }
  function doubleClick(event: MouseEvent) {
    const on = target(event);
    if (on?.kind !== "cell" || on.handle || !canWrite || placing || asking || draftNow.current) return;
    event.preventDefault();
    select(on.at);
    openCell(on.at);
  }
  function openMenu(at: MenuPoint, on: { row?: number; column?: number }) {
    setHelper(null);
    commitDraft();
    setMenu({ at, ...on });
  }
  /** A finger that stays: the menu a right click opens. Not every phone browser reports a long press itself. */
  function hold(event: PointerEvent, on: NonNullable<ReturnType<typeof target>>) {
    const { clientX: x, clientY: y } = event;
    const drop = () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", moved);
      for (const name of ["pointerup", "pointercancel", "contextmenu"]) window.removeEventListener(name, drop, true);
    };
    const moved = (now: globalThis.PointerEvent) => { if (Math.hypot(now.clientX - x, now.clientY - y) > 10) drop(); };
    const timer = window.setTimeout(() => {
      drop();
      // Lifting this finger is no tap: it would press whatever the menu has put under it.
      const lifted = (now: globalThis.TouchEvent) => { if (now.cancelable) now.preventDefault(); };
      window.addEventListener("touchend", lifted, { capture: true, once: true, passive: false });
      menuFor(on, x, y);
    }, 550);
    window.addEventListener("pointermove", moved);
    for (const name of ["pointerup", "pointercancel", "contextmenu"]) window.addEventListener(name, drop, true);
  }
  function contextMenu(event: MouseEvent) {
    const on = target(event);
    if (!on || on.kind === "all" || on.kind === "cell" && placing) return;
    event.preventDefault();
    // A long press on the way to a range is no question about the cell, and one that was answered needs no second menu.
    if (asking || menu && press.current?.touch) return;
    menuFor(on, event.clientX, event.clientY);
  }
  function menuFor(on: NonNullable<ReturnType<typeof target>>, x: number, y: number) {
    if (on.kind === "all" || on.kind === "cell" && placing) return;
    // The press that opened the menu on a phone is no tap.
    press.current = { touch: true, done: true };
    const point = pointBox(x, y);
    if (on.kind === "cell") {
      if (!ranges.some((range) => inRange(on.at, range))) select(on.at);
      openMenu(point, on.at);
    } else {
      if (!(selection.kind === on.kind && ranges.some((range) => on.kind === "columns" ? on.index >= range.left && on.index <= range.right
        : on.index >= range.top && on.index <= range.bottom))) selectWhole(on.kind, on.index);
      openMenu(point, on.kind === "columns" ? { column: on.index } : { row: on.index });
    }
  }

  /** `held` is what the clipboard has not answered for yet. If it was cut, its cells are emptied with the paste, in one step. */
  function pasteSelection(pasted: string[][], held: Held | null = null) {
    const from = copied.from();
    // Formulas copied here shift with the copy; those from elsewhere stay as written.
    const own = csv && from !== null && from.text === toTsv(pasted) ? from : null;
    const tiled = tilePasted(pasted, block);
    const put = (target: Bounds, top: number) => pasteCells(target, { row: top, column: block.left }, tiled).map((at) => {
      const value = tiled[at.row - top]?.[at.column - block.left] ?? "";
      // Each repeat of the block shifts as if it was pasted by itself.
      const [down, right] = [at.row - top, at.column - block.left].map((by, axis) => by - by % (axis ? pasted[0].length : pasted.length));
      return { ...at, value: own ? shiftFormula(value, block.top + down - own.row, block.left + right - own.column) : toStored(csv ? value : flattenCellText(value)) };
    });
    // In a sorted or filtered view the lines go to the rows shown one under another, never to a hidden one.
    const cells = viewActive ? onShownRows(rows, shownRows, block.top, (shown, top) => put({ rows: shown.length, columns: bounds.columns }, top))
      : put({ rows: Math.min(GRID_MAX_ROWS, Math.max(bounds.rows, block.top + tiled.length)), columns: bounds.columns }, block.top);
    if (!canWrite || !cells.length) return;
    const filled = new Set(cells.map(({ row, column }) => `${row}:${column}`));
    const emptied = (held?.cut ?? []).filter(({ row, column }) => !filled.has(`${row}:${column}`));
    const batch = [...emptied.map((at) => ({ at, value: "" })), ...cells.map(({ row, column, value }) => ({ at: { row, column }, value }))];
    if (held) held.cut = [];
    commitCells(conditionalCells(batch));
    setStatus(t("grid.pasted", "Pasted {count} cells.", { count: cells.length }));
  }
  /** Fills from the row above, as it is shown. */
  function fillDown() {
    if (!oneBlock()) return;
    if (!viewActive) { writeCells(fillDownCells(rows, block, csv)); return; }
    const cells = onShownRows(rows, shownRows, block.top, (shown, top) => fillDownCells(shown, { ...block, top, bottom: top }, false)
      .map(({ at, value }) => ({ ...at, value })));
    const above = shownRows[shownRows.indexOf(block.top) - 1] ?? 0;
    writeCells(cells.map(({ row, column, value }) => ({ at: { row, column }, value: csv ? shiftFormula(value, row - above, 0) : value })));
  }
  function clearSelected() {
    writeCells(chosen.map((at) => ({ at, value: "" })));
    setStatus(t("grid.cleared", "Cleared {count} cells.", { count: chosen.length }));
  }
  /** One block at a time goes to the clipboard, is filled or is moved. */
  function oneBlock(): boolean {
    if (single) return true;
    setStatus(t("grid.oneBlock", "This works on one block of cells. Select a single block."));
    return false;
  }
  async function clipboard(mode: "copy" | "cut" | "paste", format: "tsv" | "markdown" | "html" = "tsv") {
    if (!canWrite && mode !== "copy") return;
    try {
      if (mode === "paste") {
        const held = copied.waiting();
        pasteSelection(held?.lines ?? await readGridClipboard(navigator.clipboard), held);
        return;
      }
      if (!oneBlock()) return;
      const lines = blockLines(rows, block, fromStored);
      // What was cut is moved, so its formulas stay as they are; a copy shifts them.
      // Known before the clipboard answers: a paste may come first.
      const left = await copied.put({ lines, from: mode === "copy" && csv ? { text: toTsv(lines), row: block.top, column: block.left } : null,
        cut: mode === "cut" ? rangeCells(block) : [] }, () => writeGridClipboard(navigator.clipboard, lines, format, block.top === 0));
      writeCells(left.map((at) => ({ at, value: "" })));
      setStatus(t("grid.copied", "Copied {count} cells.", { count: rangeCells(block).length }));
    } catch {
      setStatus(t("grid.clipboardBlocked", "The browser blocked clipboard access; use the cell bar instead."));
    }
  }
  function runClipboard(mode: "copy" | "cut" | "paste") {
    const operation = clipboard(mode);
    if (mode !== "copy") pendingClipboard.current = operation;
  }
  function write(value: string) {
    if (canWrite) writeAt(active, csv ? value : flattenCellText(value));
  }
  function restructure(edit: TableEdit) {
    setHelper(null);
    lastEdits.current = [];
    trackEdit(() => plan?.(edit));
  }
  function key(event: KeyboardEvent) {
    const on = event.target as HTMLElement;
    if (!on.matches("[data-grid-cell]")) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const name = event.key.toLowerCase();
    const command = ctrl ? gridCommand(event.key, {
      ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }) : null;
    if (command) {
      event.preventDefault();
      if (command === "undo") actUndo(); else actRedo();
      return;
    }
    if (ctrl && ["c", "x"].includes(name)) {
      event.preventDefault();
      runClipboard(name === "x" ? "cut" : "copy");
      return;
    }
    if (canWrite && ctrl && name === "d") {
      event.preventDefault();
      fillDown();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // An open field protects its own Escape. A focused cell must do the same,
      // or the key reaches FullScreen and closes the whole table (N3).
      event.stopPropagation();
      if (helper) endHelper(); else if (placing) endTotal(); else select(active);
      return;
    }
    if (canWrite && event.shiftKey && event.key === "F3") {
      event.preventDefault();
      if (csv || onFormula) startHelper();
      return;
    }
    if (placing && event.key === "Enter") {
      event.preventDefault();
      putTotal(active);
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      openMenu(on.getBoundingClientRect(), active);
      return;
    }
    if (ctrl && name === "a") {
      event.preventDefault();
      selectWhole("all");
      return;
    }
    if (event.key === " " && (ctrl || event.shiftKey)) {
      event.preventDefault();
      if (ctrl) selectWhole("columns", active.column); else selectWhole("rows", active.row);
      return;
    }
    if (helper && !ctrl && !event.altKey && (event.key.length === 1 || event.key === "Enter")) {
      // Words typed while the helper is open are for it, never for the cell.
      const box = root.current?.querySelector<HTMLInputElement>(".formula-helper input[type=search], .formula-arg[data-active] input");
      if (box) box.focus({ preventScroll: true }); else event.preventDefault();
      return;
    }
    if (canWrite && !placing && !ctrl && !event.altKey && !event.nativeEvent.isComposing && event.key.length === 1) {
      event.preventDefault();
      open("cell", event.key);
      return;
    }
    const extend = event.shiftKey && event.key !== "Tab" && event.key !== "Enter";
    if (canWrite && !placing && (event.key === "F2" || (event.key === "Enter" && !event.shiftKey && !multi && isLongCell(input)))) {
      event.preventDefault();
      openCell(active);
      return;
    }
    const from = extend && selection.kind === "cells" ? selection.extent : active;
    const next = travel(from, event.key, event.shiftKey, ctrl);
    if (next) {
      event.preventDefault();
      if (extend) extendTo(next); else select(next);
      return;
    }
    if (canWrite && !placing && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      clearSelected();
    }
  }
  const row = active.row;
  const column = active.column;
  /** Everything above and left of the active cell stays in view, as in Excel. */
  function toggleFreeze() {
    if (freeze) { setFreeze(null); return; }
    if (active.row === 0 && active.column === 0) {
      setStatus(t("grid.freezeNothing", "Nothing is above or left of A1. Choose the first cell that should scroll."));
      return;
    }
    const box = scroller.current;
    const line = table.current?.tBodies[0]?.rows;
    const high = Array.from({ length: viewActive ? 0 : active.row }, (_, index) => line?.[index]?.getBoundingClientRect().height ?? 0)
      .reduce((total, height) => total + height, HEAD_HEIGHT);
    const wide = displayedWidths.slice(0, active.column).reduce((total, width) => total + width, viewport.label);
    // Without room left to scroll, the rest of the table could not be reached.
    if (box && (high > box.clientHeight * .7 || wide > box.clientWidth * .7)) {
      setStatus(t("grid.freezeTooMuch", "That would fill the window. Choose a cell nearer to the top left."));
      return;
    }
    setFreeze(active);
    setStatus("");
  }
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
      onClick={(event) => { restructure(item.edit); closeMenu(event.currentTarget); }}>{item.label}</GridMenuItem>);
  }
  function formatActions(showLabel: boolean) {
    return marks.map(({ marker, icon, label }) => <button key={icon} type="button" className={showLabel ? undefined : "icobtn"}
      aria-label={label} title={label} disabled={csv && isFormula(input)} onClick={(event) => {
        if (showLabel) closeMenu(event.currentTarget);
        if (!input) {
          open("cell", marker + marker, marker.length);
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
  const typeHint = inferColumnType(seen, column);
  const statusMessage = gridStatusMessage({
    query, count: Math.max(0, shownRows.length - 1), total: Math.max(0, rows.length - 1), status,
    label: (count, total) => t("grid.filteredCount", "Showing {count} of {total} rows.", { count, total }),
  });

  const exportLabel = t("grid.export", "Export");
  const exportActions = <>
    <GridMenuItem icon="download" onClick={onExportCsv ?? (() => downloadGrid("table.csv", "text/csv", csvText(rows.map((cells) => cells.map(fromStored)))))}>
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
      data-stat={id} onClick={() => setStatus(`${t(`grid.stat.${id}`, id)}: ${calculate(numbers, id) || "—"}`)}>
      {t(`grid.stat.${id}`, id)}</GridMenuItem>)}
    <GridMenuItem icon="plus" type="button" data-insert-calculation disabled={!sum}
      onClick={(event) => { closeMenu(event.currentTarget); startTotal(); }}>
      {t("grid.insertTotal", "Insert total…")}</GridMenuItem>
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
  const freezeLabel = freeze ? t("grid.unfreeze", "Unfreeze") : t("grid.freezePanes", "Freeze above and left");
  const rangeLabel = t("grid.touchRange", "Range");
  const conditionalLabel = t("grid.cf.open", "Conditional formatting…");
  const viewActions = (onToolbar = false) => <>
    <GridMenuItem icon="pin" className={onToolbar ? "icobtn grid-icon-tool" : "grid-menu-group-start"}
      aria-pressed={freeze !== null} aria-label={freezeLabel} title={freezeLabel} onClick={(event) => {
      closeMenu(event.currentTarget);
      toggleFreeze();
    }}>{freezeLabel}</GridMenuItem>
    <GridMenuItem icon="square" className={onToolbar ? "icobtn grid-icon-tool" : undefined}
      aria-pressed={rangeMode} aria-label={rangeLabel} title={rangeLabel} onClick={(event) => {
      setRangeMode(!rangeMode);
      closeMenu(event.currentTarget);
    }}>{rangeLabel}</GridMenuItem>
  </>;
  const editAndFormatActions = (onToolbar = false) => canWrite && <>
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
            restructure({ op: "set_alignment", column, alignment });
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

  // Once loaded it is there with the key that asked for it, not a moment later.
  const FormulaHelper = HelperPanel ?? LazyHelper;
  const canHelp = canWrite && (csv ? preview !== undefined : onFormula !== undefined);
  const insertLabel = t("grid.insertFormula", "Insert formula…");
  const run = (edit: TableEdit) => () => {
    restructure(edit);
    if (viewActive) return;
    // The line that moved, or the new one, is the chosen one: the same choice again goes on with it.
    const to = edit.op === "move_row" || edit.op === "move_column" ? edit.to
      : edit.op === "insert_row" ? edit.row : edit.op === "insert_column" ? edit.column : null;
    if (to === null) return;
    const kind = edit.op.endsWith("row") ? "rows" as const : "columns" as const;
    const next = selection.kind === kind ? selectLine({ ...selection, active }, kind, to, "new", used)
      : cellSelection(kind === "rows" ? { row: to, column: active.column } : { row: active.row, column: to });
    setSelection(next);
    focusCell(next.active);
    reached(kind === "rows" ? { row: to, column: 0 } : { row: 0, column: to });
  };
  const menuItems = (on: { row?: number; column?: number }): PopItem[] => {
    const line = { row: on.row !== undefined && on.row < rows.length ? on.row : undefined,
      column: on.column !== undefined && on.column < width ? on.column : undefined };
    return [
      ...(canHelp && on.row !== undefined && on.column !== undefined ? [{ id: "formula", icon: "formula" as const, label: insertLabel,
        disabled: csv && on.row === 0, run: () => startHelper({ row: on.row!, column: on.column! }) }, "-" as const] : []),
      { id: "cut", icon: "cut", label: t("grid.cut", "Cut"), disabled: !canWrite, run: () => runClipboard("cut") },
      { id: "copy", icon: "copy", label: t("grid.copyShort", "Copy"), run: () => runClipboard("copy") },
      { id: "paste", icon: "paste", label: t("grid.pasteShort", "Paste"), disabled: !canWrite, run: () => runClipboard("paste") },
      { id: "fill", icon: "arrowDown", label: t("grid.touchFillDown", "Fill down"), disabled: !canWrite, run: fillDown },
      { id: "clear", icon: "eraser", label: t("grid.clearCells", "Clear cells"), disabled: !canWrite, run: clearSelected },
      ...(canWrite && plan && (line.row !== undefined || line.column !== undefined)
        ? ["-" as const, ...lineItems(line, { rows: rows.length, columns: width }, run, csv ? undefined : "")] : []),
    ];
  };

  // ---------- What each row shows ----------

  const writing = helper ? helperFormula(helper)?.formula : draft?.value;
  const read = csv && writing && isFormula(writing) ? referencedRanges(writing, rows.length) : [];
  const pairs = (boxes: GridRange[], row: number): [number, number][] | undefined => {
    const found = boxes.filter((range) => row >= range.top && row <= range.bottom).map((range): [number, number] => [range.left, range.right]);
    return found.length ? found : undefined;
  };
  const side = (box: GridRange | null, row: number) => box && row >= box.top && row <= box.bottom
    ? { left: box.left, right: box.right, top: row === box.top, bottom: row === box.bottom } : undefined;
  function look(row: number): string {
    const marks: RowLook = { selected: pairs(ranges, row), read: pairs(read, row), goal: side(goal, row), block: side(block, row),
      active: row === active.row ? active.column : undefined };
    if (canMove && marks.block) marks.handles = { fill: marks.block.bottom || undefined, move: marks.block.top || undefined };
    return marks.selected || marks.read || marks.goal ? JSON.stringify(marks) : "";
  }
  const hint = csv && draft ? functionHint(draft.value, draft.caret) : null;
  const help = draft && <FieldHelp key={draft.where} anchor={draft.where === "bar" ? barField : cellField} picker={picker} hint={hint} onPick={pick} />;
  const editor = draft && { column: draft.at.column, node: draft.where === "cell"
    ? <input ref={cellField} className="grid-cell-input" autoComplete="off" autoCapitalize="off" spellCheck={false}
      aria-label={t("grid.cellInput", "Cell {address}", { address: gridAddress(draft.at) })}
      style={{ width: `max(100%, min(${draft.value.length + 3}ch, 60cqw))` }} {...field("cell")} />
    : <span className="grid-cell-draft">{draft.value}</span> };
  const frozenLefts = Array.from({ length: frozenColumns }, (_, index) =>
    displayedWidths.slice(0, index).reduce((total, width) => total + width, viewport.label));
  const frozenWidth = displayedWidths.slice(0, frozenColumns).reduce((total, width) => total + width, viewport.label);
  const menuButton = (columnIndex: number) => columnIndex < width && <button type="button" className="grid-column-trigger"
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
  </button>;

  return <div ref={root} className="markdown-grid" aria-busy={converting} data-picking={place || asking ? "" : undefined} data-placing={placing ? "" : undefined}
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
          {canHelp && <GridMenuItem icon="formula" data-insert-formula onClick={(event) => { closeMenu(event.currentTarget); startHelper(); }}>{insertLabel}</GridMenuItem>}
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
          {canWrite ? <GridMenu label={t("grid.cells", "Cells")} icon="table" alignEnd >
            {columnDescription}
            {cellActions}
            {structureMenu}
          </GridMenu> : <GridMenu label={t("grid.view", "View")} icon="sidebar" alignEnd>{columnDescription}</GridMenu>}
          {canWrite && <div className="grid-roomiest-tools">{editAndFormatActions(true)}</div>}
          {importAction && <button type="button" className="icobtn grid-labelled-tool" aria-label={importLabel} title={importLabel}
            {...importAction}><Icon name="upload" /><span>{t("grid.importShort", "Import")}</span></button>}
        </div>
        <div className="grid-overflow-tools">
          <GridMenu label={t("grid.more", "More")} icon="dots" alignEnd>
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
            restructure({ op: "sort", ...sort });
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
    <CellBar at={active} canWrite={canWrite} formula={csv} inputRef={barField} field={field("bar")} open={picker !== null && draft?.where === "bar"}
      onCommit={commitDraft} onFormula={canHelp ? () => startHelper() : undefined} onPopout={() => openPopout(active)} />
    {placing && <p className="grid-placing" role="status">
      {t("grid.placeTotal", "Total {value}: choose an empty cell for it, or press Enter to use {address}.", { value: placing.value, address: gridAddress(active) })}
      <button type="button" className="secondary" onClick={endTotal}>{t("common.cancel", "Cancel")}</button>
    </p>}
    {!csv && draft && needsCsvForFormula(draft.value) && <p className="grid-formula-hint" role="status">
      {t("grid.markdownFormulaLiteral", "Markdown tables store this as text. Formulas work in CSV.")}{" "}
      {onFormula && <button type="button" className="grid-convert-link"
        onPointerDown={(event) => event.preventDefault()} onClick={requestConversion}>
        {t("grid.convertToCsv", "Convert to CSV")}</button>}
    </p>}
    {canWrite && conditionalOpen && <form className="grid-cf-form" aria-label={t("grid.cf.title", "Conditional formatting")}
      onSubmit={(event) => { event.preventDefault(); applyConditionalRule(); }}>
      <strong>{t("grid.cf.title", "Conditional formatting")}</strong>
      <span>{t("grid.cf.range", "Range")}: {gridAddress({ row: block.top, column: block.left })}
        {block.top === block.bottom && block.left === block.right ? ""
          : `:${gridAddress({ row: block.bottom, column: block.right })}`}</span>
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
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closePopout(); }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commitPopout(); }
        }} />
      <div className="grid-popout-actions">
        <button type="button" className="secondary" onClick={() => closePopout()}>{t("grid.cancel", "Cancel")}</button>
        <button type="button" onClick={() => commitPopout()}>{t("grid.popoutSave", "Save cell")}</button>
      </div>
    </div>}
    {rows.every((cells) => cells.every((cell) => !cell.trim())) && <p className="grid-empty-hint">
      {t("grid.emptyHint", "Click a cell and type. Enter: next row. Tab: next column.")}
    </p>}
    <div className="grid-stage"><div ref={scroller} className="base-scroll fullscreen-table"
      style={{ scrollPaddingTop: frozenTops[Math.min(frozenRows.current, frozenTops.length - 1)] ?? HEAD_HEIGHT, scrollPaddingInlineStart: frozenWidth }}
      onScroll={(event) => {
        if (columnPopover.current?.matches(":popover-open")) columnPopover.current.hidePopover();
        if (viewActive) return;
        const box = event.currentTarget;
        setReach((current) => reachAfterScroll(current, shape, {
          top: box.scrollTop, left: box.scrollLeft, height: box.clientHeight, width: box.clientWidth,
          scrollHeight: box.scrollHeight, scrollWidth: box.scrollWidth,
        }));
      }}>
      <table className="base-grid sheet-grid" role="grid" aria-label={csv ? t("grid.sheet", "Sheet") : t("grid.table", "Table")}
        aria-readonly={!canWrite} aria-multiselectable ref={table}
        style={{ width: `calc(${NUMBER_WIDTH} + ${columnTotal}px)`,
          ...Object.fromEntries(frozenLefts.map((left, index) => [`--frozen-${index}`, `${left}px`])) } as CSSProperties}
        onPointerDown={pointerDown} onPointerMove={pointerMove} onMouseDown={mouseDown} onClick={click} onDoubleClick={doubleClick}
        onContextMenu={contextMenu} onKeyDown={key}
        onFocus={(event) => {
          const cell = event.target as HTMLElement;
          if (!movingFocus.current && cell.matches("[data-grid-cell]")) {
            const at = { row: Number(cell.dataset.row), column: Number(cell.dataset.column) };
            if (at.row !== active.row || at.column !== active.column) { setSelection(cellSelection(at)); reached(at); }
          }
        }}
        onPaste={(event) => {
          if (!canWrite || !(event.target as HTMLElement).matches("[data-grid-cell]")) return;
          event.preventDefault();
          const held = copied.waiting();
          pasteSelection(held?.lines ?? clipboardCells(event.clipboardData.getData("text/plain"), event.clipboardData.getData("text/html")), held);
        }}>
        <colgroup><col className="grid-row-label" />{displayedWidths.map((width, index) =>
          <col key={index} style={{ width }} />)}</colgroup>
        <thead><tr><th ref={corner} className="sheet-corner" title={t("grid.selectAll", "Select all")} aria-label={t("grid.selectAll", "Select all")}
          data-selected={selection.kind === "all" ? "" : undefined} />
          {Array.from({ length: shape.columns }, (_, index) => <th key={index} className="sheet-letter" scope="col" data-column-header={index}
            data-selected={ranges.some((range) => index >= range.left && index <= range.right) ? "" : undefined}
            data-drop={lineGoal?.kind === "columns" && lineGoal.to === index ? `column-${lineGoal.edge}` : undefined}
            data-frozen-column={index < frozenColumns ? "" : undefined} data-frozen-last={index === frozenColumns - 1 ? "" : undefined}
            style={index < frozenColumns ? { insetInlineStart: `var(--frozen-${index})` } : undefined}>{columnName(index)}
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
                const width = Math.max(72, Math.min(640, drag.width + event.clientX - drag.x));
                setColumnWidths((old) => ({ ...old, ...Object.fromEntries(sizedWith(index).map((column) => [column, width])) }));
              }}
              onDoubleClick={(event) => {
                event.preventDefault();
                const context = document.createElement("canvas").getContext("2d");
                const cell = table.current?.querySelector<HTMLElement>('td[data-grid-cell]');
                if (!context || !cell) return;
                const font = getComputedStyle(cell);
                // The names of the first row are bold and have a button beside them.
                const head = table.current?.querySelector<HTMLElement>('[data-grid-cell][data-row="0"]');
                const wideOf = (line: string[], row: number, column: number) => {
                  const own = row || !head ? font : getComputedStyle(head);
                  context.font = `${own.fontWeight} ${own.fontSize} ${own.fontFamily}`;
                  return context.measureText(fromStored(line[column] ?? "")).width + (row || !line[column] || !menuButton ? 0 : 28);
                };
                const fitted = sizedWith(index).flatMap((column) => {
                  const wide = rows.reduce((largest, line, row) => Math.max(largest, wideOf(line, row, column)), 0);
                  return wide || column === index ? [[column, Math.max(72, Math.min(640, wide + 32))]] : [];
                });
                setColumnWidths((old) => ({ ...old, ...Object.fromEntries(fitted) }));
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
          {(viewActive ? shownRows : Array.from({ length: shape.rows }, (_, index) => index)).map((index) => {
            const stays = index === 0 || (!viewActive && index < frozenRows.current);
            return <GridRow key={index} row={index} cells={rows[index] ?? NO_CELLS} values={values?.[index]} columns={shape.columns}
              look={look(index)} render={render} editor={draft?.at.row === index ? editor ?? undefined : undefined} frozenColumns={frozenColumns}
              top={stays ? frozenTops[index] ?? HEAD_HEIGHT : undefined} menuButton={index === 0 ? menuButton : undefined}
              lastFrozen={stays && index > 0 && index === frozenRows.current - 1}
              lineGoal={lineGoal?.kind === "rows" && lineGoal.to === index ? lineGoal.edge : undefined}
              selectedRow={ranges.some((range) => index >= range.top && index <= range.bottom)} />;
          })}
        </tbody>
      </table>
    </div>
    {helper && preview && <Suspense fallback={null}><FormulaHelper state={helper} field={helperField} holds={rows[helper.at.row]?.[helper.at.column] ?? ""}
      onChange={setHelper} onInsert={insertFormula} onClose={endHelper} preview={preview} /></Suspense>}
    </div>
    {help}
    {menu && <PopMenu at={menu.at} label={t("grid.cellMenu", "Cells, rows and columns")} items={menuItems(menu)}
      onClose={() => { setMenu(null); press.current = null; focusCell(active); }} />}
    {replacing && <GridDialog label={t("grid.replaceCells", "Replace cells")} title={t("grid.replaceTitle", "Replace what is there?")}
      onClose={() => setReplacing(null)} primary={{ id: "replace-cells", label: t("grid.replace", "Replace"), run: replacing.run }}>
      <p>{t("grid.replacePrompt", "Cells there that already hold something: {count}. Moving here replaces them.", { count: replacing.count })}</p>
    </GridDialog>}
    <div className="grid-selection-status" role="status">
      <span aria-label={t("grid.selectionSum", "Selection sum")}>{t("grid.sum", "Sum")}: {calculate(selectedValues, "sum") || "0"}</span>
      <span aria-label={t("grid.selectionCount", "Selection count")}>{t("grid.count", "Count")}: {calculate(selectedValues, "count")}</span>
    </div>
  </div>;
}
