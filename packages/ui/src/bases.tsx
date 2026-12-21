import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { errorMessage, type BaseResult, type Json, type NoteHost, type PropertyEdit } from "./host";
import { BaseDefinitionEditor } from "./base-definition";
import { Icon } from "./icons";
import { useSettings } from "./settings";
import { t } from "./i18n";
import { dateLink, relativeDate } from "./units";
import { bulkEditPlan, kindLabel, type BulkValue } from "./objects-model";
import { cardTitle, cellParts, plainSnippet } from "./display-copy";
import { announceNewBase, createNewBase, newBaseFolder } from "./new-base.ts";

// Bases: tables of notes by their properties, evaluated by the shared core
// (the same evaluator as MCP's query_base). A single cell edit applies at
// once as one property edit with the same rules as the properties card.

/** Which base is open: a `.base` file, or the automatic base (null). */
export type BaseTarget = { base: string | null; view: number };

/** The property a column edits, or null for file facts and formulas. */
export function columnProperty(id: string): string | null {
  if (id.startsWith("note.")) return id.slice(5);
  if (id.startsWith("file.") || id.startsWith("formula.")) return null;
  return id;
}

/** Writes a property edit to one note, planning it again on a newer version. */
export async function writeProperty(host: NoteHost, path: string, edit: PropertyEdit): Promise<void> {
  // A canvas card has no other note to write; its host refuses foreign edits,
  // so a Base embedded in a card stays read-only instead of showing an error.
  if (host.cardOnly) return;
  let latest = await host.readNote(path);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const patch = await host.planPropertyEdit(latest.source, edit);
    if (!patch) return;
    try {
      await host.editNote({ path, revision: latest.revision, patches: [patch] });
      return;
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
      latest = await host.readNote(path);
    }
  }
  throw { kind: "failed", code: "conflict", message: "The note keeps changing; try again." };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;

function Cell({ value, relative, onOpen }: { value: Json; relative: boolean; onOpen?: (path: string) => void }): ReactNode {
  if (value === null || value === "") return <span className="u-empty" aria-label="empty">–</span>;
  if (typeof value === "string" && value.includes("[[")) {
    return <>{cellParts(value).map((part, index) => part.kind === "link"
      ? <button key={index} type="button" className="link base-wikilink" data-wikilink={part.path}
          onClick={() => onOpen?.(part.path)}>{part.text}</button>
      : <span key={index}>{part.text}</span>)}</>;
  }
  if (Array.isArray(value)) {
    return (
      <span className="chips">
        {value.map((item, index) => <span key={index} className="chip">{typeof item === "object" ? JSON.stringify(item) : String(item)}</span>)}
      </span>
    );
  }
  if (typeof value === "boolean") return <span className="cell-bool">{value ? "Yes" : "No"}</span>;
  if (typeof value === "object") return <span className="u-empty">{Object.keys(value).length} fields</span>;
  if (typeof value === "string" && ISO_DATE.test(value)) {
    const day = dateLink(value.slice(0, 10));
    return (
      <time dateTime={value} title={value}>
        {relative && day ? relativeDate(day, new Date()) : value.replace("T", " ")}
      </time>
    );
  }
  return <span>{String(value)}</span>;
}

/** Parses what the user typed into a cell, keeping the old value's type. */
function typed(text: string, before: Json): Json {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (typeof before === "number" && !Number.isNaN(Number(trimmed))) return Number(trimmed);
  if (Array.isArray(before)) return trimmed.split(",").map((item) => item.trim()).filter(Boolean);
  if (typeof before === "boolean") return /^(true|yes|1)$/i.test(trimmed);
  return text;
}

function EditCell({ value, label, onCommit, onCancel }: {
  value: Json; label: string; onCommit: (value: Json) => void; onCancel: () => void;
}) {
  const initial = Array.isArray(value) ? value.join(", ") : value === null ? "" : String(value);
  const [draft, setDraft] = useState(initial);
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  return (
    <input className="cell-input" aria-label={label} autoFocus value={draft} type={date ? "date" : "text"}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => (draft === initial ? onCancel() : onCommit(typed(draft, value)))}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape") { event.preventDefault(); onCancel(); }
      }} />
  );
}

