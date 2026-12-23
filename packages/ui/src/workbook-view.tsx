import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { csvFromTableFence, noteEol } from "./csv-fence";
import { downloadBytes, gridAddress, GridMenuItem } from "./grid-controls";
import { tableTabIndex } from "./grid";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS, planExpandedTable } from "./grid-growth";
import { splitCellComments, unescapeCell, type Position } from "./grid-parity";
import { appendWorkbookSheets, findWorkbookSheet, followWorkbookSheet, nameImportedSheets, workbookSheetIdentity, workbookSheets,
  type WorkbookRows, type WorkbookSheetIdentity } from "./grid-workbook";
import { errorMessage, type NoteHost, type Patch, type Snapshot, type TableEdit } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { MarkdownGrid, type GridHandle } from "./markdown-grid";
import { CsvCell, useCellMarkdown, useCellParts } from "./cell-markdown";
import { planCsv, sameCell, type CsvChange } from "./cell-write";
import { ConvertTableDialog } from "./grid-dialog";
import { InlineView, type PartsContext } from "./preview-parts";
import { applyPatch, sliceBytes, wholeNotePatches } from "./units";

export type WorkbookLocation = { start: number; hash: string };
type Sheet = Omit<ReturnType<typeof workbookSheets>[number], "name"> & WorkbookRows & { error?: string };
type History = { before: string; after: string; edited?: number };
const tableName = (index: number) => t("grid.tableNumber", "Table {number}", { number: index });
const excelType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function readSheets(host: NoteHost, source: string): Promise<Sheet[]> {
  const sheets = workbookSheets(source, await host.blocks(source), tableName);
  return Promise.all(sheets.map(async (sheet): Promise<Sheet> => {
    if (sheet.csvIndex === undefined) {
      return { ...sheet, rows: sheet.unit.cells.map((row) => row.map((cell) => sliceBytes(source, cell.start, cell.end))) };
    }
    const block = await host.csvBlock(source, sheet.csvIndex);
    if ("error" in block.grid) return { ...sheet, rows: [], error: block.grid.error };
    return { ...sheet, rows: block.grid.rows };
  }));
}

const editableError = () => new Error(t("grid.changed", "The table changed. Review the current cells and try again."));
/** The cell holds something else than when it was opened. */
class CellChanged extends Error {}
const missingSheetError = () => new Error(t("grid.missingSheet", "The sheet changed or could not be found. Your edit was not saved."));

