/**
 * Pure grid primitives shared by the Markdown table grid and the CSV/full-tab
 * grid. No React here: the browser harness and the Node tests use the same code.
 */
export type GridTool = {
  id: string;
  /** Stable i18n key; the English text is the default in every call site. */
  key: string;
  english: string;
  icon: string;
};

/** The V9 grid toolbar, extended with the Plainva-style data tools we support. */
export const GRID_TOOLS: readonly GridTool[] = [
  { id: "undo", key: "grid.undo", english: "Undo", icon: "undo" },
  { id: "redo", key: "grid.redo", english: "Redo", icon: "redo" },
  { id: "sort", key: "grid.sort", english: "Sort", icon: "arrowUp" },
  { id: "sortDesc", key: "grid.sortDescending", english: "Sort descending", icon: "arrowUp" },
  { id: "filter", key: "grid.filter", english: "Filter", icon: "search" },
  { id: "addRow", key: "grid.addRow", english: "Add row", icon: "plus" },
  { id: "addColumn", key: "grid.addColumn", english: "Add column", icon: "table" },
  { id: "columnType", key: "grid.columnType", english: "Column type", icon: "type" },
  { id: "formula", key: "grid.formula", english: "Formula", icon: "code" },
  { id: "freeze", key: "grid.freezePanes", english: "Freeze above and left", icon: "panel" },
  { id: "delete", key: "grid.delete", english: "Delete row or column", icon: "trash" },
  { id: "export", key: "grid.export", english: "Export", icon: "file" },
];

/**
 * One status line only: an active filter's count replaces an earlier action
 * message instead of being appended to it. The label is supplied by the view
 * so this helper stays free of i18n and node-testable.
 */
export function gridStatusMessage(o: {
  query: string; count: number; total: number; status: string;
  label: (count: number, total: number) => string;
}): string {
  return o.query.trim() ? o.label(o.count, o.total) : o.status;
}

/** Ctrl/Cmd+A in an edited cell takes the cell's words, not the note around it. */
export function selectsCell(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; currentTarget: Node; preventDefault: () => void }): boolean {
  if (event.key.toLowerCase() !== "a" || event.altKey || !(event.ctrlKey || event.metaKey)) return false;
  event.preventDefault();
  window.getSelection()?.selectAllChildren(event.currentTarget);
  return true;
}

/** Editing happens on the cell itself; replacing it with an input changes column widths. */
export function inPlaceCellEditable(editing: boolean, canWrite: boolean) {
  return {
    contentEditable: editing && canWrite ? true : undefined,
    role: editing ? "textbox" : undefined,
    suppressContentEditableWarning: true,
    spellCheck: false as const,
  };
}

/** Rows kept by the filter, identified by their original index so edits keep their address. */
export function filteredRowIndices(rows: string[][], query: string): number[] {
  const needle = query.trim().toLowerCase();
  return rows.map((_, index) => index).filter((index) =>
    !needle || rows[index].some((cell) => cell.toLowerCase().includes(needle)));
}

/** A view-only sort: returns original row indices, leaving the stored CSV/Markdown untouched. */
export function sortedRowIndices(rows: string[][], column: number, descending: boolean): number[] {
  const indices = filteredRowIndices(rows, "");
  const value = (index: number) => rows[index]?.[column] ?? "";
  const numeric = indices.slice(1).every((index) => value(index).trim() !== "" && Number.isFinite(Number(value(index))));
  return indices.sort((a, b) => {
    if (a === 0) return -1;
    if (b === 0) return 1;
    const left = value(a);
    const right = value(b);
    const compared = numeric ? Number(left) - Number(right) : left.localeCompare(right);
    return descending ? -compared : compared;
  });
}

/** A view-only sort over an already filtered row set; header (row 0) stays first. */
export function sortedViewIndices(rows: string[][], indices: number[], column: number, descending: boolean): number[] {
  const header = indices.filter((index) => index === 0);
  const body = indices.filter((index) => index !== 0);
  const filled = body.filter((index) => (rows[index]?.[column] ?? "").trim() !== "");
  const empty = body.filter((index) => (rows[index]?.[column] ?? "").trim() === "");
  const numeric = filled.every((index) => Number.isFinite(Number(rows[index][column])));
  filled.sort((a, b) => {
    const left = rows[a][column];
    const right = rows[b][column];
    const compared = numeric ? Number(left) - Number(right) : left.localeCompare(right);
    return descending ? -compared : compared;
  });
  // Empty rows stay last in either direction: sort must not hide the add row.
  return [...header, ...filled, ...empty];
}

/** A display hint only: CSV stores plain text, nothing is written by this choice. */
export function inferColumnType(rows: string[][], column: number): "text" | "number" | "formula" | "date" {
  const cells = rows.slice(1).map((row) => (row[column] ?? "").trim()).filter(Boolean);
  if (cells.some((cell) => cell.startsWith("="))) return "formula";
  if (cells.every((cell) => Number.isFinite(Number(cell)))) return "number";
  if (cells.length && cells.every((cell) => /^\d{4}-\d{2}-\d{2}/.test(cell))) return "date";
  return "text";
}
