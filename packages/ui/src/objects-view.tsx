import { useTemplates } from "./templates";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { NoteHost, ObjectType, ObjectTypesFile } from "./host";
import { ICON_NAMES, Icon, iconFor } from "./icons";
import { t } from "./i18n";
import {
  PROPERTY_KINDS, adoptableCandidates, candidateTypeForm, createdSentence, emptyPropertyForm, emptyTypeForm, formFromType,
  initialInput, isTypesConflict, kindLabel, linkedFrom, objectErrorMessage, precheckLinkTarget, precheckObject,
  precheckType, propertyValues, renameFollowTypes, renameNote, serializeTypes, typeFromForm,
  withType, withoutType, type ConventionsLike, type PropertyForm, type PropertyKind, type TypeForm,
} from "./objects-model";

// Object types: Settings → Objects (the type list and its form), the New
// object dialog and its sidebar button, and the Objects list of the explorer.
// The core validates everything; this file shows its answers in words.

export type ObjectTypesState = {
  /** The host has object types at all; without them every part below is hidden. */
  available: boolean;
  /** Whether the host can also save them (Settings can edit). */
  editable: boolean;
  types: ObjectType[];
  /** The raw file and its revision as read with the types; null when the host cannot read it. */
  file: ObjectTypesFile | null;
  /** A readable message when `.frostflake/types.json` could not be read (hand-edited and broken). */
  error: string;
  loaded: boolean;
  reload: () => Promise<void>;
};

/** Loads the vault's object types; `refresh` reloads them (files may have changed). */
export function useObjectTypes(host: NoteHost, refresh: number): ObjectTypesState {
  const available = typeof host.objectTypes === "function";
  const editable = available && typeof host.saveObjectTypes === "function" && typeof host.objectTypesFile === "function";
  const [data, setData] = useState<{ types: ObjectType[]; file: ObjectTypesFile | null; error: string; loaded: boolean }>(
    { types: [], file: null, error: "", loaded: false });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const reload = useCallback(async () => {
    if (!host.objectTypes) return;
    try {
      const [set, file] = await Promise.all([
        host.objectTypes(),
        host.objectTypesFile ? host.objectTypesFile().catch(() => null) : Promise.resolve(null),
      ]);
      if (alive.current) setData({ types: set.types, file, error: "", loaded: true });
    } catch (error) {
      if (alive.current) setData({ types: [], file: null, error: objectErrorMessage(error), loaded: true });
    }
  }, [host]);

  useEffect(() => { void reload(); }, [reload, refresh]);
  return { available, editable, ...data, reload };
}

// ---------- Settings → Objects ----------

type Editing = { original: ObjectType | null; form: TypeForm };

function KindDefault({ property, label, onChange }: { property: PropertyForm; label: string; onChange: (text: string) => void }) {
  if (property.kind === "checkbox") {
    return (
      <select aria-label={label} value={property.defaultText} onChange={(event) => onChange(event.currentTarget.value)}>
        <option value="">No default</option>
        <option value="true">Checked</option>
        <option value="false">Unchecked</option>
      </select>
    );
  }
  return (
    <input aria-label={label} value={property.defaultText} type={property.kind === "date" ? "date" : "text"}
      placeholder={property.kind === "list" ? "a, b, c" : "Default"}
      onChange={(event) => onChange(event.currentTarget.value)} />
  );
}

