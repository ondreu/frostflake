import { useApart } from "./file-icon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import "./type-editor.css";
import "./bulk-change.css";
import { Popover } from "./base-popover";
import { applyRename, listedByOthers, listedNotes } from "./base-rename.ts";
import type { Reverted } from "./base-undo.ts";
import { namesOf, bulkProblem, DATE_KEYS, mergeTypesChange, missingDates, movesOf, noticeSentences, placeProperty, startingPlaces, undated, withoutCreated, type Moves, type Place } from "./bulk-model.ts";
import { isStopped, rowsOf, someRows } from "./base-rows.ts";
import type { BulkChange, BulkPick, BulkPlan, BulkSelection, NoteHost, ObjectType, RenameScope } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { AllowSeveral } from "./kind-tiles";
import { useIsMobile } from "./mobile";
import { KIND_ICONS } from "./base-values";
import { MediaPicker } from "./media-picker";
import { MediaView } from "./media-view";
import { mediaOf, type MediaRole } from "./object-media.ts";
import { propertyKeyProblem } from "./object-shell-model.ts";
import { kindLabel, PROPERTY_KINDS, type PropertyKind } from "./objects-model";
import { countOf, propertyKey, pluralWord, propertyLabel, shownPair, shownValue, typePlural } from "./object-props.ts";
import { pluralOf } from "./objects-model";
import type { Said } from "./said";
import { typeUsage, type Usage } from "./type-changes.ts";
import { shownName } from "./note-names.ts";
import { foldersOfVault } from "./vault-paths.ts";

// Changes to many objects at once. Every window shows what will happen
// before anything is written, writes all of it or nothing, and can be undone.

const WAIT = 250;
const LISTED = 6;
/** Files from which writing takes long enough to say so. */
const MANY = 1_000;

type Checked = { plan: BulkPlan | null; problem: string };

/** The preview of a change, made again when the change is another one. */
function usePlan(host: NoteHost, change: BulkChange | null, round: number): Checked {
  const wanted = change ? JSON.stringify(change) : "";
  const [found, setFound] = useState<Checked & { wanted: string; round: number }>({ plan: null, problem: "", wanted: "", round });
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const timer = setTimeout(() => {
      host.previewBulkChange!(JSON.parse(wanted) as BulkChange).then(
        (plan) => { if (live) setFound({ plan, problem: "", wanted, round }); },
        (failure) => { if (live) setFound({ plan: null, problem: bulkProblem(failure, t), wanted, round }); });
    }, WAIT);
    return () => { live = false; clearTimeout(timer); };
  }, [host, wanted, round]);
  return wanted && found.wanted === wanted && found.round === round ? found : { plan: null, problem: "" };
}

function Names({ paths }: { paths: readonly string[] }) {
  const [all, setAll] = useState(false);
  if (!paths.length) return null;
  return <div className="bulk-names"><ul>{(all ? paths : paths.slice(0, LISTED)).map((path) => <li key={path} data-bulk-object={path}>{shownName(path)}</li>)}</ul>
    {paths.length > LISTED && !all && <button type="button" className="ghost type-add" onClick={() => setAll(true)}>{t("objects.lostMore", "Show {count} more", { count: paths.length - LISTED })}</button>}</div>;
}

