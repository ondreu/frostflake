import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { columnName } from "./grid";
import { GRID_TOOLS, filteredRowIndices, inferColumnType, sortedViewIndices } from "./grid-tools";
import { CellBar, csvText, downloadBytes, downloadGrid, gridAddress, type GridPosition } from "./grid-controls";
import type { TableEdit } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";

type Props = {
  rows: string[][];
  markdown: string;
  canWrite: boolean;
  render: (at: GridPosition) => ReactNode;
  edit: (at: GridPosition, value: string) => void;
  plan?: (edit: TableEdit) => void;
  undo?: () => void;
  redo?: () => void;
  /** Opens the table→CSV conversion dialog: Markdown tables cannot hold formulas. */
  onFormula?: () => void;
  /** Exports the grid as XLSX through the host (shown values only). */
  exportXlsx?: (name: string, rows: { text: string; formula: string | null }[][]) => Promise<Uint8Array>;
};

/** The Markdown grid shows the same table as the note and edits it through the shared planners. */
export function MarkdownGrid({ rows, markdown, canWrite, render, edit, plan, undo, redo, onFormula, exportXlsx }: Props) {
  const [at, setAt] = useState<GridPosition>({ row: 0, column: 0 });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<boolean | null>(null);
  const [freeze, setFreeze] = useState(false);
  const table = useRef<HTMLTableElement>(null);
  const actions = useRef<HTMLDetailsElement>(null);
  const width = rows[0]?.length ?? 0;
  const active = { row: Math.min(at.row, Math.max(0, rows.length - 1)), column: Math.min(at.column, Math.max(0, width - 1)) };
  const raw = rows[active.row]?.[active.column] ?? "";
  const input = raw.replace(/\\\|/g, "|");
  const shownRows = sort === null
    ? filteredRowIndices(rows, query)
    : sortedViewIndices(rows, filteredRowIndices(rows, query), active.column, sort);
  function write(value: string) {
    if (canWrite) edit(active, value);
  }
  function select(next: GridPosition) {
    setAt(next);
    table.current?.querySelector<HTMLElement>(`[data-grid-cell="${gridAddress(next)}"]`)?.focus();
  }
  function key(event: KeyboardEvent, position: GridPosition) {
    const moves: Record<string, GridPosition> = {
      ArrowLeft: { row: 0, column: -1 }, ArrowRight: { row: 0, column: 1 },
      ArrowUp: { row: -1, column: 0 }, ArrowDown: { row: 1, column: 0 },
    };
    const offset = moves[event.key];
    if (offset) {
      event.preventDefault();
      select({
        row: Math.max(0, Math.min(rows.length - 1, position.row + offset.row)),
        column: Math.max(0, Math.min(width - 1, position.column + offset.column)),
      });
    } else if (canWrite && (event.key === "Enter" || event.key === "F2")) {
      event.preventDefault();
      table.current?.closest(".markdown-grid")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus();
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
    { edit: { op: "sort", column, direction: "ascending" }, label: t("grid.sortAscending", "Sort ascending") },
    { edit: { op: "sort", column, direction: "descending" }, label: t("grid.sortDescending", "Sort descending") },
  ];
  const typeHint = inferColumnType(rows, column);

  return <div className={`markdown-grid${freeze ? " sheet-freeze" : ""}`}>
    <div className="grid-toolbar" role="toolbar" aria-label={t("grid.toolbar", "Grid formatting")}>
      <div className="toolgroup">
        {canWrite && tool("undo", undefined, undo, undefined, !undo)}
        {canWrite && tool("redo", undefined, redo, undefined, !redo)}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        {canWrite && marks.map(({ marker, icon, label }) => <button key={icon} type="button" className="icobtn"
          aria-label={label} title={label} disabled={!input} onClick={() => {
            const wrapped = input.startsWith(marker) && input.endsWith(marker) && input.length > 2 * marker.length;
            edit(active, wrapped ? input.slice(marker.length, -marker.length) : `${marker}${input}${marker}`);
          }}><Icon name={icon} /></button>)}
        {canWrite && (onFormula || !exportXlsx) && tool("formula", undefined, () => {
          if (onFormula) onFormula();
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
        {tool("sort", t("grid.sortAscending", "Sort ascending"), () => setSort(sort === false ? null : false), sort === false)}
        {tool("sortDesc", t("grid.sortDescending", "Sort descending"), () => setSort(sort === true ? null : true), sort === true)}
        {tool("freeze", undefined, () => setFreeze(!freeze), freeze)}
        <output className="grid-column-type" title={t("grid.columnTypeHint", "Display hint; plain text is stored")}
          aria-label={t("grid.columnType", "Column type")}>{t(`grid.type.${typeHint}`, typeHint)}</output>
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <label className="grid-filter">
        <span className="sr-only">{t("grid.filter", "Filter rows")}</span>
        <input type="search" value={query} placeholder={t("grid.filter", "Filter rows")}
          aria-label={t("grid.filter", "Filter rows")} onChange={(event) => setQuery(event.currentTarget.value)} />
      </label>
      {canWrite && plan && <details ref={actions} className="grid-actions">
        <summary className="icobtn" aria-label={t("grid.actions", "Cell actions")}
          title={t("grid.actions", "Cell actions")}><Icon name="dots" /></summary>
        <div className="grid-action-menu">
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
          <button type="button" className="secondary" onClick={() => downloadGrid("table.md", "text/markdown", markdown)}>{t("grid.exportMarkdown", "Export Markdown")}</button>
          {exportXlsx && <button type="button" className="secondary" onClick={() => {
            const cells = rows.map((line) => line.map((cell) => ({
              text: cell.replace(/\\\|/g, "|"), formula: null,
            })));
            void exportXlsx("table.xlsx", cells).then((bytes) =>
              downloadBytes("table.xlsx", bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
          }}>{t("grid.exportXlsx", "Export XLSX")}</button>}
        </div>
      </details>
    </div>
    <CellBar key={gridAddress(active)} at={active} value={input} canWrite={canWrite} onCommit={write} />
    <div className="base-scroll fullscreen-table">
      <table className="base-grid sheet-grid" role="grid" aria-label={t("grid.table", "Table")} aria-readonly={!canWrite} ref={table}>
        <colgroup><col className="grid-row-label" />{Array.from({ length: width }, (_, index) => <col className="grid-column" key={index} />)}</colgroup>
        <thead><tr><th className="sheet-corner" aria-hidden="true" />
          {Array.from({ length: width }, (_, index) => <th key={index} className="sheet-letter" scope="col">{columnName(index)}</th>)}
        </tr></thead>
        <tbody>
          {shownRows.map((rowIndex) => {
            const cells = rows[rowIndex] ?? [];
            return <tr key={rowIndex} className={rowIndex === 0 ? "sheet-head" : undefined}>
              <th className="sheet-number" scope="row">{rowIndex + 1}</th>
              {Array.from({ length: width }, (_, columnIndex) => {
                const position = { row: rowIndex, column: columnIndex };
                const address = gridAddress(position);
                return <td key={columnIndex} role="gridcell" data-grid-cell={address}
                  aria-label={t("grid.cell", "{address}: {value}", { address, value: cells[columnIndex] || t("grid.empty", "empty") })}
                  aria-selected={rowIndex === row && columnIndex === column} tabIndex={rowIndex === row && columnIndex === column ? 0 : -1}
                  onFocus={() => setAt(position)} onClick={() => select(position)} onKeyDown={(event) => key(event, position)}
                  onContextMenu={plan && canWrite ? (event) => {
                    event.preventDefault();
                    setAt(position);
                    if (actions.current) { actions.current.open = true; actions.current.querySelector("summary")?.focus(); }
                  } : undefined}>
                  {render(position)}
                </td>;
              })}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  </div>;
}
