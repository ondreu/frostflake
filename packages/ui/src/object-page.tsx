import { FileIcon } from "./file-icon";
import { typeColor } from "./type-color.ts";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { someRows } from "./base-rows.ts";
import "./bases.css";
import "./object-page.css";
import { isBlank, kindOfValue, type PropertyChoice, type ValueKind } from "./base-model.ts";
import { boxOf, MenuItem, Popover } from "./base-popover";
import { editable, editorKind, KIND_ICONS, Value } from "./base-values";
import { ValuePopover } from "./value-popover";
import { errorMessage, type Json, type NoteHost, type ObjectType, type Properties, type PropertyEdit } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { isTagsKey } from "./open-tag";
import { incoming, objectName, linksTo, linkTo, lookOf, moreLinks, pluralWord, propertyChoice, propertyLabel, typePlural, typeWord, type Linked, type Mention, type Relation } from "./object-props.ts";
import { declaredRows, selectCreatedTitle } from "./objects-model";
import type { MediaChoice } from "./add-property";
import type { Said } from "./said";
import type { Sample } from "./template-variables.ts";
import { createUntitled } from "./new-untitled.ts";
import { pathsOf } from "./vault-paths.ts";
import { fileFilter } from "./file-bases.ts";
import { isKindType } from "./file-kind-type.ts";

// What an object's page shows around its text: its properties in one quiet
// column under the title, and what links to it below the text.

const AddProperty = lazy(() => import("./add-property").then((module) => ({ default: module.AddProperty })));
const PropertyWindow = lazy(() => import("./type-editor").then((module) => ({ default: module.PropertyWindow })));

const FOLD_KEY = "pkm-object-properties";
const folded = () => { try { return localStorage.getItem(FOLD_KEY) === "closed"; } catch { return false; } };

/** Names the app keeps for itself; they are not details of the object. */
const OWN = new Set(["type", "frostflake"]);

const NONE: Record<string, string[]> = {};
/** What the type's other objects have in each property, asked for once somebody edits one. */
function useUsedValues(host: NoteHost, of: ObjectType, wanted: boolean): Record<string, string[]> {
  const [used, setUsed] = useState<{ type: string; values: Record<string, string[]> } | null>(null);
  const type = of.name;
  const filter = isKindType(of) ? fileFilter(of.files) : `type == ${JSON.stringify(type)}`;
  const there = used?.type === type;
  useEffect(() => {
    if (!wanted || there) return;
    const stop = new AbortController();
    const source = `filters: ${JSON.stringify(filter)}\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n`;
    someRows(host, null, 1, { properties: true }, { source, signal: stop.signal }).then((result) => {
      if (!stop.signal.aborted) setUsed({ type, values: Object.fromEntries(result.properties.map((one) => [one.id.replace(/^note\./, ""), one.values])) });
    }, () => {});
    return () => stop.abort();
  }, [host, type, filter, wanted, there]);
  return there ? used!.values : NONE;
}

type Open = { at: Box } & ({ kind: "value" | "menu"; id: string } | { kind: "property"; key: string } | { kind: "add" });