export function BaseView({ host, target, canWrite, refresh, onOpen, onTarget, applyProperty, embedded = false, documentTitle }: {
  host: NoteHost;
  target: BaseTarget;
  canWrite: boolean;
  /** Changes when files changed elsewhere, to evaluate again. */
  refresh: number;
  onOpen: (path: string) => void;
  onTarget: (target: BaseTarget) => void;
  applyProperty?: (path: string, edit: PropertyEdit) => Promise<void>;
  embedded?: boolean;
  documentTitle?: ReactNode;
}) {
  const { settings } = useSettings();
  // A query result is kept together with the target it was requested for.
  // Rendering it for a different view would briefly show that view's columns
  // with the previous view's rows (all notes after clicking Person, for
  // example), which reads as a type view that does not filter.
  const [loaded, setLoaded] = useState<{ base: string | null; view: number; result: BaseResult } | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState<{ path: string; column: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectable = canWrite && !embedded;
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [sortRows, setSortRows] = useState(false);
  const [snippets, setSnippets] = useState<Record<string, string>>({});
  const filterTrigger = useRef<HTMLButtonElement>(null);
  // Cards show a short plain-text preview; read only the notes on screen.
  // This hook must stay above BaseView's early returns: React needs the same
  // hook order on the loading, error and loaded renders.
  const fresh = loaded && loaded.base === target.base && loaded.view === target.view ? loaded.result : null;
  useEffect(() => {
    if (fresh?.views[target.view]?.type !== "cards") return;
    let live = true;
    const paths = [...new Set(fresh.groups.flatMap((group) => group.rows.map((row) => row.path)))];
    void Promise.all(paths.filter((path) => /\.md$/i.test(path)).map(async (path) => {
      try {
        const note = await host.readNote(path);
        return [path, plainSnippet(note.source)] as const;
      } catch {
        return [path, ""] as const;
      }
    })).then((entries) => { if (live) setSnippets(Object.fromEntries(entries)); });
    return () => { live = false; };
  }, [host, fresh, target.view]);
  const result = useMemo(() => {
    if (!fresh || (!filter.trim() && !sortRows)) return fresh;
    const query = filter.trim().toLocaleLowerCase();
    const name = fresh.columns.findIndex(({ id }) => id === "file.name" || id === "file.basename");
    const groups = fresh.groups.map((group) => {
      const rows = group.rows.filter((row) => [row.path, ...row.cells].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)));
      if (sortRows) rows.sort((a, b) => String(a.cells[name] ?? a.path).localeCompare(String(b.cells[name] ?? b.path)));
      return { ...group, rows };
    }).filter((group) => group.rows.length > 0);
    return { ...fresh, groups, total: query ? groups.reduce((count, group) => count + group.rows.length, 0) : fresh.total };
  }, [fresh, filter, sortRows]);

  useEffect(() => { setSelected(new Set()); setBulkOpen(false); }, [target.base, target.view]);
  useEffect(() => {
    let live = true;
    const { base, view } = target;
    host.queryBase(base, view).then(
      (next) => { if (live) { setLoaded({ base, view, result: next }); setError(""); } },
      (problem) => { if (live) { setLoaded(null); setError(errorMessage(problem)); } },
    );
    return () => { live = false; };
  }, [host, target.base, target.view, refresh, version]);

  async function commit(path: string, column: string, value: Json) {
    setEditing(null);
    const key = columnProperty(column);
    if (!key || !canWrite) return;
    setStatus("Saving…");
    try {
      const edit = value === null ? { remove: [key] } : { set: { [key]: value } };
      if (applyProperty) await applyProperty(path, edit);
      else await writeProperty(host, path, edit);
      setStatus("Saved.");
      setVersion((count) => count + 1);
    } catch (problem) {
      setStatus(errorMessage(problem));
    }
  }

  async function applyBulk(property: string, value: BulkValue) {
    setBulkBusy(true);
    const plan = bulkEditPlan([...selected].map((path) => ({ path })), { property, value });
    if (plan.length === 0) {
      setStatus(t("bases.bulkBadValue", "That value does not match the property's kind, so nothing was changed."));
      setBulkBusy(false);
      return;
    }
    let applied = 0;
    const failed: string[] = [];
    for (const item of plan) {
      try {
        if (applyProperty) await applyProperty(item.path, { set: item.set });
        else await writeProperty(host, item.path, { set: item.set });
        applied += 1;
      } catch (problem) {
        failed.push(`${item.path}: ${errorMessage(problem)}`);
      }
    }
    setBulkBusy(false);
    setBulkOpen(false);
    setSelected(new Set());
    setStatus(failed.length
      ? t("bases.bulkPartial", "Set {property} on {applied} of {total} notes. Failed: {failed}", { property, applied, total: plan.length, failed: failed.join("; ") })
      : t("bases.bulkDone", "Set {property} on {count} notes.", { property, count: applied }));
    setVersion((count) => count + 1);
  }

  async function makeBase() {
    setStatus(t("bases.creatingBase", "Creating…"));
    try {
      const folder = newBaseFolder(target.base);
      const made = await createNewBase(host, folder);
      announceNewBase(folder, made.path);
      onOpen(made.path);
      setStatus(t("bases.baseCreated", "Created {path}.", { path: made.path }));
    } catch (problem) {
      setStatus(errorMessage(problem));
    }
  }

  if (!result || error) return <section aria-label="Base">
    {!embedded && documentTitle}
    {error ? <p className="notice" role="alert">{error}</p> : <p className="instruction">Loading…</p>}
  </section>;
  const grouped = result.groups.length > 1 || result.groups.some((group) => group.key !== null);
  const hint = result.render ?? result.views[result.view]?.type;
  // A Gallery is a card layout with cover images; the core reports the
  // gallery hint, the renderer uses the card branch it builds on.
  const layout = hint === "gallery" ? "cards" : hint;
  const nameIndex = result.columns.findIndex((column) => column.id === "file.name" || column.id === "file.basename");
  const statusIndex = result.columns.findIndex((column) => columnProperty(column.id) === "status" || column.name.toLowerCase() === "status");
  const groupIndex = result.groupBy
    ? result.columns.findIndex((column) => column.id === result.groupBy)
    : statusIndex;
  const groupColumn = groupIndex >= 0 ? result.columns[groupIndex] : undefined;

  /** The row's title: opens Markdown notes and bases; other files show their name. */
  function title(row: { path: string; cells: Json[] }) {
    const name = cardTitle(row.path, nameIndex >= 0 ? row.cells[nameIndex] : undefined);
    if (!/\.(md|base)$/i.test(row.path)) return <span className="base-item-title" title={row.path}>{name}</span>;
    return (
      <button type="button" className="link base-open base-item-title" title={row.path} onClick={() => onOpen(row.path)}>
        <Icon name="file" /><span>{name}</span>
      </button>
    );
  }

  /** The row's selection checkbox, riding in the name cell so the table keeps its exact column shape. */
  function rowCheckbox(path: string) {
    return (
      <input type="checkbox" className="prop-check" checked={selected.has(path)} aria-label={`Select ${path}`}
        onChange={(event) => { const on = event.currentTarget.checked; setSelected((now) => {
          const next = new Set(now);
          if (on) next.add(path); else next.delete(path);
          return next;
        }); }} />
    );
  }

  /** A property in a list or card: checkboxes stay editable, the rest shows its value. */
  function value(row: { path: string; cells: Json[] }, index: number) {
    const column = result!.columns[index];
    const cell = row.cells[index];
    if (columnProperty(column.id) !== null && typeof cell === "boolean" && canWrite) {
      return (
        <input type="checkbox" className="prop-check" checked={cell} aria-label={`${column.name} of ${row.path}`}
          onChange={(event) => void commit(row.path, column.id, event.currentTarget.checked)} />
      );
    }
    return <Cell value={cell} relative={settings.relativeDates} onOpen={onOpen} />;
  }

  /** The properties a list item or card shows: every column but the name, when it has a value. */
  const shown = (row: { cells: Json[] }) => result!.columns
    .map((column, index) => ({ column, index }))
    .filter(({ index }) => index !== nameIndex && row.cells[index] !== null && row.cells[index] !== "" &&
      !(Array.isArray(row.cells[index]) && (row.cells[index] as Json[]).length === 0));

  /** Ordered [key, rows] board columns, manual order first when recorded. */
  function orderedBoardColumns(rows: { path: string; cells: Json[] }[], index: number, order?: string[]) {
    const byKey = new Map<string, typeof rows>();
    for (const row of rows) {
      const raw = row.cells[index];
      const key = raw === null || raw === "" ? "None" : String(raw);
      const list = byKey.get(key) ?? [];
      list.push(row);
      byKey.set(key, list);
    }
    const keys = [...byKey.keys()];
    if (order?.length) {
      const rank = (key: string) => {
        const at = order.indexOf(key === "None" ? "__UNGROUPED__" : key);
        return at < 0 ? order.length + keys.indexOf(key) : at;
      };
      keys.sort((a, b) => rank(a) - rank(b));
    }
    return keys.map((key) => [key, byKey.get(key)!] as const);
  }

  /** A Gallery cover: the coverImage property's first value, when shaped like a path/link. */
  function coverFor(row: { path: string; cells: Json[] }) {
    const current = result!;
    if (!current.coverImage) return null;
    const index = current.columns.findIndex((column) => column.id === current.coverImage);
    if (index < 0) return null;
    const raw = row.cells[index];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (typeof text !== "string" || !text.trim()) return null;
    return text.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
  }

  function groupHeading(group: { key: Json; rows: unknown[] }) {
    return (
      <h3 className="base-group-head">
        {group.key === null ? "None" : <Cell value={group.key} relative={settings.relativeDates} onOpen={onOpen} />}
        <span className="base-group-count">{group.rows.length}</span>
      </h3>
    );
  }
  return (
    <section className="base-view" aria-label="Base">
      {!embedded && (documentTitle ?? <h1 className="base-title">{target.base?.split("/").pop()?.replace(/\.base$/i, "")
        ?? t("bases.allNotes", "All notes")}</h1>)}
      <header className="base-head">
        <div className="seg" role="tablist" aria-label={t("bases.views", "Views")} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const tabs = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          tabs[next]?.focus();
          onTarget({ ...target, view: next });
        }}>
          {result.views.map((view, index) => (
            <button key={index} type="button" role="tab" aria-selected={index === result.view}
              onClick={() => onTarget({ ...target, view: index })}>{view.name}</button>
          ))}
        </div>
        <span className="grow" />
        {host.createBaseFile && canWrite && <button type="button" className="ghost base-new" data-new-base
          aria-label={t("bases.newBase", "New base")} title={t("bases.newBase", "New base")}
          onClick={() => void makeBase()}><Icon name="plus" /><span>{t("bases.newBase", "New base")}</span></button>}
        <button ref={filterTrigger} type="button" className="icobtn" aria-label={t("bases.filterRows", "Filter displayed rows")}
          title={t("bases.filterRows", "Filter displayed rows")} aria-expanded={filterOpen} onClick={() => {
            setFilterOpen(!filterOpen);
            if (filterOpen) setFilter("");
          }}><Icon name="search" /></button>
        <button type="button" className="icobtn" aria-label={t("bases.sortRows", "Sort displayed rows by name")}
          title={t("bases.sortRows", "Sort displayed rows by name")} aria-pressed={sortRows}
          onClick={() => setSortRows(!sortRows)}><Icon name="list" /></button>
        <div className="base-more" onKeyDown={(event) => { if (event.key === "Escape") setMoreOpen(false); }}>
          <button type="button" className="icobtn base-more-toggle" aria-label={t("bases.options", "Base options")}
            title={t("bases.options", "Base options")} aria-expanded={moreOpen}
            onClick={() => setMoreOpen(!moreOpen)}><Icon name="dots" /></button>
          <div className="base-more-menu" data-open={moreOpen ? "true" : undefined}>
            <p className="base-count">{result.total === 1 ? "1 file" : `${result.total} files`}</p>
            <p className="status" role="status">{status}</p>
            {host.planBaseViewEdit && <button type="button" className="secondary" aria-expanded={definitionOpen}
              onClick={() => { setDefinitionOpen(!definitionOpen); setMoreOpen(false); }}>
              {t("bases.definition", "Edit view definition")}
            </button>}
          </div>
        </div>
      {definitionOpen && host.planBaseViewEdit && <div className="base-popover" role="dialog" aria-label={t("bases.definition", "Edit view definition")}
        onKeyDown={(event) => { if (event.key === "Escape") setDefinitionOpen(false); }}>
        <BaseDefinitionEditor host={host} path={target.base}
          result={result} view={result.view} onCancel={() => setDefinitionOpen(false)}
          onSaved={(savedPath) => {
            setDefinitionOpen(false);
            setVersion((count) => count + 1);
            if (savedPath && savedPath !== target.base) onTarget({ base: savedPath, view: 0 });
          }} />
      </div>}
      {filterOpen && <div className="base-popover base-popover-filter">
        <input className="base-filter" aria-label={t("bases.filterRows", "Filter displayed rows")}
          placeholder={t("bases.filterPlaceholder", "Find a row…")} autoFocus value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === "Escape") { setFilterOpen(false); setFilter(""); filterTrigger.current?.focus(); } }} />
      </div>}
      {selectable && selected.size > 0 && (
        <p className="base-count" role="status">
          {t("bases.selectedCount", "{count} selected.", { count: selected.size })}
          <button type="button" className="secondary" aria-expanded={bulkOpen} onClick={() => setBulkOpen(!bulkOpen)}>
            {t("bases.setPropertyOn", "Set a property…")}
          </button>
        </p>
      )}
      {bulkOpen && selectable && selected.size > 0 && (
        <BulkEditForm columns={result.columns} disabled={bulkBusy} onApply={(property, value) => void applyBulk(property, value)}
          onCancel={() => setBulkOpen(false)} />
      )}
      </header>
      {result.unsupported.length > 0 && (
        <p className="notice base-unsupported">
          Not supported yet, so left out: {result.unsupported.join("; ")}.
        </p>
      )}
      {layout === "list" && (
        <div className="base-scroll">
          {result.groups.map((group, groupIndex) => (
            <section key={groupIndex} className="base-group-block">
              {grouped && groupHeading(group)}
              <table className="base-list base-grid">
                <thead>
                  <tr>{result.columns.map((column) => <th key={column.id} scope="col" title={column.id}>{column.name}</th>)}</tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => (
                    <tr key={row.path} data-path={row.path}>
                      {result.columns.map((column, index) => {
                        if (index === nameIndex) return <th key={column.id} scope="row">{title(row)}</th>;
                        return (
                          <td key={column.id}>
                            <span className="base-list-prop" title={column.name}>
                              <span className="sr-only">{column.name}: </span>{value(row, index)}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
          {result.total === 0 && <p className="instruction">No notes match this view.</p>}
        </div>
      )}
      {layout === "cards" && (
        <div className="base-scroll">
          {result.groups.map((group, groupIndex) => (
            <section key={groupIndex} className="base-group-block">
              {grouped && groupHeading(group)}
              <div className="base-cards">
                {group.rows.map((row) => (
                  <article key={row.path} className="base-card" data-path={row.path}>
                    {coverFor(row) && <GalleryCover host={host} src={coverFor(row)!} />}
                    <button type="button" className="link base-open base-item-title" title={row.path}
                      onClick={() => onOpen(row.path)}>{cardTitle(row.path, nameIndex >= 0 ? row.cells[nameIndex] : undefined)}</button>
                    {snippets[row.path] && <p className="base-card-snippet">{snippets[row.path]}</p>}
                    <dl>
                      {shown(row).map(({ column, index }) => (
                        <div key={column.id}>
                          <dt>{column.name}</dt>
                          <dd>{value(row, index)}</dd>
                        </div>
                      ))}
                    </dl>
                  </article>
                ))}
              </div>
            </section>
          ))}
          {result.total === 0 && <p className="instruction">No notes match this view.</p>}
        </div>
      )}
      {layout === "board" && (
        <div className="base-scroll">
          {groupIndex < 0 || !groupColumn || columnProperty(groupColumn.id) === null
            ? <p className="instruction">{t("bases.boardNeedsGroup", "Set “Group by” in the view definition to a property to use the Board layout.")}</p>
            : <div className="base-board">
              {orderedBoardColumns(result.groups.flatMap((group) => group.rows), groupIndex, result.boardColumnOrder).map(([key, rows]) => (
                <section key={key} className="base-board-col" aria-label={key}
                  onDragOver={(event) => { if (canWrite && event.dataTransfer.types.includes("application/x-frostflake-base-row")) event.preventDefault(); }}
                  onDrop={(event) => {
                    const path = event.dataTransfer.getData("application/x-frostflake-base-row");
                    if (!path || !canWrite || groupIndex < 0) return;
                    event.preventDefault();
                    void commit(path, groupColumn.id, key === "None" ? null : key);
                  }}>
                  <h3>{key}<span className="base-group-count">{rows.length}</span></h3>
                  {rows.map((row) => (
                    <article key={row.path} className="base-card" data-path={row.path} draggable={canWrite}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("application/x-frostflake-base-row", row.path);
                      }}>
                      {title(row)}
                      <dl>{shown(row).map(({ column, index }) => (
                        <div key={column.id}><dt>{column.name}</dt><dd>{value(row, index)}</dd></div>
                      ))}</dl>
                    </article>
                  ))}
                </section>
              ))}
            </div>}
        </div>
      )}
      {(layout === "calendar" || layout === "timeline" || layout === "pinboard") && (
        <div className="base-scroll">
          <BaseTemporalView layout={layout} result={result} canWrite={canWrite}
            dateField={result.dateField ?? null} endField={result.endField ?? null}
            pinboardOrder={result.pinboardOrder} pinboardPinned={result.pinboardPinned}
            title={title} value={value} shown={shown} onOpen={onOpen}
            commit={(path, column, next) => void commit(path, column, next)} />
          {result.total === 0 && <p className="instruction">No notes match this view.</p>}
        </div>
      )}
      {layout !== "list" && layout !== "cards" && layout !== "board" && layout !== "calendar" && layout !== "timeline" && layout !== "pinboard" && <div className="base-scroll">
        <table className="base-grid">
          <thead>
            <tr>{result.columns.map((column) => <th key={column.id} scope="col" title={column.id}>{column.name}</th>)}</tr>
          </thead>
          {result.groups.map((group, groupIndex) => (
            <tbody key={groupIndex}>
              {grouped && (
                <tr className="base-group">
                  <th colSpan={result.columns.length} scope="rowgroup">
                    {group.key === null ? "None" : <Cell value={group.key} relative={settings.relativeDates} onOpen={onOpen} />}
                    <span className="base-group-count">{group.rows.length}</span>
                  </th>
                </tr>
              )}
              {group.rows.map((row) => (
                <tr key={row.path} data-path={row.path}>
                  {result.columns.map((column, index) => {
                    const value = row.cells[index];
                    const property = columnProperty(column.id);
                    const status = property === "status" && typeof value === "string" && value !== "";
                    const isName = column.id === "file.name" || column.id === "file.basename";
                    const editable = canWrite && property !== null &&
                      (value === null || typeof value !== "object" || Array.isArray(value));
                    if (editing?.path === row.path && editing.column === index) {
                      return (
                        <td key={column.id}>
                          <EditCell value={value} label={`${column.name} of ${row.path}`}
                            onCommit={(next) => void commit(row.path, column.id, next)}
                            onCancel={() => setEditing(null)} />
                        </td>
                      );
                    }
                    if (isName && !/\.(md|base)$/i.test(row.path)) {
                      // Other files have no view here yet: name only.
                      return <th key={column.id} scope="row" title={row.path}>{selectable && rowCheckbox(row.path)}{String(value ?? row.path)}</th>;
                    }
                    if (isName) {
                      return (
                        <th key={column.id} scope="row">
                          {selectable && rowCheckbox(row.path)}
                          <button type="button" className="link base-open" title={row.path}
                            onClick={() => onOpen(row.path)}>
                            <Icon name="file" /><span>{String(value ?? row.path)}</span>
                          </button>
                        </th>
                      );
                    }
                    if (property !== null && typeof value === "boolean" && canWrite) {
                      return (
                        <td key={column.id}>
                          <input type="checkbox" className="prop-check" checked={value}
                            aria-label={`${column.name} of ${row.path}`}
                            onChange={(event) => void commit(row.path, column.id, event.currentTarget.checked)} />
                        </td>
                      );
                    }
                    return (
                      <td key={column.id} className={typeof value === "number" ? "num" : undefined}
                        tabIndex={editable ? 0 : undefined}
                        aria-label={editable ? `Edit ${column.name} of ${row.path}` : undefined}
                        onDoubleClick={editable ? () => setEditing({ path: row.path, column: index }) : undefined}
                        onKeyDown={editable ? (event) => {
                          if (event.key === "Enter" || event.key === "F2") {
                            event.preventDefault();
                            setEditing({ path: row.path, column: index });
                          }
                        } : undefined}>
                          {status ? <span className="base-status-tag">{value}</span> : <Cell value={value} relative={settings.relativeDates} onOpen={onOpen} />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        {result.total === 0 && <p className="instruction">No notes match this view.</p>}
      </div>}
    </section>
  );
}

/** The sidebar's list of the automatic base's views. */
export function BasesNav({ host, current, refresh, onTarget }: {
  host: NoteHost;
  current: BaseTarget | null;
  refresh: number;
  onTarget: (target: BaseTarget) => void;
}) {
  const [views, setViews] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    host.queryBase(null, 0).then(
      (result) => { if (live) setViews(result.views.map((view) => view.name)); },
      () => { if (live) setViews([]); },
    );
    return () => { live = false; };
  }, [host, refresh]);
  if (!views.length) return null;
  return (
    <nav aria-label="Bases" className="bases-nav">
      <button type="button" className="row" aria-current={current?.base === null}
        onClick={() => onTarget({ base: null, view: 0 })}>
        <Icon name="table" /><span>{t("bases.allNotes", "Bases")}</span>
      </button>
    </nav>
  );
}

/** "Set a property on these objects": one property, one value, applied note by note. */
function BulkEditForm({ columns, disabled, onApply, onCancel }: {
  columns: { id: string; name: string }[];
  disabled: boolean;
  onApply: (property: string, value: BulkValue) => void;
  onCancel: () => void;
}) {
  const properties = columns.filter((column) => columnProperty(column.id) !== null);
  const [property, setProperty] = useState(properties[0]?.id.replace(/^note\./, "") ?? "");
  const [text, setText] = useState("");
  const [checked, setChecked] = useState(false);
  const [kind, setKind] = useState<BulkValue["kind"]>("text");
  useEffect(() => { setKind("text"); setText(""); setChecked(false); }, [property]);
  return (
    <form className="base-bulk" aria-label={t("bases.bulkForm", "Set a property on these objects")} onSubmit={(event) => {
      event.preventDefault();
      onApply(property, kind === "checkbox" ? { kind, checked } : { kind, text } as BulkValue);
    }}>
      <label>{t("bases.bulkProperty", "Property")}
        <select aria-label={t("bases.bulkProperty", "Property")} value={property} disabled={disabled}
          onChange={(event) => setProperty(event.currentTarget.value)}>
          {properties.map((column) => (
            <option key={column.id} value={columnProperty(column.id) ?? column.id}>{column.name}</option>
          ))}
        </select>
      </label>
      <label>{t("bases.bulkKind", "Kind")}
        <select aria-label={t("bases.bulkKind", "Kind")} value={kind} disabled={disabled}
          onChange={(event) => setKind(event.currentTarget.value as BulkValue["kind"])}>
          {(["text", "number", "date", "checkbox", "list", "link"] as const).map((option) => (
            <option key={option} value={option}>{kindLabel(option)}</option>
          ))}
        </select>
      </label>
      {kind === "checkbox" ? (
        <label className="obj-check">
          <input type="checkbox" checked={checked} disabled={disabled}
            onChange={(event) => setChecked(event.currentTarget.checked)} />
          <span>{t("bases.bulkChecked", "Checked")}</span>
        </label>
      ) : (
        <label>{t("bases.bulkValue", "Value")}
          <input aria-label={t("bases.bulkValue", "Value")} value={text} disabled={disabled}
            type={kind === "date" ? "date" : kind === "number" ? "number" : "text"}
            step={kind === "number" ? "any" : undefined}
            placeholder={kind === "list" ? "a, b, c" : ""}
            onChange={(event) => setText(event.currentTarget.value)} />
        </label>
      )}
      <div className="actions">
        <button type="submit" disabled={disabled || !property}>{t("bases.bulkApply", "Set on selected")}</button>
        <button type="button" className="secondary" disabled={disabled} onClick={onCancel}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>
  );
}

/** A gallery cover image loaded through the host's attachment URL. */
function GalleryCover({ host, src }: { host: NoteHost; src: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let release: (() => void) | undefined;
    const mime = src.toLowerCase().endsWith(".svg") ? "image/svg+xml"
      : src.toLowerCase().endsWith(".png") ? "image/png"
      : src.toLowerCase().endsWith(".webp") ? "image/webp" : "image/jpeg";
    host.attachmentUrl(src, mime).then(
      (next) => { if (live) { setUrl(next.url); release = next.release; } },
      () => {},
    );
    return () => { live = false; release?.(); };
  }, [host, src]);
  if (!url) return null;
  return <img className="base-card-cover" src={url} alt="" loading="lazy" />;
}

type TemporalRow = { path: string; cells: Json[] };

function dayOf(value: Json): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekStart(day: string): string {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

/** Calendar (month grid), Timeline (bars) and Pinboard (pinned first). */
function BaseTemporalView({ layout, result, canWrite, dateField, endField, pinboardOrder, pinboardPinned, title, value, shown, onOpen, commit }: {
  layout: string;
  result: BaseResult;
  canWrite: boolean;
  dateField: string | null;
  endField: string | null;
  pinboardOrder?: string[];
  pinboardPinned?: string[];
  title: (row: TemporalRow) => ReactNode;
  value: (row: TemporalRow, index: number) => ReactNode;
  shown: (row: TemporalRow) => { column: { id: string; name: string }; index: number }[];
  onOpen: (path: string) => void;
  commit: (path: string, column: string, value: Json) => void;
}) {
  const rows = result.groups.flatMap((group) => group.rows);
  const dateIndex = dateField ? result.columns.findIndex((column) => column.id === dateField) : -1;
  const endIndex = endField ? result.columns.findIndex((column) => column.id === endField) : -1;
  const [span, setSpan] = useState<"month" | "week" | "day">("month");
  const [anchor, setAnchor] = useState(() => {
    const today = new Date().toISOString().slice(0, 10);
    if (layout !== "calendar" || !dateField || dateIndex < 0) return today;
    const starts = rows.map((row) => dayOf(row.cells[dateIndex])).filter((day): day is string => day !== null).sort();
    if (!starts.length) return today;
    // Open on the period holding the nearest item, so a view whose notes
    // all sit outside this month still shows something.
    const nearest = starts.reduce((best, day) =>
      Math.abs(Date.parse(day) - Date.parse(today)) < Math.abs(Date.parse(best) - Date.parse(today)) ? day : best, starts[0]);
    return nearest;
  });
  if (layout === "pinboard") {
    const pinned = new Set(pinboardPinned ?? []);
    const ordered = [...rows].sort((a, b) => {
      const rank = (path: string) => {
        const pin = (pinboardPinned ?? []).indexOf(path);
        if (pin >= 0) return pin - (pinboardPinned!.length + 1);
        const unpin = (pinboardOrder ?? []).indexOf(path);
        return unpin >= 0 ? unpin : 1000;
      };
      return rank(a.path) - rank(b.path) || a.path.localeCompare(b.path);
    });
    return (
      <div className="base-cards base-pinboard">
        {ordered.map((row) => (
          <article key={row.path} className="base-card" data-path={row.path}>
            {title(row)}
            <dl>
              {shown(row).map(({ column, index }) => (
                <div key={column.id}><dt>{column.name}</dt><dd>{value(row, index)}</dd></div>
              ))}
            </dl>
            {pinned.has(row.path) && <span className="base-pinboard-pin" aria-label="Pinned">📌</span>}
          </article>
        ))}
      </div>
    );
  }
  if (!dateField || dateIndex < 0) {
    return <p className="instruction">{t(layout === "calendar" ? "bases.calendarNeedsDate" : "bases.timelineNeedsDate", "Set a date field in the view definition to use this layout.")}</p>;
  }
  const placed = rows
    .map((row) => ({ row, start: dayOf(row.cells[dateIndex]), end: endIndex >= 0 ? dayOf(row.cells[endIndex]) : null }))
    .filter((item) => item.start !== null) as { row: TemporalRow; start: string; end: string | null }[];
  if (layout === "timeline") {
    const days = placed.map((item) => item.start).sort();
    const first = days[0] ?? anchor;
    const last = placed.map((item) => item.end ?? item.start).sort().at(-1) ?? first;
    const total = Math.max(1, Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1);
    return (
      <div className="base-timeline">
        {placed.map(({ row, start, end }) => {
          const left = Math.round((Date.parse(start) - Date.parse(first)) / 86400000) / total * 100;
          const width = Math.max(2, (Math.round((Date.parse(end ?? start) - Date.parse(start)) / 86400000) + 1) / total * 100);
          return (
            <div key={row.path} className="base-timeline-row" data-path={row.path}>
              <span className="base-timeline-title">{title(row)}</span>
              <span className="base-timeline-track">
                <button type="button" className="base-timeline-bar" style={{ left: `${left}%`, width: `${width}%` }}
                  onClick={() => onOpen(row.path)} title={`${start}${end ? ` → ${end}` : ""}`}>{start}</button>
              </span>
            </div>
          );
        })}
      </div>
    );
  }
  // Calendar: month/week/day grids over the anchored period.
  const start = span === "month" ? (() => { const d = `${anchor.slice(0, 7)}-01`; return weekStart(d); })()
    : span === "week" ? weekStart(anchor) : anchor;
  const count = span === "month" ? 42 : span === "week" ? 7 : 1;
  const days = Array.from({ length: count }, (_, index) => addDays(start, index));
  const byDay = new Map<string, TemporalRow[]>();
  for (const item of placed) {
    const list = byDay.get(item.start) ?? [];
    list.push(item.row);
    byDay.set(item.start, list);
  }
  const label = span === "month" ? anchor.slice(0, 7) : span === "week" ? start : anchor;
  return (
    <div className="base-calendar">
      <div className="base-calendar-head">
        <button type="button" className="secondary" aria-label={t("bases.prevPeriod", "Previous")} onClick={() => setAnchor(addDays(anchor, span === "month" ? -28 : span === "week" ? -7 : -1))}>‹</button>
        <span className="base-calendar-label">{label}</span>
        <button type="button" className="secondary" aria-label={t("bases.nextPeriod", "Next")} onClick={() => setAnchor(addDays(anchor, span === "month" ? 28 : span === "week" ? 7 : 1))}>›</button>
        <span className="grow" />
        <div className="seg" role="group" aria-label={t("bases.calendarSpan", "Calendar span")}>
          {(["month", "week", "day"] as const).map((option) => (
            <button key={option} type="button" aria-pressed={span === option} onClick={() => setSpan(option)}>{option}</button>
          ))}
        </div>
      </div>
      <div className={`base-calendar-grid base-calendar-${span}`}>
        {days.map((day) => (
          <div key={day} className={day === anchor ? "base-calendar-day today" : "base-calendar-day"} data-day={day}>
            <span className="base-calendar-num">{day.slice(8)}</span>
            {(byDay.get(day) ?? []).map((row) => (
              <button key={row.path} type="button" className="base-calendar-item" data-path={row.path}
                onClick={() => onOpen(row.path)}>{String(row.path.split("/").pop()?.replace(/\.md$/i, "") ?? row.path)}</button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