export default function WorkbookView({ host, note, location, canWrite, onNote, onClose, openPath, handle }: {
  host: NoteHost;
  note: Snapshot;
  location: WorkbookLocation;
  canWrite: boolean;
  onNote: (saved: Snapshot) => void;
  onClose: () => void;
  openPath: PartsContext["openPath"];
  handle: Ref<GridHandle>;
}) {
  const snapshot = useRef(note);
  const queue = useRef(Promise.resolve());
  const grid = useRef<GridHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [book, setBook] = useState<{ source: string; sheets: Sheet[] } | null>(null);
  const [evaluated, setEvaluated] = useState<{ source: string; values: (string | null)[][][] } | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const identity = useRef<WorkbookSheetIdentity | null | undefined>(undefined);
  const [gridKey, setGridKey] = useState(0);
  const [status, setStatus] = useState("");
  const [suggestions, setSuggestions] = useState({ paths: [] as string[], tags: [] as string[] });
  const [busy, setBusy] = useState(false);
  const [converting, setConverting] = useState<number | null>(null);
  const undo = useRef<History[]>([]);
  const redo = useRef<History[]>([]);
  /** The sheets as last shown, and which of them is open. */
  const displayed = useRef<{ source: string; sheets: Sheet[]; index: number } | null>(null);
  /** What others changed in the open sheet, in order: a cell opened before a step is looked for across it. */
  const steps = useRef<{ before: string[][]; after: string[][] }[]>([]);
  /** How many steps there were when the open cell was opened. */
  const mark = useRef<number | null>(null);
  const onEditing = useCallback((editing: boolean) => {
    if (editing) mark.current ??= steps.current.length;
    // The write that ends an edit follows at once and still needs its mark.
    else queueMicrotask(() => { mark.current = null; });
  }, []);

  /** The open sheet in a version that did not come from here. */
  function follow(source: string, sheets: Sheet[], selected: WorkbookSheetIdentity): number {
    const last = displayed.current;
    const found = findWorkbookSheet(source, sheets, selected);
    const index = found < 0 && last ? followWorkbookSheet(last.sheets, sheets, last.index) : found;
    if (index < 0 || sheets[index].error) return -1;
    if (last && last.source !== source && last.sheets[last.index]) {
      const step = { before: last.sheets[last.index].rows, after: sheets[index].rows };
      if (JSON.stringify(step.before) !== JSON.stringify(step.after)) steps.current.push(step);
    }
    return index;
  }

  function showBook(source: string, sheets: Sheet[], index: number) {
    displayed.current = { source, sheets, index };
    identity.current = index < 0 ? null : workbookSheetIdentity(source, sheets, index);
    setBook({ source, sheets });
    setActive(index);
  }

  useEffect(() => {
    let live = true;
    const source = note.source;
    void readSheets(host, source).then(async (sheets) => {
      if (!live || snapshot.current.source !== source) return;
      const selected = identity.current;
      const index = selected === undefined ? tableTabIndex(sheets.map(({ unit }) => unit), location)
        : selected === null ? -1 : follow(source, sheets, selected);
      if (selected && index < 0) {
        setStatus(missingSheetError().message);
        return;
      }
      showBook(source, sheets, index);
      if (!host.workbookFormulas || !sheets.some((sheet) => sheet.csvIndex !== undefined && !sheet.error)) return;
      try {
        const { values } = await host.workbookFormulas(sheets.map((sheet) => ({
          name: sheet.name,
          formulas: sheet.csvIndex !== undefined,
          rows: sheet.csvIndex !== undefined ? sheet.rows : sheet.rows.map((row) =>
            row.map((value) => unescapeCell(splitCellComments(value).display))),
        })));
        if (live) setEvaluated({ source, values });
      } catch (error) {
        if (live) setStatus(errorMessage(error));
      }
    }, (error) => { if (live) setStatus(errorMessage(error)); });
    return () => { live = false; };
  }, [host, note.source, location.start, location.hash]);

  useEffect(() => {
    if (note.revision !== snapshot.current.revision) snapshot.current = note;
  }, [note]);

  useEffect(() => {
    let live = true;
    const paths = host.listPaths().catch(() => [] as string[]);
    const tags = host.tagTree?.().then((tree) => tree.tags.map((tag) => tag.name)).catch(() => [] as string[]) ?? Promise.resolve([]);
    void Promise.all([paths, tags]).then(([paths, tags]) => { if (live) setSuggestions({ paths, tags }); });
    return () => { live = false; };
  }, [host]);

  async function flush() {
    if (grid.current && !await grid.current.flush()) return false;
    await queue.current;
    return true;
  }
  useImperativeHandle(handle, () => ({ flush }));

  function run(action: () => Promise<void>): Promise<void> {
    const operation = queue.current.then(action);
    queue.current = operation.catch((error) => setStatus(errorMessage(error)));
    return operation;
  }
  function report(operation: Promise<void>) {
    // The queue surfaces errors. UI actions that don't write a draft can stop here.
    void operation.catch(() => undefined);
  }

  async function save(before: Snapshot, patches: Patch[], record = true,
    select?: (sheets: Sheet[], source: string) => number, edited?: number) {
    if (!patches.length) return;
    if (!canWrite) throw editableError();
    const projected = patches.slice().sort((a, b) => b.startByte - a.startByte)
      .reduce((source, patch) => applyPatch(source, 0, patch), before.source);
    const nextSheets = select ? await readSheets(host, projected) : null;
    const saved = await host.editNote({ path: before.path, revision: before.revision, patches });
    if (record) {
      undo.current.push({ before: before.source, after: saved.source, edited });
      redo.current.length = 0;
    }
    snapshot.current = saved;
    if (select && nextSheets) {
      // The save may also have written the note's date: the same sheets, a little further on.
      const sheets = projected === saved.source ? nextSheets : await readSheets(host, saved.source);
      if (sheets.length === nextSheets.length) showBook(saved.source, sheets, select(nextSheets, projected));
    }
    onNote(saved);
    setStatus("");
  }

  function changeSheet(chosen: WorkbookSheetIdentity) {
    report(run(async () => {
      const source = snapshot.current.source;
      const sheets = await readSheets(host, source);
      const index = findWorkbookSheet(source, sheets, chosen);
      if (index < 0) throw missingSheetError();
      showBook(source, sheets, index);
      setGridKey((current) => current + 1);
      setConverting(null);
      setStatus("");
    }));
  }

  function write(plan: (before: Snapshot, sheet: Sheet) => Promise<Patch[]>) {
    return run(async () => {
      const selected = identity.current;
      if (!selected) throw missingSheetError();
      const before = await host.readNote(snapshot.current.path);
      const sheets = await readSheets(host, before.source);
      const index = follow(before.source, sheets, selected);
      const sheet = sheets[index];
      if (!sheet) {
        snapshot.current = before;
        onNote(before);
        throw missingSheetError();
      }
      if (before.source !== selected.source) {
        snapshot.current = before;
        showBook(before.source, sheets, index);
        onNote(before);
      }
      try {
        const patches = await plan(before, sheet);
        await save(before, patches, true, (next) => next.findIndex(({ unit }) => unit.start === sheet.unit.start), index);
      } catch (error) {
        if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
        const latest = await host.readNote(before.path);
        snapshot.current = latest;
        onNote(latest);
        throw new Error(t("grid.writeConflict", "The note changed elsewhere. The latest version is shown; review the cell before retrying."));
      }
    });
  }

  async function csvPatches(source: string, blockIndex: number, change: CsvChange) {
    return wholeNotePatches(source, await planCsv(host, { note: { ...snapshot.current, source }, blockIndex }, change));
  }

  /** Refuses a write to a cell, or a change of lines, that others changed since the user saw it. */
  function unchanged(since: number, rows: string[][], cells?: { at: Position; value: string }[]) {
    const later = steps.current.slice(since);
    if (!cells ? !later.length : later.every(({ before, after }) => cells.every(({ at }) => sameCell(before, after, at)))) return;
    if (cells?.length !== 1) throw new CellChanged(t("grid.cellsChanged", "The table changed elsewhere. Nothing was written; this is its latest version."));
    const [{ at }] = cells;
    throw new CellChanged(t("grid.cellChanged", "{cell} changed elsewhere and now holds “{value}”. Enter writes yours over it, Escape keeps it.",
      { cell: gridAddress(at), value: rows[at.row]?.[at.column] ?? "" }));
  }

  function writeCells(cells: { at: Position; value: string }[]) {
    const since = mark.current ?? steps.current.length;
    return write(async ({ source }, { unit, csvIndex, rows }) => {
      unchanged(since, rows, cells);
      if (csvIndex !== undefined) {
        return csvPatches(source, csvIndex, { cells });
      }
      if (!host.planTableEdit) throw editableError();
      const patch = await planExpandedTable(source, unit, { rows: unit.cells.length, columns: unit.cells[0]?.length ?? 0 },
        cells, (text, range, edit) => host.planTableEdit!(text, range, edit),
        async (text, start) => (await host.blocks(text)).find((candidate) =>
          candidate.kind === "table" && candidate.start === start)?.cells ?? null);
      return patch ? [patch] : [];
    });
  }

  function structure(edit: TableEdit) {
    const shown = values && sheet && sheet.rows.map((row, r) => row.map((raw, c) => values[r]?.[c] ?? raw));
    const since = steps.current.length;
    return write(async ({ source }, { unit, csvIndex, rows }) => {
      unchanged(since, rows);
      if (csvIndex === undefined) {
        const patch = await host.planTableEdit?.(source, unit, edit);
        return patch ? [patch] : [];
      }
      // A sort goes by the values on screen, if they are still those of the note.
      return csvPatches(source, csvIndex, { edit, shown: JSON.stringify(rows) === JSON.stringify(sheet?.rows) ? shown : undefined });
    });
  }

  function history(direction: "undo" | "redo") {
    report(run(async () => {
      const backwards = direction === "undo";
      const from = backwards ? undo.current : redo.current;
      const to = backwards ? redo.current : undo.current;
      const entry = from.at(-1);
      const current = snapshot.current;
      if (!entry) return;
      const expected = backwards ? entry.after : entry.before;
      if (current.source !== expected) throw editableError();
      const selected = identity.current;
      await save(current, wholeNotePatches(current.source, backwards ? entry.before : entry.after), false,
        (sheets, source) => {
          if (!selected) return -1;
          if (selected.source === expected && entry.edited !== undefined && displayed.current?.index === entry.edited) return entry.edited;
          return findWorkbookSheet(source, sheets, selected);
        });
      from.pop();
      to.push(entry);
    }));
  }

  function append(incoming: WorkbookRows[]) {
    return run(async () => {
      if (!incoming.length) return;
      const current = snapshot.current;
      const existing = await readSheets(host, current.source);
      const patch = appendWorkbookSheets(current.source, incoming);
      const next = applyPatch(current.source, 0, patch);
      const appended = await readSheets(host, next);
      if (appended.length !== existing.length + incoming.length) {
        throw new Error(t("grid.appendBlocked", "The new sheets could not be added. Check the end of the note for an open code block."));
      }
      await save(current, [patch], true, () => existing.length);
      setGridKey((value) => value + 1);
      setConverting(null);
    });
  }

  function addSheet() {
    if (busy) return;
    setBusy(true);
    void (async () => {
      if (!await flush()) return;
      const existing = await readSheets(host, snapshot.current.source);
      const names = new Set(existing.map((sheet) => sheet.name.toLowerCase()));
      let index = existing.length + 1;
      let name = t("grid.newSheetName", "Sheet {number}", { number: index });
      while (names.has(name.toLowerCase())) name = t("grid.newSheetName", "Sheet {number}", { number: ++index });
      await append([{ name, rows: [[""]] }]);
    })().catch((error) => setStatus(errorMessage(error))).finally(() => setBusy(false));
  }

  function importFile(file: File) {
    if (busy) return;
    setBusy(true);
    void (async () => {
      if (!await flush()) return;
      let incoming: WorkbookRows[];
      const xlsx = /\.xlsx$/i.test(file.name);
      if (xlsx) {
        const excel = await import("./grid-excel");
        incoming = await excel.importWorkbook(file);
      } else {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        const grid = await host.sheet(text);
        if ("error" in grid) throw new Error(grid.error);
        if (grid.rows.length > GRID_MAX_ROWS || grid.rows.some((row) => row.length > GRID_MAX_COLUMNS)) {
          throw new Error(t("grid.importSize", "The file exceeds the grid limits."));
        }
        incoming = [{ name: file.name.replace(/\.csv$/i, ""), rows: grid.rows }];
      }
      const current = await readSheets(host, snapshot.current.source);
      await append(nameImportedSheets(incoming, current.map((sheet) => sheet.name), xlsx));
    })().catch((error) => setStatus(errorMessage(error))).finally(() => setBusy(false));
  }

  function exportFile() {
    if (busy) return;
    setBusy(true);
    void (async () => {
      if (!await flush()) return;
      const source = snapshot.current.source;
      const sheets = await readSheets(host, source);
      if (sheets.some((sheet) => sheet.error)) throw new Error(t("grid.exportInvalid", "Fix the invalid CSV sheets before exporting."));
      const values = evaluated?.source === source ? evaluated.values : undefined;
      const { exportWorkbook } = await import("./grid-excel");
      const bytes = await exportWorkbook(sheets.map((sheet, index) => ({
        ...sheet,
        rows: sheet.csvIndex === undefined ? sheet.rows.map((row) => row.map((cell) => unescapeCell(splitCellComments(cell).display))) : sheet.rows,
        formulas: sheet.csvIndex !== undefined ? values?.[index] ?? [] : undefined,
      })));
      downloadBytes(`${note.path.split("/").at(-1)?.replace(/\.md$/i, "") ?? "workbook"}.xlsx`, bytes, excelType);
    })().catch((error) => setStatus(errorMessage(error))).finally(() => setBusy(false));
  }

  function convert(asFile = false) {
    setConverting(null);
    report(write(async ({ source, path }, { unit }) => {
      const patch = await host.tableToCsvBlock(source, unit.start, unit.end, "csv");
      if (!patch) return [];
      if (!asFile || !host.importAttachment) return [patch];
      const name = (path.split("/").at(-1) ?? "Table").replace(/\.md$/i, "") + ".csv";
      const file = await host.importAttachment({ name, bytes: new TextEncoder().encode(csvFromTableFence(patch.replacement)) });
      return [{ ...patch, replacement: `![[${file.path.split("/").at(-1) ?? name}]]${noteEol(source)}` }];
    }));
  }

  const sheets = book?.sheets ?? [];
  const sheet = active === null ? undefined : sheets[active];
  const csv = sheet?.csvIndex !== undefined;
  const values = active !== null && evaluated?.source === book?.source ? evaluated?.values[active] : undefined;
  const inline = useCellMarkdown(host, csv ? sheet!.rows : null);
  const ctx = useCellParts(host, note.path, openPath);
  const render = useCallback(({ row, column }: Position) => sheet?.csvIndex !== undefined
    ? <CsvCell raw={sheet.rows[row]?.[column] ?? ""} value={values?.[row]?.[column]} inline={inline} ctx={ctx} />
    : <InlineView nodes={sheet?.unit.cells[row]?.[column]?.inline ?? []} ctx={ctx} />, [sheet, values, inline, ctx]);
  return <section className="workbook-view" aria-label={t("grid.workbook", "Workbook")}>
    <header className="workbook-title">
      <h1>{t("grid.workspaceTab", "Grid: {note}", { note: note.path.split("/").at(-1)?.replace(/\.md$/i, "") ?? note.path })}</h1>
      <button type="button" className="icobtn workbook-close" onClick={onClose}
        aria-label={t("grid.close", "Close grid")} title={t("grid.close", "Close grid")}><Icon name="x" /></button>
    </header>
    {status && <p className="grid-status" role="status">{status}</p>}
    {active !== null && sheet && !sheet.error && book ? <MarkdownGrid key={gridKey + ":" + String(csv)}
      handle={grid} notePaths={suggestions.paths} tags={suggestions.tags} rows={sheet.rows} csv={csv} canWrite={canWrite} markdown={sliceBytes(book.source, sheet.unit.start, sheet.unit.end)}
      values={csv ? values : undefined} render={render}
      onEditing={onEditing}
      edit={(at, value) => writeCells([{ at, value }])}
      editCells={writeCells}
      plan={canWrite ? structure : undefined}
      undo={canWrite ? () => history("undo") : undefined}
      redo={canWrite ? () => history("redo") : undefined}
      onFormula={canWrite && !csv ? () => setConverting(active) : undefined}
      workbookActions={<GridMenuItem icon="download" onClick={exportFile} disabled={busy}>{t("grid.exportWorkbook", "Export workbook as XLSX")}</GridMenuItem>}
      importAction={canWrite ? { onClick: () => fileInput.current?.click(), disabled: busy } : undefined} />
      : <p className="instruction">{sheet?.error ?? (book ? sheets.length ? t("grid.tableMoved", "This table changed or moved. Choose a sheet to continue.")
      : t("grid.noSheets", "This note has no sheets.") : t("grid.loading", "Loading table…"))}</p>}
    {converting !== null && <ConvertTableDialog onClose={() => setConverting(null)} onBlock={() => convert()}
      onFile={host.importAttachment ? () => convert(true) : undefined} />}
    {book && <div className="grid-sheet-tabs">
      <div role="tablist" aria-label={t("grid.tablesInNote", "Tables in this note")}>
        {sheets.map((item, index) => <button key={index} type="button" role="tab" aria-selected={index === active} disabled={busy}
          onClick={() => {
            if (index === active) return;
            const chosen = workbookSheetIdentity(book.source, sheets, index);
            void flush().then((saved) => { if (saved) changeSheet(chosen); });
          }}>{item.name}</button>)}
      </div>
      {canWrite && <button type="button" className="grid-add-sheet" onClick={addSheet} disabled={busy}>{t("grid.addSheet", "+ Sheet")}</button>}
    </div>}
    {canWrite && <input ref={fileInput} type="file" accept=".csv,.xlsx" hidden onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) importFile(file);
    }} />}
  </section>;
}
