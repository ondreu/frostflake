import { memo, type CSSProperties, type ReactNode } from "react";
import { columnName } from "./grid";
import type { GridPosition } from "./grid-controls";
import { t } from "./i18n";

/** What is drawn on one row's cells. A row draws again only when this, its cells or the size of the sheet change. */
export type RowLook = {
  /** Selected columns, as pairs from and to. */
  selected?: [number, number][];
  /** The current block, with whether this row is its first and last. */
  block?: { left: number; right: number; top: boolean; bottom: boolean };
  active?: number;
  /** Where a drag would put the block or the fill. */
  goal?: { left: number; right: number; top: boolean; bottom: boolean };
  /** Cells the formula being typed reads. */
  read?: [number, number][];
  handles?: { fill?: boolean; move?: boolean };
};

type Props = {
  row: number;
  cells: string[];
  /** Computed values of formulas, null elsewhere. */
  values?: (string | null)[];
  columns: number;
  look: string;
  render: (at: GridPosition) => ReactNode;
  /** The open cell's field or draft. */
  editor?: { column: number; node: ReactNode };
  frozenColumns: number;
  /** Set for a frozen row: how far under the top it stays. */
  top?: number;
  /** After each cell of the row of names. */
  menuButton?: (column: number) => ReactNode;
  selectedRow: boolean;
  /** The last row that stays, with a line under it. */
  lastFrozen?: boolean;
  /** A dragged row would land here. */
  /** The side of this row on which a dragged one would land. */
  lineGoal?: "before" | "after";
};

const within = (pairs: [number, number][] | undefined, column: number) => pairs?.some(([from, to]) => column >= from && column <= to) ?? false;
/** The sides of a block that a cell of this row draws. */
export function edges(box: RowLook["block"], column: number): string | undefined {
  if (!box || column < box.left || column > box.right) return undefined;
  return [box.top && "top", box.bottom && "bottom", column === box.left && "left", column === box.right && "right"].filter(Boolean).join(" ") || "inside";
}

export const GridRow = memo(function GridRow({ row, cells, values, columns, look, render, editor, frozenColumns, top, menuButton, selectedRow, lastFrozen: lastRow, lineGoal }: Props) {
  const marks = look ? JSON.parse(look) as RowLook : {};
  const lastFrozen = (column: number) => column === frozenColumns - 1 ? "" : undefined;
  return <tr className={row === 0 ? "sheet-head" : undefined} data-frozen={top === undefined ? undefined : ""} data-last-frozen={lastRow ? "" : undefined} data-drop={lineGoal && `row-${lineGoal}`}
    style={top === undefined ? undefined : { "--frozen-top": `${top}px` } as CSSProperties}>
    <th className="sheet-number" scope="row" data-row-header={row} data-selected={selectedRow ? "" : undefined}>{row + 1}</th>
    {Array.from({ length: columns }, (_, column) => {
      const address = `${columnName(column)}${row + 1}`;
      const value = values?.[column];
      const computed = value !== null && value !== undefined;
      const shown = computed ? value : cells[column];
      const open = editor?.column === column;
      return <td key={column} role="gridcell" data-grid-cell={address} data-row={row} data-column={column}
        aria-label={computed ? t("grid.formulaCell", "{address}: {value} (formula)", { address, value })
          : t("grid.cell", "{address}: {value}", { address, value: shown || t("grid.empty", "empty") })}
        aria-selected={within(marks.selected, column)} tabIndex={marks.active === column ? 0 : -1}
        className={computed ? "sheet-formula-cell" : undefined} title={computed ? cells[column] : undefined}
        data-active={marks.active === column ? "" : undefined} data-edge={edges(marks.block, column)} data-goal={edges(marks.goal, column)}
        data-read={within(marks.read, column) ? "" : undefined} data-editing={open ? "" : undefined}
        data-frozen-column={column < frozenColumns ? "" : undefined} data-frozen-last={lastFrozen(column)}
        style={column < frozenColumns ? { insetInlineStart: `var(--frozen-${column})` } : undefined}>
        {open ? editor.node : render({ row, column })}
        {menuButton?.(column)}
        {marks.handles?.move && marks.block?.left === column && marks.block.top && <button type="button" className="grid-move-handle" tabIndex={-1}
          data-grid-move aria-label={t("grid.moveHandle", "Move selection")} title={t("grid.moveHandle", "Move selection")} />}
        {marks.handles?.fill && marks.block?.right === column && marks.block.bottom && <button type="button" className="grid-fill-handle" tabIndex={-1}
          data-grid-fill aria-label={t("grid.fillHandle", "Fill selection")} title={t("grid.fillHandle", "Fill selection")} />}
      </td>;
    })}
  </tr>;
});