/** The frame of every bulk change: the fields, what will happen, and one button that does it. */
function BulkWindow({ host, title, from, change, wide, action, children, summary, ready = true, settled, onPlan, onMoved, apply, extra, onClose, onDone }: {
  host: NoteHost; title: string; from: string; change: BulkChange | null; wide?: boolean; action: string; children: ReactNode;
  /** What the plan does, in plain words. */
  summary: (plan: BulkPlan) => ReactNode;
  ready?: boolean;
  /** Not before is a plan shown: what is agreed to is read before the person sees it, not after. */
  settled?: (plan: BulkPlan) => boolean;
  onPlan?: (plan: BulkPlan) => void;
  /** Objects are at other paths now; called again when that is undone. */
  onMoved?: (moves: Moves) => void;
  /** Writes a change that can leave out what changed since; its undo leaves out the same. */
  apply?: (change: BulkChange, plan: BulkPlan) => Promise<void>;
  /** Another way out of the window, before its own button. */
  extra?: ReactNode;
  onClose: () => void;
  onDone: (plan: BulkPlan, undo: () => Promise<void>) => void;
}) {
  const mobile = useIsMobile();
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const { plan: made, problem } = usePlan(host, change, round);
  const plan = made && (!settled || settled(made)) ? made : null;
  const wanted = change ? JSON.stringify(change) : "";
  useEffect(() => setRefused(""), [wanted]);
  useEffect(() => { if (made) onPlan?.(made); }, [made]); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirm() {
    if (!plan || !change || busy) return;
    setBusy(true);
    setRefused("");
    try {
      if (apply) {
        await apply(change, plan);
        return;
      }
      const receipt = await host.applyBulkChange!(change, plan.id);
      const moves = movesOf(plan);
      if (moves.size) onMoved?.(moves);
      onDone(plan, async () => {
        await host.undoBulkChange!(receipt.id);
        if (moves.size) onMoved?.(new Map([...moves].map(([from, to]) => [to, from])));
      });
    } catch (failure) {
      // The plan is made again, so a second try uses the notes as they are now.
      setRefused(bulkProblem(failure, t));
      setRound((count) => count + 1);
      setBusy(false);
    }
  }
  const said = refused || problem;
  return <Popover label={title} title={title} sheet={mobile} wide={wide} asks onClose={() => { if (!busy) onClose(); }}>
    <form className="bv-form bulk-change" data-bulk={change?.action ?? ""} onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
      <fieldset disabled={busy}>{children}</fieldset>
      <div className="bulk-effect" aria-live="polite" data-bulk-plan={plan ? plan.objects.length : undefined}>
        {plan ? <>{summary(plan)}{noticeSentences(plan, from, t, change?.action).map((text) => <p key={text} className="bv-faint">{text}</p>)}</>
          : change && !problem ? <p className="bv-faint">{t("bulk.checking", "Checking your notes…")}</p> : null}
      </div>
      {said && <p className="bv-problem" role="alert">{said}</p>}
      {busy && (plan?.files.length ?? 0) > MANY && <p className="bv-faint" role="status">{t("bulk.long", "This many notes can take a minute or two. Leave the app open.")}</p>}
      <div className="type-foot">{extra}<span className="grow" /><button type="button" className="ghost" disabled={busy} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        <button type="submit" className="primary" data-bulk-confirm disabled={busy || !plan || !ready}>{busy ? t("bulk.working", "Working…") : action}</button></div>
    </form></Popover>;
}

/** Gives types that were there before the dates the app keeps from now on. */
export function AddDates({ host, types, only, onClose, onDone }: {
  host: NoteHost; types: readonly ObjectType[];
  /** One type, when it was opened from its own panel. */
  only?: ObjectType; onClose: () => void; onDone: (said: Said) => void;
}) {
  const offered = only ? [only] : undated(types);
  const [picked, setPicked] = useState(() => new Set(offered.map((type) => type.name)));
  const possible = DATE_KEYS.filter((key) => offered.some((type) => missingDates(type).includes(key)));
  const [keys, setKeys] = useState(() => new Set<string>(possible));
  const chosen = offered.filter((type) => picked.has(type.name));
  const wanted = DATE_KEYS.filter((key) => keys.has(key));
  const change: BulkChange | null = chosen.length && wanted.length ? { action: "add_dates", types: chosen.map((type) => type.name), keys: wanted } : null;
  const toggle = (set: Set<string>, name: string, on: boolean) => { const next = new Set(set); if (on) next.add(name); else next.delete(name); return next; };
  const dates: Record<string, string> = {
    created: t("bulk.createdHint", "When it was made. Written once."), updated: t("bulk.updatedHint", "When you last changed it."),
  };
  return <BulkWindow host={host} title={t("bulk.datesTitle", "Add dates")} from="" change={change} action={t("bulk.datesAction", "Add the dates")} onClose={onClose}
    summary={(plan) => {
      const empty = withoutCreated(plan);
      return <><p><strong>{plan.objects.length === 0 ? t("bulk.datesNone", "No object changes. New ones get the dates.")
        : plan.objects.length === 1 ? t("bulk.datesOne", "1 object gets the new lines.") : t("bulk.datesCount", "{count} objects get the new lines.", { count: plan.objects.length })}</strong></p>
        {keys.has("created") && plan.objects.length > 0 && <p>{t("bulk.createdKept", "A Created date that is there already stays.")}{" "}{empty > 0 && t("bulk.createdEmpty", "It stays empty in {count}, because nothing says when they were made.", { count: empty })}</p>}
        {keys.has("updated") && plan.objects.length > 0 && <p>{t("bulk.updatedEmpty", "Updated is filled in the next time you edit an object.")}</p>}
        <Names paths={plan.objects} /></>;
    }}
    onDone={(plan, undo) => onDone({ text: t("bulk.datesDone", "Added the dates to {count} objects.", { count: plan.objects.length }), undo })}>
    {possible.map((key) => <label key={key} className="bulk-check"><input type="checkbox" className="prop-check" data-date={key} checked={keys.has(key)} onChange={(event) => setKeys(toggle(keys, key, event.currentTarget.checked))} />
      <span>{propertyLabel(key)}<small>{dates[key]}</small></span></label>)}
    {!only && <><h3>{t("bulk.datesTypes", "Types")}</h3><div className="bulk-types">{offered.map((type) => <label key={type.name} className="bulk-check"><input type="checkbox" className="prop-check" checked={picked.has(type.name)}
      onChange={(event) => setPicked(toggle(picked, type.name, event.currentTarget.checked))} /><span>{type.name}</span></label>)}</div></>}
  </BulkWindow>;
}