export function ObjectProperties({ host, type, types, properties, shownAbove, propertyTypes, canWrite, relativeDates, media, pictures = true, variables, bare = false, only, onEdit, onOpen, onTypeChanged }: {
  /** The note is a template: its values may be filled in later. */
  variables?: Sample;
  /** A cover or a picture for this note. */
  media: MediaChoice;
  /** False for a file with no place for a cover above its title. */
  pictures?: boolean;
  /** The view around it has its own way to open and close them: no heading here, and nothing is folded. */
  bare?: boolean;
  /** Which rows to show; what is left out has its place elsewhere, and so has adding one. */
  only?: (key: string, value: Json | undefined) => boolean;
  /** The cover and the picture, which stand above the title, and the tags under it. */
  shownAbove?: ReadonlySet<string>;
  host: NoteHost; type: ObjectType; types: ObjectType[]; properties: Properties;
  propertyTypes: Record<string, string>;
  canWrite: boolean; relativeDates: boolean;
  onEdit: (edit: PropertyEdit) => Promise<unknown>;
  onOpen: (path: string) => void;
  /** A property was added to, changed in or removed from every object of the type. */
  onTypeChanged?: (said: Said) => void;
}) {
  const phone = useIsMobile();
  const [fold, setClosed] = useState(folded);
  const closed = fold && !bare;
  const [open, setOpen] = useState<Open | null>(null);
  const used = useUsedValues(host, type, open?.kind === "value");
  const all = declaredRows(type, properties.properties ?? []).filter((row) => !OWN.has(row.key) && !shownAbove?.has(row.key) && (!only || only(row.key, row.value)));
  const rows = all.map((row) => {
    const choice: PropertyChoice = row.declared ? propertyChoice(row.declared, types, ["text", "list"].includes(lookOf(row.declared)) ? used[row.key] : undefined)
      : { id: `note.${row.key}`, name: propertyLabel(row.key), kind: (registered(propertyTypes[row.key]) ?? kindOfValue(row.value) ?? "text"), values: [] };
    return { ...row, choice, icon: choice.icon ? iconFor(choice.icon) : KIND_ICONS[choice.kind] };
  });
  /** A day's page of a vault made before the type had a date: shown like the others, not part of the type. */
  const ownKey = (key: string) => types.find((item) => item.name === type.name)?.properties.some((property) => property.key === key) ?? true;
  const extras = rows.filter((row) => !row.declared);
  const canShape = canWrite && !!onTypeChanged && !!host.previewSchemaChange && !!host.applySchemaChange;
  const label = t("objects.properties", "Properties");
  const row = open && open.kind !== "property" && open.kind !== "add" ? rows.find((item) => item.key === open.id) : undefined;
  const close = () => setOpen(null);
  // An emptied property leaves the note, as in a table; one of the type is still offered. The core takes no null for a kind.
  const save = (key: string, value: Json) => onEdit(isBlank(value) ? { remove: [key] } : { set: { [key]: value } });

  const render = (item: (typeof rows)[number]) => {
    const { key, value, choice } = item;
    const edits = canWrite && editable(value);
    const box = choice.kind === "checkbox" && (isBlank(value) || typeof value === "boolean");
    return <div className="obj-row" key={key} data-key={key} data-kind={choice.kind}>
      {canWrite ? <button type="button" className="obj-label" aria-haspopup="dialog" title={t("objects.propertyMenu", "Change the property {name}", { name: choice.name })}
        onClick={(event) => setOpen({ kind: "menu", id: key, at: boxOf(event.currentTarget) })}><Icon name={item.icon} /><span>{choice.name}</span></button>
        : <span className="obj-label"><Icon name={item.icon} /><span>{choice.name}</span></span>}
      {box ? <span className="obj-value"><input type="checkbox" className="prop-check" checked={value === true} disabled={!canWrite} aria-label={choice.name}
        onChange={(event) => void save(key, event.currentTarget.checked)} /></span>
        : <div className="obj-value" {...(edits ? { role: "button", tabIndex: 0, "data-edit": true, "aria-label": t("objects.editValue", "Edit {name}", { name: choice.name }),
          onClick: (event: React.MouseEvent<HTMLElement>) => { if (!(event.target as HTMLElement).closest(".bv-link, .tag-open")) setOpen({ kind: "value", id: key, at: boxOf(event.currentTarget) }); },
          onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
            if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            setOpen({ kind: "value", id: key, at: boxOf(event.currentTarget) });
          } } : {})}>
          {isBlank(value) ? edits && <span className="obj-empty-value">{choice.kind === "date" ? t("objects.addDate", "Add a date") : t("common.add", "Add")}</span>
            : <Value value={value} kind={editorKind(choice.kind, value)} tags={isTagsKey(key)} stars={choice.stars} relative={relativeDates} onOpen={onOpen} onUrl={(url) => void host.openUrl(url)} />}</div>}
    </div>;
  };

  return <section className="obj-props-page" aria-label={label} data-object-properties={closed ? "closed" : "open"}>
    {!bare && <div className="obj-fold">
      <button type="button" aria-expanded={!closed} onClick={() => { const next = !closed; setClosed(next); try { localStorage.setItem(FOLD_KEY, next ? "closed" : "open"); } catch { /* not kept */ } }}>
        <Icon name="chevron" />{label}{closed && <span className="bv-count">{rows.length}</span>}</button>
      {canWrite && <button type="button" className="obj-add" data-add-property aria-haspopup="dialog" aria-expanded={open?.kind === "add"}
        onClick={(event) => setOpen({ kind: "add", at: boxOf(event.currentTarget) })}><Icon name="plus" />{t("properties.add", "Add property")}</button>}
    </div>}
    {!closed && <div className="obj-rows">
      {rows.filter((item) => item.declared).map(render)}
      {(!bare || isKindType(type)) && extras.length > 0 && <p className="obj-extra">{t("objects.extras", "Only here")}</p>}
      {extras.map(render)}
      {bare && !only && canWrite && <button type="button" className="obj-add" data-add-property aria-haspopup="dialog" aria-expanded={open?.kind === "add"}
        onClick={(event) => setOpen({ kind: "add", at: boxOf(event.currentTarget) })}><Icon name="plus" />{t("properties.add", "Add property")}</button>}
      {properties.error && <p className="bv-problem" role="alert">{t("objects.unreadable", "Some details could not be read, so they are shown as they are written.")}</p>}
    </div>}
    {open?.kind === "value" && row && <ValuePopover key={row.key} host={host} choice={row.choice} value={row.value} at={open.at} title variables={variables}
      onSave={(value) => save(row.key, value)} onDone={() => setOpen((now) => now === open ? null : now)} />}
    {open?.kind === "menu" && row && <Popover label={row.choice.name} title={phone ? row.choice.name : undefined} anchor={open.at} sheet={phone} onClose={close}><div className="bv-menu">
      {row.declared && canShape && ownKey(row.key) && <MenuItem icon="gear" label={t("objects.editProperty", "Edit the property…")} detail={t("objects.inAll", "In all {types}", { types: pluralWord(type) })} onClick={() => setOpen({ kind: "property", key: row.key, at: open.at })} />}
      {editable(row.value) && <MenuItem icon="type" label={t("objects.changeValue", "Change what is here")} onClick={() => setOpen({ kind: "value", id: row.key, at: open.at })} />}
      {row.declared && !isBlank(row.value) && <MenuItem icon="x" label={t("common.clear", "Clear")} onClick={() => { close(); void save(row.key, null); }} />}
      {!row.declared && <MenuItem icon="trash" danger label={t("objects.removeExtra", "Remove from this {type}", { type: typeWord(type) })} onClick={() => { close(); void onEdit({ remove: [row.key] }); }} />}
    </div></Popover>}
    {open?.kind === "add" && <Suspense fallback={null}><AddProperty at={open.at} media={media} pictures={pictures} properties={properties.properties ?? []} type={type} types={types} onEdit={onEdit} onClose={close}
      onTypeChanged={canShape ? (said) => { close(); onTypeChanged!(said); } : undefined} /></Suspense>}
    {open?.kind === "property" && <Suspense fallback={null}><PropertyWindow host={host} types={types} type={type} propertyKey={open.key} at={open.at}
      onClose={close} onChanged={(said) => { close(); onTypeChanged!(said); }} /></Suspense>}
  </section>;
}

