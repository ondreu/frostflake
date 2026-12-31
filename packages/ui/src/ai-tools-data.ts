// Tables and CSV sheets, bases, comments and Mermaid diagrams: each change is
// planned by the shared core, the same planners the app's views use.
import { baseViews, rowsOf as rowsIn, someRows } from "./base-rows.ts";
import { pathsOf } from "./vault-paths.ts";
import { bytes, changeId, list, needs, patchChange, planReplace, problem, record, removeCreated, rewriteChange, str, type ProposedChange } from "./ai-change.ts";
import { allFiles, changedLines, namesOf, noteNamed, oneFile, type AreaContext, type AreaModule } from "./ai-tool-kit.ts";
import { checkDiagrams } from "./ai-diagram-check.ts";
import { fileColumn } from "./base-model.ts";
import { composeBase } from "./base-write.ts";
import { planCsv, readRows, type FileChange } from "./cell-write.ts";
import { csvFences } from "./csv-fence.ts";
import { FORMULA_ERRORS } from "./formula-functions.ts";
import { columnName } from "./grid.ts";
import { applyPatches } from "./history.ts";
import type { BaseFilter, BaseResult, BaseViewEdit, Comment, CsvBlockEdit, MermaidOperation, NoteHost, Snapshot, TableEdit } from "./host.ts";
import { applyPatch, sliceBytes, type Unit } from "./units.ts";
import { csvBeside, fileValues } from "./sheet-book.ts";

const LIMIT = 40_000;
/** Rows a page gets at most: what the core gives in one answer. */
const WHOLE_ROWS = 2_000;
const cut = (value: string, whole = false) => !whole && value.length > LIMIT ? `${value.slice(0, LIMIT)}\n[…cut: it is longer]` : value;
/** A host call whose refusal is told in its own words. */
const core = <T,>(work: Promise<T>): Promise<T> => work.catch((error) => { throw new Error(problem(error)); });

// ---------- Tables ----------

type Table = { kind: "markdown"; at: number; unit: Unit } | { kind: "csv"; at: number; blockIndex?: number };

/** The tables of a note in reading order: Markdown ones and ```csv blocks. A .csv file is one table. */
async function tablesIn(host: NoteHost, path: string, source: string): Promise<Table[]> {
  if (/\.(csv|tsv)$/i.test(path)) return [{ kind: "csv", at: 0 }];
  const units = await host.blocks(source);
  const markdown: Table[] = units.filter((unit) => unit.kind === "table").map((unit) => ({ kind: "markdown", at: unit.start, unit }));
  const fenced: Table[] = csvFences(source, units).map((fence, blockIndex) => ({ kind: "csv", at: fence.byteStart, blockIndex }));
  return [...markdown, ...fenced].sort((a, b) => a.at - b.at);
}

async function rowsOf(host: NoteHost, note: Snapshot, table: Table): Promise<string[][]> {
  if (table.kind === "csv") return core(readRows(host, { note, blockIndex: table.blockIndex }));
  return table.unit.cells.map((row) => row.map((cell) => sliceBytes(note.source, cell.start, cell.end).trim().replace(/\\\|/g, "|")));
}

async function tableNamed(host: NoteHost, args: Record<string, unknown>) {
  const files = (await allFiles(host, namesOf(args.path))).filter((path) => /\.(md|csv|tsv)$/i.test(path));
  const path = oneFile(files, str(args.path), "note or sheet");
  const note = await host.readNote(path);
  const tables = await tablesIn(host, path, note.source);
  needs(tables.length, `${path} has no table.`);
  const number = args.table === undefined || args.table === null || args.table === "" ? 1 : Number(args.table);
  needs(args.table !== undefined || tables.length === 1, `${path} has ${tables.length} tables. Say which one with \`table\` (1 to ${tables.length}).`);
  needs(Number.isInteger(number) && number >= 1 && number <= tables.length, `${path} has no table ${str(args.table)}; it has ${tables.length}.`);
  return { path, note, index: number - 1, tables };
}