/** One cover or picture for every object of a type that has none of its own. */
export function FillMedia({ host, type, role, propertyKey, now, onClose, onDone }: {
  host: NoteHost; type: ObjectType; role: MediaRole; propertyKey: string;
  /** What the type's template has. */
  now: string | null; onClose: () => void; onDone: (said: Said) => void;
}) {
  const mobile = useIsMobile();
  const [value, setValue] = useState<string | null | undefined>(undefined);
  const title = role === "cover" ? t("bulk.coverTitle", "Cover for all {types}", { types: pluralWord(type) }) : t("bulk.pictureTitle", "Picture for all {types}", { types: pluralWord(type) });
  // First what, then what it does: the picker has a form of its own.
  if (value === undefined) return <Popover label={title} title={title} sheet={mobile} onClose={onClose}>
    <MediaPicker host={host} from={type.template} role={role} value={now ?? undefined} onPick={setValue} /></Popover>;
  const media = mediaOf(value);
  const change: BulkChange = { action: "fill_property", name: type.name, key: propertyKey, value };
  return <BulkWindow host={host} title={title} from="" change={change} action={value === null ? t("common.remove", "Remove") : t("bulk.fillAction", "Use it")} onClose={onClose}
    summary={(plan) => <><p><strong>{value === null
      ? plan.objects.length === 1 ? t("bulk.fillTakenOne", "It is taken from 1 object.") : t("bulk.fillTaken", "It is taken from {count} objects.", { count: plan.objects.length })
      : plan.objects.length === 1 ? t("bulk.fillOne", "1 object gets it, and every new one.") : t("bulk.fillCount", "{count} objects get it, and every new one.", { count: plan.objects.length })}</strong></p>
      <p>{t("bulk.fillOwn", "An object with its own keeps it.")}</p><Names paths={plan.objects} /></>}
    onDone={(plan, undo) => onDone({ text: value === null ? t("bulk.fillTakenDone", "Taken from {count} objects.", { count: plan.objects.length }) : t("bulk.fillDone", "{count} objects have it now.", { count: plan.objects.length }), undo })}>
    {media && <div className="bulk-media" data-fill-shown><MediaView host={host} from={type.template} media={media} loadRemote={false} className="bulk-media-face" fallback={() => <Icon name="image" />} /></div>}
    <button type="button" className="ghost type-add" data-fill-other onClick={() => setValue(undefined)}><Icon name="image" />{t("bulk.fillOther", "Choose another")}</button>
  </BulkWindow>;
}

