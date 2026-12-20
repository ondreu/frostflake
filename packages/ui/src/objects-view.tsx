import { useTemplates } from "./templates";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { NoteHost, ObjectType, ObjectTypesFile } from "./host";
import { ICON_NAMES, Icon, iconFor } from "./icons";
import { t } from "./i18n";
import {
  PROPERTY_KINDS, adoptableCandidates, candidateTypeForm, createdSentence, emptyPropertyForm, emptyTypeForm, formFromType,
  initialInput, isTypesConflict, kindLabel, linkedFrom, objectErrorMessage, precheckLinkTarget, precheckObject,
  pluralOf, precheckType, propertyValues, renameFollowTypes, renameNote, serializeTypes, typeFromForm,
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
  const editable = available && typeof host.createObjectType === "function" && typeof host.updateObjectType === "function";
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
      // Stamp each type's template revision for revision-checked edits.
      if (host.objectTemplateFile) {
        await Promise.all(set.types.map(async (type) => {
          try {
            const file = await host.objectTemplateFile!(type.template);
            type.template_revision = file.revision;
            type.template_path = type.template;
          } catch { /* template missing: the settings list says so */ }
        }));
      }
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
        <option value="">{t("objects.variable", "Variable (asked each time)")}</option>
        <option value="true">Checked</option>
        <option value="false">Unchecked</option>
      </select>
    );
  }
  return (
    <input aria-label={label} value={property.defaultText} type={property.kind === "date" ? "date" : "text"}
      placeholder={property.kind === "list" ? "a, b, c" : t("objects.preset", "Preset value (optional)")}
      onChange={(event) => onChange(event.currentTarget.value)} />
  );
}