function columnNumber(rows: string[][], value: unknown, what = "column"): number {
  const header = rows[0] ?? [];
  const width = Math.max(0, ...rows.map((row) => row.length));
  const named = header.findIndex((cell) => cell.trim().toLowerCase() === str(value).trim().toLowerCase());
  if (named >= 0 && str(value).trim()) return named;
  const number = Number(value);
  needs(Number.isInteger(number) && number >= 1 && number <= width, `There is no ${what} “${str(value)}”. The columns are: ${header.join(", ")}.`);
  return number - 1;
}

/** A new row's cells, from a list or from an object by header. */
function rowValues(rows: string[][], values: unknown): string[] {
  const width = Math.max(1, ...rows.map((row) => row.length));
  if (Array.isArray(values)) {
    needs(values.length <= width, `The table has ${width} columns; ${values.length} values were given.`);
    return Array.from({ length: width }, (_, at) => str(values[at]));
  }
  const given = Object.entries(record(values));
  needs(given.length, "Give the new row's values.");
  const out = Array<string>(width).fill("");
  for (const [name, value] of given) out[columnNumber(rows, name)] = str(value);
  return out;
}

const rowNumber = (value: unknown, from: number, to: number) => {
  const row = Number(value);
  needs(value !== undefined && value !== "" && Number.isInteger(row) && row >= from && row <= to, `There is no row ${str(value)}; rows ${from} to ${to} can be named.`);
  return row;
};

const CHANGE_TAKES: Record<string, string[]> = {
  set_cell: ["row", "column", "value"], add_row: ["row", "values"], delete_row: ["row"], move_row: ["row", "to"],
  add_column: ["header", "column", "value", "values"], delete_column: ["column"], move_column: ["column", "to"],
  sort: ["column", "direction", "keep_last"], to_csv: [],
};

/** What a change says and its kind does not know is named: dropped without a word, it would look done. */
function checkChange(change: Record<string, unknown>) {
  const op = str(change.op), takes = Object.hasOwn(CHANGE_TAKES, op) ? CHANGE_TAKES[op] : null;
  needs(takes, `There is no table change “${op}”. The changes are ${Object.keys(CHANGE_TAKES).join(", ")}.`);
  const unknown = Object.keys(change).filter((key) => key !== "op" && !takes!.includes(key));
  needs(!unknown.length, `${op} has no ${unknown.map((key) => `“${key}”`).join(", ")}, so nothing was done. It takes: ${takes!.join(", ") || "nothing"}.`);
  needs(op !== "add_column" || change.value === undefined || change.values === undefined, "Give add_column either value, the same for every row, or values, one for each row.");
}

/** One change the model asked for, in the core's own terms. */
function tableEdit(rows: string[][], change: Record<string, unknown>): TableEdit | { header: number; values: unknown[] } {
  const body = rows.length - 1;
  switch (change.op) {
    case "set_cell": {
      needs(change.value !== undefined, "set_cell needs a value.");
      return { op: "set_cell", row: rowNumber(change.row, 0, body), column: columnNumber(rows, change.column), value: str(change.value) };
    }
    case "add_row": return { op: "insert_row", row: change.row === undefined ? body + 1 : rowNumber(change.row, 1, body + 1), values: rowValues(rows, change.values) };
    case "delete_row": return { op: "delete_row", row: rowNumber(change.row, 1, body) };
    case "move_row": return { op: "move_row", from: rowNumber(change.row, 1, body), to: rowNumber(change.to, 1, body) };
    case "add_column": {
      const width = Math.max(0, ...rows.map((row) => row.length));
      const column = change.column === undefined ? width : columnNumber(rows, change.column);
      const values = change.value === undefined ? list(change.values).map(str) : Array<string>(body).fill(str(change.value));
      return { op: "insert_column", column, header: str(change.header), values };
    }
    case "delete_column": return { op: "delete_column", column: columnNumber(rows, change.column) };
    case "move_column": return { op: "move_column", from: columnNumber(rows, change.column), to: columnNumber(rows, change.to, "column number") };
    case "sort": return { op: "sort", column: columnNumber(rows, change.column), direction: change.direction === "descending" ? "descending" : "ascending",
      keep_last: change.keep_last === undefined ? 0 : rowNumber(change.keep_last, 0, body) };
  }
  throw new Error(`There is no table change “${str(change.op)}”.`);
}