/** A new type made from some objects of another one. */
export function SplitType({ host, type, paths, onMoved, onClose, onDone }: {
  host: NoteHost; type: ObjectType;
  /** The objects ticked in a list. */
  paths?: readonly string[]; onMoved?: (moves: Moves) => void; onClose: () => void; onDone: (said: Said) => void;
}) {
  const [name, setName] = useState("");
  const [plural, setPlural] = useState("");
  const [by, setBy] = useState<BulkSelection["by"]>(paths ? "paths" : type.properties.some((property) => property.choices) ? "property" : "tag");
  const [tag, setTag] = useState("");
  const [folder, setFolder] = useState("");
  const usable = type.properties.filter((property) => !property.auto);
  const [key, setKey] = useState(() => (usable.find((property) => property.choices) ?? usable[0])?.key ?? "");
  const [value, setValue] = useState("");
  const [usage, setUsage] = useState<Usage | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    typeUsage(host, type).then((next) => { if (live) setUsage(next); }, () => {});
    foldersOfVault(host, { endings: [".md"], outside: "Templates" }).then((all) => { if (live) setFolders(all); }, () => {});
    return () => { live = false; };
  }, [host, type]);
  const values = [...new Set([...(type.properties.find((property) => property.key === key)?.choices ?? []), ...(usage?.options.get(key)?.keys() ?? [])])];
  const select: BulkSelection | null = by === "paths" ? { by, paths: [...paths ?? []] } : by === "tag" ? (tag.trim() ? { by, tag: tag.trim() } : null)
    : by === "folder" ? (folder ? { by, folder } : null) : key ? { by, key, ...(value ? { value } : {}) } : null;
  const several = plural.trim() || pluralOf(name);
  const change: BulkChange | null = name.trim() && select ? { action: "split_type", from: type.name, name: name.trim(), plural: several, select } : null;
  const ways: [BulkSelection["by"], string][] = [
    ...(paths ? [["paths", t("bulk.bySelection", "The ones you selected")] as [BulkSelection["by"], string]] : []),
    ["tag", t("bulk.byTag", "By a tag")], ...(usable.length ? [["property", t("bulk.byProperty", "By a property")] as [BulkSelection["by"], string]] : []), ["folder", t("bulk.byFolder", "By a folder")],
  ];
  return <BulkWindow host={host} title={t("bulk.splitTitle", "Split {types}", { types: pluralWord(type) })} from={typePlural(type)} change={change} action={t("bulk.splitAction", "Split")} onClose={onClose}
    summary={(plan) => <><p><strong>{t("bulk.splitCount", "{count} of {total} become {name}.", { count: plan.objects.length, total: Math.max(usage?.total ?? 0, plan.objects.length), name: plan.objects.length === 1 ? name.trim() : several })}</strong>{" "}
      {t("bulk.splitStays", "They keep their text and properties, and links to them still work. The new type has the same properties.")}</p><Names paths={plan.objects} /></>}
    onDone={(plan, undo) => onDone({ text: t("bulk.splitDone", "{name} is a new type with {count} objects.", { name: name.trim(), count: plan.objects.length }), undo })} onMoved={onMoved}>
    <div className="bulk-pair"><label>{t("bulk.splitName", "Name of the new type")}<input autoFocus data-autofocus data-split-name value={name} placeholder={t("bulk.splitExample", "For example Novel")} onChange={(event) => setName(event.currentTarget.value)} /></label>
      <label>{t("objects.manyName", "Several")}<input data-split-plural value={plural} placeholder={name.trim() ? pluralOf(name) : ""} onChange={(event) => setPlural(event.currentTarget.value)} /></label></div>
    <label>{t("bulk.which", "Which {types} go there", { types: pluralWord(type) })}<select data-split-by value={by} onChange={(event) => setBy(event.currentTarget.value as BulkSelection["by"])}>{ways.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    {by === "tag" && <label>{t("bulk.tag", "Tag")}<input data-split-tag value={tag} placeholder="#novel" onChange={(event) => setTag(event.currentTarget.value)} /></label>}
    {by === "folder" && <label>{t("note.folder", "Folder")}<select data-split-folder value={folder} onChange={(event) => setFolder(event.currentTarget.value)}><option value="">{t("bulk.choose", "Choose…")}</option>{folders.map((path) => <option key={path}>{path}</option>)}</select></label>}
    {by === "property" && <div className="bulk-pair"><label>{t("objects.mappingFrom", "Property")}<select data-split-key value={key} onChange={(event) => { setKey(event.currentTarget.value); setValue(""); }}>{usable.map((property) => <option key={property.key} value={property.key}>{propertyLabel(property.key)}</option>)}</select></label>
      <label>{t("objects.mappingValue", "Value")}<select data-split-value value={value} onChange={(event) => setValue(event.currentTarget.value)}><option value="">{t("bulk.anyValue", "Anything written there")}</option>{values.map((item) => <option key={item} value={item}>{shownValue(item)}</option>)}</select></label></div>}
  </BulkWindow>;
}

