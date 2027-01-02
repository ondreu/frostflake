import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import "./bases.css";
import { cellParts } from "./display-copy.ts";
import { isBlank, type PropertyChoice } from "./base-model.ts";
import { editorKind, Value as ShownValue } from "./base-values";
import { useLinkOffers } from "./link-offers";
import { ValuePopover } from "./value-popover";
import { useIsMobile } from "./mobile";
import { propertyChoice } from "./object-props.ts";
import { dateTime } from "./date-format.ts";
import type { Json, NoteHost, ObjectType, PathAsk, Properties, PropertyEdit } from "./host";
import { declaredRows, linkAsks, linkTitles, linkValueTitle, type DeclaredRow } from "./objects-model";
import { t } from "./i18n";
import { TagLink } from "./open-tag";
import { Icon, iconFor } from "./icons";
import { hasVariables, type Sample } from "./template-variables.ts";
import { VariableField, VariableText } from "./variable-field";
import { propertyIcon, propertiesSummary } from "./property-icon";
import { usePendingList } from "./pending-list.ts";
import type { MediaChoice } from "./add-property";
import { boxOf } from "./base-popover";
import type { Box } from "./menu-anchor.ts";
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

const AddProperty = lazy(() => import("./add-property").then((module) => ({ default: module.AddProperty })));

type Props = {
  /** Properties of its own may be added and removed, also where the types own them: the file has no type. */
  free?: boolean;
  /** Left out for a file with no place for a cover above its title. */
  pictures?: boolean;
  properties: Properties;
  /** What the file says; `properties` also holds what a daily note says by its name. */
  stored?: Properties["properties"];
  host?: NoteHost;
  /** A cover or a picture for this note. */
  media?: MediaChoice;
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
  /** Opens what a value links to: a note, or an address of the web. */
  onOpen?: (path: string) => void;
  onUrl?: (url: string) => void;
  /** Registry conflicts naming this note's declared type, if any. */
  typeConflicts?: string[];
  /** Which properties to show; what is left out has its place elsewhere, and so has adding one. */
  only?: (key: string, value: Json | undefined) => boolean;
  /** The note is a template: its values may hold variables, shown with these examples. */
  variables?: Sample;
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
function TextField({ label, value, type = "text", onCommit, host }: {
  /** Of a text: "@" and "[[" offer the notes to link to. */
  host?: NoteHost;
  label: string; value: string; type?: "text" | "number" | "date"; onCommit: (value: string) => Promise<boolean>;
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
  /** The file refused the last value: it stays in the field, and leaving the field tries again. */
  const [refused, setRefused] = useState(false);
  const send = (next: string) => {
    const before = shown.current;
    if (next === before) { setRefused(false); return; }
    shown.current = next;
    void onCommit(next).catch(() => false).then((saved) => {
      if (saved === false && shown.current === next) shown.current = before;
      setRefused(saved === false);
    });
  };
  const commit = () => {
    if (links.asking()) return;
    typing.current = false;
    links.close();
    send(draft);
  };
  const field = useRef<HTMLInputElement>(null);
  const links = useLinkOffers(type === "text" ? host : undefined, field, draft, setDraft);
  const input = (
    <input ref={field} className="prop-input" aria-label={label} type={type} value={draft} aria-invalid={refused || undefined} data-unsaved={refused ? "" : undefined}
      onChange={(event) => {
        typing.current = true;
        setDraft(event.currentTarget.value);
        links.typed(event.currentTarget);
        if (type === "date" && event.currentTarget.value) send(event.currentTarget.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (links.key(event)) return;
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        if (event.key === "Escape") {
          event.preventDefault();
          typing.current = false;
          setRefused(false);
          setDraft(shown.current);
        }
      }} />
  );
  return type === "text" && host ? <span className="prop-text">{input}{links.list}</span> : input;
}

function ListField({ label, items, tags, canWrite, onCommit }: {
  label: string; items: string[]; tags: boolean; canWrite: boolean; onCommit: (items: string[]) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");
  const [refused, setRefused] = useState(false);
  /** The item that is being written anew, and its text so far. */
  const [editing, setEditing] = useState<{ index: number; item: string; text: string } | null>(null);
  const { base, send, remove, add: addAll } = usePendingList(items, onCommit);
  const keep = () => {
    if (!editing) return;
    const { index, item } = editing;
    const text = editing.text.trim().replace(tags ? /^#/ : /^$/, "");
    setEditing(null);
    const list = base();
    // The list may have changed meanwhile: the item is looked for, never a place in it.
    const at = list[index] === item ? index : list.indexOf(item);
    if (!text || text === item || at < 0) return;
    void send(list.includes(text) ? list.filter((_, i) => i !== at) : list.map((each, i) => (i === at ? text : each))).then((saved) => {
      if (!saved) setEditing((now) => now ?? { index: at, item, text });
    });
  };
  const add = () => {
    const values = draft.split(",").map((item) => item.trim().replace(tags ? /^#/ : /^$/, "")).filter(Boolean);
    const typed = draft;
    setDraft("");
    setRefused(false);
    // What the file refused is in the field again, unless something else is by now.
    void addAll(values).then((saved) => {
      if (saved) return;
      setDraft((now) => now || typed);
      setRefused(true);
    });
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
          {editing?.index === index && editing.item === item
            ? <input className="chip-input chip-edit" autoFocus aria-label={t("properties.editItem", "Edit {item}", { item })} value={editing.text}
              style={{ width: `${Math.min(40, Math.max(4, editing.text.length + 2))}ch` }}
              onFocus={(event) => event.currentTarget.select()} onChange={(event) => setEditing({ ...editing, text: event.currentTarget.value })} onBlur={keep}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") { event.preventDefault(); keep(); }
                if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(null); }
              }} />
            : tags ? <TagLink tag={item} className="u-tag-name" />
              : canWrite ? <button type="button" className="chip-text" aria-label={t("properties.editItem", "Edit {item}", { item })} onClick={() => setEditing({ index, item, text: item })}>{item}</button>
                : item}
          {canWrite && (
            <button type="button" className="chip-x" aria-label={`Remove ${item} from ${label}`}
              onClick={() => remove(item)}><Icon name="x" /></button>
          )}
        </span>
      ))}
      {canWrite && (
        <input className="chip-input" aria-label={`Add to ${label}`} placeholder={tags ? "Add tag" : "Add"} aria-invalid={refused || undefined} data-unsaved={refused ? "" : undefined}
          value={draft} onChange={(event) => { setDraft(event.currentTarget.value); if (!event.currentTarget.value) setRefused(false); }} onKeyDown={key} onBlur={add} />
      )}
    </span>
  );
}

/** A value that has a link in it: shown as the link, never as it is written. */
const hasLink = (value: Json): boolean => Array.isArray(value) ? value.some(hasLink)
  : typeof value === "string" && (/^https?:\/\/\S+$/i.test(value) || cellParts(value).some((part) => part.kind !== "text"));
const isMoment = (value: Json): boolean => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value);