/** The present value of each formula cell of a sheet; null where a cell is plain. */
async function formulaValues(host: NoteHost, path: string, source: string, rows: string[][], blockIndex: number | undefined): Promise<(string | null)[][]> {
  const computed = await core(blockIndex === undefined ? fileValues(host, path, source, rows) : host.csvBlock(source, blockIndex));
  return "values" in computed ? computed.values : [];
}

const isError = (value: string) => Object.hasOwn(FORMULA_ERRORS, value);

/** How many formula cells an answer names; the rest are counted. */
const VALUES_TOLD = 60;

/** The formulas of a sheet as they work out now, errors first, for the answer to a change. */
async function valuesNow(host: NoteHost, path: string, source: string, blockIndex: number | undefined): Promise<string> {
  const rows = await rowsOf(host, { source } as Snapshot, { kind: "csv", at: 0, blockIndex });
  const values = await formulaValues(host, path, source, rows, blockIndex);
  const cells = values.flatMap((row, r) => row.flatMap((value, c) => value === null ? [] : [{ row: r, name: rows[0]?.[c] || columnName(c), at: `${columnName(c)}${r + 1}`, formula: rows[r]?.[c] ?? "", value }]));
  if (!cells.length) return "";
  const wrong = cells.filter((cell) => isError(cell.value));
  const told = [...wrong, ...cells.filter((cell) => !isError(cell.value))].slice(0, VALUES_TOLD);
  return `${wrong.length ? `${wrong.length} of ${cells.length} formulas show an error; correct them. ` : ""}Formulas now: ${told.map((cell) =>
    `row ${cell.row} ${cell.name} (${cell.at}) ${cell.formula} is ${cell.value || "empty"}${isError(cell.value) ? ` (${FORMULA_ERRORS[cell.value]})` : ""}`).join("; ")}${
    cells.length > told.length ? `; and ${cells.length - told.length} more, see read_table` : ""}.`;
}

/** Refuses a formula that cannot work, with what to write instead, before anything is proposed. */
async function checkFormulas(host: NoteHost, kind: Table["kind"], edit: TableEdit) {
  const texts = edit.op === "set_cell" ? edit.row > 0 ? [edit.value] : [] : edit.op === "insert_row" || edit.op === "insert_column" ? edit.values ?? [] : [];
  for (const text of texts) {
    if (!text.startsWith("=")) continue;
    needs(kind === "csv", `A Markdown table holds no formulas: ${text} would stay plain text. Turn the table into a CSV block first with the change {"op":"to_csv"}, or write the worked-out value.`);
    const wrong = await host.checkCell?.(text);
    needs(!wrong, wrong ?? "");
  }
}

async function editTable(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const { path, note, index, tables } = await tableNamed(host, args);
  const changes = list(args.changes).map(record);
  needs(changes.length, "Nothing to change.");
  changes.forEach(checkChange);
  let source = note.source, kind = tables[index].kind;
  // Formulas in the CSV files beside a CSV file follow its cells, in the same change.
  const beside = /\.csv$/i.test(path) ? await csvBeside(host, path) : undefined;
  const others = new Map<string, FileChange>();
  for (const change of changes) {
    const now = { ...note, source };
    const table = (await tablesIn(host, path, source))[index];
    needs(table, "The table is gone after the earlier changes.");
    if (change.op === "to_csv") {
      needs(table.kind === "markdown", "This table is CSV already; formulas work in it.");
      const patch = await core(host.tableToCsvBlock(source, table.unit.start, table.unit.end, "csv"));
      if (patch) source = applyPatch(source, 0, patch);
      kind = "csv";
      continue;
    }
    needs(table.kind === kind, "The table is gone after the earlier changes.");
    const rows = await rowsOf(host, now, table);
    const edit = tableEdit(rows, change) as TableEdit;
    await checkFormulas(host, table.kind, edit);
    if (table.kind === "markdown") {
      const patch = await core(host.planTableEdit(source, { start: table.unit.start, end: table.unit.end }, edit));
      if (patch) source = applyPatches(source, [patch]);
      continue;
    }
    const csv: CsvBlockEdit | null = edit.op === "sort" ? { op: "sort", column: edit.column, descending: edit.direction === "descending", keep_last: edit.keep_last }
      : edit.op === "insert_column" ? { op: "insert_column", column: edit.column, header: edit.header ?? "", values: edit.values ?? [] } : null;
    const place = { note: now, blockIndex: table.blockIndex };
    const plan = await core(planCsv(host, place, csv ? { core: csv }
      : edit.op === "set_cell" ? { cells: [{ at: { row: edit.row, column: edit.column }, value: edit.value }] } : { edit }, beside));
    source = plan.source;
    for (const file of plan.files) others.set(file.path, { ...file, before: others.get(file.path)?.before ?? file.before });
  }
  needs(source !== note.source, "Nothing would change.");
  const change = rewriteChange(host, [{ path, revision: note.revision, before: note.source, after: source }, ...others.values()], `Edit the table in ${path}`,
    { path, ...changedLines(note.source, source) });
  const table = (await tablesIn(host, path, source))[index];
  // The values go back with the answer, so there is nothing left to recalculate or to read again.
  const said = table?.kind === "csv" ? await valuesNow(host, path, source, table.blockIndex) : "";
  if (said) change.said = () => said;
  return changes.some((item) => item.op === "delete_row" || item.op === "delete_column") ? { ...change, ask: true } : change;
}

