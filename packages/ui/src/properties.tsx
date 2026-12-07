import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Json, Properties, PropertyEdit } from "./host";
import { Icon } from "./icons";
import { dateLink, relativeDate } from "./units";

// The properties card: typed fields instead of YAML. Every change is a
// property edit the shared core plans as one byte patch (the same rules as
// MCP's set_frontmatter), so untouched keys, comments, and formatting stay.

type Props = {
  properties: Properties;
  canWrite: boolean;
  relativeDates: boolean;
  /** Writes the edit; false when it was not saved (the status says why). */
  onEdit: (edit: PropertyEdit) => Promise<boolean>;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isScalar(value: Json): value is string | number | boolean | null {
  return value === null || typeof value !== "object";
}

function text(value: Json): string {
  return value === null ? "" : String(value);
}

/**
 * A text field that writes on Enter or when it loses focus, and reverts on
 * Escape. While the user types, the file's value does not replace the draft:
 * a save still in flight (or any other save of the card) must not drop it.
 */
function TextField({ label, value, type = "text", onCommit }: {
  label: string; value: string; type?: "text" | "number" | "date"; onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  /** Typed and not committed yet. */
  const typing = useRef(false);
  /** The value last committed, or the file's value last shown: never sent twice. */
  const shown = useRef(value);
  useEffect(() => {
    shown.current = value;
    if (!typing.current) setDraft(value);
  }, [value]);
  const send = (next: string) => {
    if (next === shown.current) return;
    shown.current = next;
    onCommit(next);
  };
  const commit = () => {
    typing.current = false;
    send(draft);
  };
  return (
    <input className="prop-input" aria-label={label} type={type} value={draft}
      onChange={(event) => {
        typing.current = true;
        setDraft(event.currentTarget.value);
        if (type === "date" && event.currentTarget.value) send(event.currentTarget.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        if (event.key === "Escape") {
          event.preventDefault();
          typing.current = false;
          setDraft(shown.current);
        }
      }} />
  );
}

function ListField({ label, items, tags, canWrite, onCommit }: {
  label: string; items: string[]; tags: boolean; canWrite: boolean; onCommit: (items: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const values = draft.split(",").map((item) => item.trim().replace(tags ? /^#/ : /^$/, "")).filter(Boolean);
    if (values.length) onCommit([...items, ...values.filter((value) => !items.includes(value))]);
    setDraft("");
  };
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") { event.preventDefault(); add(); }
    if (event.key === "Backspace" && !draft && items.length) onCommit(items.slice(0, -1));
  };
  return (
    <span className="chips" role="group" aria-label={label}>
      {items.map((item, index) => (
        <span key={`${item}:${index}`} className={tags ? "u-tag" : "chip"}>
          {tags ? `#${item}` : item}
          {canWrite && (
            <button type="button" className="chip-x" aria-label={`Remove ${item} from ${label}`}
              onClick={() => onCommit(items.filter((_, i) => i !== index))}><Icon name="x" /></button>
          )}
        </span>
      ))}
      {canWrite && (
        <input className="chip-input" aria-label={`Add to ${label}`} placeholder={tags ? "Add tag" : "Add"}
          value={draft} onChange={(event) => setDraft(event.currentTarget.value)} onKeyDown={key} onBlur={add} />
      )}
    </span>
  );
}

/** How a value shows and edits, by its type. */
function Value({ name, value, canWrite, relativeDates, set }: {
  name: string; value: Json; canWrite: boolean; relativeDates: boolean; set: (value: Json) => void;
}): ReactNode {
  const tags = /^tags?$/i.test(name);
  if (Array.isArray(value) && value.every(isScalar)) {
    return <ListField label={name} items={value.map(text)} tags={tags} canWrite={canWrite} onCommit={set} />;
  }
  if (tags && typeof value === "string") {
    const items = value.split(/[\s,]+/).filter(Boolean).map((tag) => tag.replace(/^#/, ""));
    return <ListField label={name} items={items} tags canWrite={canWrite} onCommit={set} />;
  }
  if (typeof value === "boolean") {
    return <input type="checkbox" className="prop-check" aria-label={name} checked={value} disabled={!canWrite}
      onChange={(event) => set(event.currentTarget.checked)} />;
  }
  if (!isScalar(value)) {
    const count = Array.isArray(value) ? value.length : Object.keys(value).length;
    return <span className="u-empty">{Array.isArray(value) ? `${count} items` : `${count} fields`} (edit in Source)</span>;
  }
  const iso = typeof value === "string" && ISO_DATE.test(value) ? dateLink(value) : null;
  if (!canWrite) {
    if (iso) return <time dateTime={iso} title={iso}>{relativeDates ? relativeDate(iso, new Date()) : iso}</time>;
    return <span>{text(value)}</span>;
  }
  if (iso) {
    return (
      <span className="prop-date">
        <TextField label={name} type="date" value={iso} onCommit={(next) => set(next)} />
        {relativeDates && <span className="prop-relative">{relativeDate(iso, new Date())}</span>}
      </span>
    );
  }
  if (typeof value === "number") {
    return <TextField label={name} type="number" value={String(value)}
      onCommit={(next) => set(next.trim() === "" ? null : Number(next))} />;
  }
  return <TextField label={name} value={text(value)} onCommit={(next) => set(next)} />;
}

export function PropertiesCard({ properties, canWrite, relativeDates, onEdit }: Props) {
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const list = properties.properties;

  if (list === null) {
    return (
      <div className="u-props invalid" role="note">
        <b>The properties can't be read.</b>
        <span>{properties.error ? `${properties.error}. ` : ""}Fix them in the Source view; nothing else is affected.</span>
      </div>
    );
  }

  async function add() {
    const name = key.trim();
    if (!name) return;
    const typed: Json = value === "true" ? true : value === "false" ? false
      : value.trim() !== "" && !Number.isNaN(Number(value)) && !ISO_DATE.test(value) ? Number(value) : value;
    if (await onEdit({ set: { [name]: typed } })) {
      setKey("");
      setValue("");
      setAdding(false);
    }
  }

  return (
    <div className="u-props-card">
      {list.length > 0 && (
        <dl className="u-props" aria-label="Properties">
          {list.map(([name, current]) => (
            <div key={name} className="prop-row">
              <dt>{name}</dt>
              <dd>
                <Value name={name} value={current} canWrite={canWrite} relativeDates={relativeDates}
                  set={(next) => void onEdit({ set: { [name]: next } })} />
              </dd>
              {canWrite && (
                <button type="button" className="icobtn prop-remove" aria-label={`Remove property ${name}`}
                  onClick={() => void onEdit({ remove: [name] })}><Icon name="x" /></button>
              )}
            </div>
          ))}
        </dl>
      )}
      {canWrite && !adding && (
        <button type="button" className="ghost add-prop" onClick={() => setAdding(true)}>
          <Icon name="plus" />Add property
        </button>
      )}
      {canWrite && adding && (
        <form className="prop-add" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <input aria-label="Property name" placeholder="Name" value={key} autoFocus
            onChange={(event) => setKey(event.currentTarget.value)} />
          <input aria-label="Property value" placeholder="Value" value={value}
            onChange={(event) => setValue(event.currentTarget.value)} />
          <button type="submit" disabled={!key.trim()}>Add</button>
          <button type="button" className="secondary" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      )}
    </div>
  );
}
