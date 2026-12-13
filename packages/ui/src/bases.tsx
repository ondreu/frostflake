import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { errorMessage, type BaseResult, type Json, type NoteHost, type PropertyEdit } from "./host";
import { BaseDefinitionEditor } from "./base-definition";
import { Icon } from "./icons";
import { useSettings } from "./settings";
import { t } from "./i18n";
import { dateLink, relativeDate } from "./units";
import { bulkEditPlan, kindLabel, type BulkValue } from "./objects-model";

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

function Cell({ value, relative }: { value: Json; relative: boolean }): ReactNode {
  if (value === null || value === "") return <span className="u-empty" aria-label="empty">–</span>;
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

export function BaseView({ host, target, canWrite, refresh, onOpen, onTarget, applyProperty, embedded = false }: {
  host: NoteHost;
  target: BaseTarget;
  canWrite: boolean;
  /** Changes when files changed elsewhere, to evaluate again. */
  refresh: number;
  onOpen: (path: string) => void;
  onTarget: (target: BaseTarget) => void;
  applyProperty?: (path: string, edit: PropertyEdit) => Promise<void>;
  embedded?: boolean;
}) {
  const { settings } = useSettings();
  const [loaded, setResult] = useState<BaseResult | null>(null);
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
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const result = useMemo(() => {
    if (!loaded || (!filter.trim() && !sortRows)) return loaded;
    const query = filter.trim().toLocaleLowerCase();
    const name = loaded.columns.findIndex(({ id }) => id === "file.name" || id === "file.basename");
    const groups = loaded.groups.map((group) => {
      const rows = group.rows.filter((row) => [row.path, ...row.cells].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)));
      if (sortRows) rows.sort((a, b) => String(a.cells[name] ?? a.path).localeCompare(String(b.cells[name] ?? b.path)));
      return { ...group, rows };
    }).filter((group) => group.rows.length > 0);
    return { ...loaded, groups, total: query ? groups.reduce((count, group) => count + group.rows.length, 0) : loaded.total };
  }, [loaded, filter, sortRows]);

  useEffect(() => { setSelected(new Set()); setBulkOpen(false); }, [target.base, target.view]);
  useEffect(() => {
    let live = true;
    host.queryBase(target.base, target.view).then(
      (next) => { if (live) { setResult(next); setError(""); } },
      (problem) => { if (live) { setResult(null); setError(errorMessage(problem)); } },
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

  if (error) return <p className="notice" role="alert">{error}</p>;
  if (!result) return <p className="instruction">Loading…</p>;
  const grouped = result.groups.length > 1 || result.groups.some((group) => group.key !== null);
  const layout = result.views[result.view]?.type;
  const nameIndex = result.columns.findIndex((column) => column.id === "file.name" || column.id === "file.basename");
  const statusIndex = result.columns.findIndex((column) => columnProperty(column.id) === "status" || column.name.toLowerCase() === "status");

  /** The row's title: opens Markdown notes and bases; other files show their name. */
  function title(row: { path: string; cells: Json[] }) {
    const name = String((nameIndex >= 0 ? row.cells[nameIndex] : null) ?? row.path);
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
    return <Cell value={cell} relative={settings.relativeDates} />;
  }

  /** The properties a list item or card shows: every column but the name, when it has a value. */
  const shown = (row: { cells: Json[] }) => result!.columns
    .map((column, index) => ({ column, index }))
    .filter(({ index }) => index !== nameIndex && row.cells[index] !== null && row.cells[index] !== "" &&
      !(Array.isArray(row.cells[index]) && (row.cells[index] as Json[]).length === 0));

  function groupHeading(group: { key: Json; rows: unknown[] }) {
    return (
      <h3 className="base-group-head">
        {group.key === null ? "None" : <Cell value={group.key} relative={settings.relativeDates} />}
        <span className="base-group-count">{group.rows.length}</span>
      </h3>
    );
  }
  return (
    <section className="base-view" aria-label="Base">
      {!embedded && <h1 className="base-title">{target.base?.split("/").pop()?.replace(/\.base$/i, "")
        ?? t("bases.allNotes", "All notes")}</h1>}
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
              <ul className="base-list">
                {group.rows.map((row) => (
                  <li key={row.path} data-path={row.path}>
                    {title(row)}
                    {shown(row).map(({ column, index }) => (
                      <span key={column.id} className="base-list-prop" title={column.name}>
                        <span className="sr-only">{column.name}: </span>{value(row, index)}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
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
                    {title(row)}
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
          {statusIndex < 0 ? <p className="instruction">{t("bases.boardNeedsStatus", "Add a Status property to use the Board layout.")}</p>
            : <div className="base-board">
              {Array.from(result.groups.flatMap((group) => group.rows).reduce((columns, row) => {
                const key = String(row.cells[statusIndex] ?? "None");
                const list = columns.get(key) ?? [];
                list.push(row);
                columns.set(key, list);
                return columns;
              }, new Map<string, typeof result.groups[number]["rows"]>())).map(([key, rows]) => (
                <section key={key} className="base-board-col" aria-label={key}
                  onDragOver={(event) => { if (canWrite && event.dataTransfer.types.includes("application/x-frostflake-base-row")) event.preventDefault(); }}
                  onDrop={(event) => {
                    const path = event.dataTransfer.getData("application/x-frostflake-base-row");
                    if (!path || !canWrite || statusIndex < 0) return;
                    event.preventDefault();
                    void commit(path, result.columns[statusIndex].id, key === "None" ? null : key);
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
      {layout !== "list" && layout !== "cards" && layout !== "board" && <div className="base-scroll">
        <table className="base-grid">
          <thead>
            <tr>{result.columns.map((column) => <th key={column.id} scope="col" title={column.id}>{column.name}</th>)}</tr>
          </thead>
          {result.groups.map((group, groupIndex) => (
            <tbody key={groupIndex}>
              {grouped && (
                <tr className="base-group">
                  <th colSpan={result.columns.length} scope="rowgroup">
                    {group.key === null ? "None" : <Cell value={group.key} relative={settings.relativeDates} />}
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
                          {status ? <span className="base-status-tag">{value}</span> : <Cell value={value} relative={settings.relativeDates} />}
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