// ---------- Bases ----------

const baseFile = async (host: NoteHost, named: unknown) => oneFile((await allFiles(host, namesOf(named))).filter((path) => /\.base$/i.test(path)), str(named), "base");

const filtersOf = (value: unknown): BaseFilter[] => list(value).map(str).map((item) => item.trim()).filter(Boolean);
const columnsOf = (value: unknown) => list(value).map((item) => fileColumn(str(item).trim())).filter(Boolean);
const sortOf = (value: unknown): [string, boolean][] => list(value).map(record).map((item) => {
  needs(str(item.property).trim(), "Every sort needs a property.");
  return [fileColumn(str(item.property).trim()), !item.descending];
});

/** Computed columns by name; an empty text takes one away. */
const formulasOf = (value: unknown): Record<string, string | null> => {
  const given = Object.entries(record(value)).map(([name, source]) => [name.trim().replace(/^formula\./, ""), str(source).trim() || null] as const);
  needs(given.every(([name]) => name), "Every formula needs a name.");
  return Object.fromEntries(given);
};

/** The columns, with those of new formulas nobody placed at the end. */
const withFormulas = (order: string[], formulas: BaseViewEdit["formulas"]) =>
  [...order, ...Object.keys(formulas ?? {}).filter((name) => formulas![name] && !order.includes(`formula.${name}`)).map((name) => `formula.${name}`)];

async function viewNumber(host: NoteHost, path: string, value: unknown): Promise<number> {
  const { views } = await core(baseViews(host, path));
  if (value === undefined || value === null || value === "") return 0;
  const named = views.findIndex((view) => view.name.toLowerCase() === str(value).trim().toLowerCase());
  const at = named >= 0 ? named : Number(value) - 1;
  needs(Number.isInteger(at) && at >= 0 && at < views.length, `${path} has no view “${str(value)}”. Its views are: ${views.map((view) => view.name).join(", ")}.`);
  return at;
}

/** The fields of a view the model named, as the core's edit takes them. */
function viewFields(args: Record<string, unknown>): Omit<BaseViewEdit, "view" | "op"> {
  const filters = filtersOf(args.filters);
  return {
    ...(str(args.name).trim() ? { name: str(args.name).trim() } : {}),
    ...(str(args.layout) ? { kind: str(args.layout) as BaseViewEdit["kind"] } : {}),
    ...(args.filters !== undefined ? { filters: filters.length ? { and: filters } : null } : {}),
    ...(args.columns !== undefined ? { order: columnsOf(args.columns) } : {}),
    ...(args.formulas !== undefined ? { formulas: formulasOf(args.formulas) } : {}),
    ...(args.sort !== undefined ? { sort: sortOf(args.sort) } : {}),
    ...(args.group_by !== undefined ? { groupBy: str(args.group_by).trim() ? { property: fileColumn(str(args.group_by).trim()), ascending: true } : null } : {}),
    ...(args.limit !== undefined ? { limit: Number(args.limit) > 0 ? Math.floor(Number(args.limit)) : null } : {}),
  };
}

