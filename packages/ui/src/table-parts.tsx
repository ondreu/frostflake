import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cellEdge, followDrag, gapAt, landing, type Span } from "./drop-gap";
import type { TableEdit } from "./host";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { topLayer, type MenuPoint, type PopItem } from "./pop-menu";

// What a Markdown table, a CSV table in a note and the Grid have in common:
// the menus of a row and a column, their handles, and the + at the edges.

type Plan = (edit: TableEdit) => () => void;
export type Line = "row" | "column";

/** A row's menu; `rows` counts the header. */
export function rowItems(row: number, rows: number, plan: Plan): PopItem[] {
  return [
    { icon: "plus", label: t("grid.insertRowAbove", "Insert row above"), disabled: row === 0, run: plan({ op: "insert_row", row }) },
    { icon: "plus", label: t("grid.insertRowBelow", "Insert row below"), run: plan({ op: "insert_row", row: row + 1 }) },
    { icon: "arrowUp", label: t("grid.moveRowUp", "Move row up"), disabled: row <= 1, run: plan({ op: "move_row", from: row, to: row - 1 }) },
    { icon: "arrowDown", label: t("grid.moveRowDown", "Move row down"), disabled: row === 0 || row >= rows - 1, run: plan({ op: "move_row", from: row, to: row + 1 }) },
    "-",
    { icon: "trash", label: t("grid.deleteRow", "Delete row"), danger: true, disabled: row === 0 || row >= rows, run: plan({ op: "delete_row", row }) },
  ];
}

/** A column's menu; `align` is its alignment in Markdown, left out where there is none to choose. */
export function columnItems(column: number, columns: number, plan: Plan, align?: string): PopItem[] {
  const alignTo = (label: string, alignment: "none" | "left" | "center" | "right"): PopItem => ({ label,
    icon: align === alignment ? "check" : undefined, run: plan({ op: "set_alignment", column, alignment }) });
  return [
    { icon: "plus", label: t("grid.insertColumnLeft", "Insert column left"), run: plan({ op: "insert_column", column }) },
    { icon: "plus", label: t("grid.insertColumnRight", "Insert column right"), run: plan({ op: "insert_column", column: column + 1 }) },
    { icon: "arrowLeft", label: t("grid.moveColumnLeft", "Move column left"), disabled: column === 0, run: plan({ op: "move_column", from: column, to: column - 1 }) },
    { icon: "arrowRight", label: t("grid.moveColumnRight", "Move column right"), disabled: column >= columns - 1, run: plan({ op: "move_column", from: column, to: column + 1 }) },
    ...(align === undefined ? [] : [{ icon: "columns" as const, label: t("grid.alignment", "Column alignment"), items: [
      alignTo(t("grid.unsetAlignment", "Default"), "none"), alignTo(t("grid.left", "Left"), "left"),
      alignTo(t("grid.center", "Center"), "center"), alignTo(t("grid.right", "Right"), "right"),
    ] }]),
    "-",
    { icon: "trash", label: t("grid.deleteColumn", "Delete column"), danger: true, disabled: columns <= 1 || column >= columns, run: plan({ op: "delete_column", column }) },
  ];
}

/** The menu of a row, of a column, or of both for a cell. */
export function lineItems(at: { row?: number; column?: number }, size: { rows: number; columns: number }, plan: Plan, align?: string): PopItem[] {
  return [...(at.row !== undefined ? rowItems(at.row, size.rows, plan) : []),
    ...(at.row !== undefined && at.column !== undefined ? ["-" as const] : []),
    ...(at.column !== undefined ? columnItems(at.column, size.columns, plan, align) : [])];
}