/** One type ends and its objects become the other's. */
export function MergeTypes({ host, types, type, onMoved, onClose, onDone }: {
  host: NoteHost; types: readonly ObjectType[]; type: ObjectType; onMoved?: (moves: Moves) => void; onClose: () => void; onDone: (said: Said, into: ObjectType) => void;
}) {
  const others = types.filter((item) => item.name !== type.name && item.name !== "File" && item.name !== "Inbox item");
  const [intoName, setIntoName] = useState("");
  const into = others.find((item) => item.name === intoName);
  const [places, setPlaces] = useState<Map<string, Place>>(new Map());
  const change = into ? mergeTypesChange(type.name, into.name, places) : null;
  return <BulkWindow host={host} title={t("bulk.mergeTypesTitle", "Merge {types} into another type", { types: pluralWord(type) })} from={type.name} change={change} wide action={t("bulk.mergeAction", "Merge")} onClose={onClose}
    summary={(plan) => <><p><strong>{t("bulk.mergeTypesCount", "{count} become {types}. The type {name} ends.", { count: countOf(plan.objects.length, type), types: pluralWord(into!), name: type.name })}</strong>{" "}
      {t("bulk.mergeTypesKeeps", "They keep their text, and links to them still work. Its template stays as another template of {name}.", { name: into!.name })}</p><Names paths={plan.objects} /></>}
    onDone={(plan, undo) => onDone({ text: t("bulk.mergeTypesDone", "{count} objects are now {types}.", { count: plan.objects.length, types: pluralWord(into!) }), undo }, into!)} onMoved={onMoved}>
    <label>{t("bulk.mergeInto", "Into the type")}<select data-autofocus data-merge-into value={intoName} onChange={(event) => {
      const next = others.find((item) => item.name === event.currentTarget.value);
      setIntoName(next?.name ?? "");
      setPlaces(next ? startingPlaces(type, next) : new Map());
    }}><option value="">{t("bulk.choose", "Choose…")}</option>{others.map((item) => <option key={item.name}>{item.name}</option>)}</select></label>
    {into && type.properties.length > 0 && <table className="type-map"><thead><tr><th>{t("bulk.propertyOf", "Property of {name}", { name: type.name })}</th><th>{t("objects.mappingTo", "Goes to")}</th></tr></thead>
      <tbody>{type.properties.map((property) => {
        const place = places.get(property.key) ?? "stay";
        const taken = into.properties.some((item) => item.key === property.key);
        return <tr key={property.key} data-merge-row={property.key}><th scope="row">{propertyLabel(property.key)}</th><td><select aria-label={t("objects.mappingFor", "Where {key} goes", { key: propertyLabel(property.key) })}
          value={typeof place === "object" ? `>${place.to}` : place} onChange={(event) => { const to = event.currentTarget.value; setPlaces(placeProperty(places, property.key, to.startsWith(">") ? { to: to.slice(1) } : to as "add" | "stay")); }}>
          {!taken && <option value="add">{t("bulk.addTo", "Add it to {name}", { name: into.name })}</option>}
          {into.properties.map((item) => <option key={item.key} value={`>${item.key}`}>{propertyLabel(item.key)}</option>)}
          <option value="stay">{t("bulk.stayInNotes", "Stays in the notes only")}</option></select></td></tr>;
      })}</tbody></table>}
  </BulkWindow>;
}

/** Two objects become one: their texts joined, their values chosen where they differ. */
export function MergeObjects({ host, types, paths, onClose, onDone }: {
  host: NoteHost; types: readonly ObjectType[];
  /** The two, or the one to find a second for. */
  paths: readonly string[]; onClose: () => void; onDone: (said: Said, merged: { keep: string; other: string }) => void;
}) {
  const [keep, setKeep] = useState(paths[0]);
  const [other, setOther] = useState(paths[1] ?? "");
  const [picks, setPicks] = useState<Record<string, BulkPick>>({});
  if (!other) return <PickObject host={host} types={types} path={keep} onClose={onClose} onPick={setOther} />;
  const change: BulkChange = { action: "merge_objects", keep, other, choices: picks };
  return <MergeTwo key={keep} host={host} change={change} picks={picks} setPicks={setPicks} onClose={onClose} onDone={onDone}
    onSwap={() => { setKeep(other); setOther(keep); setPicks({}); }} />;
}