function registered(word: string | undefined): ValueKind | null {
  return word === "multitext" ? "list" : word && ["text", "number", "date", "datetime", "checkbox", "list", "tags"].includes(word) ? word as ValueKind : null;
}

/** What points at this object: books by this person, a person's projects, and every other mention. */
export function ObjectLinks({ host, path, type, types, refresh, canWrite, onOpen, onStatus }: {
  host: NoteHost; path: string; type: ObjectType; types: ObjectType[]; refresh: unknown; canWrite: boolean;
  onOpen: (path: string) => void; onStatus: (text: string) => void;
}) {
  const [found, setFound] = useState<{ path: string; relations: Relation[]; mentions: Linked } | null>(null);
  const [again, setAgain] = useState(0);
  const [menu, setMenu] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const phone = useIsMobile();
  const possible = useMemo(() => incoming(type, types).filter(({ property }) => property.target), [type, types]);
  useEffect(() => {
    const stop = new AbortController();
    // The text comes first: this reads other notes once the page has settled.
    const timer = setTimeout(() => {
      linksTo(host, path, type, types, stop.signal).then(
        (links) => { if (!stop.signal.aborted) setFound({ path, ...links }); }, () => { if (!stop.signal.aborted) setFound(null); });
    }, 80);
    return () => { stop.abort(); clearTimeout(timer); };
  }, [host, path, type, types, refresh, again]);
  if (!found || found.path !== path) return null;

  async function create(relation: { type: ObjectType; property: { key: string } }) {
    if (busy || !host.createObject) return;
    setBusy(true);
    try {
      const same = await pathsOf(host, { names: [objectName(path)] });
      const { receipt: made, title } = await createUntitled(host, relation.type, { properties: { [relation.property.key]: linkTo(path, same) } });
      selectCreatedTitle(title, document, window, (fn) => { requestAnimationFrame(fn); });
      onOpen(made.path);
    } catch (problem) { onStatus(errorMessage(problem)); } finally { setBusy(false); }
  }
  /** `index` of a relation, or null for the mentions. */
  async function more(index: number | null) {
    const next = index === null ? await moreLinks(host, found!.mentions, false) : await moreLinks(host, found!.relations[index], true);
    if (!next) { setAgain((count) => count + 1); return; }
    setFound((now) => now && now.path === path ? index === null ? { ...now, mentions: next } : { ...now, relations: now.relations.map((item, at) => at === index ? next as Relation : item) } : now);
  }
  const moreButton = (linked: Linked, index: number | null) => linked.count > linked.items.length
    && <button type="button" className="ghost obj-link-new" data-more-links onClick={() => void more(index).catch((problem) => onStatus(errorMessage(problem)))}>{t("common.showMore", "Show more")}</button>;
  const creates = canWrite && !!host.createObject;
  const filled = found.relations.filter((relation) => relation.count > 0);
  const empty = possible.filter((item) => !filled.some((relation) => relation.type.name === item.type.name && relation.property.key === item.property.key));
  const shared = (relation: { type: ObjectType }) => possible.filter((item) => item.type.name === relation.type.name).length > 1;
  const heading = (relation: Relation) => shared(relation) || possible.length > 1 || relation.count > 0
    ? `${typePlural(relation.type)} · ${propertyLabel(relation.property.key)}` : typePlural(relation.type);
  const row = (item: Mention, detail: React.ReactNode) => <li key={item.path}><button type="button" data-linked={item.path} data-note-path={item.path} onClick={() => onOpen(item.path)}><FileIcon path={item.path} /><span className="obj-name">{item.name}</span>{detail}</button></li>;
  if (!filled.length && !found.mentions.count && !(creates && empty.length)) return null;
  return <section className="obj-links" aria-label={t("objects.linked", "Linked")}>
    {filled.map((relation) => <div key={`${relation.type.name}:${relation.property.key}`} data-relation={`${relation.type.name}:${relation.property.key}`}>
      <h3><Icon name={iconFor(relation.type.icon)} color={typeColor(relation.type)} />{heading(relation)}<span className="bv-count">{relation.count}</span>
        {creates && <button type="button" className="icobtn" disabled={busy} aria-label={t("objects.newType", "New {type}", { type: relation.type.name })} title={t("objects.newType", "New {type}", { type: relation.type.name })} onClick={() => void create(relation)}><Icon name="plus" /></button>}</h3>
      <ul>{relation.items.map((item) => row(item, <Value value={item.note} kind="choice" relative={false} onOpen={onOpen} />))}</ul>{moreButton(relation, found.relations.indexOf(relation))}</div>)}
    {found.mentions.count > 0 && <div data-relation="mentions"><h3><Icon name="link" />{t("objects.mentionedIn", "Mentioned in")}<span className="bv-count">{found.mentions.count}</span></h3>
      <ul>{found.mentions.items.map((item) => row(item, <small>{item.type}</small>))}</ul>{moreButton(found.mentions, null)}</div>}
    {creates && empty.length > 0 && <button type="button" className="ghost obj-link-new" disabled={busy} aria-haspopup={empty.length > 1 ? "dialog" : undefined}
      onClick={(event) => { if (empty.length === 1) void create(empty[0]); else setMenu(boxOf(event.currentTarget)); }}>
      <Icon name="plus" />{empty.length === 1 ? t("objects.newLinked", "New {type} linked here", { type: typeWord(empty[0].type) }) : t("objects.newLinkedAny", "New object linked here")}</button>}
    {menu && <Popover label={t("objects.newLinkedAny", "New object linked here")} title={phone ? t("objects.newLinkedAny", "New object linked here") : undefined} anchor={menu} sheet={phone} onClose={() => setMenu(null)}><div className="bv-menu">
      {empty.map((item) => <MenuItem key={`${item.type.name}:${item.property.key}`} icon={iconFor(item.type.icon)} iconColor={typeColor(item.type)} label={t("objects.newType", "New {type}", { type: item.type.name })} detail={propertyLabel(item.property.key)}
        onClick={() => { setMenu(null); void create(item); }} />)}</div></Popover>}
  </section>;
}