/** Notes whose computed values are said after a change. */
const SAMPLE = 5;

/** A base the core can read in full, or why not. */
async function checked(host: NoteHost, source: string, view = 0): Promise<BaseResult> {
  const result = await core(someRows(host, null, SAMPLE, { view }, { source }));
  needs(!result.unsupported.length, `This cannot be shown: ${result.unsupported.join("; ")}. Nothing was written; load_tools with bases tells the expressions and functions.`);
  return result;
}

function shownRows(result: BaseResult, limit: number) {
  const rows = result.groups.flatMap((group) => group.rows.map((row) => ({ ...(group.key === null ? {} : { group: group.key }), path: row.path,
    ...Object.fromEntries(result.columns.map((column, at) => [column.name, row.cells[at]])) })));
  return { view: result.views[result.view]?.name, views: result.views.map((view) => view.name), total: result.total, rows: rows.slice(0, limit),
    ...(result.unsupported.length ? { not_supported: result.unsupported } : {}) };
}

/** What the computed columns give in the first rows, so that a wrong one is seen at once. */
function formulaSample(result: BaseResult): string {
  const at = result.columns.flatMap((column, index) => column.id.startsWith("formula.") ? [index] : []);
  const rows = rowsIn(result).slice(0, SAMPLE);
  if (!at.length || !rows.length) return "";
  const shown = (value: unknown) => value === null || value === "" ? "empty" : typeof value === "string" ? value : JSON.stringify(value);
  return ` Computed now: ${rows.map((row) => `${row.path.slice(row.path.lastIndexOf("/") + 1)}: ${at.map((index) => `${result.columns[index].name} ${shown(row.cells[index])}`).join(", ")}`).join("; ")}.`;
}

