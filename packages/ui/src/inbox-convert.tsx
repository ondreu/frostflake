import { FileIcon } from "./file-icon";
import { typeColor } from "./type-color.ts";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Json, NoteHost, ObjectType, PinnedEntry, PropertyEdit, VaultRules } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { appendCapture, captureText, captureTags, convertCapture, createTitled, fillNote, typedValue, type Undo } from "./inbox-finish.ts";
import { recognise, saidOf } from "./inbox-recognise.ts";
import { hasVariables } from "./template-variables.ts";
import type { InboxActions } from "./inbox-actions.ts";
import { useDailySettings } from "./ai-daily.ts";
import { todayString } from "./daily-model.ts";
import { textOfValue, valueFromText } from "./inbox-values.ts";
import { ObjectProperties } from "./object-page";
import { inboxOrder, objectFileTitle, type InboxItem } from "./object-shell-model.ts";
import { captureExcerpt, shownTitle, type InboxNote } from "./inbox-model.ts";
import { objectErrorMessage } from "./objects-model.ts";
import { InboxDays, InboxRow } from "./inbox-parts";
import { usePhoneLayer } from "./phone-sheet";
import { useSettings } from "./settings";
import { TemplatePicker, useTemplates } from "./templates";
import { withDrawingSaved } from "./drawing-model";
import { shownName } from "./note-names.ts";
import { usePaths } from "./use-paths.ts";
import { foldersOfVault, NOTES, pathsOf } from "./vault-paths.ts";

// The windows over the Inbox: make a note (or, in an object notebook, an
// object) of a capture, and add one to a note. Loaded when first needed.

