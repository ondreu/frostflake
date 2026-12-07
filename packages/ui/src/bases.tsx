import { useEffect, useState, type ReactNode } from "react";
import { errorMessage, type BaseResult, type Json, type NoteHost, type PropertyEdit } from "./host";
import { Icon } from "./icons";
import { useSettings } from "./settings";
import { dateLink, relativeDate } from "./units";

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
      await host.editNote({ path, revision: latest.revision, ...patch });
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

export function BaseView({ host, target, canWrite, refresh, onOpen, onTarget }: {
  host: NoteHost;
  target: BaseTarget;
  canWrite: boolean;
  /** Changes when files changed elsewhere, to evaluate again. */
  refresh: number;
  onOpen: (path: string) => void;
  onTarget: (target: BaseTarget) => void;
}) {
  const { settings } = useSettings();
  const [result, setResult] = useState<BaseResult | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState<{ path: string; column: number } | null>(null);
  const [version, setVersion] = useState(0);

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
    if (!key) return;
    setStatus("Saving…");
    try {
      await writeProperty(host, path, value === null ? { remove: [key] } : { set: { [key]: value } });
      setStatus("Saved.");
      setVersion((count) => count + 1);
    } catch (problem) {
      setStatus(errorMessage(problem));
    }
  }

  if (error) return <p className="notice" role="alert">{error}</p>;
  if (!result) return <p className="instruction">Loading…</p>;
  const grouped = result.groups.length > 1 || result.groups.some((group) => group.key !== null);
  return (
    <section className="base-view" aria-label="Base">
      <header className="base-head">
        <div className="seg" role="tablist" aria-label="Views">
          {result.views.map((view, index) => (
            <button key={index} type="button" role="tab" aria-selected={index === result.view}
              onClick={() => onTarget({ ...target, view: index })}>{view.name}</button>
          ))}
        </div>
        <span className="grow" />
        <p className="base-count">{result.total === 1 ? "1 file" : `${result.total} files`}</p>
        <p className="status" role="status">{status}</p>
      </header>
      {result.unsupported.length > 0 && (
        <p className="notice base-unsupported">
          Not supported yet, so left out: {result.unsupported.join("; ")}.
        </p>
      )}
      <div className="base-scroll">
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
                      return <th key={column.id} scope="row" title={row.path}>{String(value ?? row.path)}</th>;
                    }
                    if (isName) {
                      return (
                        <th key={column.id} scope="row">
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
                        <Cell value={value} relative={settings.relativeDates} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        {result.total === 0 && <p className="instruction">No notes match this view.</p>}
      </div>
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
    <nav aria-labelledby="bases-heading" className="bases-nav">
      <h2 id="bases-heading" className="cap">Views</h2>
      {views.map((name, index) => (
        <button key={index} type="button" className="row"
          aria-current={current?.base === null && current.view === index}
          onClick={() => onTarget({ base: null, view: index })}>
          <Icon name="table" /><span>{name}</span>
        </button>
      ))}
    </nav>
  );
}