function TypeFormView({ editing, state, saving, problem, renameCount, onChange, onSave, onCancel, onRemove, onReload, onGenerateTemplate, templates, objectNotebook = false }: {
  /** An object notebook edits properties in the schema editor below, never here. */
  objectNotebook?: boolean;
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
        <label>Plural (folder)
          <input value={form.plural} placeholder={pluralOf(form.name) || "Books"} onChange={(event) => patch({ plural: event.currentTarget.value })} />
        </label>
        <label>File name pattern (optional)
          <input value={form.fileName} placeholder="{{title}}" onChange={(event) => patch({ fileName: event.currentTarget.value })} />
        </label>
        <label className="wide">Body template
          <textarea aria-label="Body template" rows={4} value={form.body} placeholder={"# {{title}}\n\n## Notes\n"}
            onChange={(event) => patch({ body: event.currentTarget.value })} />
        </label>
        {!objectNotebook && <label className="wide">Template note
          <input value={form.template} placeholder="Templates/Person.md" list="object-template-options" onChange={(event) => patch({ template: event.currentTarget.value })} />
          <datalist id="object-template-options">{(templates ?? []).map((template) => <option key={template.path} value={template.path} />)}</datalist>
        </label>}
        {onGenerateTemplate && <button type="button" className="secondary wide" onClick={onGenerateTemplate}>
          {t("objects.customizeTemplate", "Customize template")}
        </button>}
      </div>
      {objectNotebook && original ? <p className="instruction">{t("objects.propertiesBelow", "Add, rename or remove its properties under Properties of a type below.")}</p> : <>
      <h3 className="obj-sub">Properties</h3>
      <p className="instruction">{t("objects.propertiesHint", "A preset is pre-filled on every object; a variable is asked each time.")}</p>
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
      </>}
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
export function ObjectsSettingsSection({ host, state, canWrite, onOpenTemplate, objectNotebook = false }: { host: NoteHost; state: ObjectTypesState; canWrite: boolean; onOpenTemplate?: (path: string) => void; objectNotebook?: boolean }) {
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

  async function run(message: string, action: () => Promise<void>) {
    setSaving(true);
    setProblem(null);
    setSaved("");
    try {
      await action();
      await state.reload();
      setSaved(message);
      setEditing(null);
    } catch (error) {
      setProblem({ text: objectErrorMessage(error), conflict: isTypesConflict(error) });
    } finally {
      setSaving(false);
    }
  }

  /** Opens the generated template file for hand editing. */
  async function customizeTemplate() {
    if (!editing) return;
    const path = editing.original?.template;
    if (!path || !onOpenTemplate) return;
    onOpenTemplate(path);
  }

  async function save() {
    if (!editing) return;
    const early = precheckType(editing.form) ?? precheckLinkTarget(editing.form, state.types);
    if (early) { setProblem({ text: early, conflict: false }); return; }
    const next = typeFromForm(editing.form, editing.original ?? undefined);
    const original = editing.original;
    if (original && next.name !== original.name && host.renameObjectType) {
      const revision = await templateRevision(original);
      void run(
        t("objects.renamed", "Renamed {from} to {to}.", { from: original.name, to: next.name }),
        async () => {
          const receipt: any = await host.renameObjectType!({
            type: original.name, new_name: next.name, expected_revision: revision,
          });
          if (receipt?.notes_skipped?.length) {
            setSaved(t("objects.renamedSkipped", "Some notes were skipped: {skipped}", { skipped: receipt.notes_skipped.join("; ") }));
          }
        },
      );
      return;
    }
    if (original && host.updateObjectType) {
      const revision = await templateRevision(original);
      void run(`Saved ${next.name}.`, async () => {
        await host.updateObjectType!({
          type: original.name, name: next.name, plural: next.plural, icon: next.icon,
          properties: next.properties, ...(editing.form.body ? { body: editing.form.body } : {}),
          expected_revision: revision,
        });
      });
      return;
    }
    if (host.createObjectType) {
      void run(`Saved ${next.name}.`, async () => {
        await host.createObjectType!({
          name: next.name, plural: next.plural, icon: next.icon, folder: next.folder,
          properties: next.properties,
          ...(editing.form.body ? { body: editing.form.body } : {}),
        });
      });
    }
  }

  async function templateRevision(type: ObjectType): Promise<string> {
    if (type.template_revision) return type.template_revision;
    if (host.objectTemplateFile) {
      const file = await host.objectTemplateFile(type.template);
      return file.revision;
    }
    return "";
  }

  async function adopt(candidate: import("./host").DetectedObjectCandidate) {
    if (!host.adoptObjectCandidate) return;
    setAdopting(true);
    setProblem(null);
    setSaved("");
    try {
      await host.adoptObjectCandidate({ name: candidate.name, folder: candidate.folder });
      await state.reload();
      setSaved(t("objects.adopted", "Added {name}. Existing notes were not changed.", { name: candidate.name }));
    } catch (error) {
      setProblem({ text: objectErrorMessage(error), conflict: isTypesConflict(error) });
    } finally {
      setAdopting(false);
    }
  }

  function remove() {
    if (!editing?.original || !host.removeObjectType) return;
    const original = editing.original;
    void (async () => {
      const revision = await templateRevision(original);
      await run(`Removed ${original.name}.`, async () => {
        await host.removeObjectType!({ type: original.name, expected_revision: revision });
      });
    })();
  }

  if (state.error) {
    return (
      <>
        <p className="obj-problem" role="alert">{state.error}</p>
        <p className="instruction">
          A type definition could not be read, so Frostflake does not change it. Fix the template file by hand, then reload.
        </p>
        <div className="set-actions"><button type="button" className="secondary" onClick={() => void state.reload()}>Reload</button></div>
      </>
    );
  }

  return (
    <>
      <p className="instruction obj-intro">
        An object is a note created from a template, with frontmatter. Each type is defined in its template file:
        name, plural folder, and properties, with a list beside its objects.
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
                <span>{type.folder ? `${type.folder}/` : t("objects.vaultRoot", "Main notebook")} · {type.properties.length} {type.properties.length === 1 ? "property" : "properties"}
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
          onGenerateTemplate={edit && onOpenTemplate ? customizeTemplate : undefined} objectNotebook={objectNotebook} />
      )}
      {edit && !editing && (
        <div className="set-actions">
          <button type="button" onClick={() => { setSaved(""); setProblem(null); setEditing({ original: null, form: emptyTypeForm() }); }}>
            Add a type
          </button>
        </div>
      )}
      {edit && !editing && !objectNotebook && adoptableCandidates(candidates, state.types).length > 0 && (
        <section aria-label={t("objects.fromVault", "Looks like types in this vault")}>
          <h3 className="obj-sub">{t("objects.fromVault", "Looks like types in this vault")}</h3>
          <p className="instruction">{t("objects.fromVaultHint", "These folders already look like object types. Turning one into a type adds it here and changes no existing notes.")}</p>
          <ul className="obj-types">
            {adoptableCandidates(candidates, state.types).map((candidate) => (
              <li key={`${candidate.name}:${candidate.folder}`} data-candidate={candidate.name}>
                <div className="obj-type-text">
                  <b>{candidate.name}</b>
                  <span>{candidate.folder ? `${candidate.folder}/` : t("objects.vaultRoot", "Main notebook")} · {t("objects.candidateNotes", "{count} notes · {properties}", { count: candidate.note_count, properties: candidate.common_properties.filter((hint) => hint.name !== "type" && hint.name !== "category").map((hint) => hint.name).join(", ") || t("objects.noProperties", "no shared properties") })}</span>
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