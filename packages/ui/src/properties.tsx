import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Json, ObjectType, PathAsk, Properties, PropertyEdit } from "./host";
import { declaredRows, linkAsks, linkTitles, linkValueTitle, type DeclaredRow } from "./objects-model";
import { t } from "./i18n";
import { TagLink } from "./open-tag";
import { Icon, iconFor } from "./icons";
import { propertyIcon, propertiesSummary } from "./property-icon";
import { useNotebook } from "./notebook-kind";
import { dateLink, relativeDate } from "./units";
import {
  PROPERTY_TYPE_CHOICES,
  conflictLines,
  valueFitsKind,
  type PropertyTypeKind,
} from "./property-types";

export {
  PROPERTY_TYPE_CHOICES,
  conflictLines,
  valueFitsKind,
  type PropertyTypeKind,
} from "./property-types";

// The properties card: typed fields instead of YAML. Every change is a
// property edit the shared core plans as one byte patch (the same rules as
// MCP's set_frontmatter), so untouched keys, comments, and formatting stay.

type Props = {
  properties: Properties;
  canWrite: boolean;
  relativeDates: boolean;
  /** Writes the edit; false when it was not saved (the status says why). */
  onEdit: (edit: PropertyEdit) => Promise<boolean>;
  /** The note's declared object type, when the vault declares it. */
  declaredType?: ObjectType;
  /** Every declared type, for link suggestions. */
  types?: ObjectType[];
  /** Vault paths for link suggestions; loaded by the card when omitted. */
  paths?: string[] | null;
  /** Loads the vault paths for link suggestions. */
  loadPaths?: (asks: PathAsk[]) => Promise<string[]>;
  /** The note's `type:` value when the vault does not declare it, so the card can say so. */
  unknownType?: string | null;
  /** The vault-wide property types (`.obsidian/types.json`), by key. */
  propertyTypes?: Record<string, string>;
  /** Sets one vault-wide property type; null clears it. */
  onSetPropertyType?: (property: string, kind: string | null) => Promise<boolean>;
  /** Registry conflicts naming this note's declared type, if any. */
  typeConflicts?: string[];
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
          {tags ? <TagLink tag={item} className="u-tag-name" /> : item}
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
function Value({ name, value, canWrite, relativeDates, set, declared, suggestions, registered }: {
  name: string; value: Json; canWrite: boolean; relativeDates: boolean; set: (value: Json) => Promise<boolean>;
  declared?: DeclaredRow["declared"]; suggestions?: string[]; registered?: string;
}): ReactNode {
  const tags = /^tags?$/i.test(name);
  // A declared property edits by its declared kind, whatever shape the file
  // currently holds (a hand-edited note may carry the wrong shape; the core
  // refuses a wrong-kind commit with a plain sentence).
  if (declared && canWrite) {
    if (declared.kind === "checkbox") {
      return <input type="checkbox" className="prop-check" aria-label={name} checked={value === true}
        onChange={(event) => void set(event.currentTarget.checked)} />;
    }
    if (declared.kind === "date") {
      const current = typeof value === "string" ? value : "";
      const iso = ISO_DATE.test(current) ? dateLink(current) : null;
      return (
        <span className="prop-date">
          <TextField label={name} type="date" value={current} onCommit={(next) => set(next)} />
          {relativeDates && iso && <span className="prop-relative">{relativeDate(iso, new Date())}</span>}
        </span>
      );
    }
    if (declared.kind === "number") {
      return <TextField label={name} type="number" value={value === null ? "" : String(value)}
        onCommit={(next) => set(next.trim() === "" ? null : Number(next))} />;
    }
    if (declared.kind === "list") {
      const items = Array.isArray(value) ? value.map((item) => String(item)) : value === null || value === "" ? [] : [String(value)];
      return <ListField label={name} items={items} tags={false} canWrite={canWrite} onCommit={set} />;
    }
    if (declared.kind === "link") {
      const listId = `${name}-links`;
      const broken = typeof value === "string" && value.trim() !== "" && suggestions !== undefined
        && !suggestions.includes(linkValueTitle(value));
      return (
        <span>
          <TextField label={name} value={value === null ? "" : String(value)} onCommit={(next) => set(next)} />
          {suggestions && suggestions.length > 0 && (
            <datalist id={listId}>{suggestions.slice(0, 200).map((title) => <option key={title} value={title} />)}</datalist>
          )}
          {broken && <span className="prop-relative" role="status">{
            t("properties.noSuchLink", "No such {target} note yet.", { target: declared.target ?? "linked" })
          }</span>}
        </span>
      );
    }
    return <TextField label={name} value={text(value)} onCommit={(next) => set(next)} />;
  }
  if (registered && canWrite) {
    if (registered === "checkbox") {
      return <input type="checkbox" className="prop-check" aria-label={name} checked={value === true}
        onChange={(event) => void set(event.currentTarget.checked)} />;
    }
    if (registered === "number") {
      return <TextField label={name} type="number" value={value === null ? "" : String(value)}
        onCommit={(next) => set(next.trim() === "" ? null : Number(next))} />;
    }
    if (registered === "date") {
      const current = typeof value === "string" ? value : "";
      const iso = ISO_DATE.test(current) ? dateLink(current) : null;
      return (
        <span className="prop-date">
          <TextField label={name} type="date" value={current} onCommit={(next) => set(next)} />
          {relativeDates && iso && <span className="prop-relative">{relativeDate(iso, new Date())}</span>}
        </span>
      );
    }
    if (registered === "datetime") {
      return <TextField label={name} value={value === null ? "" : String(value)} onCommit={(next) => set(next)} />;
    }
    if (registered === "list" || registered === "tags" || registered === "aliases") {
      const items = Array.isArray(value) ? value.map((item) => String(item)) : value === null || value === "" ? [] : [String(value)];
      return <ListField label={name} items={items} tags={registered === "tags"} canWrite={canWrite} onCommit={set} />;
    }
    return <TextField label={name} value={text(value)} onCommit={(next) => set(next)} />;
  }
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

export function PropertiesCard({ properties, canWrite, relativeDates, onEdit, declaredType, types = [], paths, loadPaths, unknownType, propertyTypes, onSetPropertyType, typeConflicts }: Props) {
  // In an object notebook a type owns its keys: values are edited here, keys
  // are added, renamed and removed only in Settings → Objects.
  const schemaLocked = useNotebook() === "objects";
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<PropKind>("text");
  /** The add is being saved: the form waits for it, so a second property cannot overtake it. */
  const [saving, setSaving] = useState(false);
  const list = properties.properties;
  const [loadedPaths, setLoadedPaths] = useState<string[] | null>(paths ?? null);
  useEffect(() => { if (paths) setLoadedPaths(paths); }, [paths]);
  // The names that are written in, so that one of many objects is not taken for missing.
  const asks = JSON.stringify((declaredType?.properties ?? []).filter((property) => property.kind === "link").flatMap((property) => {
    const value = list?.find(([key]) => key === property.key)?.[1];
    return linkAsks(types, property, typeof value === "string" && value.trim() ? [linkValueTitle(value)] : []);
  }));
  useEffect(() => {
    if (asks === "[]" || paths || !loadPaths) return;
    let live = true;
    void loadPaths(JSON.parse(asks) as PathAsk[]).then((next) => { if (live) setLoadedPaths(next); }, () => {});
    return () => { live = false; };
  }, [asks, paths, loadPaths]);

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

  const rows = declaredRows(declaredType, list);
  return (
    <div className="u-props-card">
      {typeConflicts && typeConflicts.length > 0 && (
        <p className="prop-relative" role="status">
          {t("properties.typeConflicts", "Type conflict: {conflicts}", { conflicts: typeConflicts.join("; ") })}
        </p>
      )}
      {unknownType && (
        <p className="prop-relative" role="status">
          {t("properties.unknownType", "Unknown type: {type}. Its properties edit as plain values.", { type: unknownType })}
        </p>
      )}
      {rows.length > 0 && (
        <dl className="u-props" aria-label="Properties">
          {rows.map((row) => {
            const name = row.key;
            const current = row.value;
            const titles = row.declared?.kind === "link" && loadedPaths ? linkTitles(loadedPaths, types, row.declared) : undefined;
            const registered = propertyTypes?.[name];
            const mismatch = registered !== undefined && current !== null && current !== undefined && !valueFitsKind(current, registered);
            return (
            <div key={name} className="prop-row">
              <dt>
                {/* Finding 10: a type icon per key, as in Obsidian. The native type
                    select lies over the icon, so it stays keyboard and screen reader friendly. */}
                <span className="prop-type" title={registered ?? t("properties.typeAuto", "Type: auto")}>
                  <Icon name={iconFor(propertyIcon(name, current as never, registered, row.declared?.kind))} />
                  {canWrite && onSetPropertyType && (
                    <select aria-label={`${name} type`} value={registered ?? ""}
                      onChange={(event) => { void onSetPropertyType(name, event.currentTarget.value || null); }}>
                      <option value="">{t("properties.typeAuto", "Type: auto")}</option>
                      {PROPERTY_TYPE_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>{choice.label}</option>
                      ))}
                    </select>
                  )}
                </span>
                <span className="prop-key">{name}</span>
              </dt>
              <dd>
                <Value name={name} value={current} canWrite={canWrite} relativeDates={relativeDates}
                  declared={row.declared} suggestions={titles} registered={registered}
                  set={(next) => onEdit({ set: { [name]: next } })} />
                {mismatch && (
                  <span className="prop-relative" role="status">
                    {t("properties.typeMismatch", "This value is not a {kind} yet; it was left as stored.", { kind: registered ?? "" })}
                  </span>
                )}
              </dd>
              {canWrite && !row.missing && !schemaLocked && (
                <button type="button" className="icobtn prop-remove" aria-label={`Remove property ${name}`}
                  onClick={() => void onEdit({ remove: [name] })}><Icon name="x" /></button>
              )}
            </div>
            );
          })}
        </dl>
      )}
      {schemaLocked && canWrite && <p className="prop-relative" data-schema-hint>
        {t("properties.schemaInSettings", "Add or remove properties of this type in Settings → Objects.")}</p>}
      {canWrite && !adding && !schemaLocked && (
        <button type="button" className="ghost add-prop" onClick={() => setAdding(true)}>
          <Icon name="plus" />Add property
        </button>
      )}
      {canWrite && adding && !schemaLocked && (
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

/** Session memory of the in-note fold: closed until the user opens it. */
let foldOpen = false;

/**
 * The in-note properties: one quiet line, "Properties · N", closed by default
 * (finding 10). Opening it shows the card; the choice holds for the session.
 */
export function PropertiesFold({ count, children, className = "" }: { count: number; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(foldOpen);
  return <details className={`props-fold ${className}`.trim()} open={open}
    onToggle={(event) => { foldOpen = event.currentTarget.open; setOpen(foldOpen); }}>
    <summary>{propertiesSummary(count)}</summary>
    {open && children}
  </details>;
}
