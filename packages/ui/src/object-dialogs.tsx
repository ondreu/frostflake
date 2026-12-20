import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./object-shell.css";
import { errorMessage, type Json, type NoteHost, type NotebookPropertyKind, type ObjectOperationReceipt, type ObjectType,
  type SchemaChange, type SchemaChangePlan, type Snapshot, type TypeChangePlan } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { captureBody, previewLine } from "./inbox-model";
import {
  convertBodyText, convertTitle, initialMapping, inboxOrder, mappedProperties, mappingCounts, mappingMode, objectFileTitle,
  operationProblem, planInboxAction, propertyKeyProblem, remap, restorePatch, schemaChangeSummary,
  type InboxItem, type MappingState,
} from "./object-shell-model.ts";

// The object notebook's dialogs, loaded on demand: the schema editor of
// Settings → Objects, the shared type change mapping (Change type… and the
// Inbox's Convert), and the Inbox of an object notebook with Convert,
// Append and Mark processed. Every write is a host method that checks
// revisions; a refusal changes nothing and is said in a plain sentence.

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

/** A modal `<dialog>` that opens on mount and gives focus back on close. */
function Modal({ label, className = "", onClose, children }: { label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    return () => {
      element?.close?.();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return <dialog ref={dialog} className={`new-object object-dialog ${className}`} aria-label={label}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>{children}</dialog>;
}

// ---------- Settings → Objects: properties of a type ----------

const KINDS: { kind: NotebookPropertyKind; label: string }[] = [
  { kind: "text", label: "Text" }, { kind: "number", label: "Number" }, { kind: "date", label: "Date" },
  { kind: "checkbox", label: "Checkbox" }, { kind: "list", label: "List" }, { kind: "link", label: "Link" },
];

type Pending = { type: ObjectType; change: SchemaChange; plan: SchemaChangePlan };
type Done = { id: string; sentence: string };

/**
 * The only place an object notebook's schema changes. Add, rename and
 * remove go through a preview with the exact counts, then one apply, then a
 * named Undo.
 */
export function SchemaEditor({ host, types, canWrite, onChanged }: {
  host: NoteHost; types: ObjectType[]; canWrite: boolean; onChanged: () => void;
}) {
  const [typeName, setTypeName] = useState(types[0]?.name ?? "");
  const type = types.find((candidate) => candidate.name === typeName) ?? types[0];
  const [adding, setAdding] = useState({ key: "", kind: "text" as NotebookPropertyKind });
  const [renaming, setRenaming] = useState<{ key: string; to: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const usable = canWrite && !!host.previewSchemaChange && !!host.applySchemaChange;

  async function preview(change: SchemaChange) {
    if (!type || busy) return;
    const keys = type.properties.map((property) => property.key);
    const early = change.action === "add" ? propertyKeyProblem(change.key, keys, t)
      : change.action === "rename" ? propertyKeyProblem(change.to, keys, t) : "";
    if (early) { setProblem(early); return; }
    setBusy(true);
    setProblem("");
    try {
      const clean: SchemaChange = change.action === "add" ? { ...change, key: change.key.trim() }
        : change.action === "rename" ? { ...change, to: change.to.trim() } : change;
      setPending({ type, change: clean, plan: await host.previewSchemaChange!(type.name, clean) });
    } catch (failure) {
      setProblem(operationProblem(failure, t));
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!pending || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const receipt = await host.applySchemaChange!(pending.type.name, pending.change, pending.plan.id);
      const summary = schemaChangeSummary(pending.type, pending.change, pending.plan, t);
      setDone({ id: receipt.id, sentence: summary.sentence });
      setPending(null);
      setAdding({ key: "", kind: "text" });
      setRenaming(null);
      onChanged();
    } catch (failure) {
      setPending(null);
      setProblem(operationProblem(failure, t));
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (!done || busy || !host.undoSchemaChange) return;
    setBusy(true);
    setProblem("");
    try {
      await host.undoSchemaChange(done.id);
      setDone(null);
      setProblem(t("objects.schemaUndone", "Undone. Every note is as it was before."));
      onChanged();
    } catch (failure) {
      setProblem(operationProblem(failure, t));
    } finally {
      setBusy(false);
    }
  }

  if (!type) return null;
  const summary = pending ? schemaChangeSummary(pending.type, pending.change, pending.plan, t) : null;
  return (
    <section className="schema-editor" aria-label={t("objects.schemaTitle", "Properties of a type")}>
      <h3 className="obj-sub">{t("objects.schemaTitle", "Properties of a type")}</h3>
      <p className="instruction">{t("objects.schemaIntro", "A property added here is added to every object of the type and to the ones you create later. Rename and remove change them all at once, and you can undo it.")}</p>
      <label>{t("objects.schemaType", "Type")}
        <select aria-label={t("objects.schemaType", "Type")} value={type.name} disabled={busy} onChange={(event) => { setTypeName(event.currentTarget.value); setRenaming(null); setProblem(""); }}>
          {types.map((candidate) => <option key={candidate.name} value={candidate.name}>{candidate.name}</option>)}
        </select>
      </label>
      <ul className="obj-props schema-props" aria-label={t("objects.schemaList", "{type} properties", { type: type.name })}>
        {type.properties.length === 0 && <li className="instruction">{t("objects.schemaNone", "No properties yet.")}</li>}
        {type.properties.map((property) => <li key={property.key} data-property={property.key}>
          {renaming?.key === property.key ? (
            <form className="schema-rename" onSubmit={(event) => { event.preventDefault(); void preview({ action: "rename", key: property.key, to: renaming.to }); }}>
              <input aria-label={t("objects.schemaNewName", "New name for {key}", { key: property.key })} value={renaming.to} autoFocus
                onChange={(event) => setRenaming({ key: property.key, to: event.currentTarget.value })} />
              <button type="submit" disabled={busy}>{t("objects.schemaRename", "Rename")}</button>
              <button type="button" className="secondary" onClick={() => setRenaming(null)}>{t("common.cancel", "Cancel")}</button>
            </form>
          ) : <>
            <b>{property.key}</b>
            <span className="instruction">{KINDS.find((each) => each.kind === property.kind)?.label ?? property.kind}</span>
            {usable && <>
              <button type="button" className="secondary" disabled={busy}
                aria-label={t("objects.schemaRenameOne", "Rename {key}", { key: property.key })}
                onClick={() => { setProblem(""); setRenaming({ key: property.key, to: property.key }); }}>{t("objects.schemaRename", "Rename")}</button>
              <button type="button" className="secondary" disabled={busy}
                aria-label={t("objects.schemaRemoveOne", "Remove {key}", { key: property.key })}
                onClick={() => void preview({ action: "remove", key: property.key })}>{t("objects.schemaRemove", "Remove")}</button>
            </>}
          </>}
        </li>)}
      </ul>
      {usable && <form className="schema-add" onSubmit={(event) => { event.preventDefault(); void preview({ action: "add", key: adding.key, kind: adding.kind }); }}>
        <input aria-label={t("objects.schemaAddName", "New property name")} placeholder={t("objects.schemaAddPlaceholder", "Property name")}
          value={adding.key} disabled={busy} onChange={(event) => setAdding({ ...adding, key: event.currentTarget.value })} />
        <select aria-label={t("objects.schemaAddKind", "New property kind")} value={adding.kind} disabled={busy}
          onChange={(event) => setAdding({ ...adding, kind: event.currentTarget.value as NotebookPropertyKind })}>
          {KINDS.map((each) => <option key={each.kind} value={each.kind}>{each.label}</option>)}
        </select>
        <button type="submit" disabled={busy || !adding.key.trim()}>{t("objects.schemaAdd", "Add property")}</button>
      </form>}
      {!usable && <p className="instruction" role="status">{canWrite
        ? t("objects.schemaUnavailable", "This app cannot change the properties of a type.")
        : t("objects.readOnly", "This vault is open read-only.")}</p>}
      {done && <p className="instruction schema-done" role="status">{done.sentence}{" "}
        <button type="button" className="secondary" data-schema-undo disabled={busy} onClick={() => void undo()}>
          {t("objects.schemaUndo", "Undo property change")}</button></p>}
      {problem && <p className="obj-problem" role="alert">{problem}</p>}
      {pending && summary && <Modal label={summary.title} onClose={() => setPending(null)}>
        <header><h2>{summary.title}</h2></header>
        <p className="schema-sentence" data-schema-sentence>{summary.sentence}</p>
        {summary.valueNote && <p className="instruction" data-schema-values>{summary.valueNote}</p>}
        <p className="instruction">{t("objects.schemaOutside", "Only the properties of these notes change; their text stays as it is.")}</p>
        <div className="actions">
          <button type="button" disabled={busy} data-schema-apply onClick={() => void apply()}>{t("objects.schemaApply", "Change {count} notes", { count: pending.plan.files.filter((file) => file.splice !== null).length })}</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setPending(null)}>{t("common.cancel", "Cancel")}</button>
        </div>
      </Modal>}
    </section>
  );
}

// ---------- The shared type change mapping ----------

/**
 * Old property → a property of the new type, or dropped; or start from the
 * new type's template. Used by Change type… and by the Inbox's Convert.
 */
export function TypeMappingDialog({ title, types, from, properties, initialType, confirmLabel, preview, onConfirm, onClose }: {
  title: string;
  types: ObjectType[];
  /** The current type's name, left out of the choices. */
  from: string;
  properties: [string, Json][];
  initialType?: string;
  confirmLabel: (type: ObjectType) => string;
  /** Optional read-only check that names what will happen; a refusal is shown and nothing changes. */
  preview?: (type: ObjectType, state: MappingState) => Promise<string>;
  onConfirm: (type: ObjectType, state: MappingState) => Promise<void>;
  onClose: () => void;
}) {
  const choices = types.filter((type) => type.name !== from && type.name !== "File" && type.name !== "Inbox item");
  const [typeName, setTypeName] = useState(initialType && choices.some((type) => type.name === initialType) ? initialType : choices[0]?.name ?? "");
  const type = choices.find((candidate) => candidate.name === typeName);
  const [state, setState] = useState<MappingState>(() => type ? initialMapping(properties, type) : { mode: "map", rows: [] });
  const [checked, setChecked] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (type) setState((current) => ({ ...initialMapping(properties, type), mode: current.mode }));
    setChecked("");
    setProblem("");
  }, [typeName]); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirm() {
    if (!type || busy) return;
    setBusy(true);
    setProblem("");
    try {
      if (preview && !checked) {
        setChecked(await preview(type, state));
        return;
      }
      await onConfirm(type, state);
    } catch (failure) {
      setChecked("");
      setProblem(operationProblem(failure, t));
    } finally {
      setBusy(false);
    }
  }

  const counts = mappingCounts(state);
  return (
    <Modal label={title} className="type-mapping" onClose={onClose}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
      </header>
      {choices.length === 0 && <p className="instruction">{t("objects.noOtherType", "There is no other type to choose.")}</p>}
      {choices.length > 0 && <>
        <label>{t("objects.newTypeLabel", "New type")}
          <select aria-label={t("objects.newTypeLabel", "New type")} value={typeName} disabled={busy} data-mapping-type onChange={(event) => setTypeName(event.currentTarget.value)}>
            {choices.map((candidate) => <option key={candidate.name} value={candidate.name}>{candidate.name}</option>)}
          </select>
        </label>
        <div className="seg" role="group" aria-label={t("objects.mappingMode", "Properties")}>
          <button type="button" aria-pressed={state.mode === "map"} disabled={busy}
            onClick={() => { setChecked(""); setState({ ...state, mode: "map" }); }}>{t("objects.mappingKeep", "Map the properties")}</button>
          <button type="button" aria-pressed={state.mode === "template"} disabled={busy}
            onClick={() => { setChecked(""); setState({ ...state, mode: "template" }); }}>{t("objects.mappingTemplate", "Start from the new template")}</button>
        </div>
        {state.mode === "map" && type && (state.rows.length === 0
          ? <p className="instruction">{t("objects.mappingNothing", "This note has no properties to carry over.")}</p>
          : <table className="mapping-table">
            <thead><tr><th>{t("objects.mappingFrom", "Property")}</th><th>{t("objects.mappingValue", "Value")}</th><th>{t("objects.mappingTo", "Goes to")}</th></tr></thead>
            <tbody>{state.rows.map((row) => <tr key={row.from} data-mapping-row={row.from}>
              <td>{row.from}</td>
              <td className="instruction">{typeof row.value === "string" ? row.value : JSON.stringify(row.value)}</td>
              <td><select aria-label={t("objects.mappingFor", "Where {key} goes", { key: row.from })} value={row.to ?? ""} disabled={busy}
                onChange={(event) => { setChecked(""); setState(remap(state, row.from, event.currentTarget.value || null)); }}>
                <option value="">{t("objects.mappingDrop", "Leave it out")}</option>
                {type.properties.map((property) => <option key={property.key} value={property.key}>{property.key}</option>)}
              </select></td>
            </tr>)}</tbody>
          </table>)}
        <p className="instruction" data-mapping-counts>{state.mode === "template"
          ? t("objects.mappingTemplateNote", "The properties start from the {type} template; the old values are left out.", { type: typeName })
          : t("objects.mappingCounts", "{kept} kept, {dropped} left out.", counts)}</p>
        {checked && <p className="schema-sentence" role="status" data-mapping-preview>{checked}</p>}
      </>}
      {problem && <p className="obj-problem" role="alert">{problem}</p>}
      <div className="actions">
        <button type="button" disabled={busy || !type} data-mapping-confirm onClick={() => void confirm()}>
          {type ? (preview && !checked ? t("objects.mappingCheck", "Review") : confirmLabel(type)) : t("common.ok", "OK")}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
      </div>
    </Modal>
  );
}

/** Change type… for one typed note: the core's preview, then its apply, with one Undo. */
export function ChangeTypeDialog({ host, types, note, onClose, onChanged }: {
  host: NoteHost; types: ObjectType[]; note: Snapshot; onClose: () => void;
  /** The note moved to `to`; `undo` reverses it (refused with a sentence when a file changed since). */
  onChanged: (result: { from: string; to: string; type: string; undo: () => Promise<string> }) => void;
}) {
  const [properties, setProperties] = useState<[string, Json][] | null>(null);
  const plan = useRef<TypeChangePlan | null>(null);
  useEffect(() => {
    let live = true;
    host.properties(note.source).then((found) => { if (live) setProperties(found.properties ?? []); }, () => { if (live) setProperties([]); });
    return () => { live = false; };
  }, [host, note.source]);
  if (!properties) return null;
  const from = String(properties.find(([key]) => key === "type")?.[1] ?? "");
  return <TypeMappingDialog title={t("objects.changeTypeTitle", "Change type")} types={types} from={from} properties={properties}
    confirmLabel={(type) => t("objects.changeTypeTo", "Change to {type}", { type: type.name })}
    preview={async (type, state) => {
      const next = await host.previewTypeChange!(note.path, type.name, mappingMode(state));
      plan.current = next;
      const counts = mappingCounts(state);
      return [
        next.to !== next.from ? t("objects.changeTypeMoves", "It moves to {to}.", { to: objectFileTitle(next.to) }) : "",
        next.links.length ? t("objects.changeTypeLinks", "{count} links to it are updated.", { count: next.links.length }) : "",
        state.mode === "template" ? t("objects.changeTypeFresh", "Its properties start from the {type} template.", { type: type.name })
          : t("objects.mappingCounts", "{kept} kept, {dropped} left out.", counts),
      ].filter(Boolean).join(" ");
    }}
    onConfirm={async (type, state) => {
      const current = plan.current;
      if (!current) return;
      const receipt: ObjectOperationReceipt = await host.applyTypeChange!(note.path, type.name, mappingMode(state), current.id);
      onChanged({ from: note.path, to: current.to, type: type.name, undo: async () => {
        await host.undoTypeChange!(receipt.id);
        return t("objects.changeTypeUndone", "Changed back to {type}.", { type: from });
      } });
    }}
    onClose={onClose} />;
}

// ---------- The Inbox of an object notebook ----------

type Candidate = { path: string; properties: [string, Json][]; preview: string };

async function gatherItems(host: NoteHost): Promise<Candidate[]> {
  const paths = (await host.listPaths()).filter((path) => /^Inbox\/[^/]+\.md$/i.test(path));
  const out: Candidate[] = [];
  await Promise.all(paths.map(async (path) => {
    try {
      const note = await host.readNote(path);
      const found = await host.properties(note.source);
      out.push({ path, properties: found.properties ?? [], preview: previewLine(note.source) });
    } catch { /* gone since it was listed */ }
  }));
  return out;
}

type InboxUndo = { label: string; run: () => Promise<void> };

/** Marks one item processed at the revision read before the action; returns the item as written. */
async function markItem(host: NoteHost, before: Snapshot, set: Record<string, Json>): Promise<Snapshot> {
  const patch = await host.planPropertyEdit(before.source, { set });
  if (!patch) return before;
  return host.editNote({ path: before.path, revision: before.revision, patches: [patch] });
}

/** Puts a note's earlier bytes back, only if it is still as our own write left it. */
async function restore(host: NoteHost, written: Snapshot, earlier: string): Promise<void> {
  await host.editNote({ path: written.path, revision: written.revision, patches: [restorePatch(written.source, earlier)] });
}

/** A searchable list of objects to append to (the switcher's choice of notes, with their type folder). */
function ObjectPicker({ host, exclude, onPick, onClose }: {
  host: NoteHost; exclude: string; onPick: (path: string) => void; onClose: () => void;
}) {
  const [paths, setPaths] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let live = true;
    host.listPaths().then((all) => {
      if (live) setPaths(all.filter((path) => /\.md$/i.test(path) && !/\.excalidraw\.md$/i.test(path)
        && !path.startsWith("Templates/") && path !== exclude && !path.split("/").some((part) => part.startsWith("."))));
    }, () => { if (live) setPaths([]); });
    return () => { live = false; };
  }, [host, exclude]);
  const words = query.trim().toLowerCase();
  const shown = (paths ?? []).filter((path) => !words || path.toLowerCase().includes(words)).slice(0, 50);
  return (
    <Modal label={t("inbox.appendTitle", "Append to…")} onClose={onClose}>
      <header>
        <h2>{t("inbox.appendTitle", "Append to…")}</h2>
        <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
      </header>
      <input type="search" autoFocus aria-label={t("inbox.appendSearch", "Find an object")} placeholder={t("inbox.appendSearch", "Find an object")}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      <ul className="object-picker" role="listbox" aria-label={t("inbox.appendChoices", "Objects")}>
        {!paths && <li role="status">{t("objects.loading", "Loading objects…")}</li>}
        {shown.map((path) => <li key={path}>
          <button type="button" className="row" role="option" aria-selected="false" data-pick-path={path} onClick={() => onPick(path)}>
            <Icon name="file" /><span>{objectFileTitle(path)}</span><small>{path.includes("/") ? path.slice(0, path.indexOf("/")) : ""}</small>
          </button>
        </li>)}
      </ul>
    </Modal>
  );
}