/** A value as it reads; a click beside its links opens the editor for it. */
function Cell({ host, name, value, choice, canWrite, relativeDates, set, onOpen, onUrl }: {
  host?: NoteHost; name: string; value: Json; choice: PropertyChoice; canWrite: boolean; relativeDates: boolean; set: (value: Json) => Promise<boolean>;
  onOpen?: (path: string) => void; onUrl?: (url: string) => void;
}) {
  const [at, setAt] = useState<Box | null>(null);
  const edits = canWrite && !!host;
  const kind = editorKind(choice.kind, value);
  return <>
    <div className="prop-cell" {...(edits ? { role: "button", tabIndex: 0, "data-edit": true, "aria-label": t("objects.editValue", "Edit {name}", { name }),
      onClick: (event: MouseEvent<HTMLElement>) => { if (!(event.target as HTMLElement).closest(".bv-link, .tag-open")) setAt(boxOf(event.currentTarget)); },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        setAt(boxOf(event.currentTarget));
      } } : {})}>
      {isBlank(value) ? edits && <span className="prop-relative">{t("common.add", "Add")}</span>
        : <ShownValue value={value} kind={kind} relative={relativeDates} onOpen={onOpen ?? (() => {})} onUrl={onUrl} />}</div>
    {at && <ValuePopover host={host!} choice={choice.name === name ? choice : { ...choice, name }} value={value} at={at} title onSave={set} onDone={() => setAt(null)} />}
  </>;
}

function VariableValue({ name, value, sample, place, set }: { name: string; value: string; sample: Sample; place: "date" | "value"; set: (value: Json) => Promise<boolean> }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => { if (text !== value) void set(text); };
  return <VariableField label={name} value={text} place={place} sample={sample} onChange={setText} onEnter={save} onBlur={save} />;
}