function Window({ label, busy, onClose, onSubmit, children }: {
  label: string; busy: boolean; onClose: () => void; onSubmit?: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  usePhoneLayer(true, () => onClose());
  useEffect(() => {
    const trigger = document.activeElement;
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { element?.close(); if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} className="task-dialog inbox-window" aria-label={label}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className="task-form" onSubmit={(event) => { event.preventDefault(); onSubmit?.(); }}>
      <span className="sheet-grip" aria-hidden="true" />{children}
    </form>
  </dialog>;
}

type Extra = { key: string; value: string };

const same = (one: Json | undefined, other: Json | undefined) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);
/** What the type fills in by itself, except what it works out when the object is made. */
const usualOf = (type?: ObjectType): Record<string, Json> => Object.fromEntries((type?.properties ?? []).flatMap(({ key, auto, default: usual }) =>
  auto || usual == null || (typeof usual === "string" && hasVariables(usual)) ? [] : [[key, usual]]));
/** The same, with what the text of the capture says. */
const saidValues = (type: ObjectType | undefined, said: Record<string, string>): Record<string, Json> => ({ ...usualOf(type),
  ...Object.fromEntries((type?.properties ?? []).flatMap((property) => said[property.key]?.trim() ? [[property.key, valueFromText(property, said[property.key])]] : [])) });

/** Names a note or an object, fills in its properties, and makes it. The capture's text becomes its text. */
export function MakeWindow({ host, note, types, rules, actions, onClose }: {
  host: NoteHost; note: InboxNote; rules: VaultRules | null; actions: InboxActions; onClose: () => void;
  /** An object notebook's types; without them it makes a plain note. */
  types: ObjectType[] | null;
}) {
  const usable = (types ?? []).filter(({ name }) => !["Inbox item", "File", "Task", "Daily"].includes(name));
  const [typeName, setTypeName] = useState(usable.find(({ name }) => name === "Note")?.name ?? usable[0]?.name ?? "");
  const type = types ? usable.find(({ name }) => name === typeName) : undefined;
  const [name, setName] = useState(note.title);
  /** What is in the properties, as a note would have it. */
  const [values, setValues] = useState<Record<string, Json>>(() => usualOf(type));
  const [extras, setExtras] = useState<Extra[]>([]);
  const [folder, setFolder] = useState("");
  const [template, setTemplate] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [source, setSource] = useState<string | null>(null);
  /** What the window read from the capture; null until it did, or when somebody typed first. */
  const [read, setRead] = useState<Record<string, Json> | null>(null);
  const touched = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const templates = useTemplates(host);
  const { settings } = useSettings();
  const id = useId();
  useEffect(() => {
    let live = true;
    foldersOfVault(host).then((all) => { if (live) setFolders(all.filter((path) => !path.startsWith("."))); }, () => {});
    host.readNote(note.path).then(async ({ source }) => {
      const tags = captureTags((await host.properties(source)).properties ?? [], null);
      if (!live) return;
      setSource(source);
      if (!types || touched.current) return;
      const found = recognise(captureText(source, note.title, ""), usable, { made: note.created || null, title: note.title, tags });
      if (!found.type) return;
      const said = saidValues(usable.find(({ name }) => name === found.type), found.properties);
      setTypeName(found.type);
      setName(found.title);
      setValues(said);
      setRead(Object.keys(found.properties).length ? said : null);
    }).catch(() => {});
    return () => { live = false; };
  }, [host, note.path, note.title]);

  const rest = source === null ? "" : captureText(source, note.title, name);
  /** Another type: its own properties, filled with what the text says of them. What somebody typed stays. */
  function choose(next: ObjectType) {
    touched.current = true;
    setTypeName(next.name);
    if (source === null) return;
    const found = saidOf(captureText(source, note.title, ""), next, note.created || null);
    const said = saidValues(next, found);
    const before = read ?? usualOf(type);
    const typed = Object.fromEntries(Object.entries(values).filter(([key, value]) => !same(value, before[key])));
    setValues({ ...said, ...typed });
    setRead(Object.keys(found).length ? said : null);
  }

  /** The type as this window shows it: what the app fills in by itself is not asked. */
  const shownType = useMemo(() => type && { ...type, properties: type.properties.filter(({ auto }) => !auto) }, [type]);
  function edit({ set = {}, remove = [] }: PropertyEdit) {
    touched.current = true;
    setValues((all) => ({ ...Object.fromEntries(Object.entries(all).filter(([key]) => !remove.includes(key))), ...set }));
    return Promise.resolve(true);
  }

  async function make() {
    if (busy || !name.trim() || (types && !type)) return;
    setBusy(true);
    setProblem("");
    try {
      await actions.run(note.path, () => withDrawingSaved(note.path, async () => {
        const capture = await host.readNote(note.path);
        const tags = captureTags((await host.properties(capture.source)).properties ?? [], rules);
        const title = name.trim();
        const body = captureText(capture.source, note.title, title);
        const made = await convertCapture(host, note.path, capture.source, async () => {
          if (type) {
            const own = type.properties.filter(({ auto }) => !auto);
            // The template may use them in its text; they are then saved exactly as they are here.
            const properties = Object.fromEntries(own.flatMap(({ key }) => { const text = textOfValue(values[key]); return text ? [[key, text]] : []; }));
            const { path, set } = await createTitled(note.path, title, (name) => host.createObject!({ type: type.name, title: name, properties }));
            for (const [key, value] of Object.entries(values)) if (textOfValue(value)) set[key] = value;
            // What was emptied here stays empty. A day nobody named is not today's: the type fills in the day only for what is new.
            for (const { key, default: usual } of own) if (!textOfValue(values[key]) && textOfValue(usual)) set[key] = null;
            return fillNote(host, path, { body, set, tags });
          }
          const { path, set } = await createTitled(note.path, title, (name) => host.createNote!({ title: name, folder, templatePath: template || undefined }));
          for (const { key, value } of extras) if (key.trim()) set[key.trim()] = typedValue(value);
          return fillNote(host, path, { body, set, tags });
        });
        return { path: made.path, undo: made.undo, undoes: t("inbox.undoConvert", "Undo convert"), open: made.path,
          text: type ? t("inbox.madeObject", "Made the {type} {title}. The capture is in Trash.", { type: type.name, title })
            : t("inbox.madeNote", "Made the note {title}. The capture is in Trash.", { title }) };
      }), true);
      onClose();
    } catch (error) {
      setProblem(objectErrorMessage(error));
      setBusy(false);
    }
  }

  const label = types ? t("inbox.toObject", "Convert to an object") : t("inbox.toNote", "Convert to a note");
  return <Window label={label} busy={busy} onClose={onClose} onSubmit={() => void make()}>
    <header>
      <textarea className="task-form-title" autoFocus rows={1} required aria-label={t("inbox.makeName", "Name")} value={name} disabled={busy}
        onChange={(event) => { touched.current = true; setName(event.currentTarget.value.replace(/\n/g, " ")); }}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void make(); } }} />
      <button type="button" className="icobtn" aria-label={t("common.close", "Close")} disabled={busy} onClick={onClose}><Icon name="x" /></button>
    </header>
    {types && <fieldset disabled={busy}>
      <legend>{t("inbox.makeType", "Type")}</legend>
      <div className="inbox-types" role="radiogroup" aria-label={t("inbox.makeType", "Type")}>
        {usable.map((one) => <button key={one.name} type="button" role="radio" aria-checked={one.name === typeName} aria-pressed={one.name === typeName}
          onClick={() => choose(one)}><Icon name={iconFor(one.icon)} color={typeColor(one)} />{one.name}</button>)}
      </div>
    </fieldset>}
    {read && <p className="instruction" role="status" data-inbox-read>{t("inbox.readFrom", "Filled in from the text of the capture. Check it before you make it.")}</p>}
    {/* The same rows as in a note. Their editors are forms of their own: saving one does not make the object. */}
    {shownType && <div className="inbox-props" onSubmit={(event) => event.stopPropagation()}>
      <ObjectProperties key={shownType.name} host={host} bare type={shownType} types={types!} properties={{ present: true, properties: Object.entries(values), error: null }}
        propertyTypes={{}} canWrite={!busy} relativeDates={settings.relativeDates} media={{ host, path: note.path }} onEdit={edit} onOpen={() => {}} />
    </div>}
    {!types && <>
      <div className="task-form-grid">
        <label className="task-form-field"><span>{t("note.folder", "Folder")}</span>
          <select value={folder} disabled={busy} onChange={(event) => setFolder(event.currentTarget.value)}>
            <option value="">{t("note.vaultRoot", "Main notebook")}</option>
            {folders.map((path) => <option key={path}>{path}</option>)}
          </select></label>
        {!!templates?.templates.length && <div className="task-form-field inbox-template"><TemplatePicker list={templates} value={template} disabled={busy} onChange={setTemplate} /></div>}
      </div>
      <fieldset disabled={busy}>
        <legend>{t("inbox.makeProperties", "Properties")}</legend>
        {extras.map((extra, index) => <div className="inbox-extra" key={index}>
          <input aria-label={t("inbox.propertyName", "Property {number}", { number: index + 1 })} placeholder={t("rules.propertyHint", "name")} value={extra.key}
            autoFocus onChange={(event) => { const key = event.currentTarget.value; setExtras((all) => all.map((one, at) => (at === index ? { ...one, key } : one))); }} />
          <input aria-label={t("inbox.propertyValue", "Value {number}", { number: index + 1 })} placeholder={t("rules.valueHint", "value")} value={extra.value}
            onChange={(event) => { const { value } = event.currentTarget; setExtras((all) => all.map((one, at) => (at === index ? { ...one, value } : one))); }} />
          <button type="button" className="icobtn" aria-label={t("inbox.propertyRemove", "Remove property {number}", { number: index + 1 })}
            onClick={() => setExtras((all) => all.filter((_, at) => at !== index))}><Icon name="x" /></button>
        </div>)}
        <button type="button" className="ghost inbox-extra-add" onClick={() => setExtras((all) => [...all, { key: "", value: "" }])}>
          <Icon name="plus" />{t("inbox.propertyAdd", "Add a property")}</button>
      </fieldset>
    </>}
    {rest && <CaptureText id={id} label={t("inbox.goesIntoNote", "Goes into the note")} text={rest} />}
    {problem && <p role="alert" className="tproblem">{problem}</p>}
    <footer>
      <span className="grow" />
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
      <button type="submit" disabled={busy || !name.trim() || (!!types && !type)}>{busy ? t("common.saving", "Saving…")
        : type ? t("inbox.makeObject", "Make the {type}", { type: type.name }) : t("inbox.makeNote", "Make the note")}</button>
    </footer>
  </Window>;
}

