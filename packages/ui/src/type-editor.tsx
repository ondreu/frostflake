import { reordered, useReorder } from "./reorder.ts";
import { KnownObjects } from "./file-icon";
import { FILE_KINDS, inOrder, kindLook, PLAIN, renamedRow, toneKey, typeId, withLook, withTone } from "./object-look.ts";
import { createFileTemplate, FILE_TEMPLATES, isTemplated, ownTemplate, templatesOfKind, type TemplatedKind } from "./file-templates";
import { isKindType } from "./file-kind-type.ts";
import { useKindType } from "./use-kind-type.ts";
import { fileKindLabel, objectFileTitle, operationProblem, propertyKeyProblem, type FileKind } from "./object-shell-model.ts";
import { TYPE_COLORS, typeColor, type TypeColor } from "./type-color.ts";
import { lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import "./type-editor.css";
import { isBlank, type ValueKind } from "./base-model.ts";
import { boxOf, MenuItem, Popover } from "./base-popover";
import { nameFrom, sampleNow } from "./template-variables.ts";
import { VariableField } from "./variable-field";
import { placeholderTitle } from "./new-untitled.ts";
import { useTone, Value, ValueEditor } from "./base-values";
import { mediaPropertyFor, type MediaRole } from "./object-media.ts";
import { DATE_KEYS, missingDates, undated, type Moves } from "./bulk-model.ts";
import { errorMessage } from "./host";
import { useFound } from "./use-paths";
import type { BulkChange, Json, NoteHost, ObjectProperty, ObjectType, SchemaChange, SchemaChangePlan } from "./host";
import { t } from "./i18n";
import { AllowSeveral, KindTiles } from "./kind-tiles";
import { Icon, iconFor, PLAIN_ICONS, TYPE_ICONS } from "./icons";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { Toast, type Said } from "./said";
import {
  changedObjects, changeSentence, countOf, draftOf, draftShape, LOOK_ICONS, LOOKS, lookLabel, lookOf, lostValues, objectName, templatesOf, pluralWord, presetValue, withMany, withPreset, propertyChanges, propertyChoice, propertyDetail,
  propertyKey, propertyLabel, typePlural, typeWord, type LostValue, type PropertyDraft, type PropertyLook, isDayOf, withOwnDay,
} from "./object-props.ts";
import { DEFAULT_FILE_NAME, pluralOf } from "./objects-model";
import { applyChanges, typeUsage, updateType, type Usage } from "./type-changes.ts";

const ReadyTypes = lazy(() => import("./type-ready").then((module) => ({ default: module.ReadyTypes })));
const AddDates = lazy(() => import("./bulk-change").then((module) => ({ default: module.AddDates })));
const FillMedia = lazy(() => import("./bulk-change").then((module) => ({ default: module.FillMedia })));
const SplitType = lazy(() => import("./bulk-change").then((module) => ({ default: module.SplitType })));
const MergeTypes = lazy(() => import("./bulk-change").then((module) => ({ default: module.MergeTypes })));

// Editing a type of object: its name, icon, properties and templates. The
// overview, an object's page and Settings all open the same panel. A change
// goes through the host's checked preview and apply, says what it did, and
// can be undone. Every object of a type, templates too, has the same
// properties.

/** The counts behind "2 books" and "used in 4 notes"; read again when something changed. */
function useUsage(host: NoteHost, type: ObjectType | undefined, version: number): Usage | null {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    if (!type) return;
    let live = true;
    typeUsage(host, type).then((next) => { if (live) setUsage(next); }, () => { if (live) setUsage(null); });
    return () => { live = false; };
  }, [host, type, version]);
  return usage;
}

function Colors({ value, onPick }: { value?: string; onPick: (color: TypeColor | null) => void }) {
  return <div className="type-colors" role="group" aria-label={t("objects.color", "Colour")}>
    <button type="button" className="ghost" aria-pressed={!value} onClick={() => onPick(null)}>{t("objects.colorAuto", "Auto")}</button>
    {TYPE_COLORS.map((item) => <button key={item} type="button" className="type-color" data-type-color={item} aria-label={COLOR_NAMES[item]} title={COLOR_NAMES[item]}
      aria-pressed={item === value} onClick={() => onPick(item)} />)}</div>;
}

/** The dot before an option: its colour, and where another one is chosen. */
function OptionColor({ name, disabled }: { name: string; disabled?: boolean }) {
  const { arrangement, arrange } = useContext(KnownObjects);
  const [at, setAt] = useState<Box | null>(null);
  const mobile = useIsMobile();
  const tone = useTone(name || "?");
  const label = t("objects.optionColor", "Colour of {name}", { name: name || t("objects.newOption", "the new option") });
  return <><button type="button" className="type-dot" data-option-color={name} aria-label={label} title={label} aria-haspopup="dialog" disabled={disabled || !arrange || !name.trim()} onClick={(event) => setAt(boxOf(event.currentTarget))}><i {...tone} aria-hidden="true" /></button>
    {at && <Popover label={label} title={label} anchor={at} sheet={mobile} onClose={() => setAt(null)}>
      <Colors value={arrangement?.tones?.[toneKey(name)]} onPick={(color) => { setAt(null); arrange!((now) => withTone(now, name, color)); }} />
      <p className="bv-faint">{t("objects.optionColorHint", "An option of this name has the same colour everywhere.")}</p></Popover>}</>;
}

/** Without `color` the app picks one, which `auto` is. */
function IconPicker({ value, color, auto, disabled, own, onPick, onColor }: {
  /** An icon only this one has, offered first. */
  own?: string;
  value: string; color?: string; auto: TypeColor; disabled?: boolean; onPick: (icon: string) => void; onColor: (color: TypeColor | null) => void;
}) {
  const [at, setAt] = useState<Box | null>(null);
  const mobile = useIsMobile();
  const label = t("objects.iconAndColor", "Icon and colour");
  const chosen = TYPE_COLORS.find((item) => item === color);
  return <>
    <button type="button" className="type-icon" data-type-color={chosen ?? auto} aria-label={label} title={label} aria-haspopup="dialog" disabled={disabled} onClick={(event) => setAt(boxOf(event.currentTarget))}>
      <Icon name={iconFor(value)} /><Icon name="chevron" className="bv-caret" /></button>
    {at && <Popover label={label} title={label} anchor={at} sheet={mobile} onClose={() => setAt(null)}>
      <Colors value={chosen} onPick={(next) => { setAt(null); if (next !== (chosen ?? null)) onColor(next); }} />
      <div className="type-icons">{(own ? [iconFor(own), ...TYPE_ICONS.filter((icon) => icon !== own)] : TYPE_ICONS).map((icon) => <button key={icon} type="button" className="icobtn" aria-label={icon} aria-pressed={icon === value}
        data-autofocus={icon === value || undefined} onClick={() => { setAt(null); onPick(icon); }}><Icon name={icon} /></button>)}</div>
    </Popover>}
  </>;
}
const COLOR_NAMES: Record<TypeColor, string> = {
  blue: t("color.blue", "Blue"), teal: t("color.teal", "Teal"), green: t("color.green", "Green"), amber: t("color.amber", "Amber"),
  orange: t("color.orange", "Orange"), rose: t("color.rose", "Rose"), violet: t("color.violet", "Violet"), gray: t("color.gray", "Gray"),
};

