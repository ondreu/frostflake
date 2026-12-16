import { useEffect, useId, useRef, useState } from "react";
import { errorMessage, type NoteHost, type ObjectProperty, type ObjectReceipt, type ObjectType } from "./host";
import { TemplatePicker, templateFolder, useTemplates } from "./templates";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { createdSentence, linkSuggestions, objectErrorMessage, precheckObject, propertyValues, startingInputs, startingTypeName } from "./objects-model";

// "New object": a button with a type menu for the sidebar, and the dialog
// that asks for a type, a title, and the type's properties.

/** The V9 type picker, anchored to the New object button on every surface. */
export function NewObjectButton({ types, plain, disabled, floating = false, onPick, onNote }: {
  types: ObjectType[]; plain: boolean; disabled?: boolean; floating?: boolean;
  onPick: (type: string) => void; onNote: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const hasTypes = types.length > 0;
  const label = hasTypes ? t("workspace.newObject", "New object") : t("note.new", "New note");

  function close(restore = false) {
    setOpen(false);
    if (restore) trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div className={`new-object-row${floating ? " object-picker-floating" : ""}`} ref={box}>
      <div className="new-object-split">
        <button type="button" className={floating ? "fab" : "new-obj"} disabled={disabled} aria-label={label}
          aria-haspopup={hasTypes ? "menu" : undefined} aria-expanded={hasTypes ? open : undefined}
          aria-controls={open ? id : undefined} onClick={(event) => {
            trigger.current = event.currentTarget;
            if (hasTypes) setOpen(!open);
            else onNote();
          }}>
          <Icon name="plus" />{!floating && <span>{label}</span>}
        </button>
        {hasTypes && !floating && <button type="button" className="new-obj-arrow" disabled={disabled}
          aria-label={t("objects.chooseType", "Choose an object type")} aria-haspopup="menu" aria-expanded={open}
          aria-controls={open ? id : undefined} onClick={(event) => { trigger.current = event.currentTarget; setOpen(!open); }}>
          <Icon name="chevron" className="down-icon" />
        </button>}
      </div>
      {open && (
        <div className="new-object-menu" role="menu" id={id} ref={menu} aria-label={t("objects.types", "Object types")}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); close(true); return; }
            if (event.key === "Tab") { close(true); return; }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
              : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          }}>
          {types.map((type) => (
            <button key={type.name} type="button" role="menuitem" tabIndex={-1} onClick={() => { close(true); onPick(type.name); }}>
              <Icon name={iconFor(type.icon)} /><span>{type.name}</span>
            </button>
          ))}
          {plain && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { close(true); onNote(); }}>
            <Icon name="file" />{t("note.new", "New note")}
          </button>}
        </div>
      )}
    </div>
  );
}

export function NewNoteDialog({ host, onClose, onCreated, onCreatedReceipt }: {
  host: NoteHost; onClose: () => void; onCreated: (path: string) => void;
  /** Receives the full receipt (cursor offset) when given; onCreated still fires. */
  onCreatedReceipt?: (receipt: { path: string; cursor_byte?: number }) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  const [template, setTemplate] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const templates = useTemplates(host);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    let live = true;
    host.listPaths().then((items) => { if (live) setPaths(items); }, () => {});
    return () => { live = false; if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, [host]);
  const directories = paths.flatMap((path) => {
    const parts = path.split("/");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
  });
  const folders = [...new Set(directories)].sort();
  const label = t("note.new", "New note");
  return (
    <dialog ref={dialog} className="new-object" aria-label={label} onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !title.trim() || !host.createNote) return;
        setSaving(true);
        setError("");
        try {
          const receipt = await host.createNote({ title: title.trim(), folder, templatePath: template || undefined });
          onCreatedReceipt?.(receipt);
          onCreated(receipt.path);
        } catch (problem) {
          setError(errorMessage(problem));
          setSaving(false);
        }
      }}>
        <h2>{label}</h2>
        <label>{t("note.title", "Title")}
          <input value={title} autoFocus required disabled={saving} onChange={(event) => setTitle(event.currentTarget.value)} />
        </label>
        <TemplatePicker list={templates} value={template} disabled={saving} onChange={setTemplate}
          onNewTemplate={async (folderName) => {
            // Create the first template in the templates folder and open it
            // so the beginner writes the shape, then it is picked from here.
            try {
              setSaving(true);
              const receipt = await host.createNote!({ title: t("templates.untitled", "Untitled template"), folder: folderName, body: "" });
              setTemplate(receipt.path);
              onCreated(receipt.path);
            } catch (problem) {
              setError(errorMessage(problem));
            } finally { setSaving(false); }
          }} />
        <details>
          <summary>{t("note.creationOptions", "Folder")}</summary>
          <label>{t("note.folder", "Folder")}
            <select aria-label={t("note.folder", "Folder")} value={folder} disabled={saving} onChange={(event) => setFolder(event.currentTarget.value)}>
              <option value="" title={t("note.vaultRootPrecise", "Vault root")}>{t("note.vaultRoot", "Main notebook")}</option>
              {folders.map((path) => <option key={path}>{path}</option>)}
            </select>
          </label>
        </details>
        {error && <p role="alert" className="notice">{error}</p>}
        <div className="actions">
          <button type="submit" disabled={saving || !title.trim()}>{t("note.create", "Create note")}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
        </div>
      </form>
    </dialog>
  );
}