function MergeTwo({ host, change, picks, setPicks, onSwap, onClose, onDone }: {
  host: NoteHost; change: Extract<BulkChange, { action: "merge_objects" }>; picks: Record<string, BulkPick>; setPicks: (picks: Record<string, BulkPick>) => void;
  onSwap: () => void; onClose: () => void; onDone: (said: Said, merged: { keep: string; other: string }) => void;
}) {
  const { keep, other } = change;
  const [first, second] = [shownName(keep), shownName(other)];
  const apart = useApart([keep, other]);
  // The questions stay on screen while an answer is checked.
  const [asked, setAsked] = useState<BulkPlan["differences"]>([]);
  const open = asked.filter((item) => !picks[item.key]).length;
  const answer = (key: string, pick: BulkPick, label: ReactNode, note?: string) => <label className="bulk-check"><input type="radio" name={`merge-${key}`} data-pick={pick} checked={picks[key] === pick} onChange={() => setPicks({ ...picks, [key]: pick })} />
    <span>{label}{note && <small>{note}</small>}</span></label>;
  return <BulkWindow host={host} onPlan={(plan) => setAsked(plan.differences)} title={t("bulk.mergeTitle", "Merge two objects")} from="" change={change} action={t("bulk.mergeAction", "Merge")} ready={open === 0} onClose={onClose}
    summary={(plan) => <>{open > 0 && <p><strong data-open-choices={open}>{open === 1 ? t("bulk.chooseOne", "The two differ in 1 property. Choose the value to keep.") : t("bulk.chooseMany", "The two differ in {count} properties. Choose the values to keep.", { count: open })}</strong></p>}
      <p>{t("bulk.mergeText", "The text of “{second}” goes under the text of “{first}”, and “{second}” goes to the trash.", { first, second })}{" "}
        {plan.links > 0 && (plan.links === 1 ? t("bulk.mergeLink", "1 link will point to “{first}”.", { first }) : t("bulk.mergeLinks", "{count} links will point to “{first}”.", { count: plan.links, first }))}</p></>}
    onDone={(_, undo) => onDone({ text: t("bulk.mergeDone", "“{second}” is now part of “{first}”.", { first, second }), undo }, { keep, other })}>
    <div className="bulk-two"><span><small>{t("bulk.stays", "Stays")}{apart(keep) && ` · ${apart(keep)}`}</small><strong data-merge-keep={keep}>{first}</strong></span>
      <button type="button" className="ghost" data-autofocus data-merge-swap onClick={onSwap}>{t("bulk.swap", "Swap")}</button>
      <span><small>{t("bulk.goes", "Goes into it")}{apart(other) && ` · ${apart(other)}`}</small><strong data-merge-other={other}>{second}</strong></span></div>
    {asked.map((item) => {
      const [kept, given] = shownPair(item.keep, item.other);
      return <fieldset key={item.key} className="bulk-ask" data-difference={item.key}><legend>{propertyLabel(item.key)}</legend>
        {answer(item.key, "keep", kept, first)}{answer(item.key, "other", given, second)}
        {item.both && answer(item.key, "both", t("bulk.both", "Both"))}</fieldset>;
    })}
  </BulkWindow>;
}

const FOUND = 30;