/** How a value shows and edits, by its type. */
function Value({ name, value, canWrite, relativeDates, set, declared, suggestions, registered, variables, host, types, onOpen, onUrl }: {
  variables?: Sample; host?: NoteHost; types: readonly ObjectType[]; onOpen?: (path: string) => void; onUrl?: (url: string) => void;
  name: string; value: Json; canWrite: boolean; relativeDates: boolean; set: (value: Json) => Promise<boolean>;
  declared?: DeclaredRow["declared"]; suggestions?: string[]; registered?: string;
}): ReactNode {
  const tags = /^tags?$/i.test(name);
  // In a template: text and dates may be filled in when it is used.
  if (variables && hasVariables(value)) {
    return canWrite ? <VariableValue name={name} value={String(value)} sample={variables} place={(declared?.kind ?? registered) === "date" ? "date" : "value"} set={set} /> : <VariableText text={String(value)} />;
  }
  const cell = (kind: PropertyChoice["kind"]) => <Cell host={host} name={name} value={value} canWrite={canWrite} relativeDates={relativeDates} set={set} onOpen={onOpen} onUrl={onUrl}
    choice={declared ? propertyChoice(declared, types) : { id: `note.${name}`, name, kind, values: [] }} />;
  if (declared?.kind !== "link" && (hasLink(value) || (isMoment(value) && !declared?.auto)) && !(tags && !Array.isArray(value)))
    return cell(Array.isArray(value) ? "list" : isMoment(value) ? "datetime" : "text");
  if (declared?.kind === "link" && !canWrite) return cell("link");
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
      // A day field cannot show a moment, it would look empty. The app's own dates are only shown.
      const at = /^\d{4}-\d{2}-\d{2}[T ]\d/.test(current) ? Date.parse(current) : NaN;
      if (declared.auto) return <span className="prop-moment" title={current}>{Number.isNaN(at) ? current || "–" : dateTime(at)}</span>;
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
      const { target } = declared;
      const names = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string" && item.trim() !== "");
      const broken = !!target && suggestions !== undefined && names.some((item) => !suggestions.includes(linkValueTitle(item)));
      return (
        <span>
          {cell("link")}
          {broken && <span className="prop-relative" role="status">{
            t("properties.noSuchLink", "No such {target} note yet.", { target })
          }</span>}
        </span>
      );
    }
    return <TextField host={host} label={name} value={text(value)} onCommit={(next) => set(next)} />;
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
    return <TextField host={host} label={name} value={text(value)} onCommit={(next) => set(next)} />;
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
  return <TextField host={host} label={name} value={text(value)} onCommit={(next) => set(next)} />;
}

export function PropertiesCard({ properties, canWrite, relativeDates, onEdit, declaredType, types = [], paths, loadPaths, unknownType, propertyTypes, onSetPropertyType, typeConflicts, media, onOpen, onUrl, variables, host, stored, free = false, pictures, only }: Props) {
  // In an object notebook a type owns its keys: values are edited here, keys
  // are added, renamed and removed only in Settings → Objects.
  const schemaLocked = useNotebook() === "objects" && !free;
  const [adding, setAdding] = useState<Box | null>(null);
  const list = properties.properties;
  const [loadedPaths, setLoadedPaths] = useState<string[] | null>(paths ?? null);
  useEffect(() => { if (paths) setLoadedPaths(paths); }, [paths]);
  // The names that are written in, so that one of many objects is not taken for missing.
  const asks = JSON.stringify((declaredType?.properties ?? []).filter((property) => property.kind === "link").flatMap((property) => {
    const value = list?.find(([key]) => key === property.key)?.[1];
    return linkAsks(types, property, (Array.isArray(value) ? value : [value]).flatMap((item) => typeof item === "string" && item.trim() ? [linkValueTitle(item)] : []));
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

  const rows = declaredRows(declaredType, list).filter((row) => !only || only(row.key, row.value));
  return (
    <div className="u-props-card">
      {!only && typeConflicts && typeConflicts.length > 0 && (
        <p className="prop-relative" role="status">
          {t("properties.typeConflicts", "Type conflict: {conflicts}", { conflicts: typeConflicts.join("; ") })}
        </p>
      )}
      {!only && unknownType && (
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
                  host={host} types={types} onOpen={onOpen} onUrl={onUrl} declared={row.declared} suggestions={titles} registered={registered} variables={variables}
                  set={(next) => onEdit({ set: { [name]: next } })} />
                {mismatch && (
                  <span className="prop-relative" role="status">
                    {t("properties.typeMismatch", "This value is not a {kind} yet; it was left as stored.", { kind: registered ?? "" })}
                  </span>
                )}
              </dd>
              {canWrite && !row.missing && !schemaLocked && (!stored || stored.some(([key]) => key === name)) && (
                <button type="button" className="icobtn prop-remove" aria-label={`Remove property ${name}`}
                  onClick={() => void onEdit({ remove: [name] })}><Icon name="x" /></button>
              )}
            </div>
            );
          })}
        </dl>
      )}
      {schemaLocked && !only && canWrite && <p className="prop-relative" data-schema-hint>
        {t("properties.schemaInSettings", "Add or remove properties of this type in Settings → Objects.")}</p>}
      {canWrite && media && !only && (
        <button type="button" className="ghost add-prop" aria-haspopup="dialog" aria-expanded={adding !== null} onClick={(event) => setAdding(boxOf(event.currentTarget))}>
          <Icon name="plus" />{t("properties.add", "Add property")}
        </button>
      )}
      {canWrite && media && adding && <Suspense fallback={null}><AddProperty at={adding} media={media} pictures={pictures} properties={list} type={declaredType} onEdit={onEdit} free={!schemaLocked}
        onClose={() => setAdding(null)} /></Suspense>}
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
