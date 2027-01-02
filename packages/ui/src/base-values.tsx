import { useApart } from "./file-icon";
import { filledPattern, hasVariables, type Sample } from "./template-variables.ts";
import { VariableField, VariableRows, VariableText } from "./variable-field";
import { KnownObjects, LinkIcon, useMissing } from "./file-icon";
import { toneKey } from "./object-look.ts";
import { NewLinked, useLinkOffers, useMentions } from "./link-offers";
import { MentionRows } from "./slash-menu-view";
import { firstMention } from "./slash-menu";
import { usePaths } from "./use-paths.ts";
import { noteLink } from "./vault-paths.ts";
import { FollowLink, linksFrom } from "./follow-link.ts";
import { TagLink } from "./open-tag";
import { mediaOf, mediaRole } from "./object-media.ts";
import { typeColor } from "./type-color.ts";
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  addDays, addMonths, dateLabel, dayOf, isBlank, kindOfValue, isLink, longDay, monthDays, monthLabel, numberLabel, plainLink, todayIso,
  toneOf, weekdayLabel, type PropertyChoice, type ValueKind,
} from "./base-model.ts";
import { cellParts } from "./display-copy.ts";
import type { Json, NoteHost, ObjectType } from "./host";
import { t } from "./i18n";
import { Icon, iconFor, type IconName } from "./icons";
import { relativeDate } from "./units";
import { shownName, shownPath } from "./note-names.ts";

const MediaPicker = lazy(() => import("./media-picker").then((module) => ({ default: module.MediaPicker })));

// How one property value looks in every layout, and the control that edits it.

export const KIND_ICONS: Record<ValueKind, IconName> = {
  text: "type", number: "hash", checkbox: "tasks", date: "calendar", datetime: "calendar",
  list: "list", tags: "list", link: "link", choice: "board", file: "file",
};

/** How an option is coloured: as it was chosen in the vault, else by its name. */
export function useTone(value: string): { className: string; "data-type-color"?: string } {
  const chosen = useContext(KnownObjects).arrangement?.tones?.[toneKey(value)];
  return chosen ? { className: "bv-pill", "data-type-color": chosen } : { className: `bv-pill bv-tone-${toneOf(value)}` };
}

export function Pill({ value }: { value: string }) {
  return <span {...useTone(value)}>{value}</span>;
}

