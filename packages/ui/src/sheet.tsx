import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { columnName, suggestGrid } from "./grid";
import { GRID_TOOLS, filteredRowIndices, inferColumnType, sortedViewIndices } from "./grid-tools";
import { errorMessage, type CsvBlockData, type NoteHost, type Patch, type SheetFormulas, type SheetGrid, type Snapshot } from "./host";
import { CellBar, csvText, downloadBytes, downloadGrid, gridAddress } from "./grid-controls";
import { Icon } from "./icons";
import { csvFenceIndex } from "./csv-fence";
import { CsvTable } from "./csv-table";
import { CellConflict, writeCell, type CellPlace, type Position } from "./cell-write";
import { useFileItems } from "./embed-frame";
import { t } from "./i18n";

// Sheets: a CSV file as a grid. The shared core parses it and plans each
// cell edit as one byte patch (quoting as needed), so every other byte of
// the file stays as it was; the write is an ordinary revision-checked edit.

export function SheetView({ host, note, canWrite, onNote, onStatus, blockIndex, onConvertBack }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  onNote: (note: Snapshot, blockIndex?: number) => void;
  onStatus: (status: string) => void;
  /** Present when the grid is a `csv`/`tsv` fence in the note, not a file. */
  blockIndex?: number;
  onConvertBack?: () => void;
}) {
  const [grid, setGrid] = useState<SheetGrid | null>(null);
  const [formulas, setFormulas] = useState<SheetFormulas | null>(null);
  const [block, setBlock] = useState<CsvBlockData | null>(null);
  const [active, setActive] = useState<Position>({ row: 0, column: 0 });
  const [editing, setEditingState] = useState<{ at: Position; draft: string } | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<boolean | null>(null);
  const [freeze, setFreeze] = useState(false);
  const [suggestData, setSuggestData] = useState<{ paths: string[]; tags: string[] }>({ paths: [], tags: [] });
  useEffect(() => {
    let live = true;
    const paths = typeof host.listPaths === "function" ? host.listPaths().catch(() => [] as string[]) : Promise.resolve([] as string[]);
    const tags = typeof host.tagTree === "function"
      ? host.tagTree().then((tree) => tree.tags.map((tag) => tag.name)).catch(() => [] as string[])
      : Promise.resolve([] as string[]);
    void Promise.all([paths, tags]).then(([paths, tags]) => { if (live) setSuggestData({ paths, tags }); });
    return () => { live = false; };
  }, [host]);
  /** The open edit, read by blur handlers that run after it closed. */
  const open = useRef(false);
  /** What the open cell held, and the version it was read from: the edit is checked against these. */
  const opened = useRef<{ place: CellPlace; before: string } | null>(null);
  /** The version the rows on screen were read from. */
  const loaded = useRef<CellPlace>({ note, blockIndex });
  /** Versions this grid wrote itself; any other waits while a cell is open. */
  const own = useRef(new Set<string>());
  const setEditing = (next: { at: Position; draft: string } | null) => {
    if (!next) opened.current = null;
    else if (!open.current) opened.current = { place: loaded.current, before: value(next.at) };
    open.current = next !== null;
    setEditingState(next);
  };
  const table = useRef<HTMLTableElement>(null);
  /** The last committed grid edit, for Ctrl+Z. Whole-snapshot undo is safe
   * only while no other write has changed the note since that edit. */
  const [undo, setUndo] = useState<{ source: string; previous: string } | null>(null);

  const waits = editing !== null && !own.current.has(note.revision);
  useEffect(() => {
    if (waits) return;
    let live = true;
    if (blockIndex !== undefined) {
      host.csvBlock(note.source, blockIndex).then(
        (next) => {
          if (!live) return;
          setBlock(next);
          loaded.current = { note, blockIndex };
          setGrid(next.grid);
          setFormulas({ values: next.values });
        },
        (error) => { if (live) { setGrid({ error: errorMessage(error) }); setFormulas({ error: errorMessage(error) }); } },
      );
    } else {
      host.sheet(note.source).then(
        (next) => { if (live) { loaded.current = { note }; setGrid(next); } },
        (error) => { if (live) setGrid({ error: errorMessage(error) }); },
      );
      // Values are display-only: the CSV is never rewritten with them.
      host.sheetFormulas(note.source).then(
        (next) => { if (live) setFormulas(next); },
        (error) => { if (live) setFormulas({ error: errorMessage(error) }); },
      );
    }
    return () => { live = false; };
  }, [host, note, blockIndex, waits]);

  // Keep the focus on the active cell after moves and edits.
  useEffect(() => {
    if (editing) return;
    const cell = table.current?.querySelector<HTMLElement>(
      `[data-row="${active.row}"][data-column="${active.column}"]`);
    // Also after an edit closes, when its field took the focus with it.
    const focus = document.activeElement;
    if (cell && (table.current?.contains(focus) || focus === document.body)) cell.focus();
  }, [active, editing, grid]);

  if (!grid) return <p className="instruction">Loading…</p>;
  if ("error" in grid) return <p className="notice" role="alert">This file cannot be shown as a sheet: {grid.error}</p>;

  const rows = grid.rows;
  const width = Math.max(1, ...rows.map((row) => row.length));
  // One empty row and column past the end, to add to the sheet.
  const height = rows.length + (canWrite ? 1 : 0);
  const columns = width + (canWrite ? 1 : 0);
  const value = (at: Position) => rows[at.row]?.[at.column] ?? "";
  /** The computed value of a formula cell, or null for a plain cell. */
  const computed = (at: Position): string | null => {
    const raw = value(at);
    if (!raw.startsWith("=") || !formulas || "error" in formulas) return null;
    return formulas.values[at.row]?.[at.column] ?? null;
  };
  const shown = (at: Position) => computed(at) ?? value(at);
  const formulaStatus = !formulas ? t("grid.formulaLoading", "Calculating…")
    : "error" in formulas ? formulas.error
    : t("grid.formulaCount", "{count} formulas", {
      count: formulas.values.reduce((total, row) => total + row.filter((cell) => cell !== null).length, 0),
    });

  async function commit(at: Position, next: string) {
    const { place, before } = opened.current ?? { place: loaded.current, before: value(at) };
    setEditing(null);
    if (next === before) return;
    onStatus("Saving…");
    try {
      const saved = await writeCell(host, place, at, before, next);
      if (saved.previous === place.note.source) {
        own.current.add(saved.note.revision);
        // The next cell may be open already: this write is not a change from elsewhere.
        if (opened.current?.place.note.revision === place.note.revision) opened.current.place = { note: saved.note, blockIndex: saved.blockIndex };
      }
      setUndo({ source: saved.note.source, previous: saved.previous });
      onNote(saved.note, saved.blockIndex);
      onStatus("Saved.");
    } catch (error) {
      if (!(error instanceof CellConflict)) { onStatus(errorMessage(error)); return; }
      if (error.place) onNote(error.place.note, error.place.blockIndex);
      onStatus(t("grid.cellConflict", "This cell changed elsewhere, so “{value}” was not saved.", { value: next }));
    }
  }

  /** Reverse the last grid edit only when nothing has changed since it. */
  async function undoLastEdit() {
    if (!undo || !canWrite) return;
    if (note.source !== undo.source) {
      setUndo(null);
      onStatus("Nothing to undo: the note changed since that edit.");
      return;
    }
    const last = undo;
    setUndo(null);
    onStatus("Undoing…");
    try {
      const endByte = new TextEncoder().encode(note.source).length;
      const saved = await host.editNote({
        path: note.path, revision: note.revision,
        patches: [{ startByte: 0, endByte, replacement: last.previous }],
      });
      onNote(saved);
      onStatus("Undone.");
    } catch (error) {
      onStatus(errorMessage(error));
    }
  }

  function move(rowStep: number, columnStep: number) {
    setActive(({ row, column }) => ({
      row: Math.min(height - 1, Math.max(0, row + rowStep)),
      column: Math.min(columns - 1, Math.max(0, column + columnStep)),
    }));
  }

  function onCellKey(event: KeyboardEvent<HTMLElement>, at: Position) {
    const steps: Record<string, [number, number]> = {
      ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
    };
    if (steps[event.key]) {
      event.preventDefault();
      move(...steps[event.key]);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive({ row: event.ctrlKey ? 0 : at.row, column: 0 });
    } else if (event.key === "End") {
      event.preventDefault();
      setActive({ row: event.ctrlKey ? height - 1 : at.row, column: columns - 1 });
    } else if (canWrite && (event.key === "Enter" || event.key === "F2")) {
      event.preventDefault();
      setEditing({ at, draft: value(at) });
    } else if (canWrite && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      void commit(at, "");
    } else if (canWrite && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Typing starts an edit that replaces the cell, as in spreadsheets.
      event.preventDefault();
      setEditing({ at, draft: event.key });
    }
  }

  function onEditKey(event: KeyboardEvent<HTMLInputElement>, at: Position) {
    if (event.key === "Escape") {
      event.preventDefault();
      setEditing(null);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      void commit(at, event.currentTarget.value);
      if (event.key === "Enter") move(event.shiftKey ? -1 : 1, 0);
      else move(0, event.shiftKey ? -1 : 1);
    }
  }

  const cell = (at: Position, header: boolean) => {
    const label = `${columnName(at.column)}${at.row + 1}`;
    const isActive = active.row === at.row && active.column === at.column;
    const content = editing && editing.at.row === at.row && editing.at.column === at.column
      ? (
        <input className="cell-input" aria-label={`Cell ${label}`} autoFocus value={editing.draft}
          onChange={(event) => setEditing({ at, draft: event.currentTarget.value })}
          onBlur={(event) => { if (open.current) void commit(at, event.currentTarget.value); }}
          onKeyDown={(event) => onEditKey(event, at)} />
      )
      : shown(at);
    const props = {
      "data-row": at.row,
      "data-column": at.column,
      tabIndex: isActive ? 0 : -1,
      "aria-label": `${label}: ${shown(at) || "empty"}${computed(at) !== null ? " (formula)" : ""}`,
      "aria-selected": isActive,
      className: computed(at) !== null ? "sheet-formula-cell"
        : at.row >= rows.length || at.column >= width ? "sheet-new" : undefined,
      title: computed(at) !== null ? value(at) : undefined,
      onFocus: () => setActive(at),
      onClick: () => setActive(at),
      onDoubleClick: canWrite ? () => setEditing({ at, draft: value(at) }) : undefined,
      onKeyDown: editing ? undefined : (event: KeyboardEvent<HTMLElement>) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && undo) {
          event.preventDefault();
          void undoLastEdit();
          return;
        }
        onCellKey(event, at);
      },
    };
    return header
      ? <th key={at.column} scope="col" role="columnheader" {...props}>{content}</th>
      : <td key={at.column} role="gridcell" {...props}>{content}</td>;
  };

  /** Exports the shown values and the formula text (never the computed value). */
  function exportXlsx() {
    if (!host.exportXlsx) return;
    const cells = rows.map((line, rowIndex) => line.map((cell, column) => {
      const formula = rowIndex > 0 && cell.startsWith("=") ? cell.slice(1) : null;
      const computedValue = formula && formulas && !("error" in formulas)
        ? formulas.values[rowIndex]?.[column] : null;
      return { text: computedValue ?? cell, formula };
    }));
    void host.exportXlsx("sheet.xlsx", cells).then((bytes) => downloadBytes(
      "sheet.xlsx", bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
  }

  const filtered = filteredRowIndices(rows, query);
  const ordered = sort === null ? filtered : sortedViewIndices(rows, filtered, active.column, sort);
  const viewRows = [...ordered, ...(canWrite && !query ? [rows.length] : [])];
  const typeHint = inferColumnType(rows, active.column);
  const tool = (id: string, label?: string, onClick?: () => void, pressed?: boolean, disabled?: boolean) => {
    const def = GRID_TOOLS.find((item) => item.id === id)!;
    const name = label ?? t(def.key, def.english);
    return <button key={id} type="button" className="icobtn" aria-label={name} title={name}
      aria-pressed={pressed} disabled={disabled} onClick={onClick}><Icon name={def.icon as "undo"} /></button>;
  };
  async function deleteRow() {
    if (blockIndex === undefined || active.row >= rows.length) return;
    onStatus("Saving…");
    try {
      const patch = await host.planCsvBlockEdit(note.source, blockIndex, { op: "delete_row", row: active.row });
      if (patch) onNote(await host.editNote({ path: note.path, revision: note.revision, patches: [patch] }));
      onStatus("Saved.");
    } catch (error) {
      onStatus(errorMessage(error));
    }
  }

  return (
    <div className={`grid-view${freeze ? " sheet-freeze" : ""}`} data-csv-block={blockIndex ?? undefined}
      data-csv-info={block?.info}>
      <div className="grid-tools" role="toolbar" aria-label={t("grid.toolbar", "Grid formatting")}>
        <div className="grid-pill">
          {tool("undo", t("grid.undoNote", "Undo in the note"), undefined, undefined, true)}
          {tool("redo", t("grid.redoNote", "Redo in the note"), undefined, undefined, true)}
          {tool("sort", t("grid.sortView", "Sort view"), () => setSort(sort === false ? null : false), sort === false)}
          {tool("addRow", undefined, () => setActive({ row: rows.length, column: active.column }), undefined, !canWrite)}
          {tool("addColumn", undefined, () => setActive({ row: active.row, column: columns - 1 }), undefined, !canWrite)}
          {tool("columnType", t("grid.columnType", "Column type"))}
          {tool("formula", undefined, () => table.current?.closest(".grid-view")?.querySelector<HTMLInputElement>(".cell-bar input")?.focus())}
          {tool("freeze", undefined, () => setFreeze(!freeze), freeze)}
          {tool("delete", undefined, () => void deleteRow(), undefined, !canWrite || blockIndex === undefined)}
        </div>
        <div className="row">
          <label className="grid-filter">
            <span className="sr-only">{t("grid.filter", "Filter rows")}</span>
            <input type="search" value={query} placeholder={t("grid.filter", "Filter rows")}
              aria-label={t("grid.filter", "Filter rows")} onChange={(event) => setQuery(event.currentTarget.value)} />
          </label>
          <output className="grid-column-type" title={t("grid.columnTypeHint", "Display hint; plain text is stored")}
            aria-label={t("grid.columnType", "Column type")}>{t(`grid.type.${typeHint}`, typeHint)}</output>
          <button type="button" className="secondary" onClick={() => downloadGrid("sheet.csv", "text/csv", csvText(rows))}>
            {t("grid.exportCsv", "Export CSV")}
          </button>
          <button type="button" className="icobtn" aria-label={t("grid.recalculate", "Recalculate")}
            title={t("grid.recalculate", "Recalculate")} onClick={() => {
              setFormulas(null);
              if (blockIndex !== undefined) {
                void host.csvBlock(note.source, blockIndex).then(
                  (next) => setFormulas({ values: next.values }),
                  (error) => setFormulas({ error: errorMessage(error) }));
              } else {
                void host.sheetFormulas(note.source).then(setFormulas,
                  (error) => setFormulas({ error: errorMessage(error) }));
              }
            }}><Icon name="refresh" /></button>
          {onConvertBack && canWrite && <button type="button" className="secondary" data-convert-back
            onClick={onConvertBack}>Convert back to Markdown table</button>}
          {host.exportXlsx && <button type="button" className="secondary" onClick={exportXlsx}>
            {t("grid.exportXlsx", "Export XLSX")}
          </button>}
        </div>
      </div>
      <div className="formula" aria-label={t("grid.formulaBar", "Formula bar")}>
        <b>{gridAddress(active)}</b><span className="muted">fx</span>
        <span data-sheet-formula>{value(active)}</span>
        <small className="formula-status">{formulaStatus}</small>
      </div>
      <CellBar key={gridAddress(active)} at={active} value={value(active)} canWrite={canWrite} onCommit={(draft) => void commit(active, draft)}
        suggest={(draft, caret, forced) => suggestGrid(draft, caret, {
          paths: suggestData.paths, tags: suggestData.tags,
          columnValues: rows.slice(1).map((row) => row[active.column] ?? "").filter(Boolean),
        }, forced)} />
      <div className="sheet-wrap">
        <table className="base-grid sheet-grid" role="grid" aria-label="Sheet" ref={table}
        aria-rowcount={height} aria-colcount={columns} aria-readonly={!canWrite}>
        <thead>
          <tr>
            <th className="sheet-corner" aria-hidden="true" />
            {Array.from({ length: columns }, (_, column) => (
              <th key={column} className="sheet-letter" aria-hidden="true">{columnName(column)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {viewRows.map((row) => (
            <tr key={row} className={row === 0 ? "sheet-head" : undefined}>
              <th className="sheet-number" scope="row" aria-hidden="true">{row + 1}</th>
              {Array.from({ length: columns }, (_, column) => cell({ row, column }, row === 0))}
            </tr>
          ))}
        </tbody>
        </table>
      </div>
    </div>
  );
}

/** A CSV/TSV code block in a note: a table like a CSV attachment, with the grid one click away. */
export function CsvFenceView({ host, notePath, unitStart, unitHash, canWrite = false, onStatus, onConverted, openWorkbook }: {
  host: NoteHost; notePath: string; unitStart: number;
  /** Changes with the block's text, so that a change made elsewhere shows. */
  unitHash?: string; canWrite?: boolean; onStatus: (status: string) => void;
  /** Adopts the saved snapshot so the converted table shows without a reload. */
  onConverted?: (saved: Snapshot) => void;
  openWorkbook?: () => void;
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  const [index, setIndex] = useState<number | undefined>(undefined);
  const [converted, setConverted] = useState(false);
  // A read that began before a save must not bring back what was there before it.
  const saves = useRef(0);
  useEffect(() => {
    let live = true;
    const begun = saves.current;
    host.readNote(notePath).then(
      (next) => {
        if (!live || begun !== saves.current) return;
        setNote(next);
        setIndex(csvFenceIndex(next.source, unitStart));
      },
      () => { if (live) onStatus("The note could not be read."); },
    );
    return () => { live = false; };
  }, [host, notePath, unitStart, unitHash, onStatus]);
  const follow = (next: Snapshot, blockIndex?: number) => { saves.current += 1; setNote(next); setIndex(blockIndex); };
  if (converted) return <p className="instruction" role="status">Converted to a Markdown table.</p>;
  if (!note || index === undefined) return <p className="instruction">Loading…</p>;
  const apply = async (patch: Patch | null) => {
    if (!patch) return;
    try {
      const next = await host.editNote({ path: note.path, revision: note.revision, patches: [patch] });
      saves.current += 1;
      setNote(next);
      onStatus("Saved.");
      // Only convert-back uses apply(): adopt the saved bytes into the live
      // editor unit, or the note changes while the fence keeps rendering (R8).
      onConverted?.(next);
    } catch (error) {
      onStatus(errorMessage(error));
    }
  };
  const convertBack = () => {
    void host.csvBlockToTable(note.source, index).then(
      (patch) => { void apply(patch).then(() => setConverted(true)); },
      (error) => onStatus(errorMessage(error)),
    );
  };
  return <CsvTable host={host} note={note} canWrite={canWrite} onNote={follow} blockIndex={index} openWorkbook={openWorkbook}
    menu={canWrite ? [{ id: "to-markdown", icon: "table", label: t("csv.toMarkdown", "Convert back to Markdown table"), run: convertBack }] : []}
    grid={(status) => <SheetView host={host} note={note} canWrite={canWrite} blockIndex={index} onNote={follow} onStatus={status}
      onConvertBack={convertBack} />} />;
}

/** A `![[name.csv]]` embed: its table, with the grid one click away. */
export function CsvFileEmbed({ host, path, canWrite, open, refresh = 0 }: {
  host: NoteHost; path: string; canWrite: boolean; open: (path: string) => void;
  /** Changes when files changed elsewhere, to read the table again. */
  refresh?: number;
}) {
  const { items } = useFileItems(host, path, open);
  const [note, setNote] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saves = useRef(0);
  const follow = (next: Snapshot) => { saves.current += 1; setNote(next); };
  useEffect(() => {
    let live = true;
    const begun = saves.current;
    host.readNote(path).then(
      (next) => { if (live && begun === saves.current) setNote(next); },
      (cause) => { if (live) setError(errorMessage(cause)); },
    );
    return () => { live = false; };
  }, [host, path, refresh]);
  if (error) return <p className="notice" role="alert">{error}</p>;
  if (!note) return <p className="instruction">Loading…</p>;
  return <CsvTable host={host} note={note} canWrite={canWrite} onNote={follow} name={path.split("/").pop() ?? path} menu={items}
    grid={(status) => <SheetView host={host} note={note} canWrite={canWrite} onNote={follow} onStatus={status} />} />;
}
