import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./cell-selection.css";
import { followCells } from "./cell-drag";
import { flattenCellText } from "./grid";
import { blockLines, clipboardCells, readGridClipboard, writeGridClipboard } from "./grid-clipboard";
import { shiftFormula } from "./grid-formula";
import { escapeCell, gridCommand, inRange, pasteCells, toTsv, unescapeCell, usedBounds, type Bounds, type GridRange, type Position } from "./grid-parity";
import { edges } from "./grid-row";
import { cellSelection, fillTarget, selectedCells, selectionRange, tilePasted, travelCells, type GridSelection } from "./grid-selection";
import { fillDownCells, fillSeriesCells } from "./grid-series";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { topLayer, type PopItem } from "./pop-menu";

// The Grid's selection for a table shown in a note or a base: a drag, Shift and
// Ctrl select, and what is selected is copied, pasted, filled and cleared with
// the Grid's own planners. A click still opens a cell, as it always did.

export type CellWrite = { at: Position; value: string };
export type CellAct = "paste" | "cut" | "clear" | "fill";
export type CellTable = {
  /** The cells as they are stored: Markdown with its pipes escaped, or plain text when `csv`. */
  rows: string[][];
  columns: number;
  /** Values are stored as they are, and formulas shift with a copy or a fill. */
  csv?: boolean;
  canWrite: boolean;
  /** How far a paste may reach. */
  room: Bounds;
  /** Writes them as one change that one Undo takes back, and says whether it was saved; it tells the user itself when it was not. */
  write: (cells: CellWrite[], act: CellAct, block: GridRange) => Promise<boolean>;
  /** The cells that were copied or cut. */
  onCopy?: (block: GridRange) => void;
  /** Enter on a selected cell. */
  open?: (at: Position) => void;
  undo?: () => void;
  redo?: () => void;
  /** It says itself what it saved, with its own Undo. */
  tells?: boolean;
  /** A pasted block takes the place of what is there, with its empty cells. */
  empties?: boolean;
  /** Another order of rows or columns: what was selected is no longer there. */
  order?: string;
  /** Reads the rows of these blocks where a long table does not hold them all; those are `NOT_HERE`. Words say why it cannot. */
  load?: (blocks: GridRange[]) => Promise<string[][] | string>;
  /** Brings a row onto the screen that is not drawn. */
  reveal?: (row: number) => void;
};
/** A row that a long table has not read. */
export const NOT_HERE: string[] = [];

const at = (element: Element | null | undefined): Position | null => {
  const place = element?.closest<HTMLElement>("[data-at]")?.dataset.at?.split(":").map(Number);
  return place ? { row: place[0], column: place[1] } : null;
};
const sameRows = (a: string[][], b: string[][]) => a === b || JSON.stringify(a) === JSON.stringify(b);
const countCells = (ranges: GridRange[]) => ranges.length === 1
  ? (ranges[0].bottom - ranges[0].top + 1) * (ranges[0].right - ranges[0].left + 1) : selectedCells(ranges).length;
const same = (a: Position, b: Position) => a.row === b.row && a.column === b.column;
/** Its own press: an open cell, a field, a handle, or a link that the browser drags. */
const OWN = "a[href], textarea, select, input:not([type=checkbox]), .bv-select, [contenteditable=true], [draggable=true], summary";