/**
 * The Inbox of an object notebook: unprocessed items first, processed ones
 * below with where they went. Convert makes a new object from the item's
 * text and keeps the item as the processed record; Append adds its text to
 * another object under a dated heading; Mark processed only flags it.
 * Each action has one Undo that puts the exact earlier bytes back.
 */
export function ObjectInbox({ host, types, canWrite, refresh, onOpen, onProcessed }: {
  host: NoteHost; types: ObjectType[]; canWrite: boolean; refresh: number;
  onOpen: (path: string) => void; onProcessed: () => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [converting, setConverting] = useState<{ item: InboxItem; properties: [string, Json][] } | null>(null);
  const [appending, setAppending] = useState<InboxItem | null>(null);
  const [undo, setUndo] = useState<InboxUndo | null>(null);
  const [capture, setCapture] = useState<string | null>(null);

  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let live = true;
    gatherItems(host).then((found) => { if (live) { setCandidates(found); setError(""); } },
      (failure) => { if (live) setError(errorMessage(failure)); });
    return () => { live = false; };
  }, [host, refresh, version]);

  const order = inboxOrder(candidates ?? []);
  const changed = () => { reload(); onProcessed(); };

  async function act(item: InboxItem, run: () => Promise<{ message: string; undo: InboxUndo }>) {
    setPending(item.path);
    setStatus("");
    try {
      const result = await run();
      setUndo(result.undo);
      setStatus(result.message);
      changed();
    } catch (failure) {
      setStatus(operationProblem(failure, t));
    } finally {
      setPending(null);
    }
  }

  function markProcessed(item: InboxItem) {
    void act(item, async () => {
      const before = await host.readNote(item.path);
      const written = await markItem(host, before, planInboxAction({ kind: "processed" }).mark.set);
      return {
        message: t("inbox.markedProcessed", "Marked {title} as processed.", { title: item.title }),
        undo: { label: t("inbox.undoProcessed", "Undo mark processed"), run: () => restore(host, written, before.source) },
      };
    });
  }

  async function convert(item: InboxItem, type: ObjectType, state: MappingState) {
    if (!host.createObject) return;
    const before = await host.readNote(item.path);
    const receipt = await host.createObject({ type: type.name, title: convertTitle(item), properties: mappedProperties(state, type) });
    let object = await host.readNote(receipt.path);
    try {
      const body = convertBodyText(object.source, captureBody(before.source), convertTitle(item));
      if (body) {
        const end = byteLength(object.source);
        object = await host.editNote({ path: object.path, revision: object.revision, patches: [{ startByte: end, endByte: end, replacement: body }] });
      }
      const written = await markItem(host, before, planInboxAction({ kind: "convert", type: type.name }, { path: object.path }).mark.set);
      const created = object;
      setUndo({
        label: t("inbox.undoConvert", "Undo convert"),
        run: async () => {
          if (!host.deleteNote) throw { kind: "failed", code: "read_only" };
          await host.deleteNote({ path: created.path, expectedRevision: created.revision });
          await restore(host, written, before.source);
        },
      });
      setStatus(t("inbox.converted", "Converted {title} to a {type}.", { title: item.title, type: type.name }));
      setConverting(null);
      changed();
    } catch (failure) {
      // The new object goes to Trash again so a half-done Convert leaves only the item as it was.
      await host.deleteNote?.({ path: object.path, expectedRevision: object.revision }).catch(() => undefined);
      throw failure;
    }
  }

  function append(item: InboxItem, target: string) {
    setAppending(null);
    void act(item, async () => {
      const before = await host.readNote(item.path);
      const destination = await host.readNote(target);
      const plan = planInboxAction({ kind: "append", target }, { target: destination.source, body: captureBody(before.source), day: new Date() });
      const end = byteLength(destination.source);
      const appended = await host.editNote({ path: target, revision: destination.revision,
        patches: [{ startByte: end, endByte: end, replacement: plan.append ?? "" }] });
      let written: Snapshot;
      try {
        written = await markItem(host, before, plan.mark.set);
      } catch (failure) {
        await restore(host, appended, destination.source).catch(() => undefined);
        throw failure;
      }
      return {
        message: t("inbox.appended", "Added {title} to {target}.", { title: item.title, target: objectFileTitle(target) }),
        undo: {
          label: t("inbox.undoAppend", "Undo append"),
          run: async () => {
            await restore(host, appended, destination.source);
            await restore(host, written, before.source);
          },
        },
      };
    });
  }

  async function runUndo() {
    if (!undo || pending) return;
    setPending("undo");
    try {
      await undo.run();
      setUndo(null);
      setStatus(t("inbox.undone", "Undone."));
      changed();
    } catch (failure) {
      setStatus(operationProblem(failure, t));
    } finally {
      setPending(null);
    }
  }

  async function saveCapture() {
    const text = (capture ?? "").trim();
    if (!text || !host.captureNote) return;
    setPending("capture");
    try {
      const title = text.split(/\r?\n/)[0].replace(/^#+\s*/, "").trim().slice(0, 80) || t("inbox.untitled", "Untitled capture");
      await host.captureNote({ title, body: text, source: "app" });
      setCapture(null);
      setStatus(t("inbox.saved", "Saved to the inbox."));
      changed();
    } catch (failure) {
      setStatus(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  const row = (item: InboxItem) => (
    <li key={item.path} data-path={item.path} className="inbox-row">
      <div className="inbox-row-main">
        <button type="button" className="link inbox-title" title={item.title} onClick={() => onOpen(item.path)}>{item.title}</button>
        {item.preview && item.preview !== item.title && <span className="inbox-preview">{item.preview}</span>}
        {item.processed && item.processedTo && <span className="inbox-preview">{t("inbox.wentTo", "Went to")}{" "}
          <button type="button" className="link" data-processed-to={item.processedTo} onClick={() => onOpen(`${item.processedTo}.md`)}>
            {objectFileTitle(item.processedTo)}</button></span>}
      </div>
      {item.created && <span className="inbox-created"><time dateTime={item.created}>{item.created.slice(0, 10)}</time></span>}
      {canWrite && !item.processed && <div className="inbox-actions">
        <button type="button" className="secondary" disabled={pending !== null} data-inbox-convert
          aria-label={t("inbox.convertOne", "Convert {title}", { title: item.title })}
          onClick={() => {
            void host.readNote(item.path).then((note) => host.properties(note.source))
              .then((found) => setConverting({ item, properties: found.properties ?? [] }),
                (failure) => setStatus(operationProblem(failure, t)));
          }}>{t("inbox.convert", "Convert to…")}</button>
        <button type="button" className="secondary" disabled={pending !== null} data-inbox-append
          aria-label={t("inbox.appendOne", "Append {title} to another object", { title: item.title })}
          onClick={() => setAppending(item)}>{t("inbox.append", "Append to…")}</button>
        <button type="button" className="secondary" disabled={pending !== null} data-inbox-processed
          aria-label={t("inbox.markOne", "Mark {title} as processed", { title: item.title })}
          onClick={() => markProcessed(item)}>{pending === item.path ? t("inbox.processing", "Processing…") : t("inbox.markProcessed", "Mark processed")}</button>
      </div>}
    </li>
  );

  return (
    <section className="inbox-view object-inbox" aria-label={t("workspace.inbox", "Inbox")}>
      <header className="inbox-head">
        <div>
          <h2>{t("workspace.inbox", "Inbox")}</h2>
          <p className="inbox-sub">{candidates ? t("inbox.waiting", "{count} to process", { count: order.open.length }) : t("inbox.loading", "Loading…")}</p>
        </div>
        <span className="grow" />
        <p className="status" role="status">{status || error}</p>
        {undo && <button type="button" className="secondary" data-inbox-undo disabled={pending !== null} onClick={() => void runUndo()}>{undo.label}</button>}
        {canWrite && host.captureNote && <button type="button" className="secondary" disabled={pending !== null}
          onClick={() => setCapture(capture === null ? "" : null)}>{capture === null ? t("inbox.captureButton", "Capture") : t("common.cancel", "Cancel")}</button>}
      </header>
      {capture !== null && <form className="inbox-capture" onSubmit={(event) => { event.preventDefault(); void saveCapture(); }}>
        <label>{t("inbox.capture", "Capture something")}
          <textarea autoFocus value={capture} disabled={pending !== null} placeholder={t("inbox.captureHint", "A thought, a link, a quote…")}
            onChange={(event) => setCapture(event.currentTarget.value)} />
        </label>
        <div className="actions"><button type="submit" disabled={!capture.trim() || pending !== null}>{t("inbox.saveCapture", "Save to inbox")}</button></div>
      </form>}
      {candidates && order.open.length === 0 && <p className="instruction">{t("inbox.allProcessed", "Nothing to process. New captures appear here.")}</p>}
      <ul className="inbox-list" aria-label={t("inbox.toProcess", "To process")}>{order.open.map(row)}</ul>
      {order.processed.length > 0 && <details className="inbox-processed">
        <summary>{t("inbox.processedCount", "Processed ({count})", { count: order.processed.length })}</summary>
        <ul className="inbox-list" aria-label={t("inbox.processed", "Processed")}>{order.processed.map(row)}</ul>
      </details>}
      {converting && <TypeMappingDialog title={t("inbox.convertTitle", "Convert {title}", { title: converting.item.title })}
        types={types} from="Inbox item" properties={converting.properties} initialType="Task"
        confirmLabel={(type) => t("inbox.convertTo", "Convert to {type}", { type: type.name })}
        onConfirm={(type, state) => convert(converting.item, type, state)} onClose={() => setConverting(null)} />}
      {appending && <ObjectPicker host={host} exclude={appending.path} onClose={() => setAppending(null)}
        onPick={(target) => append(appending, target)} />}
    </section>
  );
}
