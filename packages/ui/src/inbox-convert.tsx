import { FileIcon } from "./file-icon";
import { someRows } from "./base-rows.ts";
import { typeColor } from "./type-color.ts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Json, NoteHost, ObjectProperty, ObjectType, VaultRules } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { appendCapture, captureText, captureTags, convertCapture, createTitled, fillNote, typedValue, type Undo } from "./inbox-finish.ts";
import { recognise, saidOf } from "./inbox-recognise.ts";
import { hasVariables } from "./template-variables.ts";
import type { InboxActions } from "./inbox-actions.ts";
import { inboxOrder, objectFileTitle, wikilink, type InboxItem } from "./object-shell-model.ts";
import { propertyLabel } from "./object-props.ts";
import { captureExcerpt, shownTitle, type InboxNote } from "./inbox-model.ts";
import { objectErrorMessage } from "./objects-model.ts";
import { InboxDays, InboxRow } from "./inbox-parts";
import { usePhoneLayer } from "./phone-sheet";
import { Toggle } from "./settings";
import { TemplatePicker, useTemplates } from "./templates";
import { withDrawingSaved } from "./drawing-model";
import { shownName } from "./note-names.ts";
import { usePaths } from "./use-paths.ts";
import { foldersOfVault, noteLink, NOTES, pathsOf, pathsThere } from "./vault-paths.ts";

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

/** Every object of a type, as a base asks for them. */
const objectsOf = (type: string) => `filters: ${JSON.stringify(`type == ${JSON.stringify(type)}`)}\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n`;

