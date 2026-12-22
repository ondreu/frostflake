import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./object-shell.css";
import { errorMessage, type Json, type NoteHost, type ObjectType, type Snapshot } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { captureBody, captureExcerpt, inboxTitle } from "./inbox-model";
import { InboxCapture, InboxDays, InboxEmpty, InboxRow } from "./inbox-parts";
import {
  convertBodyText, convertTitle, initialMapping, inboxOrder, mappedProperties, mappingCounts, mappingMode, objectFileTitle,
  operationProblem, planInboxAction, remap, restorePatch,
  type InboxItem, type MappingState,
} from "./object-shell-model.ts";

// The object notebook's Inbox, loaded on demand: the property mapping of
// Convert, and the Inbox of an object notebook with Convert,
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

// ---------- The shared type change mapping ----------

/**
 * Old property → a property of the new type, or dropped; or start from the
 * new type's template. The Inbox item keeps what is not carried over.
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

// ---------- The Inbox of an object notebook ----------

type Candidate = { path: string; properties: [string, Json][]; preview: string };

async function gatherItems(host: NoteHost): Promise<Candidate[]> {
  const paths = (await host.listPaths()).filter((path) => /^Inbox\/[^/]+\.md$/i.test(path));
  const out: Candidate[] = [];
  await Promise.all(paths.map(async (path) => {
    try {
      const note = await host.readNote(path);
      const found = await host.properties(note.source);
      out.push({ path, properties: found.properties ?? [], preview: captureExcerpt(note.source, inboxTitle(path)) });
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
export async function restore(host: NoteHost, written: Snapshot, earlier: string): Promise<void> {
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

  async function saveCapture(text: string): Promise<boolean> {
    if (!host.captureNote) return false;
    setPending("capture");
    try {
      const title = text.split(/\r?\n/)[0].replace(/^#+\s*/, "").trim().slice(0, 80) || t("inbox.untitled", "Untitled capture");
      await host.captureNote({ title, body: text, source: "app" });
      setStatus(t("inbox.saved", "Saved to the Inbox."));
      changed();
      return true;
    } catch (failure) {
      setStatus(errorMessage(failure));
      return false;
    } finally {
      setPending(null);
    }
  }

  const row = (item: InboxItem, when: string) => (
    <InboxRow key={item.path} path={item.path} title={item.title} excerpt={item.preview} source={item.source} created={item.created} when={when}
      busy={pending !== null} done={item.processed} onOpen={() => onOpen(item.path)}
      doneLabel={t("inbox.markOne", "Mark {title} as processed", { title: item.title })} doneHint={t("inbox.markProcessed", "Mark processed")}
      onDone={canWrite && !item.processed ? () => markProcessed(item) : undefined}
      extra={item.processed && item.processedTo && <span>{t("inbox.wentTo", "Went to")}{" "}
        <button type="button" className="link" data-processed-to={item.processedTo} onClick={() => onOpen(`${item.processedTo}.md`)}>
          {objectFileTitle(item.processedTo)}</button></span>}
      actions={canWrite && !item.processed && <>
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
      </>} />
  );

  return (
    <section className="inbox-view object-inbox" aria-label={t("workspace.inbox", "Inbox")}>
      <header className="inbox-head">
        <h2>{t("workspace.inbox", "Inbox")}</h2>
        <p className="inbox-sub">{candidates ? order.open.length > 0 && t("inbox.waiting", "{count} to process", { count: order.open.length }) : t("inbox.loading", "Loading…")}</p>
      </header>
      {canWrite && host.captureNote && <InboxCapture host={host} busy={pending !== null} onSave={saveCapture} />}
      <div className="inbox-status"><p role="status">{status || error}</p>
        {undo && <button type="button" className="ghost" data-inbox-undo disabled={pending !== null} onClick={() => void runUndo()}>
          <Icon name="undo" />{undo.label}</button>}
      </div>
      {candidates && order.open.length === 0 && <InboxEmpty />}
      <InboxDays items={order.open} label={t("inbox.toProcess", "To process")} row={row} />
      {order.processed.length > 0 && <details className="inbox-processed">
        <summary>{t("inbox.processedCount", "Processed ({count})", { count: order.processed.length })}</summary>
        <InboxDays items={order.processed} label={t("inbox.processed", "Processed")} row={row} />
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
