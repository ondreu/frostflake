import { useEffect, useId, useRef, useState } from "react";
import type { NoteHost, ObjectProperty, ObjectReceipt, ObjectType } from "./host";
import { Icon, iconFor } from "./icons";
import { createdSentence, objectErrorMessage, precheckObject, propertyValues, startingInputs, startingTypeName } from "./objects-model";

// "New object": a button with a type menu for the sidebar, and the dialog
// that asks for a type, a title, and the type's properties.

/** The sidebar's "New object" button; the arrow beside it lists the types. */
export function NewObjectButton({ types, disabled, onPick }: {
  types: ObjectType[]; disabled?: boolean; onPick: (type: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className="new-object-row" ref={box}>
      <div className="new-object-split">
        <button type="button" className="new-obj" disabled={disabled} onClick={() => { setOpen(false); onPick(null); }}>
          <Icon name="plus" /><span>New object</span>
        </button>
        <button type="button" className="new-obj-arrow" disabled={disabled} aria-label="Choose an object type"
          aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
          <Icon name="chevron" className="down-icon" />
        </button>
      </div>
      {open && (
        <div className="new-object-menu" role="menu" id={id} aria-label="Object types">
          {types.map((type) => (
            <button key={type.name} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(type.name); }}>
              <Icon name={iconFor(type.icon)} /><span>{type.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The names of the notes a link property can point at: the target type's folder, when it has no variables. */
function suggestions(paths: string[] | null, target: ObjectType | undefined): string[] {
  if (!paths || !target || target.folder.includes("{{")) return [];
  const prefix = target.folder ? `${target.folder}/` : "";
  return paths
    .filter((path) => /\.md$/i.test(path) && path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
    .map((path) => path.slice(prefix.length).replace(/\.md$/i, ""))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 200);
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
    return () => element?.close?.();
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
    <dialog ref={dialog} className="new-object" aria-label="New object" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="new-object-box" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <header>
          <h2>New object</h2>
          <button type="button" className="icobtn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </header>
        <div className="new-object-fields">
          <label>Type
            <select value={typeName} onChange={(event) => setTypeName(event.currentTarget.value)}>
              {types.map((candidate) => <option key={candidate.name} value={candidate.name}>{candidate.name}</option>)}
            </select>
          </label>
          <label>Title
            <input autoFocus value={title} placeholder="Ada Example" onChange={(event) => { setTitle(event.currentTarget.value); setProblem(""); }} />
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