type Extra = { key: string; value: string };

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
  const [values, setValues] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState<Extra[]>([]);
  const [folder, setFolder] = useState("");
  const [template, setTemplate] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [source, setSource] = useState<string | null>(null);
  /** What the window read from the capture; null until it did, or when somebody typed first. */
  const [read, setRead] = useState<Record<string, string> | null>(null);
  const touched = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const templates = useTemplates(host);
  const id = useId();
  /** What the type's other objects have in each property, offered while it is typed. */
  const [used, setUsed] = useState<{ type: string; values: Record<string, string[]> }>({ type: "", values: {} });
  const chosen = type?.name;
  useEffect(() => {
    if (!chosen) return;
    const stop = new AbortController();
    someRows(host, null, 1, { properties: true }, { source: objectsOf(chosen), signal: stop.signal }).then((result) => {
      if (!stop.signal.aborted) setUsed({ type: chosen, values: Object.fromEntries(result.properties.map((one) => [one.id.replace(/^note\./, ""), one.values])) });
    }, () => {});
    return () => stop.abort();
  }, [host, chosen]);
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
      setTypeName(found.type);
      setName(found.title);
      setValues(found.properties);
      setRead(found.properties);
    }).catch(() => {});
    return () => { live = false; };
  }, [host, note.path, note.title]);

  const rest = source === null ? "" : captureText(source, note.title, name);
  /** Another type: its own properties, filled with what the text says of them. What somebody typed stays. */
  function choose(next: ObjectType) {
    touched.current = true;
    setTypeName(next.name);
    if (source === null) return;
    const said = saidOf(captureText(source, note.title, ""), next, note.created || null);
    const typed = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== (read?.[key] ?? "")));
    setValues({ ...said, ...typed });
    setRead(said);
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
            const properties = Object.fromEntries(type.properties.flatMap(({ key, auto }) => (!auto && values[key]?.trim() ? [[key, values[key].trim()]] : [])));
            const { path, set } = await createTitled(note.path, title, (name) => host.createObject!({ type: type.name, title: name, properties }));
            // A day nobody named is not today's: the type fills in the day only for what is new.
            for (const { key, auto, default: usual } of type.properties) if (!auto && !values[key]?.trim() && typeof usual === "string" && hasVariables(usual)) set[key] = null;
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
    {read && Object.keys(read).length > 0 && <p className="instruction" role="status" data-inbox-read>{t("inbox.readFrom", "Filled in from the text of the capture. Check it before you make it.")}</p>}
    {type && type.properties.some(({ auto }) => !auto) && <div className="task-form-grid">
      {type.properties.filter(({ auto }) => !auto).map((property) => <PropertyField key={`${type.name} ${property.key}`} property={property} busy={busy}
        value={values[property.key] ?? ""} onChange={(value) => { touched.current = true; setValues((all) => ({ ...all, [property.key]: value })); }}
        used={used.type === type.name ? used.values[property.key] : undefined} host={host} target={types?.find(({ name: other }) => other === property.target)} />)}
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

/** What a list "One, tw" may become: the items before stay, the last one is completed by one not in it yet. */
export function listCompletions(typed: string, used: readonly string[]): string[] {
  const before = typed.slice(0, typed.lastIndexOf(",") + 1).trim();
  const has = new Set(before.split(",").map((item) => item.trim().toLowerCase()));
  return used.filter((one) => !has.has(one.toLowerCase())).map((one) => (before ? `${before} ${one}` : one));
}

/** One property of the new object, asked for in its own kind. */
function PropertyField({ property: { key, kind, many, choices, stars, default: usual }, value, busy, host, target, used = [], onChange }: {
  property: ObjectProperty; value: string; busy: boolean; host: NoteHost; target?: ObjectType; onChange: (value: string) => void;
  /** Values other objects have here. */
  used?: readonly string[];
}) {
  const id = useId();
  const picked = useRef("");
  const [names, setNames] = useState("");
  const links = usePaths(host, kind === "link" ? { endings: [".md"], outside: "Templates", folder: target?.folder } : null, (many ? value.split(",").at(-1)! : value).trim().replace(/^\[\[|\]\]$/g, "")).paths ?? [];
  if (kind === "checkbox") return <div className="task-form-field"><span>{propertyLabel(key)}</span>
    <div className="inbox-toggle"><Toggle label={key} on={value === "true"} onChange={(on) => onChange(String(on))} /></div></div>;
  return <label className="task-form-field"><span>{propertyLabel(key)}</span>
    {choices?.length && kind === "text" ? <select value={value} disabled={busy} onChange={(event) => onChange(event.currentTarget.value)}>
      <option value="">{typeof usual === "string" && usual && !hasVariables(usual) ? t("inbox.usual", "{value} (usual)", { value: usual }) : t("inbox.empty", "Empty")}</option>{choices.map((choice) => <option key={choice}>{choice}</option>)}</select>
    : kind === "link" && many ? <><input list={id} disabled={busy} defaultValue={value.replace(/\[\[|\]\]/g, "")} placeholder={t("inbox.pickNotes", "Pick notes, with commas between them")}
      onInput={(event) => setNames(event.currentTarget.value)}
      onChange={(event) => { const typed = event.currentTarget.value; picked.current = typed; const all = typed.split(",").map((one) => one.trim()).filter(Boolean);
        const links = all.map((one) => one.startsWith("[[") ? one : wikilink(one)); onChange(links.join(", "));
        // Notes of the vault: written by their name, with the folder only when another has that name.
        void pathsThere(host, all.map((one) => `${one}.md`)).then((there) => there.size ? Promise.all(all.map((one, at) => there.has(`${one}.md`) ? noteLink(host, `${one}.md`) : links[at])) : null)
          .then((named) => { if (named && picked.current === typed) onChange(named.join(", ")); }, () => undefined); }} />
      <datalist id={id}>{listCompletions(names, links.map((path) => path.replace(/\.md$/i, ""))).slice(0, 50).map((one) => <option key={one} value={one} />)}</datalist></>
    : kind === "link" ? <><input list={id} disabled={busy} key={value === "" || document.activeElement?.id !== `${id}-link` ? value : "typing"} id={`${id}-link`} defaultValue={value.replace(/^\[\[|\]\]$/g, "")} placeholder={t("inbox.pickNote", "Pick a note")}
      onChange={(event) => { const typed = event.currentTarget.value.trim(); picked.current = typed; onChange(!typed || typed.startsWith("[[") ? typed : wikilink(typed));
        // One of the notes offered: written by its name, with the folder only when another has that name.
        if (links.includes(`${typed}.md`)) void noteLink(host, `${typed}.md`).then((link) => { if (picked.current === typed) onChange(link); }); }} />
      <datalist id={id}>{links.map((path) => <option key={path} value={path.replace(/\.md$/i, "")} />)}</datalist></>
    : kind === "text" || kind === "list" ? <><input list={id} type="text" disabled={busy} value={value}
      placeholder={kind === "list" ? t("inbox.listHint", "One, two, three") : t("inbox.empty", "Empty")} onChange={(event) => onChange(event.currentTarget.value)} />
      <datalist id={id}>{(kind === "list" ? listCompletions(value, used) : used).slice(0, 50).map((one) => <option key={one} value={one} />)}</datalist></>
    : <input type={kind === "date" ? "date" : kind === "number" ? "number" : "text"} step="any" min={stars ? 0 : undefined} max={stars} disabled={busy} value={value}
      placeholder={t("inbox.empty", "Empty")} onChange={(event) => onChange(event.currentTarget.value)} />}
  </label>;
}

/** Finds the note a capture is added to. */
export function AppendWindow({ host, note, objects, actions, onClose }: {
  host: NoteHost; note: InboxNote; objects: boolean; actions: InboxActions; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const paths = usePaths(host, { ...NOTES, outside: "Templates" }, query).paths?.filter((path) => path !== note.path);
  const words = query.trim().toLowerCase();
  const shown = (paths ?? []).filter((path) => !words || `${path} ${shownName(path)}`.toLowerCase().includes(words)).slice(0, 50);

  async function pick(target: string) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await actions.run(note.path, () => withDrawingSaved(note.path, async () => {
        const { source } = await host.readNote(note.path);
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
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (words && shown[0]) void pick(shown[0]); } }} />
    <ul className="inbox-targets" aria-label={find}>
      {!paths && <li role="status">{t("inbox.loading", "Loading…")}</li>}
      {paths && shown.length === 0 && <li role="status">{t("inbox.appendNone", "No note has this name.")}</li>}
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