/** Dragging a handle moves its row or column: the line, and then what is dropped, go to the gap nearest to the pointer. */
export function useLineDrag(plan: (edit: TableEdit) => void) {
  const [drop, setDrop] = useState<{ kind: Line; gap: number } | null>(null);
  const latest = useRef(plan);
  latest.current = plan;
  return {
    /** The edge of this cell that wears the line of the drop. */
    target: (row: number, column: number, rows: number, columns: number): string | undefined => {
      const edge = drop && (drop.kind === "row" ? cellEdge(row, rows, drop.gap) : cellEdge(column, columns, drop.gap));
      return drop && edge ? `${drop.kind}-${edge}` : undefined;
    },
    pick: (kind: Line, from: number, handle: Element) => {
      const table = handle.closest("table");
      if (!table) return;
      let to: number | null = null;
      followDrag({
        over: (x, y) => {
          const near = table.getBoundingClientRect();
          // The handles stand on the table's edge, so the pointer may be a little outside it.
          if (!table.isConnected || x < near.left - 48 || x > near.right + 48 || y < near.top - 48 || y > near.bottom + 48) { to = null; setDrop(null); return false; }
          const items = Array.from<HTMLElement, Span>(kind === "row"
            // A new line that is not in the file yet is no place to go to.
            ? Array.from(table.rows).filter((row) => row.rowIndex === 0 || row.querySelector(".table-row-handle")) : table.rows[0].cells, (each) => {
            const { left, right, top, bottom } = each.getBoundingClientRect();
            return kind === "row" ? { start: top, end: bottom } : { start: left, end: right };
          });
          const nearest = gapAt(items, kind === "row" ? y : x);
          // The names stay on top.
          const gap = kind === "row" ? Math.max(1, nearest) : nearest;
          to = landing(from, gap);
          setDrop((shown) => to === null ? null : shown?.kind === kind && shown.gap === gap ? shown : { kind, gap });
          return true;
        },
        drop: () => { if (to !== null) latest.current({ op: kind === "row" ? "move_row" : "move_column", from, to }); },
        end: () => setDrop(null),
      });
    },
  };
}

/** The handle of a column or a body row: drag it to move, click it for the menu. */
export function LineHandle({ kind, index, open, drag, onMenu }: {
  kind: Line; index: number; open: boolean; drag: ReturnType<typeof useLineDrag>; onMenu: (at: MenuPoint) => void;
}) {
  const label = kind === "row" ? t("grid.rowHandle", "Row {number}", { number: index }) : t("grid.columnHandle", "Column {number}", { number: index + 1 });
  const at = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const table = open ? at.current?.closest<HTMLElement>(".note-table") : null;
    if (!table) return;
    table.dataset.open = "";
    return () => { delete table.dataset.open; };
  }, [open]);
  // A cell's own menu (right click, Shift+F10) has the same entries, so Tab goes from cell to cell.
  return <span ref={at} className={`table-handle table-${kind === "row" ? "row" : "col"}-handle`} contentEditable={false}>
    <button type="button" className="table-handle-trigger" draggable tabIndex={-1} aria-label={label} title={label} aria-haspopup="menu"
      data-open={open ? "" : undefined}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(event.currentTarget.getBoundingClientRect()); }}
      onDragStart={(event) => {
        event.stopPropagation();
        drag.pick(kind, index, event.currentTarget);
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-frostflake-table", label);
      }} />
  </span>;
}

/** The + under a table and beside it. */
export function EdgeAdd({ row, column }: { row?: () => void; column?: () => void }) {
  return <>
    {row && <button type="button" className="table-edge-add row" aria-label={t("grid.addRow", "Add row")}
      title={t("grid.addRow", "Add row")} onClick={row}>+</button>}
    {column && <button type="button" className="table-edge-add column" aria-label={t("grid.addColumn", "Add column")}
      title={t("grid.addColumn", "Add column")} onClick={column}>+</button>}
  </>;
}

/** On a phone, over the keyboard while a cell is open: what the handles do elsewhere. */
export function TableDock({ onRow, onColumn, onGrid, onFormula }: {
  onRow: (at: MenuPoint) => void; onColumn: (at: MenuPoint) => void; onGrid?: () => void; onFormula?: () => void;
}) {
  const [layer] = useState(topLayer);
  const button = (id: string, label: string, icon: IconName, run: (at: MenuPoint) => void) =>
    <button type="button" data-table-dock={id} onClick={(event) => run(event.currentTarget.getBoundingClientRect())}><Icon name={icon} />{label}</button>;
  return createPortal(<div className="table-dock" role="toolbar" aria-label={t("grid.actions", "Cell actions")}
    onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }} onMouseDown={(event) => event.preventDefault()}>
    {button("row", t("table.row", "Row"), "list", onRow)}
    {button("column", t("table.column", "Column"), "board", onColumn)}
    {onGrid && button("grid", t("table.grid", "Grid"), "table", onGrid)}
    {onFormula && button("formula", t("table.formula", "Formula"), "code", onFormula)}
  </div>, layer);
}