export function useCellSelection(table: CellTable) {
  const { rows, columns, csv = false, canWrite, order } = table;
  const [selection, setSelection] = useState<GridSelection | null>(null);
  /** On a phone: each tap moves the other corner. */
  const [picking, setPicking] = useState(false);
  const [goal, setGoal] = useState<GridRange | null>(null);
  const [said, setSaid] = useState<{ text: string; undo?: boolean } | null>(null);
  const box = useRef<HTMLTableElement>(null);
  const latest = useRef(table);
  latest.current = table;
  /** The press was a selection, so the click that follows opens nothing. */
  const taken = useRef(false);
  /** The cell to go to once it is drawn, and the one that shows where the other corner is. */
  const going = useRef<{ to: Position; seen: Position } | null>(null);
  /** Where the last click was: Shift goes on from there. */
  const anchor = useRef<Position | null>(null);
  const copied = useRef<{ text: string; row: number; column: number } | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  useEffect(() => { drop(); anchor.current = null; }, [order]);

  const inside = ({ row, column }: Position) => row < rows.length && column < columns;
  const live = selection && inside(selection.active) && inside(selection.extent) ? selection : null;
  const used = { rows: rows.length, columns };
  const block = live && selectionRange(live, used);
  const ranges = live && block ? [...live.extra, block] : [];
  const multi = !!live && (live.extra.length > 0 || !same(live.active, live.extent) || live.kind === "all");
  const shown = !!live && (multi || picking || !!said);

  function drop() { setSelection(null); setPicking(false); setSaid(null); setGoal(null); }
  useEffect(() => {
    if (!live) return;
    const away = (event: globalThis.PointerEvent) => {
      const target = event.target as Element;
      if (box.current?.contains(target) || target.closest(".cell-tools, [role=menu], .bv-toast")) return;
      drop();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [!live]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Only what stands in the table counts: the note around it can be edited too. */
  const own = (target: Element) => { const found = target.closest(OWN); return !!found && !!box.current?.contains(found) && found !== box.current; };
  const element = (place: Position) => box.current?.querySelector<HTMLElement>(`[data-at="${place.row}:${place.column}"]`);
  const focus = (place: Position) => element(place)?.focus({ preventScroll: true });
  function goTo(to: Position, seen: Position = to) {
    going.current = null;
    if (!element(seen) && table.reveal) { going.current = { to, seen }; table.reveal(seen.row); }
    if (element(to)) focus(to); else if (table.reveal) box.current?.focus({ preventScroll: true });
    element(seen)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  useEffect(() => {
    if (!table.reveal || !live) return;
    const wanted = going.current;
    if (wanted) { if (element(wanted.seen)) goTo(wanted.to, wanted.seen); else table.reveal(wanted.seen.row); }
    // The selected cell was scrolled away with the focus: the keys go on from the table itself.
    else if (document.activeElement === document.body || document.activeElement === box.current) {
      if (element(live.active)) focus(live.active); else box.current?.focus({ preventScroll: true });
    }
  });
  function select(place: Position, extra: GridRange[] = []) {
    setSaid(null);
    setSelection(cellSelection(place, extra));
    anchor.current = place;
    goTo(place);
  }
  /** Moves the other corner; the active cell stays. */
  function extendTo(from: Position, to: Position, extra: GridRange[] = live?.extra ?? []) {
    setSaid(null);
    setSelection({ active: from, extent: to, kind: "cells", extra });
    goTo(from, to);
  }

  // ---------- The pointer ----------

  function follow(event: PointerEvent, over: (to: Position) => void, end: (to: Position | null) => void) {
    stopDrag.current?.();
    const scrollers = () => {
      const found: HTMLElement[] = [];
      for (let up = box.current?.parentElement; up; up = up.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(up);
        if (/auto|scroll/.test(overflowX + overflowY) && (up.scrollHeight > up.clientHeight || up.scrollWidth > up.clientWidth)) found.push(up);
      }
      return found;
    };
    const cellAt = (x: number, y: number) => {
      const edge = box.current!.getBoundingClientRect();
      const view = scrollers().map((each) => each.getBoundingClientRect()).concat(edge);
      const clamp = (value: number, from: number, to: number) => Math.max(from + 2, Math.min(to - 2, value));
      const under = document.elementsFromPoint(
        clamp(x, Math.max(0, ...view.map((each) => each.left)), Math.min(innerWidth, ...view.map((each) => each.right))),
        clamp(y, Math.max(0, ...view.map((each) => each.top)), Math.min(innerHeight, ...view.map((each) => each.bottom))));
      return at(under.find((each) => box.current?.contains(each) && each.closest("[data-at]")));
    };
    stopDrag.current = followCells(event, { scrollers, cellAt, over, end: (to) => { stopDrag.current = null; setGoal(null); end(to); } });
  }
  function pointerDown(event: PointerEvent<HTMLTableElement>) {
    taken.current = false;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("[data-cell-fill]")) { taken.current = true; dragFill(event); return; }
    const place = at(target);
    if (!place || event.pointerType !== "mouse") return;
    const add = event.ctrlKey || event.metaKey;
    if (own(target) || (add && target.closest("button"))) return;
    const from = event.shiftKey ? live?.active ?? anchor.current ?? place : place;
    const extra = event.shiftKey ? live?.extra ?? [] : add ? live ? ranges : anchor.current && !same(anchor.current, place)
      ? [{ top: anchor.current.row, bottom: anchor.current.row, left: anchor.current.column, right: anchor.current.column }] : [] : [];
    if (event.shiftKey || add) {
      taken.current = true;
      if (event.shiftKey) extendTo(from, place, extra); else select(place, extra);
    }
    follow(event, (to) => {
      if (!taken.current) {
        if (same(to, place)) return;
        // From here on it is a selection, not a click or a stretch of text.
        taken.current = true;
        window.getSelection()?.removeAllRanges();
      }
      box.current?.setAttribute("data-selecting", "");
      extendTo(from, to, extra);
      anchor.current = from;
    }, () => box.current?.removeAttribute("data-selecting"));
  }
  function mouseDown(event: MouseEvent) { if (taken.current) event.preventDefault(); }
  function clickCapture(event: MouseEvent<HTMLTableElement>) {
    const place = at(event.target as Element);
    const target = event.target as HTMLElement;
    if (taken.current || (picking && place && live && !own(target))) {
      event.preventDefault();
      event.stopPropagation();
      if (!taken.current) extendTo(live!.active, place!);
      taken.current = false;
      return;
    }
    if (!place) return;
    anchor.current = place;
    if (live) drop();
  }

  // ---------- What is done with the cells ----------

  const toStored = csv ? (value: string) => value : (value: string) => escapeCell(flattenCellText(value));
  const fromStored = csv ? (value: string) => value : unescapeCell;
  /** `extra` is said even when the table tells of its own changes. */
  function write(cells: CellWrite[], act: CellAct, from: GridRange, usual: string, extra = "") {
    if (!canWrite || !cells.length) return;
    setSaid(null);
    void latest.current.write(cells, act, from).then((saved) => { if (saved && !table.tells) setSaid({ text: `${usual} ${extra}`.trim(), undo: true }); else if (saved && extra) setSaid({ text: extra }); });
  }
  const whole = (place: Position): GridRange => ({ top: place.row, bottom: place.row, left: place.column, right: place.column });
  function oneBlock(from: GridRange[]): GridRange | null {
    if (from.length === 1) return from[0];
    setSaid({ text: t("grid.oneBlock", "This works on one block of cells. Select a single block.") });
    return null;
  }
  /** Does something with whole blocks, once their rows are read: `run` gets the cells as they are then. */
  async function withCells(blocks: GridRange[], run: (rows: string[][]) => void | Promise<void>) {
    let here = rows;
    if (table.load && blocks.some(({ top, bottom }) => { for (let row = top; row <= bottom; row += 1) if (rows[row] === NOT_HERE) return true; return false; })) {
      const got = await table.load(blocks);
      if (typeof got === "string") { setSaid({ text: got }); return; }
      if (latest.current.order !== order) { setSaid({ text: t("grid.changed", "The table changed. Review the current cells and try again.") }); return; }
      here = got;
    }
    await run(here);
  }
  const stale = (now: string[][]) => latest.current.order !== order || (!table.load && !sameRows(latest.current.rows, now));
  function copy(from: GridRange[], cut = false) {
    const one = oneBlock(from);
    return one ? withCells([one], (here) => copyBlock(here, one, cut)) : undefined;
  }
  async function copyBlock(rows: string[][], one: GridRange, cut: boolean) {
    const lines = blockLines(rows, one, fromStored);
    const count = selectedCells([one]);
    try { await writeGridClipboard(navigator.clipboard, lines); } catch {
      setSaid({ text: t("cells.clipboardBlocked", "The browser does not allow the clipboard here.") });
      return;
    }
    if (cut && stale(rows)) { setSaid({ text: t("grid.changed", "The table changed. Review the current cells and try again.") }); return; }
    // What was cut is moved, so its formulas stay as they are; a copy shifts them.
    copied.current = csv && !cut ? { text: toTsv(lines), row: one.top, column: one.left } : null;
    latest.current.onCopy?.(one);
    const text = t("grid.copied", "Copied {count} cells.", { count: count.length });
    if (cut) write(count.map((place) => ({ at: place, value: "" })), "cut", one, text);
    else setSaid({ text });
  }
  function paste(pasted: string[][], from: GridRange) {
    const own = csv && copied.current?.text === toTsv(pasted) ? copied.current : null;
    const tiled = tilePasted(pasted, from);
    const cells = pasteCells(latest.current.room, { row: from.top, column: from.left }, tiled, table.empties).map((place) => {
      const [down, right] = [place.row - from.top, place.column - from.left];
      const value = tiled[down][right];
      return { at: place, value: own ? shiftFormula(value, from.top + down - down % pasted.length - own.row, from.left + right - right % pasted[0].length - own.column) : toStored(value) };
    });
    if (!cells.length) return;
    const all = tiled.reduce((sum, line) => sum + line.filter((value) => table.empties || value !== "").length, 0);
    const text = t("grid.pasted", "Pasted {count} cells.", { count: cells.length });
    void withCells([{ ...from, bottom: Math.max(...cells.map((cell) => cell.at.row)) }], () =>
      write(cells, "paste", from, text, cells.length < all ? t("cells.noRoom", "{count} did not fit.", { count: all - cells.length }) : ""));
    const wide = tiled.reduce((most, line) => Math.max(most, line.length), 0);
    setSelection({ active: { row: from.top, column: from.left }, kind: "cells", extra: [],
      extent: { row: Math.min(rows.length, from.top + tiled.length) - 1, column: Math.min(columns, from.left + wide) - 1 } });
  }
  async function pasteFrom(from: GridRange) {
    try {
      const pasted = await readGridClipboard(navigator.clipboard);
      if (stale(rows)) setSaid({ text: t("grid.changed", "The table changed. Review the current cells and try again.") });
      else paste(pasted, from);
    } catch { setSaid({ text: t("cells.clipboardBlocked", "The browser does not allow the clipboard here.") }); }
  }
  function clear(from: GridRange[]) {
    void withCells(from, () => {
      const cells = selectedCells(from);
      write(cells.map((place) => ({ at: place, value: "" })), "clear", from[from.length - 1], t("grid.cleared", "Cleared {count} cells.", { count: cells.length }));
    });
  }
  function fillDown(from: GridRange[]) {
    const one = oneBlock(from);
    if (!one) return;
    void withCells([one], (rows) => {
      const cells = fillDownCells(rows, one, csv);
      write(cells, "fill", one, t("cells.filled", "Filled {count} cells.", { count: cells.length }));
    });
  }
  function dragFill(event: PointerEvent) {
    const source = block;
    if (!source) return;
    const landing = (to: Position) => ({ top: Math.min(source.top, to.row), bottom: Math.max(source.bottom, to.row),
      left: Math.min(source.left, to.column), right: Math.max(source.right, to.column) });
    follow(event, (to) => { const target = fillTarget(source, to); setGoal(target && landing(target)); }, (to) => {
      const target = to && fillTarget(source, to);
      if (!target) return;
      void withCells([landing(target)], (rows) => {
        const cells = fillSeriesCells(rows, source, target, csv);
        write(cells, "fill", source, t("cells.filled", "Filled {count} cells.", { count: cells.length }));
      });
      const { top, left, bottom, right } = landing(target);
      setSelection({ active: { row: top, column: left }, extent: { row: bottom, column: right }, kind: "cells", extra: [] });
    });
  }

  // ---------- Keys and the clipboard ----------

  /** The cell that has the focus itself, not something in it. */
  const focused = (event: { target: EventTarget }) => event.target === box.current ? live?.active ?? null : (event.target as HTMLElement).matches?.("[data-at]") && !(event.target as HTMLElement).isContentEditable
    ? at(event.target as Element) : null;
  function key(event: KeyboardEvent) {
    const place = focused(event);
    if (!place || event.defaultPrevented) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const name = event.key.toLowerCase();
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    // The focus may have come to another cell with Tab.
    const now = live && (multi || same(live.active, place)) ? live : cellSelection(place);
    const from = now === live ? ranges : [whole(place)];
    const command = ctrl ? gridCommand(event.key, { ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey }) : null;
    if (command) {
      const run = command === "undo" ? table.undo : table.redo;
      if (run) { take(); setSaid(null); run(); }
      return;
    }
    if (ctrl && (name === "c" || name === "x")) {
      // Words selected in one cell are copied as words.
      if (!multi && !window.getSelection()?.isCollapsed) return;
      take();
      if (name === "c" || canWrite) { if (!live) setSelection(now); void copy(from, name === "x"); }
      return;
    }
    if (ctrl && name === "a") {
      take();
      setSelection({ active: { row: 0, column: 0 }, extent: { row: rows.length - 1, column: columns - 1 }, kind: "cells", extra: [] });
      return;
    }
    if (canWrite && ctrl && name === "d") { take(); fillDown(from); return; }
    if (event.key === "Escape") {
      if (!live) return;
      take();
      if (multi) select(live.active); else drop();
      return;
    }
    if (canWrite && (event.key === "Delete" || event.key === "Backspace")) { take(); if (!live) setSelection(now); clear(from); return; }
    if (event.key === "Enter" || event.key === "F2") { if (canWrite && table.open) { take(); table.open(now.active); } return; }
    if (event.key === "Tab") return;
    const next = travelCells(rows, event.shiftKey ? now.extent : now.active, event.key, { shift: event.shiftKey, ctrl, page: 10 }, { rows: rows.length, columns });
    if (!next) return;
    take();
    if (event.shiftKey) extendTo(now.active, next, now.extra); else select(next);
  }
  function pasteEvent(event: ClipboardEvent) {
    const place = focused(event);
    if (!place || !canWrite) return;
    event.preventDefault();
    event.stopPropagation();
    paste(clipboardCells(event.clipboardData.getData("text/plain"), event.clipboardData.getData("text/html")), block && inRange(place, block) ? block : whole(place));
  }

  /** What the table draws on a cell. */
  const cell = (place: Position) => {
    const edge = (range: GridRange | null) => range && inRange(place, range)
      ? edges({ left: range.left, right: range.right, top: place.row === range.top, bottom: place.row === range.bottom }, place.column) : undefined;
    return { "data-at": `${place.row}:${place.column}`, "data-picked": ranges.some((range) => inRange(place, range)) ? "" : undefined,
      "data-active-cell": live && same(live.active, place) ? "" : undefined, "data-edge": edge(block), "data-goal": edge(goal) };
  };
  const grip = (place: Position): ReactNode => canWrite && live && block && !live.extra.length && place.row === block.bottom && place.column === block.right
    && <button type="button" className="cell-fill" tabIndex={-1} contentEditable={false} data-cell-fill
      aria-label={t("grid.fillHandle", "Fill selection")} title={t("grid.fillHandle", "Fill selection")} />;
  /** What a cell's own menu offers; the cell under it is selected first unless it already is. */
  const items = (place: Position): PopItem[] => {
    const from = ranges.some((range) => inRange(place, range)) ? ranges : [whole(place)];
    const hold = () => { if (from !== ranges) setSelection(cellSelection(place)); };
    return [
      { id: "cells-select", icon: "tasks", label: t("cells.select", "Select cells"), run: () => { select(place); setPicking(true); } },
      { id: "cells-copy", icon: "copy", label: t("cells.copy", "Copy"), run: () => { hold(); void copy(from); } },
      ...(canWrite ? [
        { id: "cells-paste", icon: "paste", label: t("cells.paste", "Paste"), run: () => { hold(); void pasteFrom(from[from.length - 1]); } },
        { id: "cells-clear", icon: "x", label: t("cells.clear", "Clear"), run: () => { hold(); clear(from); } },
      ] satisfies PopItem[] : []),
    ];
  };
  const bar = shown && <CellTools text={said?.text ?? (multi ? t("cells.count", "{count} cells", { count: countCells(ranges) }) : t("cells.tapLast", "Tap the last cell"))}
    onUndo={said?.undo && table.undo ? () => { setSaid(null); table.undo!(); } : undefined}
    onCopy={() => void copy(ranges)} onPaste={canWrite ? () => void pasteFrom(ranges[ranges.length - 1]) : undefined}
    onFill={canWrite && block!.bottom > block!.top ? () => fillDown(ranges) : undefined} onClear={canWrite ? () => clear(ranges) : undefined} onClose={drop} />;
  return { cell, grip, items, bar, drop, selected: live ? block : null,
    table: { ref: box, tabIndex: table.reveal ? -1 : undefined, onPointerDownCapture: pointerDown, onMouseDownCapture: mouseDown, onClickCapture: clickCapture, onKeyDown: key, onPaste: pasteEvent } };
}

/** What can be done with the selected cells: over the page on a wide window, along the bottom on a phone. */
function CellTools({ text, onUndo, onCopy, onPaste, onFill, onClear, onClose }: {
  text: string; onUndo?: () => void; onCopy: () => void; onPaste?: () => void; onFill?: () => void; onClear?: () => void; onClose: () => void;
}) {
  const [layer] = useState(topLayer);
  const button = (id: string, icon: IconName, label: string, run: (() => void) | undefined) => run
    && <button type="button" data-cells={id} onClick={run}><Icon name={icon} /><span>{label}</span></button>;
  return createPortal(<div className="cell-tools" role="toolbar" aria-label={t("cells.tools", "Selected cells")}
    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.preventDefault()}>
    <span role="status">{text}</span>
    {button("undo", "undo", t("common.undo", "Undo"), onUndo)}
    {button("copy", "copy", t("cells.copy", "Copy"), onCopy)}
    {button("paste", "paste", t("cells.paste", "Paste"), onPaste)}
    {button("fill", "arrowDown", t("cells.fillDown", "Fill down"), onFill)}
    {button("clear", "trash", t("cells.clear", "Clear"), onClear)}
    <button type="button" data-cells="close" aria-label={t("common.close", "Close")} title={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
  </div>, layer);
}