export function CaptureText({ id, label, text }: { id?: string; label: string; text: string }) {
  return <div className="inbox-rest" id={id}><b>{label}</b><p>{text}</p></div>;
}

/** Finds the note a capture is added to. */
export function AppendWindow({ host, note, objects, actions, onClose }: {
  host: NoteHost; note: InboxNote; objects: boolean; actions: InboxActions; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const found = usePaths(host, { ...NOTES, outside: "Templates" }, query).paths?.filter((path) => path !== note.path);
  const words = query.trim().toLowerCase();
  const daily = useDailySettings();
  const [pins, setPins] = useState<PinnedEntry[] | null>(host.listPinned ? null : []);
  useEffect(() => {
    let live = true;
    host.listPinned?.().then((all) => { if (live) setPins(all.filter((pin) => !pin.missing && /\.md$/i.test(pin.path) && pin.path !== note.path)); }, () => { if (live) setPins([]); });
    return () => { live = false; };
  }, [host, note.path]);
  // Shown at once with the pinned ones, so that nothing moves under the finger.
  const paths = pins ? found : undefined;
  const today = !!host.dailyNote && (!words || t("inbox.today", "Today’s daily note").toLowerCase().includes(words));
  const pinned = (pins ?? []).filter((pin) => !words || `${pin.path} ${shownName(pin.path)}`.toLowerCase().includes(words));
  const shown = (paths ?? []).filter((path) => !words || `${path} ${shownName(path)}`.toLowerCase().includes(words)).filter((path) => !pinned.some((pin) => pin.path === path)).slice(0, 50);

  /** Null is today's daily note, made now when there is none. */
  async function pick(chosen: string | null) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await actions.run(note.path, () => withDrawingSaved(note.path, async () => {
        const { source } = await host.readNote(note.path);
        const target = chosen ?? (await host.dailyNote!(todayString(), daily)).path;
        const made = await convertCapture(host, note.path, source, () => appendCapture(host, source, target, objects ? new Date() : null));
        return { path: target, undo: made.undo, undoes: t("inbox.undoAppend", "Undo append"), open: target,
          text: t("inbox.appended", "Added {title} to {target}. The capture is in Trash.", { title: note.title, target: objectFileTitle(target) }) };
      }), true);
      onClose();
    } catch (error) {
      setProblem(objectErrorMessage(error));
      setBusy(false);
    }
  }

  const find = objects ? t("inbox.appendSearch", "Find an object") : t("inbox.appendSearchNote", "Find a note");
  return <Window label={t("inbox.appendTitle", "Append to…")} busy={busy} onClose={onClose}>
    <header><h2>{t("inbox.appendName", "Add {title} to…", { title: note.title })}</h2>
      <button type="button" className="icobtn" aria-label={t("common.close", "Close")} disabled={busy} onClick={onClose}><Icon name="x" /></button></header>
    <input type="search" autoFocus aria-label={find} placeholder={find} value={query} onChange={(event) => setQuery(event.currentTarget.value)}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (!words) return; const first = shown[0] ?? pinned[0]?.path; if (first) void pick(first); else if (today) void pick(null); } }} />
    {paths && (today || pinned.length > 0) && <ul className="inbox-targets inbox-quick" aria-label={t("inbox.quickTargets", "Today and pinned")}>
      {today && <li><button type="button" className="row" data-pick-today disabled={busy} onClick={() => void pick(null)}>
        <Icon name="calendar" /><span>{t("inbox.today", "Today’s daily note")}</span></button></li>}
      {pinned.map(({ path }) => <li key={path}><button type="button" className="row" data-pick-pinned={path} disabled={busy} onClick={() => void pick(path)}>
        <FileIcon path={path} /><span>{objectFileTitle(path)}</span><small><Icon name="pin" />{t("inbox.pinned", "Pinned")}</small></button></li>)}
    </ul>}
    <ul className="inbox-targets" aria-label={find}>
      {!paths && <li role="status">{t("inbox.loading", "Loading…")}</li>}
      {paths && shown.length === 0 && !today && pinned.length === 0 && <li role="status">{t("inbox.appendNone", "No note has this name.")}</li>}
      {shown.map((path) => <li key={path}>
        <button type="button" className="row" data-pick-path={path} disabled={busy} onClick={() => void pick(path)}>
          <FileIcon path={path} /><span>{objectFileTitle(path)}</span><small>{path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""}</small>
        </button>
      </li>)}
    </ul>
    {problem && <p role="alert" className="tproblem">{problem}</p>}
  </Window>;
}