/** The names of the notes a link property can point at (see objects-model). */
function suggestions(paths: string[] | null, target: ObjectType | undefined): string[] {
  if (!paths || !target) return [];
  return linkSuggestions(paths, [target], { key: "", kind: "link", target: target.name });
}


function PropertyInput({ property, value, targets, paths, onChange }: {
  property: ObjectProperty; value: string | boolean; targets: ObjectType[]; paths: string[] | null;
  onChange: (value: string | boolean) => void;
}) {
  const list = useId();
  if (property.kind === "checkbox") {
    return (
      <label className="obj-check">
        <input type="checkbox" checked={value === true} onChange={(event) => onChange(event.currentTarget.checked)} />
        <span>{property.key}</span>
      </label>
    );
  }
  const names = property.kind === "link" ? suggestions(paths, targets.find((type) => type.name === property.target)) : [];
  return (
    <label>
      {property.key}
      <input value={String(value)} type={property.kind === "date" ? "date" : property.kind === "number" ? "number" : "text"}
        step={property.kind === "number" ? "any" : undefined} list={names.length ? list : undefined}
        placeholder={property.kind === "list" ? "a, b, c" : property.kind === "link" ? `A ${property.target ?? ""} note` : ""}
        onChange={(event) => onChange(event.currentTarget.value)} />
      {names.length > 0 && <datalist id={list}>{names.map((name) => <option key={name} value={name} />)}</datalist>}
    </label>
  );
}

/**
 * Asks for a type, a title, and the type's properties, creates the object
 * through the host, and reports it. The core checks every rule; its codes are
 * shown as sentences.
 */
export function NewObjectDialog({ host, types, initialType, canWrite, onClose, onCreated }: {
  host: NoteHost;
  types: ObjectType[];
  /** The type to start with; null starts with the first. */
  initialType: string | null;
  canWrite: boolean;
  onClose: () => void;
  /** Called with the receipt once the object exists; the caller opens it and shows the status. */
  onCreated: (receipt: ObjectReceipt, status: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // `close()` queues a `close` event. When this dialog unmounts after a
  // successful create, that event can arrive after the next dialog mounts;
  // it must not close the replacement before its refusal is rendered.
  const closing = useRef(false);
  const [typeName, setTypeName] = useState(() => startingTypeName(types, initialType, ""));
  const type = types.find((candidate) => candidate.name === typeName);
  const [title, setTitle] = useState("");
  // The first render already shows the type's defaults: filling them in an effect painted an unchecked box first.
  const [inputs, setInputs] = useState<Record<string, string | boolean>>(() => startingInputs(type));
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [paths, setPaths] = useState<string[] | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    return () => { closing.current = true; element?.close?.(); };
  }, []);
  useEffect(() => {
    let live = true;
    void host.listPaths().then((next) => { if (live) setPaths(next); }, () => {});
    return () => { live = false; };
  }, [host]);
  // The types can arrive after the dialog opens: the starting type is chosen once they do.
  useEffect(() => {
    setTypeName((current) => startingTypeName(types, initialType, current));
  }, [types, initialType]);
  // A new type starts with its own defaults.
  useEffect(() => {
    if (!type) return;
    setInputs(startingInputs(type));
    setProblem("");
  }, [typeName]); // eslint-disable-line react-hooks/exhaustive-deps

  async function create() {
    if (!type || !host.createObject || busy) return;
    const early = precheckObject(title);
    if (early) { setProblem(early); return; }
    setBusy(true);
    setProblem("");
    try {
      const receipt = await host.createObject({
        type: type.name, title: title.trim(), properties: propertyValues(type, inputs),
      });
      onCreated(receipt, createdSentence(receipt));
    } catch (error) {
      setProblem(objectErrorMessage(error));
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="new-object" aria-label="New object"
      onClose={() => { if (!closing.current) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="new-object-box" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <header>
          <h2>New object</h2>
          <p className="instruction">{t("objects.plainHint", "A note of a chosen kind, with named details; the precise term is object.")}</p>
          <button type="button" className="icobtn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </header>
        <div className="new-object-fields">
          <label>Type
            <select aria-label="Type" value={typeName} onChange={(event) => setTypeName(event.currentTarget.value)}>
              {types.map((candidate) => <option key={candidate.name} value={candidate.name}>{candidate.name}</option>)}
            </select>
          </label>
          <label>Title
            {/* Rendered from committed state: a native input setter changes
                .value immediately, but only React's commit updates this. */}
            <input autoFocus value={title} data-committed-title={title} placeholder="Ada Example"
              onChange={(event) => { setTitle(event.currentTarget.value); setProblem(""); }} />
          </label>
          {type?.properties.map((property) => (
            <PropertyInput key={`${type.name}:${property.key}`} property={property} value={inputs[property.key] ?? ""}
              targets={types} paths={paths}
              onChange={(value) => setInputs((now) => ({ ...now, [property.key]: value }))} />
          ))}
        </div>
        {!canWrite && <p className="instruction" role="status">This vault is open read-only.</p>}
        {problem && <p className="obj-problem" role="alert">{problem}</p>}
        <div className="actions">
          <button type="submit" disabled={busy || !canWrite || !type}>Create</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