const Grip = () => <span className="type-grip" aria-hidden="true" />;

function LookSelect({ value, types, target, disabled, onChange }: {
  value: PropertyLook; target: string; types: readonly ObjectType[]; disabled?: boolean; onChange: (look: PropertyLook, target: string) => void;
}) {
  return <span className="type-look"><Icon name={LOOK_ICONS[value]} />
    <select aria-label={t("objects.kind", "Kind")} value={value === "link" ? `link:${target}` : value} disabled={disabled} onChange={(event) => {
      const [look, to] = event.currentTarget.value.split(/:(.*)/s);
      onChange(look as PropertyLook, to ?? target);
    }}>
      {LOOKS.filter(({ look }) => look !== "link").map(({ look }) => <option key={look} value={look}>{lookLabel(look)}</option>)}
      <optgroup label={t("objects.linkGroup", "Link to")}><option value="link:">{t("objects.anyNote", "Anything")}</option>{types.map((type) => <option key={type.name} value={`link:${type.name}`}>{type.name}</option>)}</optgroup>
    </select></span>;
}

/** One property of a type: its name, kind, options and the value a new object starts with. */
export function PropertyForm({ host, types, type, property, usage, onSave, onRemove, onMove }: {
  host: NoteHost; types: readonly ObjectType[]; type: ObjectType;
  /** Null adds a new one. */
  property: ObjectProperty | null;
  usage: Usage | null;
  /** Resolves to a sentence when refused. */
  onSave: (changes: SchemaChange[]) => Promise<string>;
  onRemove?: () => void;
  onMove?: (before: string | null) => void;
}) {
  const { arrange } = useContext(KnownObjects);
  const [draft, setDraft] = useState<PropertyDraft>(() => draftOf(property, types));
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [presetAt, setPresetAt] = useState<Box | null>(null);
  const flush = useRef<(() => void) | null>(null);
  const mobile = useIsMobile();
  const change = (next: Partial<PropertyDraft>) => { setProblem(""); setDraft({ ...draft, ...next }); };
  const options = useReorder(draft.options.length, (from, to) => change({ options: reordered(draft.options, from, to) }));
  const changes = propertyChanges(property, draft);
  const starts = presetValue(draft);
  const total = usage?.total ?? 0;
  const used = (name: string | null) => name === null || !property ? 0 : usage?.options.get(property.key)?.get(name) ?? 0;
  const values = { count: countOf(total, type) };
  const kept = property?.choices?.filter((name) => used(name) > 0 && !draft.options.some((option) => option.from === name)) ?? [];
  const renamed = draft.options.filter((option) => option.from && option.name.trim() && option.name.trim() !== option.from && used(option.from));
  const effects = [
    !property ? t("objects.effectAdd", "Every {type} gets it, the {count} you have too.", { type: typeWord(type), ...values }) : "",
    changes.some((item) => item.action === "rename") ? t("objects.effectRename", "It gets the new name in {count}.", values) : "",
    ...renamed.map((option) => t("objects.effectOption", "“{from}” becomes “{to}” in {count}.", { from: option.from!, to: option.name.trim(), count: countOf(used(option.from), type) })),
    kept.length ? t("objects.effectKept", "{count} keep “{options}” until you change them.", { count: countOf(kept.reduce((sum, name) => sum + used(name), 0), type), options: kept.join("”, “") }) : "",
    property && (lookOf(property) !== draft.look || (draft.look === "link" && draft.many !== !!property.many)) && (usage?.filled.get(property.key) ?? 0) > 0
      ? t("objects.effectKind", "What is written in {count} stays as it is.", { count: countOf(usage!.filled.get(property.key)!, type) }) : "",
  ].filter(Boolean);
  const index = property ? type.properties.findIndex((item) => item.key === property.key) : -1;
  const choice = { ...propertyChoice(draftShape(draft, property?.key ?? "new"), types), name: draft.label || t("objects.startsWith", "Starts with") };

  async function save() {
    const key = propertyKey(draft.label);
    const others = type.properties.filter((item) => item.key !== property?.key).map((item) => item.key);
    const taken = others.some((other) => propertyLabel(other).toLowerCase() === propertyLabel(key).toLowerCase());
    const early = taken ? t("objects.opPropertyExists", "This type already has that property. Nothing was changed.")
      : !property || changes.some((item) => item.action === "rename") ? propertyKeyProblem(key, others, t) : "";
    if (early) { setProblem(early); return; }
    setBusy(true);
    const refused = await onSave(changes);
    if (refused) { setProblem(refused); setBusy(false); return; }
    for (const change of changes) if (change.action === "rename_choice") arrange?.((now) => {
      const [from, to] = [now.tones?.[toneKey(change.from)], now.tones?.[toneKey(change.to)]];
      return change.swap ? withTone(withTone(now, change.to, from ?? null), change.from, to ?? null) : from && !to ? withTone(now, change.to, from) : now;
    });
  }

  // A date the app keeps has no kind, options or first value to set.
  const day = !!property && isDayOf(type, property.key);
  if (property?.auto || day) return <div className="bv-form type-form" data-auto-property={property!.key}>
    <p>{day ? t("objects.autoDay", "Frostflake writes the day the note is about here, in every daily note.")
      : property!.key === "created" ? t("objects.autoCreated", "Frostflake writes this once, when you make a new {type}.", { type: typeWord(type) })
      : t("objects.autoUpdated", "Frostflake writes this when you, or AI for you, edit a {type}: once per sitting, with the edit itself.", { type: typeWord(type) })}</p>
    <div className="type-foot">
      {onMove && <>
        <button type="button" className="icobtn type-up" disabled={index <= 0} aria-label={t("objects.moveUp", "Move up")} title={t("objects.moveUp", "Move up")} onClick={() => onMove(type.properties[index - 1].key)}><Icon name="chevron" /></button>
        <button type="button" className="icobtn type-down" disabled={index >= type.properties.length - 1} aria-label={t("objects.moveDown", "Move down")} title={t("objects.moveDown", "Move down")} onClick={() => onMove(type.properties[index + 2]?.key ?? null)}><Icon name="chevron" /></button></>}
      {onRemove && !day && <button type="button" className="ghost type-remove" data-autofocus data-property-remove onClick={onRemove}><Icon name="trash" />{t("objects.removeFrom", "Remove from {types}…", { types: pluralWord(type) })}</button>}</div></div>;

  return <form className="bv-form type-form" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
    <label>{t("objects.propertyName", "Name")}
      <input autoFocus={!property} data-autofocus value={draft.label} disabled={busy} data-property-name placeholder={t("objects.propertyExample", "For example Genre")}
        onChange={(event) => change({ label: event.currentTarget.value })} /></label>
    <KindTiles kinds={LOOKS.map(({ look }) => ({ id: look, icon: LOOK_ICONS[look], label: lookLabel(look) }))} value={draft.look} disabled={busy}
      onPick={(look) => change({ look, ...(look === draft.look ? {} : { preset: null }) })} />
    {draft.look === "link" && <><div className="type-line"><span>{t("objects.linkGroup", "Link to")}</span>
        <select aria-label={t("objects.linkGroup", "Link to")} value={draft.target} disabled={busy} onChange={(event) => change({ target: event.currentTarget.value, preset: null })}>
          <option value="">{t("objects.anyNote", "Anything")}</option>{types.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}</select></div>
      <AllowSeveral value={draft.many} disabled={busy} onChange={(many) => change(withMany(draft, many))} /></>}
    {draft.look === "stars" && <div className="type-line"><span>{t("objects.starCount", "Out of")}</span>
      <select aria-label={t("objects.starCount", "Out of")} value={draft.stars} onChange={(event) => change({ stars: Number(event.currentTarget.value) })}>
        {[3, 4, 5, 6, 7, 8, 9, 10].map((count) => <option key={count}>{count}</option>)}</select></div>}
    {draft.look === "choice" && <fieldset className="type-options"><legend>{t("objects.options", "Options")}</legend>
      <ul>{draft.options.map((option, at) => <li key={option.from ?? `new-${at}`} {...options(at)}>
        <Grip /><OptionColor name={option.name} disabled={busy} />
        <input value={option.name} disabled={busy} aria-label={t("objects.optionName", "Option {number}", { number: at + 1 })} autoFocus={option.from === null && !option.name}
          onChange={(event) => { const name = event.currentTarget.value; change({ options: draft.options.map((item, other) => other === at ? { ...item, name } : item) }); }}
          onKeyDown={(event) => { if (event.key === "Enter" && option.name.trim()) { event.preventDefault(); change({ options: [...draft.options, { from: null, name: "" }] }); } }} />
        {used(option.from) > 0 && <span className="bv-faint">{used(option.from)}</span>}
        <button type="button" className="icobtn" aria-label={t("objects.optionRemove", "Remove the option {name}", { name: option.name })} disabled={busy}
          onClick={() => change({ options: draft.options.filter((_, other) => other !== at) })}><Icon name="x" /></button></li>)}</ul>
      <button type="button" className="ghost type-add" disabled={busy} onClick={() => change({ options: [...draft.options, { from: null, name: "" }] })}><Icon name="plus" />{t("objects.optionAdd", "Add an option")}</button>
    </fieldset>}
    <div className="type-line"><span>{t("objects.presetFor", "A new {type} starts with", { type: typeWord(type) })}</span>
      <button type="button" className="ghost type-preset" disabled={busy} onClick={(event) => setPresetAt(boxOf(event.currentTarget))}>
        {isBlank(starts) ? t("objects.presetNone", "Nothing") : <Value value={starts} kind={choice.kind} stars={choice.stars} relative={false} onOpen={() => {}} />}</button></div>
    {effects.length > 0 && <p className="bv-faint" data-effect>{effects.join(" ")}</p>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    <div className="type-foot">
      {property && onMove && <>
        <button type="button" className="icobtn type-up" disabled={busy || index <= 0} aria-label={t("objects.moveUp", "Move up")} title={t("objects.moveUp", "Move up")}
          onClick={() => onMove(type.properties[index - 1].key)}><Icon name="chevron" /></button>
        <button type="button" className="icobtn type-down" disabled={busy || index >= type.properties.length - 1} aria-label={t("objects.moveDown", "Move down")} title={t("objects.moveDown", "Move down")}
          onClick={() => onMove(type.properties[index + 2]?.key ?? null)}><Icon name="chevron" /></button></>}
      {property && onRemove && <button type="button" className="ghost type-remove" data-property-remove disabled={busy} onClick={onRemove}><Icon name="trash" />{t("objects.removeFrom", "Remove from {types}…", { types: pluralWord(type) })}</button>}
      <span className="grow" />
      <button type="submit" className="primary" data-property-save disabled={busy || !draft.label.trim() || changes.length === 0}>{property ? t("common.save", "Save") : t("common.add", "Add")}</button>
    </div>
    {presetAt && <Popover label={choice.name} title={choice.name} anchor={presetAt} sheet={mobile} onClose={() => { const keep = flush.current; flush.current = null; setPresetAt(null); keep?.(); }} onDismiss={() => setPresetAt(null)}>
      <ValueEditor host={host} choice={choice} kind={choice.kind as ValueKind} value={starts} flush={flush} variables={sampleNow(type.name, placeholderTitle(type))} onSave={(preset: Json) => { setPresetAt(null); change(withPreset(draft, preset)); }} /></Popover>}
  </form>;
}

const SHOWN = 6;

/** What is lost when a property goes, before it goes: which objects have something there, and what. */
function RemoveProperty({ host, type, property, onClose, onRemoved }: {
  host: NoteHost; type: ObjectType; property: ObjectProperty; onClose: () => void; onRemoved: (said: Said) => void;
}) {
  const mobile = useIsMobile();
  const [plan, setPlan] = useState<SchemaChangePlan | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const name = propertyLabel(property.key);
  const change: SchemaChange = { action: "remove", key: property.key };
  useEffect(() => {
    let live = true;
    host.previewSchemaChange!(type.name, change).then((next) => { if (live) setPlan(next); }, (failure) => { if (live) setProblem(operationProblem(failure, t)); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const lost: LostValue[] = plan ? lostValues(type, plan) : [];
  const title = t("objects.removeTitle", "Remove {name} from all {types}?", { name, types: pluralWord(type) });
  return <Popover label={title} title={title} sheet={mobile} onClose={onClose}>
    <div className="bv-form type-lost">
      {!plan && !problem && <p role="status" className="bv-faint">{t("objects.checking", "Checking what is written there…")}</p>}
      {plan && (lost.length === 0
        ? <p data-lost="0">{t("objects.lostNone", "Nothing is written there, so nothing is lost. It goes from every {type} and from the templates.", { type: typeWord(type) })}</p>
        : <>
          <p data-lost={lost.length}><strong>{t("objects.lostSome", "By removing {name} you lose this in {count}:", { name, count: countOf(lost.length, type) })}</strong></p>
          <ul>{(all ? lost : lost.slice(0, SHOWN)).map((item) => <li key={item.path} data-lost-path={item.path}><span>{item.name}</span><span className="bv-faint">{item.value}</span></li>)}</ul>
          {lost.length > SHOWN && !all && <button type="button" className="ghost type-add" onClick={() => setAll(true)}>{t("objects.lostMore", "Show {count} more", { count: lost.length - SHOWN })}</button>}
          <p className="bv-faint">{t("objects.lostRest", "It goes from every {type} and from the templates. The text of your notes stays. You can undo it right after.", { type: typeWord(type) })}</p>
        </>)}
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <div className="type-foot"><span className="grow" />
        <button type="button" className="ghost" data-autofocus onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        <button type="button" className="danger" data-remove-confirm disabled={!plan || busy} onClick={() => {
          setBusy(true);
          setProblem("");
          applyChanges(host, type.name, [change], plan!).then(({ undo }) => onRemoved({ text: changeSentence(type, change, lost.length), undo }),
            (failure) => { setProblem(operationProblem(failure, t)); setBusy(false); });
        }}>{lost.length ? t("objects.removeLose", "Remove and lose {count}", { count: lost.length === 1 ? t("objects.oneValue", "1 value") : t("objects.values", "{count} values", { count: lost.length }) }) : t("objects.remove", "Remove")}</button></div>
    </div>
  </Popover>;
}

async function changeProperty(host: NoteHost, type: ObjectType, changes: SchemaChange[], onChanged: (said: Said) => void): Promise<string> {
  try {
    const { undo, plans } = await applyChanges(host, type.name, changes);
    const main = changes.length === 1 ? changes[0] : changes.find((item) => item.action === "rename") ?? changes[0];
    onChanged({ text: changeSentence(type, main, changedObjects(type, plans[changes.indexOf(main)])), undo });
    return "";
  } catch (failure) { return operationProblem(failure, t); }
}

/** The form of a new property of the type, for a window that offers other things too. */
export function NewTypeProperty({ host, types, type, onChanged }: { host: NoteHost; types: readonly ObjectType[]; type: ObjectType; onChanged: (said: Said) => void }) {
  const usage = useUsage(host, type, 0);
  return <PropertyForm host={host} types={types} type={type} property={null} usage={usage} onSave={(changes) => changeProperty(host, type, changes, onChanged)} />;
}

/** The property window over whatever opened it: the type panel or an object's page. */
export function PropertyWindow({ host, types, type, propertyKey: key, at, onClose, onChanged }: {
  host: NoteHost; types: readonly ObjectType[]; type: ObjectType;
  /** Null adds a property. */
  propertyKey: string | null;
  at?: Box; onClose: () => void; onChanged: (said: Said) => void;
}) {
  const mobile = useIsMobile();
  const usage = useUsage(host, type, 0);
  const [removing, setRemoving] = useState(false);
  const property = key === null ? null : withOwnDay(type).properties.find((item) => item.key === key) ?? null;
  const named = !!property && type.properties.includes(property);
  const title = property ? propertyLabel(property.key) : t("objects.addProperty", "Add a property");
  if (key !== null && !property) return null;
  if (removing) return <RemoveProperty host={host} type={type} property={property!} onClose={onClose} onRemoved={onChanged} />;
  const run = (changes: SchemaChange[]) => changeProperty(host, type, changes, onChanged);
  return <Popover label={title} title={title} anchor={at} sheet={mobile} onClose={onClose}>
    <PropertyForm host={host} types={types} type={type} property={property} usage={usage} onSave={run} onRemove={named ? () => setRemoving(true) : undefined}
      onMove={named ? (before) => void run([{ action: "move", key: property!.key, ...(before ? { before } : {}) }]) : undefined} />
  </Popover>;
}

/** Everything about one type, in one place. */
export function TypePanel({ host, types, type, canWrite, refresh, onChanged, onRenamed, onRemoved, onMoved, onOpen }: {
  host: NoteHost; types: readonly ObjectType[]; type: ObjectType; canWrite: boolean; refresh: number;
  /** Something about the type changed: read it again. */
  onChanged: () => void;
  /** Runs before the panel reads the type again: its overview has moved. */
  onRenamed?: (from: string, to: string) => void | Promise<void>;
  onRemoved?: (said: Said) => void;
  /** Objects are at other paths, before anything is read again. */
  onMoved?: (moves: Moves) => void;
  /** Opens a template, or the overview of the type this one became. */
  onOpen: (path: string) => void;
}) {
  const [said, setSaid] = useState<Said | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ key: string | null; at: Box } | null>(null);
  const [asking, setAsking] = useState<"template" | "remove" | "dates" | MediaRole | "split" | "merge" | null>(null);
  const [name, setName] = useState(type.name);
  const [plural, setPlural] = useState(typePlural(type));
  const [pattern, setPattern] = useState(type.file_name);
  const [version, setVersion] = useState(0);
  const mobile = useIsMobile();
  const usage = useUsage(host, type, refresh + version);
  const usable = canWrite && !!host.previewSchemaChange && !!host.applySchemaChange;
  const bulk = usable && !isKindType(type) && !!host.previewBulkChange && type.name !== "File" && type.name !== "Inbox item";
  useEffect(() => { setName(type.name); setPlural(typePlural(type)); setPattern(type.file_name); }, [type.name, type.plural, type.file_name]);
  useEffect(() => { setProblem(""); setEditing(null); }, [type.name]);
  /** The cover and picture its template gives to every new object. */
  const [media, setMedia] = useState<{ type: string; found: Partial<Record<MediaRole, { key: string; value: string | null }>> }>({ type: "", found: {} });
  useEffect(() => {
    if (!bulk) return;
    let live = true;
    void host.readNote(type.template).then(({ source }) => host.properties(source)).then(({ properties }) => {
      if (live) setMedia({ type: type.name, found: Object.fromEntries((["cover", "picture"] as const).flatMap((role) => {
        const item = mediaPropertyFor(role, properties ?? [], type.properties);
        return item ? [[role, { key: item.key, value: typeof item.value === "string" && item.value.trim() ? item.value : null }]] : [];
      })) });
    }).catch(() => {});
    return () => { live = false; };
  }, [host, type, bulk, version, refresh]);
  const given = media.type === type.name ? media.found : {};
  const changed = useCallback((next: Said) => { setEditing(null); setSaid(next); setVersion((count) => count + 1); onChanged(); }, [onChanged]);

  async function run(work: () => Promise<Said>, then: (said: Said) => void = changed) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try { then(await work()); } catch (failure) { setProblem(operationProblem(failure, t)); } finally { setBusy(false); }
  }
  const move = (from: number, to: number) => void run(async () => {
    const { key } = type.properties[from];
    const rest = reordered(type.properties, from, to);
    const change: SchemaChange = { action: "move", key, ...(rest[to + 1] ? { before: rest[to + 1].key } : {}) };
    return { text: changeSentence(type, change, 0), ...(await applyChanges(host, type.name, [change])) };
  });
  const rows = useReorder(type.properties.length, move);
  const total = usage?.total ?? 0;
  const renaming = name.trim() !== type.name || plural.trim() !== typePlural(type);
  /** A person who only retypes the name gets a matching plural. */
  const retype = (next: string) => {
    if (plural === typePlural(type) || plural === pluralOf(name)) setPlural(next.trim() === type.name ? typePlural(type) : pluralOf(next));
    setName(next);
  };
  /** What new objects of the type start from; its own template needs no name. */
  const makeDefault = async (path: string): Promise<Said> => {
    const change: BulkChange = { action: "default_template", name: type.name, template: path === type.template ? null : path };
    const { id } = await host.applyBulkChange!(change, (await host.previewBulkChange!(change)).id);
    return { text: t("objects.didDefault", "A new {type} now starts from {template}.", { type: typeWord(type), template: objectName(path) }), undo: async () => { await host.undoBulkChange!(id); } };
  };
  const setField = (fields: { icon?: string; color?: string | null; file_name?: string }, text: string) => run(async () => {
    const before = { ...(fields.icon ? { icon: type.icon } : {}), ...(fields.color !== undefined ? { color: type.color ?? null } : {}), ...(fields.file_name ? { file_name: type.file_name } : {}) };
    await updateType(host, type, fields);
    return { text, undo: async () => {
      const now = (await host.objectTypes!()).types.find((item) => item.name === type.name);
      if (now) await updateType(host, now, before);
    } };
  });

  /** The Files row has the look, and its name and its place are the app's. */
  const builtIn = type.name === "File" || isKindType(type);
  const shown = withOwnDay(type);
  /** The dates the app keeps of a file stand after its own properties, the day of a daily note before them. */
  const own = (index: number) => index >= 0 && index < type.properties.length;
  const added = Math.max(0, shown.properties.indexOf(type.properties[0]));
  const templates = templatesOf(type);
  const sample = sampleNow(type.name, placeholderTitle(type));
  return <section className="type-panel" aria-label={t("objects.editType", "Edit type")} data-type-panel={type.name}>
    {!builtIn && <form className="type-head" onSubmit={(event) => {
      event.preventDefault();
      if (!renaming || !name.trim() || !plural.trim()) return;
      const change: SchemaChange = { action: "rename_type", to: name.trim(), plural: plural.trim() };
      void run(async () => {
        const { undo } = await applyChanges(host, type.name, [change]);
        const text = change.to === type.name ? t("objects.didPlural", "Several are now called {name}.", { name: change.plural }) : changeSentence(type, change, total);
        return { text, undo: async () => { await undo(); if (change.to !== type.name || change.plural !== typePlural(type)) await onRenamed?.(change.to, type.name); } };
      }, (next) => { void Promise.resolve(onRenamed?.(type.name, change.to)).finally(() => changed(next)); });
    }}>
      <IconPicker value={type.icon} color={type.color} auto={typeColor({ ...type, color: undefined })} disabled={!usable || busy}
        onColor={(color) => void setField({ color }, t("objects.didColor", "The colour is changed."))}
        onPick={(icon) => { if (icon !== type.icon) void setField({ icon }, t("objects.didIcon", "The icon is changed.")); }} />
      <label>{t("objects.oneName", "Name")}<input value={name} disabled={!usable || busy} data-type-name onChange={(event) => retype(event.currentTarget.value)} /></label>
      <label>{t("objects.manyName", "Several")}<input value={plural} disabled={!usable || busy} data-type-plural onChange={(event) => setPlural(event.currentTarget.value)} /></label>
      {renaming && <div className="type-rename"><span className="bv-faint" data-effect>{t("objects.effectRenameType", "Changes {count}, their overview and the links between types.", { count: countOf(total, type) })}</span>
        <button type="button" className="ghost" onClick={() => { setName(type.name); setPlural(typePlural(type)); }}>{t("common.cancel", "Cancel")}</button>
        <button type="submit" className="primary" data-type-rename disabled={busy || !name.trim() || !plural.trim()}>{t("objects.renameType", "Rename")}</button></div>}
    </form>}

    <h3>{t("objects.properties", "Properties")}</h3>
    <ul className="type-rows" aria-label={t("objects.schemaList", "{type} properties", { type: type.name })}>
      {shown.properties.map((property, at) => {
        const index = at - added;
        const target = property.target ? types.find((item) => item.name === property.target) : undefined;
        return <li key={property.key} data-property={property.key} {...(usable && !mobile && own(index) ? rows(index) : {})}>
          {usable && !mobile && (own(index) ? <Grip /> : <span className="type-grip" data-fixed aria-hidden="true" />)}
          <button type="button" disabled={!usable || busy} title={mobile ? undefined : t("objects.reorderHint", "Drag, or press Alt and an arrow, to move it")}
            onClick={(event) => setEditing({ key: property.key, at: boxOf(event.currentTarget) })}>
            <Icon name={target ? iconFor(target.icon) : LOOK_ICONS[lookOf(property)]} color={target && typeColor(target)} /><span>{propertyLabel(property.key)}</span><small>{propertyDetail(property, type)}</small><Icon name="chevron" /></button></li>;
      })}
    </ul>
    {shown.properties.length === 0 && <p className="bv-faint">{t("objects.noProperties", "No properties yet.")}</p>}
    {usable && <button type="button" className="ghost type-add" data-add-property disabled={busy} onClick={(event) => setEditing({ key: null, at: boxOf(event.currentTarget) })}><Icon name="plus" />{t("objects.addProperty", "Add a property")}</button>}

    {bulk && (["cover", "picture"] as const).map((role) => given[role] && <button key={role} type="button" className="ghost type-add" data-fill={role} disabled={busy} onClick={() => setAsking(role)}><Icon name="image" />{
      role === "cover" ? t("bulk.coverOpen", "Cover for all {types}…", { types: pluralWord(type) }) : t("bulk.pictureOpen", "Picture for all {types}…", { types: pluralWord(type) })}</button>)}
    {bulk && missingDates(type).length > 0 && <button type="button" className="ghost type-add" data-add-dates disabled={busy} onClick={() => setAsking("dates")}><Icon name="calendar" />{t("bulk.datesOpen", "Add dates kept by Frostflake…")}</button>}

    {isKindType(type) ? <KindTemplates key={type.files} kind={type.files} canWrite={canWrite} host={host} refresh={refresh} onChanged={onChanged} onOpen={onOpen} /> : <>
    <h3>{t("objects.templates", "Templates")}</h3>
    <ul className="type-rows">
      {templates.map((path, index) => <li key={path}><button type="button" data-template={path} onClick={() => onOpen(path)}><Icon name="file" /><span>{objectName(path)}</span>
        {index === 0 && <small>{t("objects.defaultTemplate", "Default")}</small>}{(index === 0 || !bulk) && <Icon name="chevron" />}</button>
        {index > 0 && bulk && <button type="button" className="type-side" data-make-default={path} disabled={busy} onClick={() => void run(() => makeDefault(path))}>{t("objects.makeDefault", "Make default")}</button>}</li>)}
    </ul>
    {templates.length > 1 && <p className="bv-faint">{t("objects.templatesHint", "A new {type} starts from the default one. You can choose another when you make it.", { type: typeWord(type) })}</p>}
    {usable && host.createTypeTemplate && <button type="button" className="ghost type-add" data-add-template disabled={busy} onClick={() => setAsking("template")}><Icon name="plus" />{t("objects.addTemplate", "Add a template")}</button>}</>}

    {usable && !builtIn && <details className="type-more"><summary>{t("common.more", "More")}</summary>
      {host.updateObjectType && <form onSubmit={(event) => { event.preventDefault(); if (pattern.trim() !== type.file_name) void setField({ file_name: pattern.trim() || DEFAULT_FILE_NAME }, t("objects.didPattern", "New {types} are named this way from now on.", { types: pluralWord(type) })); }}>
        <div className="type-pattern"><span>{t("objects.pattern", "Name of a new {type}", { type: typeWord(type) })}</span>
          <VariableField label={t("objects.pattern", "Name of a new {type}", { type: typeWord(type) })} value={pattern} place="name" sample={sample} disabled={busy} onChange={setPattern} /></div>
        <p className="bv-faint var-example" data-pattern-example>{nameFrom(pattern.trim() || DEFAULT_FILE_NAME, sample) ? t("variables.gives", "For example: {example}", { example: nameFrom(pattern.trim() || DEFAULT_FILE_NAME, sample)! }) : t("objects.patternEmpty", "Add some text or a variable that gives a name.")}</p>
        {pattern.trim() !== type.file_name && <button type="submit" className="secondary" disabled={busy}>{t("common.save", "Save")}</button>}
      </form>}
      {bulk && total > 1 && <button type="button" className="ghost type-add" data-split-type disabled={busy} onClick={() => setAsking("split")}><Icon name="copy" />{t("bulk.splitOpen", "Split into two types…")}</button>}
      {bulk && types.length > 1 && <button type="button" className="ghost type-add" data-merge-type disabled={busy} onClick={() => setAsking("merge")}><Icon name="link" />{t("bulk.mergeOpen", "Merge into another type…")}</button>}
      <button type="button" className="ghost type-remove" data-remove-type disabled={busy} onClick={() => setAsking("remove")}><Icon name="trash" />{t("objects.removeType", "Remove this type…")}</button>
    </details>}
    {!usable && <p className="bv-faint" role="status">{t("objects.readOnly", "This vault is open read-only.")}</p>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    {said && <Toast said={said} onClose={() => setSaid(null)} onUndone={(next) => { setSaid(next); setVersion((count) => count + 1); onChanged(); }} />}
    {editing && <PropertyWindow key={editing.key ?? ""} host={host} types={types} type={type} propertyKey={editing.key} at={editing.at} onClose={() => setEditing(null)} onChanged={changed} />}
    {asking === "template" && <NamePopover title={t("objects.addTemplate", "Add a template")} label={t("objects.templateName", "Name of the template")} action={t("common.add", "Add")}
      hint={t("objects.templateHint", "It starts as a copy of the default one. Fill in what these {types} have in common.", { types: pluralWord(type) })} onClose={() => setAsking(null)}
      onSubmit={async (title) => {
        try { const path = await host.createTypeTemplate!(type.name, title); setAsking(null); onChanged(); onOpen(path); return ""; }
        catch (failure) { return operationProblem(failure, t); }
      }} />}
    <Suspense fallback={null}>
      {asking === "dates" && <AddDates host={host} types={types} only={type} onClose={() => setAsking(null)} onDone={(next) => { setAsking(null); changed(next); }} />}
      {(asking === "cover" || asking === "picture") && given[asking] && <FillMedia host={host} type={type} role={asking} propertyKey={given[asking]!.key} now={given[asking]!.value} onClose={() => setAsking(null)} onDone={(next) => { setAsking(null); changed(next); }} />}
      {asking === "split" && <SplitType host={host} type={type} onMoved={onMoved} onClose={() => setAsking(null)} onDone={(next) => { setAsking(null); changed(next); }} />}
      {asking === "merge" && <MergeTypes host={host} types={types} type={type} onMoved={onMoved} onClose={() => setAsking(null)} onDone={(next, into) => { setAsking(null); onChanged(); (onRemoved ?? changed)(next); onOpen(into.base); }} />}
    </Suspense>
    {asking === "remove" && <RemoveType host={host} type={type} total={total} onClose={() => setAsking(null)} onRemoved={(next) => { setAsking(null); onChanged(); onRemoved?.(next); }} />}
  </section>;
}

function RemoveType({ host, type, total, onClose, onRemoved }: { host: NoteHost; type: ObjectType; total: number; onClose: () => void; onRemoved: (said: Said) => void }) {
  const mobile = useIsMobile();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const title = t("objects.removeTypeTitle", "Remove the type {name}?", { name: type.name });
  const change: SchemaChange = { action: "remove_type" };
  const templates = 1 + (type.templates?.length ?? 0);
  return <Popover label={title} title={title} sheet={mobile} onClose={onClose}><div className="bv-form">
    <p>{total ? t("objects.removeTypeKeeps", "{count} stay, with everything written in them. You find them in the list {plural}.", { count: countOf(total, type), plural: typePlural(type) })
      : t("objects.removeTypeEmpty", "You have no {types}, so nothing you wrote is touched.", { types: pluralWord(type) })}</p>
    <p className="bv-faint">{!total ? t("objects.removeTypeAll", "Its template and its list go with it. You can undo it right after.") : templates > 1 ? t("objects.removeTypeTemplates", "Its {count} templates go with it. You can undo it right after.", { count: templates }) : t("objects.removeTypeTemplate", "Its template goes with it. You can undo it right after.")}</p>
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    <div className="type-foot"><span className="grow" /><button type="button" className="ghost" data-autofocus onClick={onClose}>{t("common.cancel", "Cancel")}</button>
      <button type="button" className="danger" data-remove-type-confirm disabled={busy} onClick={() => {
        setBusy(true);
        applyChanges(host, type.name, [change]).then(({ undo }) => onRemoved({ text: changeSentence(type, change, total), undo }), (failure) => { setProblem(operationProblem(failure, t)); setBusy(false); });
      }}>{t("objects.removeTypeAction", "Remove the type")}</button></div>
  </div></Popover>;
}

function NamePopover({ title, label, hint, action, onSubmit, onClose }: { title: string; label: string; hint?: ReactNode; action: string; onSubmit: (name: string) => Promise<string>; onClose: () => void }) {
  const mobile = useIsMobile();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  return <Popover label={title} title={title} sheet={mobile} onClose={onClose}><form className="bv-form" onSubmit={(event) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    void onSubmit(name.trim()).then((refused) => { if (refused) { setProblem(refused); setBusy(false); } });
  }}>
    <input data-autofocus autoFocus aria-label={label} placeholder={label} value={name} onChange={(event) => { setProblem(""); setName(event.currentTarget.value); }} />
    {hint && <p className="bv-faint">{hint}</p>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    <div className="type-foot"><span className="grow" /><button type="submit" className="primary" disabled={!name.trim() || busy}>{action}</button></div>
  </form></Popover>;
}

/** A new type: a name is enough; properties can come now or any time later. */
export function NewType({ host, types, onClose, onCreated, onAdded }: {
  host: NoteHost; types: readonly ObjectType[]; onClose: () => void; onCreated: (name: string) => void;
  /** Offers the ready-made ones too; each is told as it is added, and the list stays open. */
  onAdded?: (name: string) => void;
}) {
  const mobile = useIsMobile();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string>(() => PLAIN_ICONS.find((item) => !types.some((type) => iconFor(type.icon) === item)) ?? "star");
  const [color, setColor] = useState<TypeColor | null>(null);
  const [dates, setDates] = useState<string[]>([...DATE_KEYS]);
  const [drafts, setDrafts] = useState<(PropertyDraft & { id: number; text: string })[]>([]);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const next = useRef(0);
  const title = t("objects.newTypeTitle", "New type");
  const [ready, setReady] = useState(false);
  const change = (id: number, fields: Partial<PropertyDraft & { text: string }>) => { setProblem(""); setDrafts(drafts.map((draft) => draft.id === id ? { ...draft, ...fields } : draft)); };

  async function create() {
    const wanted = name.trim();
    const named = drafts.filter((draft) => draft.label.trim());
    const keys: string[] = [];
    for (const draft of named) {
      const early = propertyKeyProblem(propertyKey(draft.label), keys, t);
      if (early) { setProblem(early); return; }
      keys.push(propertyKey(draft.label));
    }
    if (types.some((type) => type.name.toLowerCase() === wanted.toLowerCase())) { setProblem(t("objects.typeExists", "You already have the type {name}.", { name: wanted })); return; }
    setBusy(true);
    try {
      const properties = named.map((draft): ObjectProperty => {
        const options = draft.text.split(",").map((option) => option.trim()).filter(Boolean).map((option) => ({ from: null, name: option }));
        const { action: _action, ...property } = propertyChanges(null, { ...draft, options })[0] as Extract<SchemaChange, { action: "add" }>;
        return property;
      });
      await host.createObjectType!({ name: wanted, plural: pluralOf(wanted), icon, ...(color ? { color } : {}), properties, dates });
      onCreated(wanted);
    } catch (failure) { setProblem(operationProblem(failure, t)); setBusy(false); }
  }

  if (ready) return <Suspense fallback={null}><ReadyTypes host={host} types={types} onAdded={onAdded ?? (() => {})} onOwn={() => setReady(false)} onClose={onClose} /></Suspense>;
  return <Popover label={title} title={title} sheet={mobile} wide={false} onClose={() => { if (!busy) onClose(); }}>
    <form className="bv-form type-new" onSubmit={(event) => { event.preventDefault(); if (name.trim() && !busy) void create(); }}>
      <div className="type-head"><IconPicker value={icon} color={color ?? undefined} auto={typeColor({ name: name.trim(), icon })} onPick={setIcon} onColor={setColor} />
        <label>{t("objects.oneName", "Name")}<input data-autofocus autoFocus value={name} disabled={busy} data-new-type-name placeholder={t("objects.typeExample", "For example Recipe")} onChange={(event) => { setProblem(""); setName(event.currentTarget.value); }} /></label></div>
      {onAdded && <button type="button" className="ghost type-add" data-ready-open disabled={busy} onClick={() => setReady(true)}><Icon name="objects" />{t("ready.choose", "Choose a ready-made type…")}</button>}
      <h3>{t("objects.newTypeAsk", "What do you want to note about it?")}</h3>
      <p className="bv-faint">{t("objects.newTypeOptional", "Nothing is fine too. You can add properties any time later.")}</p>
      <ul className="type-new-rows">{drafts.map((draft) => <li key={draft.id}>
        <input value={draft.label} autoFocus disabled={busy} aria-label={t("objects.propertyName", "Name")} placeholder={t("objects.propertyExample", "For example Genre")} onChange={(event) => change(draft.id, { label: event.currentTarget.value })} />
        <LookSelect value={draft.look} target={draft.target} types={types} disabled={busy} onChange={(look, target) => change(draft.id, { look, target })} />
        <button type="button" className="icobtn" aria-label={t("objects.remove", "Remove")} disabled={busy} onClick={() => setDrafts(drafts.filter((item) => item.id !== draft.id))}><Icon name="x" /></button>
        {draft.look === "choice" && <input className="type-new-options" value={draft.text} disabled={busy} aria-label={t("objects.options", "Options")} placeholder={t("objects.optionsHint", "Options, with commas between them")} onChange={(event) => change(draft.id, { text: event.currentTarget.value })} />}
      </li>)}</ul>
      {dates.length > 0 && <ul className="type-rows type-dates">{dates.map((key) => <li key={key} data-new-date={key}><Icon name="calendar" /><span>{propertyLabel(key)}</span><small>{t("objects.autoDate", "Filled in for you")}</small>
        <button type="button" className="icobtn" aria-label={t("bulk.dateRemove", "Leave out {name}", { name: propertyLabel(key) })} disabled={busy} onClick={() => setDates(dates.filter((item) => item !== key))}><Icon name="x" /></button></li>)}</ul>}
      <button type="button" className="ghost type-add" disabled={busy} onClick={() => setDrafts([...drafts, { ...draftOf(null, types), id: next.current++, text: "" }])}><Icon name="plus" />{t("objects.addProperty", "Add a property")}</button>
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <div className="type-foot"><span className="grow" /><button type="button" className="ghost" disabled={busy} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        <button type="submit" className="primary" data-new-type-create disabled={busy || !name.trim()}>{t("objects.createType", "Create the type")}</button></div>
    </form>
  </Popover>;
}

/** Tables, drawings, canvases, artifacts, views and files: a look like any type, and templates that new ones start from. */
function KindPanel({ kind, types, canWrite, host, refresh, onChanged, onOpen }: { kind: FileKind; types: readonly ObjectType[]; canWrite: boolean; host: NoteHost; refresh: number; onChanged: () => void; onOpen: (path: string) => void }) {
  const { arrangement = PLAIN, arrange } = useContext(KnownObjects);
  const look = kindLook(kind, arrangement.looks);
  const { label } = fileKindLabel(kind, t);
  const [version, setVersion] = useState(0);
  const changed = useCallback(() => { setVersion((count) => count + 1); onChanged(); }, [onChanged]);
  const own = useKindType(host, hasOwnProperties(kind) ? kind : null, refresh + version);
  return <div className="type-panel" data-kind-panel={kind}>
    <div className="type-kind"><IconPicker value={look.icon} color={arrangement.looks[kind]?.color} auto={kindLook(kind, {}).color} disabled={!canWrite || !arrange} own={fileKindLabel(kind).icon}
      onPick={(icon) => arrange?.((now) => withLook(now, kind, { icon }))} onColor={(color) => arrange?.((now) => withLook(now, kind, { color }))} />
      <h3>{label}</h3></div>
    <p className="bv-faint">{t("objects.kindHint", "The icon and the colour are used in the list on the left, in search, in tabs and in the @ menu.")}</p>
    {own ? <TypePanel key={kind} host={own.host} types={types} type={own.type} canWrite={canWrite} refresh={refresh + version} onChanged={changed} onOpen={onOpen} />
      : isTemplated(kind) && !hasOwnProperties(kind) && <KindTemplates key={kind} kind={kind} canWrite={canWrite} host={host} refresh={refresh} onChanged={onChanged} onOpen={onOpen} />}
  </div>;
}

/** The templates of a kind of file: opened and changed like any file, like those of a type. */
function KindTemplates({ kind, canWrite, host, refresh, onChanged, onOpen }: { kind: TemplatedKind; canWrite: boolean; host: NoteHost; refresh: number; onChanged: () => void; onOpen: (path: string) => void }) {
  const { arrangement = PLAIN, arrange } = useContext(KnownObjects);
  const [version, setVersion] = useState(0);
  const { found } = useFound(host, [FILE_TEMPLATES], refresh + version);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const usable = canWrite && !!host.importAttachment && (kind !== "drawings" || !!host.createDrawing);
  const templates = templatesOfKind(kind, found?.(FILE_TEMPLATES).paths ?? [], arrangement.looks[kind]?.template);
  const changed = () => { setVersion((count) => count + 1); onChanged(); };
  const { label } = fileKindLabel(kind, t);
  const make = async (then: (path: string) => void) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try { const path = await createFileTemplate(host, kind); changed(); then(path); } catch (failure) { setProblem(errorMessage(failure)); } finally { setBusy(false); }
  };
  if (!found) return null;
  const first = templates[0];
  return <>
    <h3>{t("objects.templates", "Templates")}</h3>
    <ul className="type-rows">
      {templates.length ? templates.map((path, index) => <li key={path}><button type="button" data-template={path} onClick={() => onOpen(path)}><Icon name={iconFor(kindLook(kind, arrangement.looks).icon)} /><span>{objectFileTitle(path)}</span>
        {index === 0 && <small>{t("objects.defaultTemplate", "Default")}</small>}{index === 0 && <Icon name="chevron" />}</button>
        {index > 0 && usable && arrange && <button type="button" className="type-side" data-make-default={path} disabled={busy}
          onClick={() => arrange((now) => withLook(now, kind, { template: path === ownTemplate(kind) ? null : path }))}>{t("objects.makeDefault", "Make default")}</button>}</li>)
        : <li><button type="button" data-template={ownTemplate(kind)} disabled={!usable || busy} onClick={() => void make(onOpen)}><Icon name={iconFor(kindLook(kind, arrangement.looks).icon)} /><span>{objectFileTitle(ownTemplate(kind))}</span>
          <small>{t("objects.defaultTemplate", "Default")}</small><Icon name="chevron" /></button></li>}
    </ul>
    {templates.length > 1 && <p className="bv-faint">{t("objects.kindTemplatesHint", "New ones start from the default. The New menu has the others too.")}</p>}
    {usable && <button type="button" className="ghost type-add" data-add-template disabled={busy} onClick={() => setAsking(true)}><Icon name="plus" />{t("objects.addTemplate", "Add a template")}</button>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    {asking && <NamePopover title={t("objects.addTemplate", "Add a template")} label={t("objects.templateName", "Name of the template")} action={t("common.add", "Add")}
      hint={t("objects.kindTemplateHint", "It starts as a copy of the default one.")} onClose={() => setAsking(false)}
      onSubmit={async (title) => {
        try {
          // The default one is there first: a name of its own must not take its place.
          const from = first ?? await createFileTemplate(host, kind);
          const path = await createFileTemplate(host, kind, title, from);
          setAsking(false); changed(); onOpen(path); return "";
        } catch (failure) { return errorMessage(failure); }
      }} />}
  </>;
}

const hasOwnProperties = (kind: FileKind): kind is "tables" | "drawings" | "canvases" => kind === "tables" || kind === "drawings" || kind === "canvases";
const propertyCount = (type: ObjectType) => { const { length } = withOwnDay(type).properties; return length === 1 ? t("objects.oneProperty", "1 property") : t("objects.propertyCount", "{count} properties", { count: length }); };
function KindRow({ kind, fileType, host, refresh, onClick }: { kind: FileKind; fileType?: ObjectType; host: NoteHost; refresh: number; onClick: () => void }) {
  const { arrangement = PLAIN } = useContext(KnownObjects);
  const own = useKindType(host, hasOwnProperties(kind) ? kind : null, refresh);
  const type = own?.type ?? (kind === "files" ? fileType : undefined);
  const { icon, color } = kindLook(kind, arrangement.looks);
  return <MenuItem icon={iconFor(icon)} iconColor={color} label={fileKindLabel(kind, t).label} onClick={onClick}
    detail={type ? propertyCount(type) : hasOwnProperties(kind) ? undefined : isTemplated(kind) ? t("objects.kindLookTemplates", "Look and templates") : t("objects.kindDetail", "Icon and colour")} />;
}

/** Settings → Objects of an object notebook: every type, and the same panel for the one picked. */
export function TypeSettings({ host, types, canWrite, refresh, onChanged, onMoved, onOpen, open }: {
  /** The type to show at once. */
  open?: { name: string } | null;
  host: NoteHost; types: readonly ObjectType[]; canWrite: boolean; refresh: number; onChanged: () => void; onMoved?: (moves: Moves) => void; onOpen: (path: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(open?.name ?? null);
  useEffect(() => { if (open) setPicked(open.name); }, [open]);
  const [dating, setDating] = useState(false);
  const datable = types.filter((item) => item.name !== "File" && item.name !== "Inbox item");
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [ready, setReady] = useState(false);
  const { arrangement = PLAIN, arrange } = useContext(KnownObjects);
  const type = types.find((item) => item.name === picked && item.name !== "File");
  const kind = FILE_KINDS.find((item) => `files:${item}` === (picked === "File" ? "files:files" : picked));
  const fileType = types.find((item) => item.name === "File");
  // The File type is the Files row: its look is the row's, its properties are the type's.
  const rows = inOrder([...types.filter((item) => item !== fileType).map((item) => ({ id: typeId(item.name), type: item, kind: null })), ...FILE_KINDS.map((item) => ({ id: item as string, type: null, kind: item }))],
    (row) => row.id, arrangement.order);
  return <div className="type-settings">
    <p className="instruction">{t("objects.typesIntro", "A type says what you keep: a person, a book, a recipe. All objects of a type have the same properties.")}</p>
    {!type && !kind && <><div className="bv-menu">{rows.map(({ type: item, kind: files }) => files ? <KindRow key={files} kind={files} fileType={fileType} host={host} refresh={refresh} onClick={() => { setSaid(null); setPicked(`files:${files}`); }} /> : <MenuItem key={item.name} icon={iconFor(item.icon)} iconColor={typeColor(item)} label={item.name}
      detail={propertyCount(item)} onClick={() => { setSaid(null); setPicked(item.name); }} />)}</div>
      {canWrite && host.createObjectType && <button type="button" className="ghost type-add" data-add-ready onClick={() => setReady(true)}><Icon name="objects" />{t("ready.open", "Add ready-made types…")}</button>}
      {canWrite && host.createObjectType && <button type="button" className="ghost type-add" data-add-type onClick={() => setAdding(true)}><Icon name="plus" />{t("objects.newTypeTitle", "New type")}</button>}
      {canWrite && host.previewBulkChange && undated(datable).length > 0 && <button type="button" className="ghost type-add" data-add-dates onClick={() => setDating(true)}><Icon name="calendar" />{t("bulk.datesOpenAll", "Add dates to the types you have…")}</button>}</>}
    {kind && <><button type="button" className="ghost type-back" onClick={() => setPicked(null)}><Icon name="chevron" className="back-icon" />{t("objects.allTypes", "All types")}</button>
      <KindPanel key={kind} kind={kind} types={types} canWrite={canWrite} host={host} refresh={refresh} onChanged={onChanged} onOpen={onOpen} />
      {kind === "files" && fileType && <TypePanel key="files" host={host} types={types} type={fileType} canWrite={canWrite} refresh={refresh} onChanged={onChanged} onMoved={onMoved} onOpen={onOpen} />}</>}
    {type && <><button type="button" className="ghost type-back" onClick={() => setPicked(null)}><Icon name="chevron" className="back-icon" />{t("objects.allTypes", "All types")}</button>
      <TypePanel key="panel" host={host} types={types} type={type} canWrite={canWrite} refresh={refresh} onChanged={onChanged} onMoved={onMoved} onOpen={onOpen}
        onRenamed={(from, to) => { setPicked(to); if (arrange && arrangement.order.includes(typeId(from))) arrange((now) => ({ ...now, order: renamedRow(now.order, from, to) })); }} onRemoved={(next) => { setPicked(null); setSaid(next); }} /></>}
    {said && <Toast said={said} onClose={() => setSaid(null)} onUndone={(next) => { setSaid(next); onChanged(); }} />}
    {dating && <Suspense fallback={null}><AddDates host={host} types={datable} onClose={() => setDating(false)} onDone={(next) => { setDating(false); setSaid(next); onChanged(); }} /></Suspense>}
    {ready && <Suspense fallback={null}><ReadyTypes host={host} types={types} onAdded={onChanged} onClose={() => setReady(false)} /></Suspense>}
    {adding && <NewType host={host} types={types} onAdded={onChanged} onClose={() => setAdding(false)} onCreated={(name) => { setAdding(false); setPicked(name); onChanged(); }} />}
  </div>;
}