/** An object notebook keeps the items marked as processed at hand, with where they went. */
export function ProcessedItems({ host, refresh, onOpen }: { host: NoteHost; refresh: string; onOpen: (path: string) => void }) {
  const [items, setItems] = useState<InboxItem[]>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const found: Parameters<typeof inboxOrder>[0][number][] = [];
      const paths = await pathsOf(host, { folder: "Inbox", direct: true, endings: [".md"] });
      await Promise.all(paths.map(async (path) => {
        try {
          const note = await host.readNote(path);
          const properties = (await host.properties(note.source)).properties ?? [];
          found.push({ path, properties, preview: captureExcerpt(note.source, shownTitle(path, properties)) });
        } catch { /* gone since it was listed */ }
      }));
      if (live) setItems(inboxOrder(found).processed);
    })().catch(() => undefined);
    return () => { live = false; };
  }, [host, refresh]);
  if (items.length === 0) return null;
  return <details className="inbox-processed">
    <summary>{t("inbox.processedCount", "Processed ({count})", { count: items.length })}</summary>
    <InboxDays items={items} label={t("inbox.processed", "Processed")} row={(item, when) => (
      <InboxRow key={item.path} done path={item.path} title={item.title} excerpt={item.preview} source={item.source} created={item.created} when={when}
        onOpen={() => onOpen(item.path)}
        extra={item.processedTo && <button type="button" className="link" onClick={() => onOpen(`${item.processedTo}.md`)}>
          {t("inbox.wentTo", "Went to {title}", { title: objectFileTitle(item.processedTo) })}</button>} />
    )} />
  </details>;
}

export type { Undo };