async function createBase(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const title = str(args.title).trim().replace(/\.base$/i, "");
  needs(title && !/[\\/:*?"<>|#^[\]]/.test(title) && !title.startsWith("."), "The title is empty or has a character a file name cannot hold.");
  const folder = str(args.folder).trim().replace(/^\/+|\/+$/g, "");
  const path = `${folder ? `${folder}/` : ""}${title}.base`;
  needs(!(await pathsOf(host, { names: [path] })).some((other) => other.toLowerCase() === path.toLowerCase()), `${path} already exists.`);
  const { kind, order, sort, groupBy, formulas } = viewFields(args);
  const source = await core(composeBase(host, { kind: kind ?? "table", name: str(args.view_name).trim() || "Table", baseFilters: { and: ['file.ext == "md"', ...filtersOf(args.filters)] },
    order: withFormulas(order?.length ? order : ["file.name"], formulas), ...(formulas ? { formulas } : {}), ...(sort ? { sort } : {}), ...(groupBy ? { groupBy } : {}) }));
  const result = await checked(host, source);
  const preview = { path, before: "", after: `${source}\n# ${result.total} notes match` };
  return {
    id: changeId(), title: `Create ${path}`, reversible: !!host.deleteNote, creates: true,
    preview, said: () => `It is at ${preview.path} and lists ${result.total} notes in the view “${result.views[0]?.name}”.${formulaSample(result)} Show it in a note with ![[${preview.path.slice(preview.path.lastIndexOf("/") + 1)}]].`,
    async apply() {
      // A notebook of objects may keep its bases in a folder of its own.
      const saved = await host.createBaseFile!({ path, source });
      preview.path = saved.path;
      return removeCreated(host, saved.path, saved.revision);
    },
  };
}

async function changeBase(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const path = await baseFile(host, args.path);
  const note = await host.readNote(path);
  const op = str(args.op) || "change";
  needs(["change", "add", "delete"].includes(op), `There is no change “${op}”.`);
  const view = op === "add" ? (await core(baseViews(host, path))).views.length : await viewNumber(host, path, args.view);
  const fields = viewFields(args);
  needs(op !== "change" || Object.keys(fields).length, "Say what changes: name, layout, filters, columns, formulas, sort, group_by or limit.");
  if (fields.formulas) {
    const shown = op === "add" ? ["file.name"] : (await core(host.askBase(path, { view, only: "views" }))).columns.map((column) => fileColumn(column.id));
    const gone = Object.keys(fields.formulas).filter((name) => fields.formulas![name] === null).map((name) => `formula.${name}`);
    const order = withFormulas((fields.order ?? shown).filter((id) => !gone.includes(id)), fields.formulas);
    if (order.join("\n") !== shown.join("\n")) fields.order = order;
  }
  const patches = await core(host.planBaseViewEdit!(note.source, { view, ...(op === "change" ? {} : { op: op as "add" | "delete" }), ...(op === "delete" ? {} : fields) }));
  needs(patches.length, "Nothing would change.");
  const after = applyPatches(note.source, patches);
  const result = await checked(host, after, op === "delete" ? 0 : view);
  const change = rewriteChange(host, [{ path, revision: note.revision, before: note.source, after }], `Edit ${path}`, { path, ...changedLines(note.source, after) });
  const sample = fields.formulas ? formulaSample(result).trim() : "";
  if (sample) change.said = () => sample;
  return op === "delete" ? { ...change, ask: true } : change;
}

// ---------- Comments ----------

async function commentsOf(host: NoteHost, args: Record<string, unknown>) {
  const path = await noteNamed(host, args.path);
  const note = await host.readNote(path);
  return { path, note, comments: await core(host.listComments!(note.source)) };
}

const anchorOf = (source: string, comment: Comment) => comment.anchor_start_byte === null || comment.anchor_end_byte === null
  ? "(the block)" : sliceBytes(source, comment.anchor_start_byte, comment.anchor_end_byte);

async function commentNamed(host: NoteHost, args: Record<string, unknown>) {
  const found = await commentsOf(host, args);
  const comment = found.comments[Number(args.number) - 1];
  needs(comment, `${found.path} has no comment ${str(args.number)}; it has ${found.comments.length}.`);
  return { ...found, comment };
}

// ---------- Mermaid ----------

async function diagramsOf(host: NoteHost, args: Record<string, unknown>) {
  const path = await noteNamed(host, args.path);
  const note = await host.readNote(path);
  const { fences } = await core(host.mermaidModel!(note.source));
  needs(fences.length, `${path} has no Mermaid diagram. To make one, write a \`\`\`mermaid block with create_note, append_to_note or replace_in_note; it is drawn as a test first.`);
  return { path, note, fences };
}

export const read: AreaModule["read"] = async (call, { host, report, whole }: AreaContext) => {
  const { args } = call;
  switch (call.name) {
    case "read_table": {
      const { path, note, index, tables } = await tableNamed(host, args);
      const table = tables[index];
      const rows = await rowsOf(host, note, table);
      const values = table.kind === "csv" ? await formulaValues(host, path, note.source, rows, table.blockIndex) : [];
      report?.({ kind: "read", label: "Read a table of", paths: [path] });
      return cut(JSON.stringify({ path, table: index + 1, of: tables.length, kind: table.kind, header: rows[0] ?? [],
        ...(table.kind === "csv" ? { note: "In a formula the header is row 1, so row 1 here is row 2 there." } : {}),
        rows: rows.slice(1).map((cells, at) => ({ row: at + 1, cells: cells.map((cell, c) => {
          const value = values[at + 1]?.[c];
          return value == null ? cell : { formula: cell, value, ...(isError(value) ? { problem: FORMULA_ERRORS[value] } : {}) };
        }) })) }), whole);
    }
    case "query_base": {
      const limit = Math.min(Math.max(1, Math.floor(Number(args.limit) || (whole ? WHOLE_ROWS : 50))), whole ? WHOLE_ROWS : 200);
      if (str(args.path).trim()) {
        const path = await baseFile(host, args.path);
        const result = await core(someRows(host, path, limit, { view: await viewNumber(host, path, args.view) }));
        report?.({ kind: "read", label: "Looked through the base", paths: [path] });
        return cut(JSON.stringify({ path, ...shownRows(result, limit) }), whole);
      }
      const filters = filtersOf(args.filters), columns = columnsOf(args.columns), sort = sortOf(args.sort);
      const source = filters.length || columns.length || sort.length ? await core(composeBase(host, { kind: "table", name: "Query",
        ...(filters.length ? { baseFilters: { and: filters } } : {}), order: columns.length ? columns : ["file.name"], ...(sort.length ? { sort } : {}) })) : undefined;
      const result = await core(someRows(host, null, limit, {}, source ? { source } : undefined));
      needs(!source || !result.unsupported.length, `This cannot be queried: ${result.unsupported.join("; ")}. load_tools with bases tells the expressions and functions.`);
      report?.({ kind: "read", label: "Queried the notes", paths: [] });
      return cut(JSON.stringify(shownRows(result, limit)), whole);
    }
    case "list_comments": {
      const { path, note, comments } = await commentsOf(host, args);
      report?.({ kind: "read", label: "Read the comments of", paths: [path] });
      return comments.length ? cut(JSON.stringify(comments.map((comment, at) => ({ number: at + 1, on: anchorOf(note.source, comment).slice(0, 200), text: comment.text }))), whole)
        : `${path} has no comments.`;
    }
    case "read_diagram": {
      const { path, fences } = await diagramsOf(host, args);
      report?.({ kind: "read", label: "Read the diagrams of", paths: [path] });
      return cut(JSON.stringify({ path, diagrams: fences.map((fence, at) => ({ diagram: at + 1, kind: fence.kind, model: fence.model })) }), whole);
    }
  }
  return null;
};

export const propose: AreaModule["propose"] = async (call, { host }) => {
  const { args } = call;
  switch (call.name) {
    case "edit_table": return editTable(host, args);
    case "create_base": return createBase(host, args);
    case "change_base": return changeBase(host, args);
    case "add_comment": {
      const path = await noteNamed(host, args.path);
      const note = await host.readNote(path);
      const quote = str(args.quote), words = str(args.text).trim();
      needs(words, "The comment is empty.");
      const plan = planReplace(note.source, quote, quote);
      needs(plan.ok, plan.ok ? "" : plan.reason);
      const patch = await core(host.planCommentAdd!(note.source, plan.startByte, plan.startByte + bytes(quote), words));
      return patchChange(host, path, note.revision, note.source, patch.startByte, patch.endByte, patch.replacement, `Comment in ${path}`,
        { path, before: "", after: `On “${quote}”: ${words}` });
    }
    case "edit_comment":
    case "remove_comment": {
      const { path, note, comment } = await commentNamed(host, args);
      const removing = call.name === "remove_comment";
      const words = str(args.text).trim();
      needs(removing || words, "The comment is empty.");
      const patch = await core(removing ? host.planCommentRemove!(note.source, comment) : host.planCommentEdit!(note.source, comment, words));
      const change = patchChange(host, path, note.revision, note.source, patch.startByte, patch.endByte, patch.replacement,
        `${removing ? "Remove" : "Edit"} a comment in ${path}`, { path, before: comment.text, after: removing ? "" : words });
      return removing ? { ...change, ask: true } : change;
    }
    case "edit_diagram": {
      const { path, note, fences } = await diagramsOf(host, args);
      needs(args.diagram !== undefined || fences.length === 1, `${path} has ${fences.length} diagrams. Say which one with \`diagram\`.`);
      const fence = fences[args.diagram === undefined ? 0 : Number(args.diagram) - 1];
      needs(fence, `${path} has no diagram ${str(args.diagram)}; it has ${fences.length}.`);
      const operations = list<MermaidOperation>(args.operations);
      needs(operations.length, "Nothing to change.");
      const planned = await core(host.planMermaidEdit!(note.source, fence.index, operations));
      needs(planned.changed, "Nothing would change.");
      const after = applyPatches(note.source, planned.patches);
      await checkDiagrams(host, note.source, after);
      const change = rewriteChange(host, [{ path, revision: note.revision, before: note.source, after }], `Edit the diagram in ${path}`,
        { path, ...changedLines(note.source, after) });
      return operations.some((operation) => str(operation.op).startsWith("delete")) ? { ...change, ask: true } : change;
    }
  }
  return null;
};