function TypeFormView({ editing, state, saving, problem, renameCount, onChange, onSave, onCancel, onRemove, onReload, onGenerateTemplate, templates }: {
  editing: Editing; state: ObjectTypesState; saving: boolean; problem: { text: string; conflict: boolean } | null;
  /** Notes carrying the original type name, counted when the name changes or removal is asked. */
  renameCount: number | null;
  onChange: (form: TypeForm) => void; onSave: () => void; onCancel: () => void; onRemove: () => void; onReload: () => void;
  onGenerateTemplate?: () => void;
  templates?: { path: string; name: string }[];
}) {
  const { form, original } = editing;
  const listId = useId();
  const iconsId = useId();
  const targetsId = useId();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const patch = (change: Partial<TypeForm>) => onChange({ ...form, ...change });
  const setProperty = (index: number, change: Partial<PropertyForm>) =>
    patch({ properties: form.properties.map((property, at) => (at === index ? { ...property, ...change } : property)) });
  return (
    <form className="obj-form" aria-label={original ? `Edit ${original.name}` : "New type"}
      onSubmit={(event) => { event.preventDefault(); onSave(); }}>
      <div className="obj-grid">
        <label>Name
          <input value={form.name} placeholder="Person" onChange={(event) => patch({ name: event.currentTarget.value })} />
        </label>
        <label>Icon
          <input value={form.icon} list={iconsId} onChange={(event) => patch({ icon: event.currentTarget.value })} />
          <datalist id={iconsId}>{ICON_NAMES.map((name) => <option key={name} value={name} />)}</datalist>
        </label>
        <label>Folder
          <input value={form.folder} placeholder="People" onChange={(event) => patch({ folder: event.currentTarget.value })} />
        </label>
        <label>File name pattern (optional)
          <input value={form.fileName} placeholder="{{title}}" onChange={(event) => patch({ fileName: event.currentTarget.value })} />
        </label>
        <label className="wide">Template note
          <input value={form.template} placeholder="Templates/Person.md" list="object-template-options" onChange={(event) => patch({ template: event.currentTarget.value })} />
          <datalist id="object-template-options">{(templates ?? []).map((template) => <option key={template.path} value={template.path} />)}</datalist>
        </label>
        {onGenerateTemplate && <button type="button" className="secondary wide" onClick={onGenerateTemplate}>
          {t("objects.templateFromFields", "Generate a template from these fields")}
        </button>}
      </div>
      <h3 className="obj-sub">Properties</h3>
      {form.properties.length === 0 && <p className="instruction">No properties yet. A property becomes a frontmatter key of every object.</p>}
      <datalist id={targetsId}>{state.types.map((type) => <option key={type.name} value={type.name} />)}</datalist>
      <ul className="obj-props" id={listId}>
        {form.properties.map((property, index) => (
          <li key={index}>
            <input aria-label={`Property ${index + 1} key`} value={property.key} placeholder="key"
              onChange={(event) => setProperty(index, { key: event.currentTarget.value })} />
            <select aria-label={`Property ${index + 1} kind`} value={property.kind}
              onChange={(event) => setProperty(index, { kind: event.currentTarget.value as PropertyKind, defaultText: "" })}>
              {PROPERTY_KINDS.map((kind) => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}
            </select>
            {property.kind === "link" ? (
              <input aria-label={`Property ${index + 1} target type`} value={property.target} list={targetsId}
                placeholder="Target type" onChange={(event) => setProperty(index, { target: event.currentTarget.value })} />
            ) : <span className="obj-spacer" aria-hidden="true" />}
            <KindDefault property={property} label={`Property ${index + 1} default`}
              onChange={(defaultText) => setProperty(index, { defaultText })} />
            <button type="button" className="icobtn" aria-label={`Remove property ${index + 1}`}
              onClick={() => patch({ properties: form.properties.filter((_, at) => at !== index) })}>
              <Icon name="x" />
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="secondary" onClick={() => patch({ properties: [...form.properties, emptyPropertyForm()] })}>
        Add a property
      </button>
      {original && form.name.trim() && form.name.trim() !== original.name && (
        <p className="obj-problem" role="alertdialog" aria-label={t("objects.renameTitle", "Rename {from} to {to}", { from: original.name, to: form.name.trim() })}>
          {renameCount === null
            ? t("objects.renameCounting", "Counting notes called {from}…", { from: original.name })
            : renameCount === 0
              ? t("objects.renameNone", "No notes have type: {from} yet, so renaming to {to} changes only this definition.", { from: original.name, to: form.name.trim() })
              : t("objects.renameMany", "{count} notes have type: {from}. Renaming to {to} updates their type field; everything else in those notes stays. Types that link to {from} follow the rename.", { count: renameCount, from: original.name, to: form.name.trim() })}
          {" "}
          <button type="button" className="danger" disabled={saving || renameCount === null} onClick={onSave}>
            {t("objects.applyRename", "Apply rename")}
          </button>
        </p>
      )}
      {problem && (
        <p className="obj-problem" role="alert">
          {problem.text}
          {problem.conflict && <> <button type="button" className="secondary" onClick={onReload}>Reload</button></>}
        </p>
      )}
      {confirmRemove && original && (
        <p className="obj-problem" role="alertdialog" aria-label={`Remove ${original.name}`}>
          {t("objects.removeIntro", "Remove the type {name}? Its notes, template, and base stay in the vault.", { name: original.name })}
          {renameCount !== null && renameCount > 0 && <> {t("objects.removeCount", "{count} notes carry this type; they become plain notes with a type field this vault no longer declares.", { count: renameCount })}</>}
          {linkedFrom(state.types, original.name).length > 0 &&
            ` ${linkedFrom(state.types, original.name).join(", ")} still links to it and must be changed first.`}
          {" "}
          <button type="button" className="danger" disabled={saving} onClick={onRemove}>Remove type</button>{" "}
          <button type="button" className="secondary" onClick={() => setConfirmRemove(false)}>Keep it</button>
        </p>
      )}
      <div className="actions">
        <button type="submit" disabled={saving}>{original ? "Save type" : "Add type"}</button>
        <button type="button" className="secondary" disabled={saving} onClick={onCancel}>Cancel</button>
        {original && !confirmRemove && (
          <button type="button" className="secondary obj-remove" disabled={saving} onClick={() => setConfirmRemove(true)}>
            Remove type…
          </button>
        )}
      </div>
    </form>
  );
}

/**
 * Settings → Objects: the vault's types and a form to add, change, or remove
 * one. Saving writes `.frostflake/types.json` through the core with the
 * revision read with the list; the core's answer is shown in words.
 */
export function ObjectsSettingsSection({ host, state, canWrite }: { host: NoteHost; state: ObjectTypesState; canWrite: boolean }) {
  const templates = useTemplates(host);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ text: string; conflict: boolean } | null>(null);
  const [saved, setSaved] = useState("");
  const [paths, setPaths] = useState<string[] | null>(null);
  const [renameCount, setRenameCount] = useState<number | null>(null);
  const [candidates, setCandidates] = useState<ConventionsLike | null>(null);
  const [adopting, setAdopting] = useState(false);
  const edit = state.editable && canWrite;

  useEffect(() => {
    let live = true;
    host.listPaths().then((next) => { if (live) setPaths(next); }, () => {});
    return () => { live = false; };
  }, [host, state.loaded]);

  useEffect(() => {
    if (typeof host.detectConventions !== "function") return;
    let live = true;
    host.detectConventions().then((found) => { if (live) setCandidates(found); }, () => {});
    return () => { live = false; };
  }, [host]);

  /** Paths that may hold notes of `type`: its plain folder, else every note. */
  function candidatePaths(type: ObjectType): string[] {
    if (!paths || type.folder.includes("{{")) return paths ?? [];
    const prefix = type.folder ? `${type.folder}/` : "";
    return paths.filter((path) => /^[^/]+\.md$/i.test(path.slice(prefix.length)) && path.startsWith(prefix));
  }

  /** The paths of the notes carrying `type`'s current name (frontmatter `type:`). */
  async function countNotes(type: ObjectType): Promise<string[]> {
    const found: string[] = [];
    for (const path of candidatePaths(type)) {
      try {
        const note = await host.readNote(path);
        const block = note.source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        const line = block?.[1].split(/\r?\n/).find((candidate) => candidate.startsWith("type:"));
        const value = line?.slice("type:".length).trim().replace(/^["']|["']$/g, "");
        if (value === type.name) found.push(path);
      } catch { /* unreadable notes are not counted; the rename reports skips it meets */ }
    }
    return found;
  }

  useEffect(() => {
    // Count once per opened type (rename consequence and removal both read it;
    // notes in the type's folder only, so this stays cheap).
    if (!editing?.original) { setRenameCount(null); return; }
    let live = true;
    setRenameCount(null);
    void countNotes(editing.original).then((found) => { if (live) setRenameCount(found.length); }, () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.original?.name, paths]);

  async function write(source: string, message: string) {
    setSaving(true);
    setProblem(null);
    setSaved("");
    try {
      await host.saveObjectTypes!(source, state.file?.revision ?? null);
      await state.reload();
      setSaved(message);
      setEditing(null);
    } catch (error) {
      setProblem({ text: objectErrorMessage(error), conflict: isTypesConflict(error) });
    } finally {
      setSaving(false);
    }
  }

  /** Writes Templates/<Type>.md with the form's fields as frontmatter. */
  async function generateTemplate() {
    if (!editing || !host.templateFromFields || !host.createNote) return;
    const form = editing.form;
    const name = form.name.trim();
    if (!name) { setProblem({ text: "Name the type first.", conflict: false }); return; }
    try {
      const text = await host.templateFromFields(name,
        form.properties.map((property) => [property.key, property.kind] as [string, string]));
      const receipt = await host.createNote({ title: name, folder: "Templates", body: "" });
      const note = await host.readNote(receipt.path);
      const length = new TextEncoder().encode(note.source).length;
      await host.editNote({ path: receipt.path, revision: note.revision,
        patches: [{ startByte: 0, endByte: length, replacement: text }] });
      setEditing({ ...editing, form: { ...form, template: receipt.path } });
    } catch (error) {
      setProblem({ text: objectErrorMessage(error), conflict: false });
    }
  }

  /** Rewrites the `type:` line of each listed note through the property planner. */
  async function rewriteTypeNotes(paths: string[], from: string, to: string): Promise<{ done: number; skipped: string[] }> {
    let done = 0;
    const skipped: string[] = [];
    for (const path of paths) {
      try {
        const note = await host.readNote(path);
        const patch = await host.planPropertyEdit(note.source, { set: { type: to } });
        if (!patch) continue;
        await host.editNote({ path, revision: note.revision, patches: [patch] });
        done += 1;
      } catch (error) {
        skipped.push(`${path}: ${objectErrorMessage(error)}`);
      }
    }
    return { done, skipped };
  }

  async function save() {
    if (!editing) return;
    const early = precheckType(editing.form) ?? precheckLinkTarget(editing.form, state.types);
    if (early) { setProblem({ text: early, conflict: false }); return; }
    const next = typeFromForm(editing.form, editing.original ?? undefined);
    const original = editing.original;
    if (original && next.name !== original.name) {
      // A rename: link targets follow in the same write, the notes' `type:`
      // lines follow one revision-checked edit each, and the new base is
      // ensured without touching a hand-edited file.
      setSaving(true);
      setProblem(null);
      setSaved("");
      const affected = await countNotes(original).catch(() => [] as string[]);
      const followed = renameFollowTypes(state.types, original.name, next.name);
      const types = withType(followed, original.name, next);
      const source = serializeTypes(types);
      try {
        await host.saveObjectTypes!(source, state.file?.revision ?? null);
      } catch (error) {
        setSaving(false);
        setProblem({ text: objectErrorMessage(error), conflict: isTypesConflict(error) });
        return;
      }
      const rewritten = await rewriteTypeNotes(affected, original.name, next.name);
      let baseNote = "";
      if (host.ensureObjectBase) {
        try {
          const base = await host.ensureObjectBase(next.name);
          if (base.status === "base_modified") {
            baseNote = ` ${t("objects.renameBaseKept", "A hand-edited base at the new name was left as it is.")}`;
          } else if (base.status === "failed") {
            baseNote = ` ${t("objects.renameBaseFailed", "Its new list could not be created: {message}", { message: base.message ?? "unknown error" })}`;
          }
        } catch { /* the rename itself already landed; the base arrives with the first object */ }
      }
      await state.reload();
      setSaving(false);
      setEditing(null);
      setSaved([
        t("objects.renamed", "Renamed {from} to {to}.", { from: original.name, to: next.name }),
        rewritten.done > 0 ? ` ${t("objects.renamedNotes", "{count} notes now say type: {to}.", { count: rewritten.done, to: next.name })}` : "",
        rewritten.skipped.length > 0 ? ` ${t("objects.renamedSkipped", "Skipped: {skipped}", { skipped: rewritten.skipped.join("; ") })}` : "",
        baseNote,
      ].join(""));
      return;
    }
    const types = withType(state.types, editing.original?.name ?? null, next);
    void write(serializeTypes(types), `Saved ${next.name}.`);
  }

  /** Turns a detected candidate into a declared type: appends the type to
   * types.json (one revision-checked write) and generates its template note
   * when the candidate has none. Existing notes are never rewritten. */
  async function adopt(candidate: import("./host").DetectedObjectCandidate) {
    setAdopting(true);
    setProblem(null);
    setSaved("");
    try {
      const form = candidateTypeForm(candidate);
      let template = form.template;
      if (!candidate.template && host.templateFromFields && host.createNote && host.readNote && host.editNote) {
        const text = await host.templateFromFields(form.name,
          form.properties.map((property) => [property.key, property.kind] as [string, string]));
        const receipt = await host.createNote({ title: form.name, folder: "Templates", body: "" });
        const note = await host.readNote(receipt.path);
        const length = new TextEncoder().encode(note.source).length;
        await host.editNote({ path: receipt.path, revision: note.revision,
          patches: [{ startByte: 0, endByte: length, replacement: text }] });
        template = receipt.path;
      }
      const next = typeFromForm({ ...form, template });
      const types = [...state.types, next];
      await host.saveObjectTypes!(serializeTypes(types), state.file?.revision ?? null);
      await state.reload();
      setSaved(t("objects.adopted", "Added {name}. Existing notes were not changed.", { name: next.name }));
    } catch (error) {
      setProblem({ text: objectErrorMessage(error), conflict: isTypesConflict(error) });
    } finally {
      setAdopting(false);
    }
  }

  function remove() {
    if (!editing?.original) return;
    const name = editing.original.name;
    void write(serializeTypes(withoutType(state.types, name)), `Removed ${name}.`);
  }

  if (state.error) {
    return (
      <>
        <p className="obj-problem" role="alert">{state.error}</p>
        <p className="instruction">
          .frostflake/types.json could not be read, so Frostflake does not change it. Fix the file by hand, then reload.
        </p>
        <div className="set-actions"><button type="button" className="secondary" onClick={() => void state.reload()}>Reload</button></div>
      </>
    );
  }

  return (
    <>
      <p className="instruction obj-intro">
        An object is a note created from a template, with frontmatter. Each type names a folder, a template note, and
        properties, and has a base that lists its objects. The types are kept in .frostflake/types.json in the vault.
      </p>
      {!edit && <p className="instruction" role="status">{canWrite ? "This host cannot change object types." : "This vault is open read-only."}</p>}
      {state.loaded && state.types.length === 0 && !editing && (
        <div className="obj-empty">
          <b>No object types yet</b>
          <span>Add a type to create notes from a template, such as a Person with a company and a date you met.</span>
        </div>
      )}
      {state.types.length > 0 && (
        <ul className="obj-types" aria-label="Object types">
          {state.types.map((type) => (
            <li key={type.name} data-type={type.name}>
              <Icon name={iconFor(type.icon)} />
              <div className="obj-type-text">
                <b>{type.name}</b>
                <span>{type.folder ? `${type.folder}/` : "Vault root"} · {type.properties.length} {type.properties.length === 1 ? "property" : "properties"}
                  {paths && !paths.includes(type.template) && <> · <span role="status">{t("objects.templateMissing", "Template missing: {template}", { template: type.template })}</span></>}
                </span>
              </div>
              {edit && (
                <button type="button" className="secondary" disabled={!!editing || saving}
                  aria-label={`Edit ${type.name}`} onClick={() => { setSaved(""); setProblem(null); setEditing({ original: type, form: formFromType(type) }); }}>
                  Edit
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {saved && !editing && <p className="instruction" role="status">{saved}</p>}
      {editing && (
        <TypeFormView editing={editing} state={state} saving={saving} problem={problem} renameCount={renameCount} templates={templates?.templates}
          onChange={(form) => setEditing({ ...editing, form })} onSave={save} onRemove={remove}
          onCancel={() => { setEditing(null); setProblem(null); }}
          onReload={() => { void state.reload().then(() => { setProblem(null); setEditing(null); }); }}
          onGenerateTemplate={host.templateFromFields && host.createNote && edit ? generateTemplate : undefined} />
      )}
      {edit && !editing && (
        <div className="set-actions">
          <button type="button" onClick={() => { setSaved(""); setProblem(null); setEditing({ original: null, form: emptyTypeForm() }); }}>
            Add a type
          </button>
        </div>
      )}
      {edit && !editing && adoptableCandidates(candidates, state.types).length > 0 && (
        <section aria-label={t("objects.fromVault", "Looks like types in this vault")}>
          <h3 className="obj-sub">{t("objects.fromVault", "Looks like types in this vault")}</h3>
          <p className="instruction">{t("objects.fromVaultHint", "These folders already look like object types. Turning one into a type adds it here and changes no existing notes.")}</p>
          <ul className="obj-types">
            {adoptableCandidates(candidates, state.types).map((candidate) => (
              <li key={`${candidate.name}:${candidate.folder}`} data-candidate={candidate.name}>
                <div className="obj-type-text">
                  <b>{candidate.name}</b>
                  <span>{candidate.folder ? `${candidate.folder}/` : t("objects.vaultRoot", "Vault root")} · {t("objects.candidateNotes", "{count} notes · {properties}", { count: candidate.note_count, properties: candidate.common_properties.filter((hint) => hint.name !== "type" && hint.name !== "category").map((hint) => hint.name).join(", ") || t("objects.noProperties", "no shared properties") })}</span>
                </div>
                <button type="button" className="secondary" disabled={adopting}
                  aria-label={t("objects.adopt", "Turn {name} into a type", { name: candidate.name })}
                  onClick={() => void adopt(candidate)}>
                  {t("objects.makeType", "Make this a type")}
                </button>
              </li>
            ))}
          </ul>
          {problem && !editing && <p className="obj-problem" role="alert">{problem.text}</p>}
        </section>
      )}
    </>
  );
}