/** A value as it reads: a pill, a date, chips, links or plain text. */
export function Value({ value, kind, relative, onOpen, onUrl, stars, tags = false }: {
  /** The items are tags: each lists its notes. */
  tags?: boolean;
  /** The most stars a number property shows. */
  stars?: number;
  value: Json | undefined; kind: ValueKind; relative: boolean; onOpen: (path: string) => void; onUrl?: (url: string) => void;
}): ReactNode {
  const follow = useContext(FollowLink);
  const missing = useMissing();
  if (isBlank(value)) return null;
  if (Array.isArray(value)) {
    return <span className="bv-chips">{value.map((item, index) => typeof item === "string" && item.includes("[[")
      ? <Value key={index} value={item} kind="link" relative={relative} onOpen={onOpen} onUrl={onUrl} />
      : (tags || kind === "tags") && typeof item === "string" ? <TagLink key={index} tag={item} className="bv-chip" />
      : <span key={index} className="bv-chip">{typeof item === "object" ? JSON.stringify(item) : String(item)}</span>)}</span>;
  }
  if (typeof value === "boolean") return <span>{value ? t("common.yes", "Yes") : t("common.no", "No")}</span>;
  if (stars && typeof value === "number" && value >= 0 && value <= stars) return <Stars value={value} of={stars} />;
  if (typeof value === "number") return <span className="bv-num">{numberLabel(value)}</span>;
  if (typeof value === "object") return <span className="bv-faint">{t("bases.fields", "{count} fields", { count: Object.keys(value!).length })}</span>;
  const text = String(value);
  if (hasVariables(text)) return <VariableText text={text} />;
  if (tags) return <Value value={text.split(/[\s,]+/).filter(Boolean)} kind="tags" relative={relative} onOpen={onOpen} />;
  const parts = cellParts(text);
  if (parts.some((part) => part.kind !== "text")) {
    const alone = parts.length === 1;
    return <span className={alone ? undefined : "bv-text"}>{parts.map((part, index) => part.kind === "web"
      ? onUrl ? <button key={index} type="button" className="bv-link" title={part.target} onClick={(event) => { event.stopPropagation(); onUrl(part.target); }}>{part.text}</button>
        : <span key={index} title={part.target}>{part.text}</span>
      : part.kind === "link"
      ? <button key={index} type="button" className="bv-link base-wikilink" data-menu-link={part.path.replace(/\.md$/i, "")} {...missing(part.path)}
          onClick={(event) => { event.stopPropagation(); if (follow) follow(part.path, linksFrom(event.currentTarget), (path) => onOpen(path)); else onOpen(part.path); }}><LinkIcon target={part.path} />{part.text === part.path.replace(/\.md$/i, "") ? plainLink(`[[${part.text}]]`) : part.text}</button>
      : <span key={index}>{part.text}</span>)}</span>;
  }
  const day = dayOf(text);
  if (day) return <time dateTime={text} title={text}>{relative && text.length === 10 ? relativeDate(day, new Date()) : dateLabel(text)}</time>;
  if (onUrl && /^https?:\/\/\S+$/.test(text)) {
    return <button type="button" className="bv-link" title={text} onClick={(event) => { event.stopPropagation(); onUrl(text); }}>
      {text.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</button>;
  }
  return kind === "choice" ? <Pill value={text} /> : <span className="bv-text">{text}</span>;
}

/** A rating; half stars and other numbers in between read as the number they are. */
export function Stars({ value, of }: { value: number; of: number }) {
  if (!Number.isInteger(value)) return <span className="bv-num">{numberLabel(value)}</span>;
  return <span className="bv-stars" role="img" aria-label={t("objects.starsOf", "{value} of {of}", { value, of })}>
    {Array.from({ length: of }, (_, index) => <Icon key={index} name="star" className={index < value ? "on" : undefined} />)}</span>;
}

function StarsEditor({ of, value, onSave }: { of: number; value: Json | undefined; onSave: (value: Json) => void }) {
  const now = typeof value === "number" ? value : 0;
  return <div className="bv-menu">
    <div className="bv-stars bv-star-picker" role="group">{Array.from({ length: of }, (_, index) => <button key={index} type="button" aria-pressed={index + 1 === now}
      data-autofocus={index + 1 === (now || 1) || undefined} aria-label={t("objects.starsOf", "{value} of {of}", { value: index + 1, of })} onClick={() => onSave(index + 1)}>
      <Icon name="star" className={index < now ? "on" : undefined} /></button>)}</div>
    {!isBlank(value) && <button type="button" className="bv-item bv-faint" onClick={() => onSave(null)}>
      <Icon name="x" /><span className="bv-item-label">{t("common.clear", "Clear")}</span></button>}
  </div>;
}

/** The control for a cell: the property's kind, unless this value is of another. */
export function editorKind(kind: ValueKind, value: Json | undefined): ValueKind {
  const own = kindOfValue(value);
  if (own === null || own === kind) return kind;
  if (own === "list") return kind === "tags" ? "tags" : "list";
  if (own === "checkbox") return "checkbox";
  if (kind === "date" && own === "datetime") return "datetime";
  if (kind === "datetime" && own === "date") return "date";
  if (kind === "choice" && own === "text") return "choice";
  if ((kind === "tags" || kind === "list") && own !== "number") return kind;
  return own;
}

export const editable = (value: Json | undefined): boolean =>
  value === null || value === undefined || typeof value !== "object"
  || (Array.isArray(value) && value.every((item) => item === null || typeof item !== "object"));

/**
 * The right control for one value. Picking saves at once; what is typed
 * saves with Enter or a click outside (`flush`), and Escape drops it.
 */
export function ValueEditor({ host, choice, kind, value: current, onSave: saved, flush, variables }: {
  /** In a template a value can be filled in later: the examples say with what. */
  variables?: Sample;
  host: NoteHost; choice: PropertyChoice; kind: ValueKind; value: Json | undefined;
  /** `more` keeps the editor open (a list takes several). */
  /** Also given the value the editor was opened on. */
  onSave: (value: Json, opened: Json | undefined) => void;
  /** Set to what a click outside should do. */
  flush: { current: (() => void) | null };
}) {
  // The value may change elsewhere meanwhile; what is edited is what was there at the start.
  const [value] = useState(current);
  const onSave = (next: Json) => saved(next, value);
  const [typed, setTyped] = useState(false);
  // Several links, also where nobody said so but every entry is one.
  if (choice.many || (kind === "list" && Array.isArray(value) && value.length > 0 && value.every(isLink)))
    return <LinksField host={host} choice={choice} value={value} onSave={onSave} flush={flush} />;
  // A chosen picture is a link in the note; a link to a type of object is that.
  const role = (kind === "text" || (kind === "link" && !choice.target)) && !typed && (isBlank(value) || mediaOf(value)) ? mediaRole(choice.id) : null;
  if (role) return <Suspense fallback={<div className="media-picker" />}><MediaPicker host={host} role={role} value={value} onPick={onSave} />
    <button type="button" className="ghost media-type" onClick={() => setTyped(true)}>{t("media.typeInstead", "Type text instead")}</button></Suspense>;
  if (choice.stars && kind === "number" && (isBlank(value) || Number.isInteger(value))) return <StarsEditor of={choice.stars} value={value} onSave={onSave} />;
  if (variables && (kind === "date" || kind === "datetime")) return <div>
    <DateEditor value={hasVariables(value) ? null : value} time={kind === "datetime"} onSave={onSave} flush={flush} />
    <p className="bv-faint var-or">{t("variables.orDay", "Or the day it is made:")}</p>
    <VariableRows place="date" sample={variables} value={typeof value === "string" ? value : ""} onPick={onSave} />
  </div>;
  if (variables && kind === "text") return <TextWithVariables name={choice.name} value={value} sample={variables} onSave={onSave} flush={flush} />;
  switch (kind) {
    case "date": case "datetime": return <DateEditor value={value} time={kind === "datetime"} onSave={onSave} flush={flush} />;
    case "choice": return <ChoiceEditor name={choice.name} options={choice.values} value={isBlank(value) ? null : String(value)} onSave={onSave} />;
    case "tags": case "list": return <ListEditor name={choice.name} options={choice.values} value={value} onSave={onSave} flush={flush} />;
    case "link": return <LinkEditor host={host} name={choice.name} target={choice.target} value={value} onSave={onSave} />;
    case "checkbox":
      return <div className="bv-menu">
        <PickRow label={t("common.yes", "Yes")} on={value === true} onClick={() => onSave(true)} />
        <PickRow label={t("common.no", "No")} on={value === false} onClick={() => onSave(false)} />
      </div>;
    default: return <TextEditor host={host} name={choice.name} number={kind === "number"} options={kind === "text" ? choice.values : []} value={value} onSave={onSave} flush={flush} />;
  }
}

function PickRow({ label, on, onClick, active }: { label: ReactNode; on: boolean; onClick: () => void; active?: boolean }) {
  return <button type="button" className="bv-item" aria-pressed={on} data-active={active || undefined} onClick={onClick}>
    <span className="bv-item-label">{label}</span>{on && <Icon name="check" className="bv-item-check" />}</button>;
}

function TextWithVariables({ name, value, sample, onSave, flush }: {
  name: string; value: Json | undefined; sample: Sample; onSave: (value: Json) => void; flush: { current: (() => void) | null };
}) {
  const initial = isBlank(value) ? "" : String(value);
  const [text, setText] = useState(initial);
  const save = () => { if (text !== initial) onSave(text.trim() ? text : null); };
  flush.current = save;
  return <div className="bv-form"><VariableField label={name} value={text} place="value" sample={sample} autoFocus onChange={setText} onEnter={() => { if (text === initial) onSave(value ?? null); else save(); }} />
    {hasVariables(text) && filledPattern(text, sample) && <p className="bv-faint var-example">{t("variables.gives", "For example: {example}", { example: filledPattern(text, sample)! })}</p>}</div>;
}

function TextEditor({ host, name, number, options, value, onSave, flush }: {
  /** What other notes have here. */
  options: readonly string[];
  host: NoteHost; name: string; number: boolean; value: Json | undefined; onSave: (value: Json) => void; flush: { current: (() => void) | null };
}) {
  const initial = isBlank(value) ? "" : String(value);
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const links = useLinkOffers(number ? undefined : host, field, text, setText);
  const save = () => {
    if (done.current || text === initial) return;
    const trimmed = text.trim();
    // A number that does not read as one is not silently kept as text.
    if (number && trimmed && !Number.isFinite(Number(trimmed.replace(",", ".")))) return;
    done.current = true;
    onSave(!trimmed ? null : number ? Number(trimmed.replace(",", ".")) : text);
  };
  flush.current = save;
  const query = text === initial ? "" : text.trim().toLowerCase();
  const offered = links.open || /\n/.test(initial) ? [] : options.filter((option) => option !== text && !/\n/.test(option) && plainLink(option).toLowerCase().includes(query)).slice(0, 8);
  return <div className="bv-form" onKeyDown={offered.length ? arrows : undefined}>
    {number || !/\n/.test(initial)
      ? <input ref={field} aria-label={name} autoFocus data-autofocus value={text} inputMode={number ? "decimal" : undefined} placeholder={name}
          onFocus={(event) => event.currentTarget.select()} onChange={(event) => { setText(event.currentTarget.value); links.typed(event.currentTarget); }}
          onKeyDown={(event) => { if (!links.key(event) && event.key === "Enter") { event.preventDefault(); save(); if (text === initial) onSave(value ?? null); } }} />
      : <textarea ref={field} aria-label={name} autoFocus data-autofocus rows={5} value={text} onKeyDown={links.key} onChange={(event) => { setText(event.currentTarget.value); links.typed(event.currentTarget); }} />}
    {links.list}
    {number && text.trim() && !Number.isFinite(Number(text.trim().replace(",", ".")))
      && <p className="bv-problem" role="alert">{t("bases.notNumber", "That is not a number.")}</p>}
    {offered.length > 0 && <div className="bv-list" data-used-values>{offered.map((option) => <button key={option} type="button" className="bv-item"
      onClick={() => { done.current = true; onSave(option); }}><span className="bv-item-label">{plainLink(option)}</span></button>)}</div>}
  </div>;
}

export function ChoiceEditor({ name, options, value, onSave }: {
  name: string; options: string[]; value: string | null; onSave: (value: Json) => void;
}) {
  const [text, setText] = useState("");
  const query = text.trim().toLowerCase();
  const all = value !== null && !options.includes(value) ? [value, ...options] : options;
  const shown = all.filter((option) => option.toLowerCase().includes(query));
  const fresh = query && !all.some((option) => option.toLowerCase() === query);
  return <div className="bv-menu" onKeyDown={arrows}>
    <input data-autofocus={matchMedia("(pointer: fine)").matches || undefined} aria-label={name} value={text}
      placeholder={all.length ? t("bases.findOrAdd", "Find or add…") : t("bases.firstOption", "Type the first option…")}
      onChange={(event) => setText(event.currentTarget.value)}
      onKeyDown={(event) => { if (event.key === "Enter" && query) { event.preventDefault(); onSave(fresh ? text.trim() : all.find((option) => option.toLowerCase() === query) ?? shown[0]); } }} />
    <div className="bv-list">
      {shown.map((option) => <PickRow key={option} label={<Pill value={option} />} on={option === value}
        onClick={() => onSave(option)} />)}
      {fresh && <button type="button" className="bv-item" onClick={() => onSave(text.trim())}>
        <Icon name="plus" /><span className="bv-item-label">{t("bases.addOption", "Add “{name}”", { name: text.trim() })}</span></button>}
    </div>
    {value !== null && <button type="button" className="bv-item bv-faint" onClick={() => onSave(null)}>
      <Icon name="x" /><span className="bv-item-label">{t("common.clear", "Clear")}</span></button>}
  </div>;
}

/** Up and down move between the rows of a list, from its search field too. */
function arrows(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button"));
  const at = stops.indexOf(document.activeElement as HTMLElement);
  const next = stops[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (next) { event.preventDefault(); next.focus(); }
}

function ListEditor({ name, options, value, onSave, flush }: {
  name: string; options: string[]; value: Json | undefined; onSave: (value: Json) => void; flush: { current: (() => void) | null };
}) {
  const initial = useMemo(() => Array.isArray(value) ? value : isBlank(value) ? [] : [value as Json], []);
  const [items, setItems] = useState<Json[]>(initial);
  const [text, setText] = useState("");
  /** The entry that is being written anew. */
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const done = useRef(false);
  const edited = (): Json[] => {
    const entry = editing?.text.trim().replace(name.toLowerCase() === "tags" ? /^#/ : /^$/, "");
    if (!editing || !entry || entry === String(items[editing.index])) return items;
    return items.includes(entry) ? items.filter((_, at) => at !== editing.index) : items.map((item, at) => (at === editing.index ? entry : item));
  };
  const keep = () => { setItems(edited()); setEditing(null); };
  const add = (entry: string) => {
    const clean = entry.trim().replace(name.toLowerCase() === "tags" ? /^#/ : /^$/, "");
    if (clean && !items.includes(clean)) setItems([...items, clean]);
    setText("");
  };
  flush.current = () => {
    const last = text.trim().replace(/^#/, "");
    const now = edited();
    const next = last && !now.includes(last) ? [...now, last] : now;
    if (done.current || JSON.stringify(next) === JSON.stringify(initial)) return;
    done.current = true;
    onSave(next.length ? next : null);
  };
  const query = text.trim().toLowerCase().replace(/^#/, "");
  const shown = options.filter((option) => !items.includes(option) && plainLink(option).toLowerCase().includes(query)).slice(0, 30);
  return <div className="bv-menu" onKeyDown={arrows}>
    <div className="bv-tokens">
      {items.map((item, index) => <span key={index} className="bv-chip">{editing?.index === index
        ? <input className="chip-edit" autoFocus aria-label={t("properties.editItem", "Edit {item}", { item: String(item) })} value={editing.text}
          style={{ width: `${Math.min(30, Math.max(4, editing.text.length + 2))}ch` }}
          onFocus={(event) => event.currentTarget.select()} onChange={(event) => setEditing({ index, text: event.currentTarget.value })} onBlur={keep}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); keep(); }
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(null); }
          }} />
        // A link is chosen anew, not typed: its text would be how it is written in the file.
        : isLink(item) ? plainLink(item as string)
          : <button type="button" className="chip-text" aria-label={t("properties.editItem", "Edit {item}", { item: String(item) })} onClick={() => setEditing({ index, text: String(item) })}>{String(item)}</button>}
        <button type="button" aria-label={t("bases.removeNamed", "Remove {name}", { name: typeof item === "string" ? plainLink(item) : String(item) })}
          onClick={() => setItems(items.filter((_, at) => at !== index))}><Icon name="x" /></button></span>)}
      <input autoFocus data-autofocus aria-label={t("bases.addTo", "Add to {name}", { name })} value={text} placeholder={t("bases.add", "Add…")}
        onChange={(event) => /,$/.test(event.currentTarget.value) ? add(event.currentTarget.value.slice(0, -1)) : setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); if (text.trim()) add(text); else flush.current?.(); }
          if (event.key === "Backspace" && !text) setItems(items.slice(0, -1));
        }} />
    </div>
    <div className="bv-list">
      {shown.map((option) => <button key={option} type="button" className="bv-item" onClick={() => add(option)}>
        <span className="bv-item-label"><span className="bv-chip">{plainLink(option)}</span></span></button>)}
      {query && !options.some((option) => option.toLowerCase() === query) && <button type="button" className="bv-item" onClick={() => add(text)}>
        <Icon name="plus" /><span className="bv-item-label">{t("bases.addOption", "Add “{name}”", { name: text.trim() })}</span></button>}
    </div>
  </div>;
}

