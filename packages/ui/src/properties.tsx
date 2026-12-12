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
  label: string; items: string[]; tags: boolean; canWrite: boolean; onCommit: (items: string[]) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");
  /**
   * The list last sent, while its saves are in flight (`saves` of them) and
   * until the file shows it: an edit builds on this, not on the props, which
   * are stale during a held save. So quick removals compose.
   */
  const pending = useRef<{ items: string[]; saves: number } | null>(null);
  const shownKey = JSON.stringify(items);
  useEffect(() => {
    // The file's value changed and no save is in flight: the props are current.
    if (pending.current?.saves === 0) pending.current = null;
  }, [shownKey]);
  const base = (): string[] => pending.current?.items ?? items;
  const send = (next: string[]) => {
    const flight = pending.current ?? { items: next, saves: 0 };
    flight.items = next;
    flight.saves += 1;
    pending.current = flight;
    const settle = (saved: boolean) => {
      flight.saves -= 1;
      // A save that failed leaves the file as it was: the props are right again.
      if (!saved && flight.saves === 0 && pending.current === flight) pending.current = null;
    };
    onCommit(next).then(settle, () => settle(false));
  };
  /** Removes the first occurrence of a value, if it is still in the list. */
  const remove = (item: string) => {
    const list = base();
    const at = list.indexOf(item);
    if (at >= 0) send(list.filter((_, i) => i !== at));
  };
  const add = () => {
    const values = draft.split(",").map((item) => item.trim().replace(tags ? /^#/ : /^$/, "")).filter(Boolean);
    const list = base();
    const next = [...list, ...values.filter((value) => !list.includes(value))];
    if (next.length !== list.length) send(next);
    setDraft("");
  };
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") { event.preventDefault(); add(); }
    const list = base();
    if (event.key === "Backspace" && !draft && list.length) send(list.slice(0, -1));
  };
  return (
    <span className="chips" role="group" aria-label={label}>
      {items.map((item, index) => (
        <span key={`${item}:${index}`} className={tags ? "u-tag" : "chip"}>
          {tags ? `#${item}` : item}
          {canWrite && (
            <button type="button" className="chip-x" aria-label={`Remove ${item} from ${label}`}
              onClick={() => remove(item)}><Icon name="x" /></button>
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
  name: string; value: Json; canWrite: boolean; relativeDates: boolean; set: (value: Json) => Promise<boolean>;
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
      onChange={(event) => void set(event.currentTarget.checked)} />;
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

type PropKind = "text" | "number" | "date" | "checkbox" | "list";

export function PropertiesCard({ properties, canWrite, relativeDates, onEdit }: Props) {
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<PropKind>("text");
  /** The add is being saved: the form waits for it, so a second property cannot overtake it. */
  const [saving, setSaving] = useState(false);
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
    if (!name || saving) return;
    const text = value.trim();
    const typed: Json = kind === "checkbox" ? value === "true"
      : kind === "number" ? (text === "" ? 0 : Number(text))
      : kind === "list" ? text.split(",").map((item) => item.trim()).filter(Boolean)
      : value;
    setSaving(true);
    let saved = false;
    try {
      saved = await onEdit({ set: { [name]: typed } });
    } finally {
      setSaving(false);
    }
    if (saved) {
      setKey("");
      setValue("");
      setKind("text");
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
                  set={(next) => onEdit({ set: { [name]: next } })} />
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
          <input aria-label="Property name" placeholder="Name" value={key} autoFocus disabled={saving}
            onChange={(event) => setKey(event.currentTarget.value)} />
          <select aria-label="Property type" value={kind} disabled={saving} onChange={(event) => {
            const next = event.currentTarget.value as PropKind;
            setKind(next);
            setValue(next === "checkbox" ? "true" : "");
          }}>
            <option value="text">Text</option>
            <option value="number">Number</option>
            <option value="date">Date</option>
            <option value="checkbox">Checkbox</option>
            <option value="list">List</option>
          </select>
          {kind === "checkbox" ? <label className="prop-check-label">
            <input type="checkbox" checked={value === "true"} disabled={saving}
              onChange={(event) => setValue(event.currentTarget.checked ? "true" : "false")} /> Checked
          </label> : <input aria-label="Property value" placeholder={kind === "list" ? "a, b, c" : "Value"}
            type={kind === "number" ? "number" : kind === "date" ? "date" : "text"} value={value} disabled={saving}
            onChange={(event) => setValue(event.currentTarget.value)} />}
          <button type="submit" disabled={saving || !key.trim()}>Add</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => setAdding(false)}>Cancel</button>
        </form>
      )}
    </div>
  );
}
