import { useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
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
    { label: t("grid.insertRowAbove", "Insert row above"), disabled: row === 0, run: plan({ op: "insert_row", row }) },
    { label: t("grid.insertRowBelow", "Insert row below"), run: plan({ op: "insert_row", row: row + 1 }) },
    { label: t("grid.moveRowUp", "Move row up"), disabled: row <= 1, run: plan({ op: "move_row", from: row, to: row - 1 }) },
    { label: t("grid.moveRowDown", "Move row down"), disabled: row === 0 || row >= rows - 1, run: plan({ op: "move_row", from: row, to: row + 1 }) },
    "-",
    { label: t("grid.deleteRow", "Delete row"), danger: true, disabled: row === 0 || row >= rows, run: plan({ op: "delete_row", row }) },
  ];
}

/** A column's menu; `align` is its alignment in Markdown, left out where there is none to choose. */
export function columnItems(column: number, columns: number, plan: Plan, align?: string): PopItem[] {
  const alignTo = (label: string, alignment: "none" | "left" | "center" | "right"): PopItem => ({ label,
    icon: align === alignment ? "check" : undefined, run: plan({ op: "set_alignment", column, alignment }) });
  return [
    { label: t("grid.insertColumnLeft", "Insert column left"), run: plan({ op: "insert_column", column }) },
    { label: t("grid.insertColumnRight", "Insert column right"), run: plan({ op: "insert_column", column: column + 1 }) },
    { label: t("grid.moveColumnLeft", "Move column left"), disabled: column === 0, run: plan({ op: "move_column", from: column, to: column - 1 }) },
    { label: t("grid.moveColumnRight", "Move column right"), disabled: column >= columns - 1, run: plan({ op: "move_column", from: column, to: column + 1 }) },
    ...(align === undefined ? [] : [{ label: t("grid.alignment", "Column alignment"), items: [
      alignTo(t("grid.unsetAlignment", "Default"), "none"), alignTo(t("grid.left", "Left"), "left"),
      alignTo(t("grid.center", "Center"), "center"), alignTo(t("grid.right", "Right"), "right"),
    ] }]),
    "-",
    { label: t("grid.deleteColumn", "Delete column"), danger: true, disabled: columns <= 1 || column >= columns, run: plan({ op: "delete_column", column }) },
  ];
}

/** The menu of a row, of a column, or of both for a cell. */
export function lineItems(at: { row?: number; column?: number }, size: { rows: number; columns: number }, plan: Plan, align?: string): PopItem[] {
  return [...(at.row !== undefined ? rowItems(at.row, size.rows, plan) : []),
    ...(at.row !== undefined && at.column !== undefined ? ["-" as const] : []),
    ...(at.column !== undefined ? columnItems(at.column, size.columns, plan, align) : [])];
}

/** Dragging a handle moves its row or column; only what was picked up in this table can land in it. */
export function useLineDrag(plan: (edit: TableEdit) => void) {
  const dragging = useRef<{ kind: Line; from: number } | null>(null);
  const [drop, setDrop] = useState<{ kind: Line; to: number } | null>(null);
  const place = (row: number, column: number) => {
    const from = dragging.current;
    // The names stay on top.
    return !from || (from.kind === "row" && row === 0) ? null : { ...from, to: from.kind === "row" ? row : column };
  };
  return {
    /** The kind of line that would land on this cell. */
    target: (row: number, column: number): Line | undefined =>
      drop && (drop.kind === "row" ? drop.to === row : drop.to === column) ? drop.kind : undefined,
    pick: (kind: Line, from: number) => { dragging.current = { kind, from }; },
    release: () => { dragging.current = null; setDrop(null); },
    over: (row: number, column: number) => ({
      onDragOver: (event: DragEvent) => {
        const next = place(row, column);
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        if (drop?.kind !== next.kind || drop.to !== next.to) setDrop({ kind: next.kind, to: next.to });
      },
      onDrop: (event: DragEvent) => {
        const next = place(row, column);
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        dragging.current = null;
        setDrop(null);
        if (next.from !== next.to) plan({ op: next.kind === "row" ? "move_row" : "move_column", from: next.from, to: next.to });
      },
    }),
  };
}

/** The handle of a column or a body row: drag it to move, click it for the menu. */
export function LineHandle({ kind, index, open, drag, onMenu }: {
  kind: Line; index: number; open: boolean; drag: ReturnType<typeof useLineDrag>; onMenu: (at: MenuPoint) => void;
}) {
  const label = kind === "row" ? t("grid.rowHandle", "Row {number}", { number: index }) : t("grid.columnHandle", "Column {number}", { number: index + 1 });
  // A cell's own menu (right click, Shift+F10) has the same entries, so Tab goes from cell to cell.
  return <span className={`table-handle table-${kind === "row" ? "row" : "col"}-handle`} contentEditable={false}>
    <button type="button" className="table-handle-trigger" draggable tabIndex={-1} aria-label={label} title={label} aria-haspopup="menu"
      data-open={open ? "" : undefined}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(event.currentTarget.getBoundingClientRect()); }}
      onDragStart={(event) => {
        event.stopPropagation();
        drag.pick(kind, index);
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-frostflake-table", label);
      }}
      onDragEnd={drag.release} />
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