/** Finds a note, or makes the one that was typed: the menu of "@", in a window of its own. */
function NotePicker({ host, name, target, onPick, taken = [], first, onDone, onBack }: {
  host: NoteHost; name: string; target?: ObjectType; onPick: (link: string) => void;
  /** Names that are there already. */
  taken?: readonly string[];
  /** Stands above the notes while nothing is typed. */
  first?: ReactNode;
  /** Enter with nothing typed. */
  onDone?: () => void;
  /** Backspace with nothing typed. */
  onBack?: () => void;
}) {
  const [text, setText] = useState("");
  const [row, setRow] = useState<number | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // A link to a type offers that type's objects; without a folder of its own, every note.
  const folder = target && target.folder && !target.folder.includes("{{") ? `${target.folder}/` : "";
  const ask = useMemo(() => target ? { endings: [".md"], ...(folder ? { folder, direct: true } : {}) } : undefined, [!target, folder]);
  const found = useMentions(host, text, { ask, creates: !target && !!host.createNote });
  const [problem, setProblem] = useState("");
  const query = text.trim();
  const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "").toLowerCase();
  const there = new Set(taken.map((item) => item.toLowerCase()));
  const notes = found.rows.filter((each) => each.path === null || !there.has(leaf(each.path)));
  const canCreate = !!target && !!query && found.ready && !!(host.createObject ?? host.createNote) && !found.paths.some((path) => leaf(path) === query.toLowerCase());
  const rows = canCreate ? [{ path: null, name: query }, ...notes] : notes;
  const at = Math.min(row ?? firstMention(rows, query), rows.length - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [at, text]);
  const busy = useRef(false);
  // What is typed on while a link is looked up is the next name, and stays.
  const asked = useRef(Promise.resolve());
  const latest = useRef({ onPick, onDone });
  latest.current = { onPick, onDone };
  const type = (next: string) => { setText(next); setRow(null); };
  const picked = (link: string, typed: string) => { setText((now) => now === typed ? "" : now); setProblem(""); latest.current.onPick(link); };
  const create = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const made = host.createObject ? await host.createObject({ type: target!.name, title: query }) : await host.createNote!({ title: query, folder: "" });
      picked(await noteLink(host, made.path), text);
    } catch (error) {
      setProblem((error as { message?: string } | null)?.message ?? t("bases.noteFailed", "The note could not be created."));
    } finally { busy.current = false; }
  };
  const choose = (index: number) => {
    const chosen = rows[index];
    if (!chosen) return;
    if (chosen.path !== null) {
      const { path } = chosen;
      type("");
      asked.current = asked.current.then(async () => picked(await noteLink(host, path), ""));
    } else if (target) asked.current = asked.current.then(create);
    else setMaking(chosen.name);
  };
  return <>
    <input ref={field} autoFocus data-autofocus aria-label={name} value={text} placeholder={target ? t("objects.findOrCreate", "Find or add…") : t("bases.findNote", "Find a note…")}
      onChange={(event) => type(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Backspace" && !text) onBack?.();
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && rows.length) {
          event.preventDefault();
          event.stopPropagation();
          setRow((at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (!query && row === null && onDone) void asked.current.then(() => latest.current.onDone?.());
        else choose(at);
      }} />
    {!query && first}
    <div className="mention-list" ref={list} role="listbox" aria-label={t("objects.linkOffers", "Notes to link to")} data-mention-list>
      <MentionRows rows={rows} paths={found.paths} selected={at} type={target?.name} onHover={setRow} onPick={choose} />
      {query && found.ready && !rows.some((each) => each.path !== null) && !canCreate && <p className="slash-empty">{t("mention.none", "No matching note.")}</p>}
    </div>
    {making !== null && field.current && <NewLinked host={host} name={making} at={field.current.getBoundingClientRect()} onDone={(link) => { setMaking(null); if (link) picked(link, text); }} />}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
  </>;
}

export function LinkEditor({ host, name, target, value, onSave }: { host: NoteHost; name: string; target?: ObjectType; value: Json | undefined; onSave: (value: Json) => void }) {
  return <div className="bv-menu" onKeyDown={arrows}>
    <NotePicker host={host} name={name} target={target} onPick={onSave}
      first={!isBlank(value) && <PickRow label={plainLink(String(value))} on onClick={() => onSave(value!)} />} />
    {!isBlank(value) && <button type="button" className="bv-item bv-faint" onClick={() => onSave(null)}>
      <Icon name="x" /><span className="bv-item-label">{t("common.clear", "Clear")}</span></button>}
  </div>;
}

/** Several links: each can go, another one is found or made. What is there and is no link stays as it is written. */
export function LinksEditor({ host, name, target, items, onChange, onDone }: {
  host: NoteHost; name: string; target?: ObjectType; items: Json[]; onChange: (items: Json[]) => void; onDone?: () => void;
}) {
  const shown = (item: Json) => typeof item === "string" ? plainLink(item) : String(item);
  // Two picked in a row both count, also before the first is drawn.
  const now = useRef(items);
  now.current = items;
  const change = (next: Json[]) => { now.current = next; onChange(next); };
  return <div className="bv-menu" data-links onKeyDown={arrows}>
    {items.length > 0 && <div className="bv-tokens" role="group" aria-label={name}>
      {items.map((item, index) => <span key={index} className="bv-chip">{shown(item)}
        <button type="button" aria-label={t("bases.removeNamed", "Remove {name}", { name: shown(item) })}
          onClick={() => onChange(items.filter((_, at) => at !== index))}><Icon name="x" /></button></span>)}</div>}
    <NotePicker host={host} name={t("bases.addTo", "Add to {name}", { name })} target={target} taken={items.map(shown)} onDone={onDone}
      onBack={() => { if (now.current.length) change(now.current.slice(0, -1)); }}
      onPick={(link) => { if (!now.current.includes(link)) change([...now.current, link]); }} />
    {onDone && <div className="bv-done"><button type="button" className="secondary" onClick={onDone}>{t("common.done", "Done")}</button></div>}
  </div>;
}

function LinksField({ host, choice, value, onSave, flush }: {
  host: NoteHost; choice: PropertyChoice; value: Json | undefined; onSave: (value: Json) => void; flush: { current: (() => void) | null };
}) {
  const initial = useMemo<Json[]>(() => Array.isArray(value) ? value : isBlank(value) ? [] : [value as Json], []); // eslint-disable-line react-hooks/exhaustive-deps
  const [items, setItems] = useState(initial);
  const now = useRef(initial);
  const done = useRef(false);
  const save = () => { if (done.current) return; done.current = true; onSave(now.current.length ? now.current : null); };
  flush.current = () => { if (now.current !== initial) save(); };
  // An object still being made when the window closes is saved when it is there.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  const change = (next: Json[]) => {
    now.current = next;
    if (open.current && !done.current) setItems(next); else onSave(next.length ? next : null);
  };
  return <LinksEditor host={host} name={choice.name} target={choice.target} items={items} onChange={change} onDone={save} />;
}