/** Finds the second object among those of the same type. */
function PickObject({ host, types, path, onPick, onClose }: { host: NoteHost; types: readonly ObjectType[]; path: string; onPick: (path: string) => void; onClose: () => void }) {
  const mobile = useIsMobile();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ paths: string[]; count: number } | null>(null);
  const [problem, setProblem] = useState("");
  const own = useRef<Promise<string | undefined> | null>(null);
  useEffect(() => {
    let live = true;
    const stop = new AbortController();
    void (async () => {
      own.current ??= (async () => { const own = ((await host.properties((await host.readNote(path)).source)).properties ?? []).find(([key]) => key === "type")?.[1]; return own ? String(own) : undefined; })();
      const kind = await own.current;
      const words = query.trim().toLowerCase();
      const filter = [kind ? `type == ${JSON.stringify(kind)}` : 'file.ext == "md" && !type',
        ...[path, ...types.flatMap((type) => [type.template, ...(type.templates ?? [])])].filter(Boolean).map((other) => `file.path != ${JSON.stringify(other)}`),
        ...(words ? [`file.basename.lower().contains(${JSON.stringify(words)})`] : [])].join(" && ");
      const result = await someRows(host, null, FOUND, {}, { signal: stop.signal,
        source: `filters: '${filter.replace(/'/g, "''")}'\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n    sort:\n      - property: file.name\n        direction: ASC\n` });
      if (live) setFound({ count: result.shown, paths: rowsOf(result).map((row) => row.path).sort((a, b) => shownName(a).localeCompare(shownName(b))) });
    })().catch((failure) => { if (live && !isStopped(failure)) setProblem(bulkProblem(failure, t)); });
    return () => { live = false; stop.abort(); };
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = t("bulk.pickTitle", "Merge “{name}” with…", { name: shownName(path) });
  return <Popover label={title} title={title} sheet={mobile} onClose={onClose}><div className="bv-form bulk-change">
    <input autoFocus data-autofocus data-merge-find aria-label={t("bulk.find", "Find an object")} placeholder={t("bulk.find", "Find an object")} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
    <div className="bv-menu bulk-found">{(found?.paths ?? []).map((item) => <button type="button" key={item} className="ghost" data-merge-with={item} onClick={() => onPick(item)}><Icon name="file" /><span>{shownName(item)}</span></button>)}</div>
    {!!found && found.count > FOUND && <p className="bv-faint">{t("bulk.findMore", "{count} more. Type a part of the name.", { count: found.count - FOUND })}</p>}
    {found && !found.count && <p className="bv-faint">{t("bulk.findNone", "There is no other object of this type with that name.")}</p>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
  </div></Popover>;
}

const inNotes = (plan: BulkPlan) => plan.objects.length === 0 ? t("bulk.noNotes", "No note holds a value to change.")
  : plan.objects.length === 1 ? t("bulk.oneNote", "Changes 1 note.") : t("bulk.manyNotes", "Changes {count} notes.", { count: plan.objects.length });

/** One property gets another name in every note, template and list. */
export function RenameProperty({ host, propertyKey: key, name, onClose, onDone }: {
  host: NoteHost; propertyKey: string; name: string; onClose: () => void; onDone: (said: Said) => void;
}) {
  const [text, setText] = useState(name);
  // A property someone writes with a capital keeps its way of writing.
  const to = /^\p{Lu}/u.test(key) ? text.trim().replace(/\s+/g, " ") : propertyKey(text);
  const problem = text.trim() && text.trim() !== name && to !== key ? propertyKeyProblem(to, [], t) : "";
  const change: BulkChange | null = text.trim() && text.trim() !== name && to !== key && !problem ? { action: "rename_property", key, to } : null;
  return <BulkWindow host={host} title={t("bulk.renameTitle", "Rename {name} in all notes", { name })} from={name} change={change} action={t("bulk.renameAction", "Rename everywhere")} onClose={onClose}
    summary={(plan) => <><p><strong>{inNotes(plan)}</strong> {t("bulk.renameHint", "Templates and lists follow, and the values stay as they are.")}</p><Names paths={plan.objects} /></>}
    onDone={(plan, undo) => onDone({ text: t("bulk.renameDone", "{name} is now {to} in {count} notes.", { name, to: text.trim(), count: plan.objects.length }), undo })}>
    <label className="bulk-field">{t("bulk.newName", "New name")}<input data-autofocus autoFocus data-rename-property value={text} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setText(event.currentTarget.value)} /></label>
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
  </BulkWindow>;
}

/** A property gets another name in every note a base lists, and in the bases that read it there. */
export function RenameHere({ host, objects, propertyKey: key, name, to: wanted, base, onLabel, onClose, onDone }: {
  host: NoteHost; objects: boolean; propertyKey: string; name: string; to: string;
  base: { base: string | null; source?: string; fence?: string; thisPath?: string };
  /** Changes only what this base calls the column. */
  onLabel?: (label: string) => Promise<string | null>;
  onClose: () => void; onDone: (said: { text: string; undo: () => Promise<Reverted | void> }) => void;
}) {
  const [text, setText] = useState(wanted);
  const [listed, setListed] = useState<{ notes: string[]; cut: boolean } | null>(null);
  const [others, setOthers] = useState<{ asked: string; found: NonNullable<RenameScope["listed"]> }>({ asked: "", found: [] });
  const [failed, setFailed] = useState("");
  const [unsure, setUnsure] = useState("");
  useEffect(() => {
    let live = true;
    listedNotes(host, base.base, { ...(base.source !== undefined ? { source: base.source } : {}), ...(base.thisPath ? { thisPath: base.thisPath } : {}) })
      .then((found) => { if (live) setListed(found); }, (failure) => { if (live) setFailed(bulkProblem(failure, t)); });
    return () => { live = false; };
  }, [host]); // eslint-disable-line react-hooks/exhaustive-deps
  // What other bases that read the property list is found out only for those that do.
  useEffect(() => {
    if (!unsure || others.asked === unsure) return;
    let live = true;
    void listedByOthers(host, JSON.parse(unsure) as string[]).then((found) => { if (live) setOthers({ asked: unsure, found }); });
    return () => { live = false; };
  }, [host, unsure, others.asked]);
  const clean = text.trim().replace(/\s+/g, " ");
  const to = objects && !/^\p{Lu}/u.test(key) ? propertyKey(clean) : clean;
  const problem = objects && clean && to !== key ? propertyKeyProblem(to, [], t) : "";
  const home = base.base ?? base.thisPath;
  const change: BulkChange | null = listed && home && clean && to !== key && !problem ? { action: "rename_property", key, to,
    only: { base: home, ...(base.fence !== undefined ? { fence: base.fence } : {}), notes: listed.notes, ...(others.found.length ? { listed: others.found } : {}) } } : null;
  const count = (plan: BulkPlan) => plan.objects.length === 1 ? t("bulk.renameOne", "Rename in 1 note") : t("bulk.renameMany", "Rename in {count} notes", { count: plan.objects.length });
  const [action, setAction] = useState("");
  const unsureOf = (plan: BulkPlan) => [...new Set(plan.notices.flatMap((notice) => notice.code === "view_unsure" && notice.path ? [notice.path] : []))];
  const settled = (plan: BulkPlan) => !!others.asked || !unsureOf(plan).length;
  return <BulkWindow host={host} title={t("bulk.renameHereTitle", "Rename {name} in the notes of this base", { name })} from={name} change={change}
    action={action || t("bulk.renameHere", "Rename")} settled={settled} onClose={onClose}
    onPlan={(plan) => {
      setAction(settled(plan) && plan.objects.length ? count(plan) : "");
      const paths = unsureOf(plan);
      if (paths.length && !others.asked) setUnsure(JSON.stringify(paths));
    }}
    apply={async (what, agreed) => {
      const { plan, id } = await applyRename(host, what as Extract<BulkChange, { action: "rename_property" }>, agreed);
      const skipped = plan.notices.flatMap((notice) => notice.code === "changed_meanwhile" && notice.path ? [notice.path] : []);
      onDone({ text: [plan.objects.length === 1 ? t("bulk.renamedOne", "{name} is now {to} in 1 note.", { name, to }) : t("bulk.renameDone", "{name} is now {to} in {count} notes.", { name, to, count: plan.objects.length }),
        ...(skipped.length ? [t("bulk.skipped", "Skipped, because they changed meanwhile: {names}.", { names: namesOf(skipped, t) })] : [])].join(" "),
      undo: async () => {
        const { kept } = await host.undoBulkChange!(id, true);
        return kept?.length ? { doubt: t("bulk.keptChanged", "Changed since, so left as they are: {names}.", { names: namesOf(kept, t) }) } : undefined;
      } });
    }}
    extra={onLabel && <button type="button" className="ghost" data-label-only disabled={!clean} onClick={() => void onLabel(clean).then((refused) => setFailed(refused ?? ""))}>{t("bulk.labelOnly", "Only in this base")}</button>}
    summary={(plan) => <><p><strong>{inNotes(plan)}</strong> {t("bulk.renameHereHint", "Filters, sorts, formulas and other bases follow, and the values stay as they are.")}</p>
      {listed?.cut && <p className="bv-problem">{t("bulk.renameCut", "This base lists more notes than can be changed at once. Only the first {count} are looked at.", { count: listed.notes.length })}</p>}
      <Names paths={plan.objects} /></>}
    onDone={() => {}}>
    <label className="bulk-field">{t("bulk.newName", "New name")}<input data-autofocus autoFocus data-rename-property value={text} onFocus={(event) => event.currentTarget.select()} onChange={(event) => { setText(event.currentTarget.value); setFailed(""); }} /></label>
    {(problem || failed) && <p className="bv-problem" role="alert">{problem || failed}</p>}
  </BulkWindow>;
}

/** One property holds another kind of value in every note; what does not fit stays as it is. */
export function ChangeKind({ host, propertyKey: key, name, onClose, onDone }: {
  host: NoteHost; propertyKey: string; name: string; onClose: () => void; onDone: (said: Said) => void;
}) {
  const [kind, setKind] = useState<PropertyKind | null>(null);
  const [types, setTypes] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [many, setMany] = useState(false);
  useEffect(() => {
    let live = true;
    host.objectTypes?.().then((set) => { if (live) setTypes(set.types.map((type) => type.name)); }, () => {});
    return () => { live = false; };
  }, [host]);
  const change: BulkChange | null = !kind || (kind === "link" && !target) ? null : { action: "change_kind", key, kind, ...(kind === "link" ? { target, ...(many ? { many: true } : {}) } : {}) };
  return <BulkWindow host={host} title={t("bulk.kindTitle", "What {name} holds in all notes", { name })} from={name} change={change} action={t("bulk.kindAction", "Change everywhere")} onClose={onClose}
    summary={(plan) => <><p><strong>{inNotes(plan)}</strong> {t("bulk.kindHint", "A value that reads the same as the new kind is written that way. Nothing you wrote is removed.")}</p><Names paths={plan.objects} /></>}
    onDone={(plan, undo) => onDone({ text: plan.objects.length ? t("bulk.kindDone", "{name} is now {kind}. Changed {count} notes.", { name, kind: kindLabel(kind!), count: plan.objects.length })
      : t("bulk.kindDoneNone", "{name} is now {kind}.", { name, kind: kindLabel(kind!) }), undo })}>
    <div className="bv-kinds" role="group" aria-label={t("bases.propertyKind", "What it holds")}>
      {PROPERTY_KINDS.map((item) => <button key={item} type="button" className="secondary" data-kind={item} aria-pressed={kind === item} onClick={() => setKind(item)}>
        <Icon name={KIND_ICONS[item]} />{kindLabel(item)}</button>)}</div>
    {kind === "link" && <><label className="bulk-field">{t("bulk.linksTo", "Links to")}<select data-kind-target value={target} onChange={(event) => setTarget(event.currentTarget.value)}>
      <option value="">{t("bulk.chooseType", "Choose a type")}</option>{types.map((type) => <option key={type}>{type}</option>)}</select></label><AllowSeveral value={many} onChange={setMany} /></>}
  </BulkWindow>;
}
