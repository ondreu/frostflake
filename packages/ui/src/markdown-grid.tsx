import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { columnName } from "./grid";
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
  recalculate?: () => void;
  undo?: () => void;
  redo?: () => void;
  /** Exports the grid as XLSX through the host (values plus formulas). */
  exportXlsx?: (name: string, rows: { text: string; formula: string | null }[][]) => Promise<Uint8Array>;
};

const formulaPattern = /^(.*?)\s*%%\s*(=[^\r\n]*?)\s*%%\s*$/;

/** The Markdown grid shows the same table as the note and edits it through the shared planners. */
export function MarkdownGrid({ rows, markdown, canWrite, render, edit, plan, recalculate, undo, redo, exportXlsx }: Props) {
  const [at, setAt] = useState<GridPosition>({ row: 0, column: 0 });
  const table = useRef<HTMLTableElement>(null);
  const actions = useRef<HTMLDetailsElement>(null);
  const width = rows[0]?.length ?? 0;
  const active = { row: Math.min(at.row, Math.max(0, rows.length - 1)), column: Math.min(at.column, Math.max(0, width - 1)) };
  const raw = rows[active.row]?.[active.column] ?? "";
  const parsed = active.row > 0 ? formulaPattern.exec(raw) : null;
  const input = (parsed?.[2] ?? raw).replace(/\\\|/g, "|");
  function write(value: string) {
    if (!canWrite) return;
    if (active.row === 0 || !value.startsWith("=")) {
      edit(active, value);
      return;
    }
    const previous = (parsed?.[1] ?? raw).trimEnd().replace(/\\\|/g, "|");
    edit(active, `${previous ? previous + " " : ""}%% ${value} %%`);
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

  return <div className="markdown-grid">
    <div className="grid-toolbar" role="toolbar" aria-label={t("grid.toolbar", "Grid formatting")}>
      <div className="toolgroup">
        {canWrite && undo && <button type="button" className="icobtn" aria-label={t("grid.undo", "Undo")} title={t("grid.undo", "Undo")} onClick={undo}><Icon name="undo" /></button>}
        {canWrite && redo && <button type="button" className="icobtn" aria-label={t("grid.redo", "Redo")} title={t("grid.redo", "Redo")} onClick={redo}><Icon name="redo" /></button>}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        {canWrite && marks.map(({ marker, icon, label }) => <button key={icon} type="button" className="icobtn"
          aria-label={label} title={label} disabled={!input || !!parsed} onClick={() => {
            const wrapped = input.startsWith(marker) && input.endsWith(marker) && input.length > 2 * marker.length;
            edit(active, wrapped ? input.slice(marker.length, -marker.length) : `${marker}${input}${marker}`);
          }}><Icon name={icon} /></button>)}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        {canWrite && plan && <details ref={actions} className="grid-actions">
          <summary className="icobtn" aria-label={t("grid.actions", "Cell actions")} title={t("grid.actions", "Cell actions")}><Icon name="dots" /></summary>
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
        {canWrite && recalculate && <button type="button" className="icobtn" aria-label={t("grid.recalculate", "Recalculate")}
          title={t("grid.recalculate", "Recalculate")} onClick={recalculate}><Icon name="refresh" /></button>}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        <details className="grid-actions">
          <summary className="icobtn" aria-label={t("grid.export", "Export")} title={t("grid.export", "Export")}><Icon name="file" /></summary>
          <div className="grid-action-menu">
            <button type="button" className="secondary" onClick={() => downloadGrid("table.csv", "text/csv", csvText(rows.map((cells, rowIndex) =>
              cells.map((cell) => (rowIndex > 0 ? formulaPattern.exec(cell)?.[1] ?? cell : cell).replace(/\\\|/g, "|")))))}>
              {t("grid.exportCsv", "Export CSV")}
            </button>
            <button type="button" className="secondary" onClick={() => downloadGrid("table.md", "text/markdown", markdown)}>{t("grid.exportMarkdown", "Export Markdown")}</button>
            {exportXlsx && <button type="button" className="secondary" onClick={() => {
              const cells = rows.map((line, rowIndex) => line.map((cell) => {
                const parsed = rowIndex > 0 ? formulaPattern.exec(cell) : null;
                const formula = parsed?.[2]?.trim().slice(1) ?? null;
                return { text: (parsed?.[1] ?? cell).trimEnd().replace(/\\\|/g, "|"), formula };
              }));
              void exportXlsx("table.xlsx", cells).then((bytes) =>
                downloadBytes("table.xlsx", bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
            }}>{t("grid.exportXlsx", "Export XLSX")}</button>}
            {!exportXlsx && <button type="button" className="secondary" disabled>{t("grid.xlsxPlanned", "XLSX export · Planned")}</button>}
          </div>
        </details>
      </div>
    </div>
    <CellBar key={gridAddress(active)} at={active} value={input} canWrite={canWrite} formula onCommit={write} />
    <div className="base-scroll fullscreen-table">
      <table className="base-grid sheet-grid" role="grid" aria-label={t("grid.table", "Table")} aria-readonly={!canWrite} ref={table}>
        <colgroup><col className="grid-row-label" />{Array.from({ length: width }, (_, index) => <col className="grid-column" key={index} />)}</colgroup>
        <thead><tr><th className="sheet-corner" aria-hidden="true" />
          {Array.from({ length: width }, (_, index) => <th key={index} className="sheet-letter" scope="col">{columnName(index)}</th>)}
        </tr></thead>
        <tbody>
          {rows.map((cells, rowIndex) => <tr key={rowIndex} className={rowIndex === 0 ? "sheet-head" : undefined}>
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
          </tr>)}
        </tbody>
      </table>
    </div>
  </div>;
}