function DateEditor({ value, time, onSave, flush }: {
  value: Json | undefined; time: boolean; onSave: (value: Json) => void; flush: { current: (() => void) | null };
}) {
  const today = todayIso();
  const day = dayOf(value);
  const clock = typeof value === "string" && value.length > 10 ? value.slice(10) : "";
  const [month, setMonth] = useState(day ?? today);
  const [typed, setTyped] = useState(typeof value === "string" ? value.slice(0, time ? 16 : 10) : "");
  const initial = useRef(typed);
  const done = useRef(false);
  // Moving the day keeps the time the value had.
  const pick = (next: string) => { done.current = true; onSave(next + (time ? clock || "T09:00:00" : "")); };
  const save = () => {
    if (done.current || typed === initial.current) return;
    done.current = true;
    onSave(!typed ? null : time && typed.length === 16 ? `${typed}:00` : typed);
  };
  flush.current = save;
  return <div className="bv-date">
    <input type={time ? "datetime-local" : "date"} data-autofocus={matchMedia("(pointer: fine)").matches || undefined} aria-label={t("bases.date", "Date")} value={typed}
      onChange={(event) => { setTyped(event.currentTarget.value); if (dayOf(event.currentTarget.value)) setMonth(event.currentTarget.value.slice(0, 10)); }}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />
    <div className="bv-quick">
      <button type="button" className="secondary" onClick={() => pick(today)}>{t("bases.pickToday", "Today")}</button>
      <button type="button" className="secondary" onClick={() => pick(addDays(today, 1))}>{t("bases.pickTomorrow", "Tomorrow")}</button>
      <button type="button" className="secondary" onClick={() => pick(addDays(today, 7))}>{t("bases.pickWeek", "In a week")}</button>
      {day && <button type="button" className="ghost" onClick={() => { done.current = true; onSave(null); }}>{t("common.clear", "Clear")}</button>}
    </div>
    <div className="bv-month-head">
      <button type="button" className="icobtn bv-prev" aria-label={t("bases.prevMonth", "Previous month")} onClick={() => setMonth(addMonths(month, -1))}><Icon name="chevron" /></button>
      <strong>{monthLabel(month)}</strong>
      <button type="button" className="icobtn" aria-label={t("bases.nextMonth", "Next month")} onClick={() => setMonth(addMonths(month, 1))}><Icon name="chevron" /></button>
    </div>
    <div className="bv-month">
      {monthDays(month).slice(0, 7).map((item) => <span key={item} className="bv-dow">{weekdayLabel(item).slice(0, 2)}</span>)}
      {monthDays(month).map((item) => <button key={item} type="button" aria-label={longDay(item)} aria-pressed={item === day}
        data-out={item.slice(0, 7) !== month.slice(0, 7) || undefined} data-today={item === today || undefined}
        onClick={() => pick(item)}>{Number(item.slice(8))}</button>)}
    </div>
  </div>;
}
