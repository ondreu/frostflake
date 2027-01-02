import { cleanArtifactSource } from "./artifact-source.ts";
import { newId } from "./id.ts";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useAiSetup } from "./ai-settings";
import type { ArtifactRecord } from "./artifact-types";
import { loadHearthTemplate, SHOWCASE_TEMPLATES, type HearthLibraryTemplate } from "./hearth-templates";
import { Icon } from "./icons";
import { t } from "./i18n";
import { plainArtifactDescription } from "./artifact-grants.ts";
import { artifactStateSnapshot as parseArtifactStateSnapshot } from "./hearth-state";
import { HabitForm, NoteChooser, type CardSetup } from "./hearth-setup";
import { usePhoneLayer } from "./phone-sheet";
import type { NoteHost } from "./host";
import "./hearth-library.css";
import { shownName } from "./note-names.ts";

const HearthCreate = lazy(() => import("./hearth-create"));
const HearthPreview = lazy(() => import("./hearth-previews"));

export type { HearthLibraryTemplate } from "./hearth-templates";

export type HearthArtifactDefinition = Omit<HearthLibraryTemplate, "id"> & { id: string };

export type HearthLibraryDefinition = HearthArtifactDefinition & {
  savedAt: number;
  /** Optional snapshot, restored only after the user explicitly selects it. */
  stateSnapshot?: ArtifactRecord[];
};

export type HearthAddMeta = {
  source: "template" | "library" | "import";
  restoreState?: ArtifactRecord[];
  setup?: CardSetup;
};

export type HearthAddItem = (HearthLibraryTemplate | HearthArtifactDefinition | HearthLibraryDefinition) & {
  /** The artifact file the card follows. */
  follows?: string;
};

export type HearthLibraryProps = {
  open: boolean;
  onClose: () => void;
  host: NoteHost;
  canWrite: boolean;
  phone?: boolean;
  recent?: readonly string[];
  vaultKey: string;
  templates: readonly HearthLibraryTemplate[];
  onAdd: (item: HearthAddItem, meta: HearthAddMeta) => Promise<void>;
};

const PREFIX = "frostflake-hearth-library:v1:";
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_ITEMS = 200;

function keyFor(vaultKey: string) { return PREFIX + encodeURIComponent(vaultKey); }
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function validSnapshot(value: unknown): value is ArtifactRecord[] {
  if (!Array.isArray(value) || value.length > 1000) return false;
  let total = 0;
  return value.every((record) => {
    if (!isRecord(record) || typeof record.id !== "string"
      || !((typeof record.ts === "string" && typeof record.d === "string" && "v" in record) || typeof record.del === "string")) return false;
    try {
      const serialized = JSON.stringify(record);
      if (typeof serialized !== "string") return false;
      const size = new TextEncoder().encode(serialized).length;
      total += size + 1;
      return size <= 16 * 1024 && total <= MAX_STATE_BYTES;
    } catch { return false; }
  });
}
function validDefinition(value: unknown): value is HearthLibraryDefinition {
  return isRecord(value) && typeof value.id === "string" && !!value.id && typeof value.title === "string"
    && typeof value.description === "string" && typeof value.source === "string"
    && new TextEncoder().encode(value.source).length <= MAX_SOURCE_BYTES
    && (value.profile === undefined || value.profile === "preact-htm") && typeof value.savedAt === "number"
    && (value.stateSnapshot === undefined || validSnapshot(value.stateSnapshot));
}
function notifyLibraryChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("frostflake-hearth-library"));
}

export { cleanArtifactSource };

export function artifactStateSnapshot(source: string): ArtifactRecord[] | undefined {
  return parseArtifactStateSnapshot(source);
}

/** Device-local library, scoped by vault. Content is saved without its host-managed state section. */
export function listHearthArtifacts(vaultKey: string): HearthLibraryDefinition[] {
  if (!vaultKey || typeof localStorage === "undefined") return [];
  try {
    const data = JSON.parse(localStorage.getItem(keyFor(vaultKey)) ?? "[]");
    return Array.isArray(data) ? data.filter(validDefinition).map((item) => ({ ...item })) : [];
  } catch { return []; }
}

/** Store a reusable, clean definition. Permissions are intentionally never part of this record. */
export function saveArtifactToLibrary(vaultKey: string, value: HearthArtifactDefinition & { stateSnapshot?: ArtifactRecord[] }): boolean {
  const source = cleanArtifactSource(value.source);
  if (!vaultKey || !value.id || !value.title.trim() || new TextEncoder().encode(source).length > MAX_SOURCE_BYTES
    || (value.profile !== undefined && value.profile !== "preact-htm")
    || (value.stateSnapshot !== undefined && !validSnapshot(value.stateSnapshot))) return false;
  if (typeof localStorage === "undefined") return false;
  const existing = listHearthArtifacts(vaultKey);
  if (!existing.some((entry) => entry.id === value.id) && existing.length >= MAX_ITEMS) return false;
  const data = existing.filter((entry) => entry.id !== value.id);
  data.unshift({ id: value.id, title: value.title.trim(), description: value.description.trim(), source,
    ...(value.profile ? { profile: value.profile } : {}), savedAt: Date.now(),
    ...(value.stateSnapshot?.length ? { stateSnapshot: value.stateSnapshot } : {}) });
  try {
    localStorage.setItem(keyFor(vaultKey), JSON.stringify(data.slice(0, MAX_ITEMS)));
    notifyLibraryChange();
    return true;
  } catch { return false; }
}

export function removeArtifactFromLibrary(vaultKey: string, id: string): boolean {
  if (!vaultKey || typeof localStorage === "undefined") return false;
  const data = listHearthArtifacts(vaultKey);
  const next = data.filter((entry) => entry.id !== id);
  if (next.length === data.length) return true;
  try { localStorage.setItem(keyFor(vaultKey), JSON.stringify(next)); notifyLibraryChange(); return true; }
  catch { return false; }
}

type ImportedFile = { item: HearthArtifactDefinition; stateSnapshot?: ArtifactRecord[]; hosts: string[]; bridgeCalls: string[]; error?: string };

function importedArtifact(source: string, filename: string): ImportedFile {
  const fail = (error: string): ImportedFile => ({ item: { id: "", title: filename, description: "", source: "" }, hosts: [], bridgeCalls: [], error });
  const bytes = new TextEncoder().encode(source).length;
  if (bytes > MAX_SOURCE_BYTES) return fail(t("hearth.library.importTooLarge", "This file exceeds the 2 MB artifact limit."));
  if (!source.trim() || !/<(?:!doctype\s+html|html|body|main|article|section|div|script)\b/i.test(source)) {
    return fail(t("hearth.library.importInvalid", "Choose a valid HTML artifact or self-contained HTML export."));
  }
  const parsed = new DOMParser().parseFromString(source, "text/html");
  if (parsed.querySelector("script[src], iframe, object, embed, base")) {
    return fail(t("hearth.library.importExternalCode", "This file includes linked code or embedded content. Import a self-contained HTML file."));
  }
  if (parsed.querySelector("[href^='javascript:' i], [src^='javascript:' i]")) {
    return fail(t("hearth.library.importUnsafeLink", "This file contains an unsupported executable link."));
  }
  const metaProfile = parsed.querySelector('meta[name="frostflake-profile" i]')?.getAttribute("content")?.trim();
  const profile = metaProfile === "preact-htm" || metaProfile === "preact-htm@1" ? "preact-htm" as const : undefined;
  const title = parsed.querySelector("title")?.textContent?.trim() || filename.replace(/\.(html?|xhtml)$/i, "") || t("hearth.library.imported", "Imported artifact");
  const description = parsed.querySelector('meta[name="description" i]')?.getAttribute("content")?.trim() ?? "";
  const hosts = [...source.matchAll(/https?:\/\/([a-z0-9.-]+(?::\d+)?)/gi)].map((match) => match[1].toLowerCase()).filter((host, index, list) => list.indexOf(host) === index);
  const snapshot = artifactStateSnapshot(source);
  const bridgeCalls = [...source.matchAll(/frostflake\.(query|action)\.([a-z][a-z0-9]*)/gi)]
    .map((match) => `${match[1]}: ${match[2]}`).filter((call, index, list) => list.indexOf(call) === index);
  return { item: { id: `import:${newId()}`, title, description, source: cleanArtifactSource(source), ...(profile ? { profile } : {}) }, stateSnapshot: snapshot, hosts, bridgeCalls };
}

function downloadHtml(title: string, source: string) {
  const filename = `${title.trim().replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "artifact"}.html`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/html;charset=utf-8" }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function HearthLibrary({ open, onClose, host, canWrite, phone = false, recent, vaultKey, templates, onAdd }: HearthLibraryProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"templates" | "mine">("templates");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<HearthLibraryDefinition[]>(() => listHearthArtifacts(vaultKey));
  const [restore, setRestore] = useState<Record<string, boolean>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportedFile | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  /** A built-in card that asks something first: which habits, or which note. */
  const [setup, setSetup] = useState<HearthLibraryTemplate | null>(null);
  const aiReady = useAiSetup().ready;
  const [creating, setCreating] = useState(false);
  usePhoneLayer(phone && open, () => { if (creating) { setCreating(false); return false; } if (setup) { setSetup(null); return false; } onClose(); });

  useEffect(() => {
    if (!open) return;
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => { if (el?.open) el.close(); };
  }, [open]);
  useEffect(() => {
    const reload = () => setItems(listHearthArtifacts(vaultKey));
    window.addEventListener("frostflake-hearth-library", reload);
    window.addEventListener("storage", reload);
    return () => { window.removeEventListener("frostflake-hearth-library", reload); window.removeEventListener("storage", reload); };
  }, [vaultKey]);
  useEffect(() => { if (open) { setSearch(""); setError(null); setSuccess(null); setImported(null); setSetup(null); setCreating(false); } }, [open]);

  const query = search.trim().toLocaleLowerCase();
  const visible = useMemo(() => (tab === "templates" ? templates : items).filter((item) =>
    !query || `${item.title} ${item.description}`.toLocaleLowerCase().includes(query)), [tab, templates, items, query]);

  const pictures = useMemo(() => tab !== "templates" ? [] : SHOWCASE_TEMPLATES.filter((item) =>
    !query || `${item.title} ${item.description}`.toLocaleLowerCase().includes(query)), [tab, query]);
  // So that the card is there when it is pressed.
  useEffect(() => { if (open) void loadHearthTemplate(SHOWCASE_TEMPLATES[0]!.id).catch(() => undefined); }, [open]);

  async function addPicture(id: string) {
    setError(null);
    const item = await loadHearthTemplate(id).catch(() => undefined);
    if (item) await addItem(item, "template");
    else setError(t("hearth.library.addFailed", "The artifact could not be added. Try again."));
  }

  async function addItem(item: HearthAddItem, source: HearthAddMeta["source"], state?: ArtifactRecord[], cardSetup?: CardSetup) {
    if (pending) return;
    setPending(true); setError(null); setSuccess(null);
    try {
      await onAdd(item, { source, ...(state ? { restoreState: state } : {}), ...(cardSetup ? { setup: cardSetup } : {}) });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("hearth.library.addFailed", "The artifact could not be added. Try again."));
    } finally { setPending(false); }
  }

  async function readImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (file.size > MAX_SOURCE_BYTES) {
      setImported({ item: { id: "", title: file.name, description: "", source: "" }, hosts: [], bridgeCalls: [], error: t("hearth.library.importTooLarge", "This file exceeds the 2 MB artifact limit.") });
      return;
    }
    if (!/\.(html?|xhtml)$/i.test(file.name) && file.type !== "text/html" && file.type !== "application/xhtml+xml") {
      setImported({ item: { id: "", title: file.name, description: "", source: "" }, hosts: [], bridgeCalls: [], error: t("hearth.library.importType", "Choose an HTML file.") });
      return;
    }
    try { setImported(importedArtifact(await file.text(), file.name)); setError(null); }
    catch { setImported({ item: { id: "", title: file.name, description: "", source: "" }, hosts: [], bridgeCalls: [], error: t("hearth.library.importRead", "The selected file could not be read.") }); }
  }

  function saveImported() {
    if (!imported || imported.error) return;
    const definition = { ...imported.item, savedAt: Date.now(), ...(imported.stateSnapshot?.length ? { stateSnapshot: imported.stateSnapshot } : {}) };
    if (!saveArtifactToLibrary(vaultKey, definition)) { setError(t("hearth.library.saveFailed", "Could not save this artifact to My cards on this device.")); return; }
    setSuccess(t("hearth.library.saved", "Saved to My cards.")); setImported(null); setTab("mine"); setSearch("");
  }

  function saveRename(definition: HearthLibraryDefinition) {
    const title = renameValue.trim();
    if (!title) { setRenameError(t("hearth.library.renameRequired", "Enter a name for this artifact.")); return; }
    if (!saveArtifactToLibrary(vaultKey, { ...definition, title })) {
      setRenameError(t("hearth.library.renameFailed", "Could not rename this artifact on this device."));
      return;
    }
    setItems(listHearthArtifacts(vaultKey));
    setRenaming(null); setRenameValue(""); setRenameError(null);
  }

  function choose(item: HearthLibraryDefinition | HearthLibraryTemplate, definition: HearthLibraryDefinition | null) {
    setError(null);
    if (!definition && (item.id === "habit" || item.id === "selected-note" || item.id === "list")) setSetup(item as HearthLibraryTemplate);
    else void addItem(item, definition ? "library" : "template", definition && restore[definition.id] ? definition.stateSnapshot : undefined);
  }

  if (!open) return null;
  const close = <button type="button" className="hearth-library__close" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>;
  const back = (event: { preventDefault(): void }) => { event.preventDefault(); if (creating) setCreating(false); else if (setup) setSetup(null); else onClose(); };
  if (creating) return <dialog ref={dialog} className="hearth-library hearth-library--create" aria-modal="true" aria-label={t("hearth.create.title", "Create with AI")} onCancel={back}>
    <Suspense fallback={<p className="hearth-create__status">{t("common.loading", "Loading…")}</p>}>
      <HearthCreate close={close} onBack={() => { setCreating(false); setError(null); }} busy={pending} error={error}
        parse={(source) => { const { item, error: problem } = importedArtifact(source, t("hearth.create.untitled", "New card")); return { title: item.title, ...(problem ? { error: problem } : {}) }; }}
        onAdd={(source) => void addItem(importedArtifact(source, t("hearth.create.untitled", "New card")).item, "import")} />
    </Suspense>
  </dialog>;
  if (setup) return <dialog ref={dialog} className="hearth-library hearth-library--setup" aria-modal="true" aria-label={setup.title} onCancel={back}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="hearth-library__header">
      <button type="button" className="hearth-library__close hearth-library__back" aria-label={t("common.back", "Back")} onClick={() => setSetup(null)}><Icon name="chevron" /></button>
      <div><h2>{setup.title}</h2><p>{setup.id === "habit" ? t("hearth.habit.intro", "One row per habit, one tick per day.") : setup.id === "list" ? t("hearth.list.intro", "Which note holds the list? A new entry goes to its end.") : t("hearth.note.intro", "Which note should the card show?")}</p></div>{close}
    </header>
    {error && <p className="hearth-library__alert" role="alert">{error}</p>}
    {setup.id === "habit"
      ? <HabitForm host={host} canWrite={canWrite} busy={pending} onBack={() => setSetup(null)} onDone={(value) => void addItem(setup, "template", undefined, value)} />
      : <NoteChooser host={host} recent={recent} onPick={(path) => void addItem(setup, "template", undefined,
        { notePath: path, title: shownName(path) })} />}
  </dialog>;
  return <dialog ref={dialog} className="hearth-library" aria-modal="true" aria-label={t("hearth.library.title", "Add a card")}
    onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="hearth-library__header">
      <div><h2>{t("hearth.library.title", "Add a card")}</h2><p>{t("hearth.library.intro", "Cards read your notes and stay on this page. They change a note only when you press something in them.")}</p></div>
      {close}
    </header>
    <label className="hearth-library__search"><Icon name="search" /><span className="visually-hidden">{t("hearth.library.search", "Search artifacts")}</span>
      <input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder={t("hearth.library.searchPlaceholder", "Search cards")} autoFocus={!phone} />
    </label>
    <div className="hearth-library__toolbar">
      <div className="hearth-library__tabs" role="tablist" aria-label={t("hearth.library.tabs", "Artifact library")}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"));
          const index = tabs.indexOf(event.target as HTMLButtonElement);
          const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
          next?.focus(); next?.click();
        }}>
        <button type="button" role="tab" aria-selected={tab === "templates"} aria-controls="hearth-library-panel" onClick={() => { setTab("templates"); setImported(null); }}>
          {t("hearth.library.templates", "Built in")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "mine"} aria-controls="hearth-library-panel" onClick={() => { setTab("mine"); setImported(null); }}>
          {t("hearth.library.mine", "My cards")}<span className="hearth-library__count">{items.length}</span>
        </button>
      </div>
      <div className="hearth-library__tools">
        <input ref={fileInput} className="visually-hidden" type="file" accept=".html,.htm,.xhtml,text/html,application/xhtml+xml" onChange={(event) => void readImport(event)} />
        <button type="button" className="hearth-library__secondary" onClick={() => fileInput.current?.click()}>{t("hearth.library.import", "Import HTML")}</button>
        {aiReady && <button type="button" className="hearth-library__primary" onClick={() => { setImported(null); setCreating(true); }}>
          <Icon name="spark" />{t("hearth.create.title", "Create with AI")}</button>}
      </div>
    </div>
    {error && <p className="hearth-library__alert" role="alert">{error}</p>}
    {success && <p className="hearth-library__success" role="status">{success}</p>}
    {imported && <section className="hearth-library__import-preview" aria-label={t("hearth.library.importPreview", "Import preview")}>
      {imported.error ? <p className="hearth-library__alert" role="alert">{imported.error}</p> : <>
        <div className="hearth-library__import-heading"><div><span className="hearth-library__eyebrow">{t("hearth.library.preview", "IMPORT PREVIEW")}</span><h3>{imported.item.title}</h3></div>
          <button type="button" className="hearth-library__text-button" onClick={() => setImported(null)}>{t("common.cancel", "Cancel")}</button></div>
        {imported.item.description && <p>{imported.item.description}</p>}
        <p className="hearth-library__permission-note">{imported.item.profile ? t("hearth.library.profile", "Profile: Preact + htm") : t("hearth.library.profilePlain", "Profile: plain HTML")}</p>
        <p className="hearth-library__permission-note">{imported.hosts.length
          ? t("hearth.library.hosts", "Potential network hosts found in source: {hosts}. The artifact will request host permissions when run.", { hosts: imported.hosts.join(", ") })
          : t("hearth.library.permissionsDeferred", "No permissions are granted by import. The artifact will ask for any required access when run.")}</p>
        {imported.bridgeCalls.length > 0 && <p className="hearth-library__permission-note">{t("hearth.library.bridgeCalls", "Potential bridge calls found in source: {calls}. Permission checks still apply when run.", { calls: imported.bridgeCalls.join(", ") })}</p>}
        <details className="hearth-library__source"><summary>{t("hearth.library.previewSource", "Show the card's code (not run)")}</summary><pre><code>{imported.item.source.slice(0, 40_000)}</code></pre></details>
        <div className="hearth-library__actions">
          {imported.stateSnapshot?.length ? <label className="hearth-library__restore"><input type="checkbox" checked={!!restore[imported.item.id]} onChange={(event) => setRestore((v) => ({ ...v, [imported!.item.id]: event.currentTarget.checked }))} />{t("hearth.library.restoreState", "Restore saved state snapshot")}</label> : null}
          <button type="button" className="hearth-library__secondary" disabled={pending} onClick={saveImported}>{t("hearth.library.saveToMine", "Save to My cards")}</button>
          <button type="button" className="hearth-library__primary" disabled={pending} onClick={() => void addItem(imported.item, "import", restore[imported.item.id] ? imported.stateSnapshot : undefined)}>
            {pending ? t("common.adding", "Adding…") : t("hearth.library.addToHearth", "Add to Hearth")}
          </button>
        </div>
      </>}
    </section>}
    <div id="hearth-library-panel" className="hearth-library__list" data-tab={tab} role="tabpanel" aria-label={tab === "templates" ? t("hearth.library.templates", "Built in") : t("hearth.library.mine", "My cards")}>
      {pictures.length > 0 && <><h3 className="hearth-library__group">{t("hearth.library.pictures", "Pictures")}</h3>
        <div className="hearth-library__pictures">{pictures.map((item) => <article className="hearth-library__item hearth-library__picture" key={item.id}>
          <div className="hearth-library__preview" aria-hidden="true"><Suspense fallback={null}><HearthPreview id={item.id} /></Suspense></div>
          <div className="hearth-library__item-content"><h3>{item.title}</h3><p>{item.description}</p></div>
          <button type="button" className="hearth-library__primary" disabled={pending}
            aria-label={t("hearth.library.addItem", "Add {title}", { title: item.title })} onClick={() => void addPicture(item.id)}>{t("hearth.library.add", "Add")}</button>
        </article>)}</div>
        {visible.length > 0 && <h3 className="hearth-library__group">{t("hearth.library.everyday", "Everyday")}</h3>}</>}
      {visible.length === 0 ? pictures.length === 0 && <div className="hearth-library__empty">
        <Icon name={tab === "templates" ? "spark" : "file"} />
        <p>{query ? t("hearth.library.noMatches", "No card matches your search.") : tab === "templates" ? t("hearth.library.noTemplates", "No templates are available.") : t("hearth.library.emptyMine", "Save an artifact from a card or import an HTML file to build your personal library.")}</p>
      </div> : visible.map((item) => {
        const definition = tab === "mine" ? item as HearthLibraryDefinition : null;
        return <article className="hearth-library__item" key={`${tab}:${item.id}`}
          data-hearth-library-entry={definition ? "true" : undefined} data-hearth-library-id={definition?.id}>
          <div className="hearth-library__item-icon"><Icon name={definition ? "file" : (item as HearthLibraryTemplate).icon ?? "spark"} /></div>
          <div className="hearth-library__item-content"><h3>{item.title}</h3><p>{plainArtifactDescription(item.description)}</p>
            {definition && <details className="hearth-library__source"><summary>{t("hearth.library.previewSource", "Show the card's code (not run)")}</summary><pre><code>{item.source.slice(0, 40_000)}</code></pre></details>}
            {definition?.stateSnapshot?.length ? <label className="hearth-library__restore"><input type="checkbox" checked={!!restore[definition.id]} onChange={(event) => setRestore((v) => ({ ...v, [definition.id]: event.currentTarget.checked }))} />{t("hearth.library.restoreState", "Restore saved state snapshot")}</label> : null}
            {definition && renaming === definition.id && <form className="hearth-library__rename" onSubmit={(event) => { event.preventDefault(); saveRename(definition); }}>
              <label>{t("hearth.library.renameLabel", "Artifact name")}
                <input data-testid="hearth-library-rename-input" aria-label={t("hearth.library.renameLabel", "Artifact name")}
                  value={renameValue} onChange={(event) => { setRenameValue(event.currentTarget.value); setRenameError(null); }} autoFocus />
              </label>
              {renameError && <p className="hearth-library__alert" role="alert">{renameError}</p>}
              <div><button type="submit" className="hearth-library__secondary" data-testid="hearth-library-rename-save">{t("common.save", "Save")}</button>
                <button type="button" className="hearth-library__text-button" onClick={() => { setRenaming(null); setRenameError(null); }}>{t("common.cancel", "Cancel")}</button></div>
            </form>}
          </div>
          {definition && <div className="hearth-library__entry-actions">
            <button type="button" className="hearth-library__text-button" data-testid="hearth-library-rename"
              aria-label={t("hearth.library.renameItem", "Rename {title}", { title: item.title })}
              onClick={() => { setRenaming(item.id); setRenameValue(item.title); setRenameError(null); }}>{t("common.rename", "Rename")}</button>
            <button type="button" className="hearth-library__text-button" data-testid="hearth-library-export"
              aria-label={t("hearth.library.exportItem", "Export {title}", { title: item.title })}
              onClick={() => downloadHtml(item.title, item.source)}>{t("hearth.card.export", "Export")}</button>
            <button type="button" className="hearth-library__remove" aria-label={t("hearth.library.removeLabel", "Remove {title} from My cards", { title: item.title })}
              onClick={() => {
                if (!window.confirm(t("hearth.library.removeConfirm", "Remove {title} from My cards? This does not remove any card that already uses it.", { title: item.title }))) return;
                if (removeArtifactFromLibrary(vaultKey, item.id)) setItems(listHearthArtifacts(vaultKey));
              }}>{t("common.remove", "Remove")}</button>
          </div>}
          <button type="button" className="hearth-library__primary" disabled={pending}
            aria-label={t("hearth.library.addItem", "Add {title}", { title: item.title })} onClick={() => choose(item, definition)}>
            {pending ? t("common.adding", "Adding…") : t("hearth.library.add", "Add")}
          </button>
        </article>;
      })}
    </div>
    {tab === "mine" && items.length > 0 && <footer className="hearth-library__footer"><span>{t("hearth.library.cleanState", "New cards start with clean state. Saved state can be restored explicitly. Grants never travel with a card.")}</span></footer>}
  </dialog>;
}

export type HearthCardActionsProps = {
  vaultKey: string;
  artifactId: string;
  title: string;
  description?: string;
  source: string;
  revision?: string;
  profile?: "preact-htm";
  onExport?: (source: string) => void | Promise<void>;
  onEditSave?: (source: string, openingRevision?: string) => Promise<void>;
  getSource?: () => Promise<string>;
  onConfigure?: () => void;
  onCopyToNote?: () => void | Promise<void>;
  onCopyToVault?: () => void | Promise<void>;
  onPermissions?: () => void;
  onRemove?: () => void | Promise<void>;
  onSaved?: () => void;
  onOpenArtifact?: () => void;
  onFollow?: () => void;
  onUnfollow?: () => void;
  phone?: boolean;
  configureLabel?: string;
};

export function HearthCardActions({ vaultKey, artifactId, title, description = "", source, revision, profile, onExport, onEditSave, getSource,
  onConfigure, onCopyToNote, onCopyToVault, onPermissions, onRemove, onSaved, onOpenArtifact, onFollow, onUnfollow, phone = false, configureLabel }: HearthCardActionsProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(source);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const editDialog = useRef<HTMLDialogElement>(null);
  const editRevision = useRef<string | undefined>(undefined);
  const actions = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const closeMenu = () => { if (actions.current) actions.current.open = false; };
  // On the phone the menu is a bottom sheet, so back closes it before anything else.
  usePhoneLayer(phone && open, closeMenu);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!actions.current?.contains(event.target as Node)) closeMenu(); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (!editing) return;
    const element = editDialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, [editing]);
  useEffect(() => { if (!editing) setDraft(source); }, [source, editing]);

  async function saveEdit() {
    if (!onEditSave || busy) return;
    if (new TextEncoder().encode(draft).length > MAX_SOURCE_BYTES) {
      setError(t("hearth.library.importTooLarge", "This file exceeds the 2 MB artifact limit."));
      return;
    }
    setBusy(true); setError(null);
    try { await onEditSave(draft, editRevision.current); setEditing(false); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t("hearth.action.editFailed", "Could not save the source. Your changes are still here.")); }
    finally { setBusy(false); }
  }
  async function saveToMine() {
    setNotice(null);
    let latest = source;
    try { if (getSource) latest = await getSource(); }
    catch (reason) { setNotice(reason instanceof Error ? reason.message : t("hearth.library.saveFailed", "Could not save this artifact to My cards on this device.")); return; }
    const saved = saveArtifactToLibrary(vaultKey, { id: artifactId, title, description, source: latest, ...(profile ? { profile } : {}), stateSnapshot: artifactStateSnapshot(latest) });
    setNotice(saved ? t("hearth.library.saved", "Saved to My cards.") : t("hearth.library.saveFailed", "Could not save this artifact to My cards on this device."));
    if (saved) onSaved?.();
  }

  return <>
    <details ref={actions} className="hearth-card-actions" onToggle={(event) => {
      const details = event.currentTarget;
      setOpen(details.open);
      if (!details.open || phone) return;
      // Open towards the side with more room, so no command is cut off.
      const menu = details.querySelector<HTMLElement>(".hearth-card-actions__menu"), scroll = details.closest(".hearth-scroll");
      if (!menu) return;
      const at = details.getBoundingClientRect(), area = scroll?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      const below = area.bottom - at.bottom - 12, above = at.top - area.top - 12;
      const up = menu.scrollHeight > below && above > below;
      details.toggleAttribute("data-up", up);
      menu.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
    }} onClick={(event) => {
      if (event.target instanceof Element && event.target.closest("nav button")) closeMenu();
    }} onKeyDown={(event) => {
      if (event.key === "Escape" && open) { event.stopPropagation(); closeMenu(); actions.current?.querySelector("summary")?.focus(); }
    }}>
      <summary aria-label={t("hearth.card.actions", "Card menu")} title={t("hearth.card.actions", "Card menu")}><Icon name="dots" /></summary>
      <nav className="hearth-card-actions__menu" aria-label={t("hearth.card.actions", "Card menu")}>
        <strong className="hearth-card-actions__title">{title}</strong>
        {onConfigure && <button type="button" onClick={onConfigure}><Icon name="gear" />{configureLabel ?? t("hearth.card.configure", "Configure")}</button>}
        {onCopyToNote && <button type="button" onClick={() => void onCopyToNote()}><Icon name="copy" />{t("hearth.card.copyToNote", "Copy to note")}</button>}
        {onCopyToVault && <button type="button" onClick={() => {
          if (window.confirm(t("hearth.card.copyVaultConfirm", "Copy {title} into another vault? Its permissions will not be copied.", { title }))) void onCopyToVault();
        }}><Icon name="copy" />{t("hearth.card.copyToVault", "Copy to another vault")}</button>}
        <button type="button" onClick={() => void saveToMine()}><Icon name="book" />{t("hearth.card.saveToLibrary", "Save to My cards")}</button>
        <button type="button" onClick={() => onExport ? void onExport(source) : downloadHtml(title, source)}><Icon name="download" />{t("hearth.card.export", "Export artifact")}</button>
        {onOpenArtifact && <button type="button" onClick={onOpenArtifact}><Icon name="artifact" />{t("hearth.card.openArtifact", "Open the artifact")}</button>}
        {onFollow && <button type="button" onClick={onFollow}><Icon name="link" />{onUnfollow ? t("hearth.card.followOther", "Follow another artifact") : t("hearth.card.follow", "Follow an artifact")}</button>}
        {onUnfollow && <button type="button" onClick={onUnfollow}><Icon name="x" />{t("hearth.card.unfollow", "Stop following the artifact")}</button>}
        {onEditSave && <button type="button" onClick={() => { editRevision.current = revision; setDraft(source); setError(null); setEditing(true); }}><Icon name="code" />{t("hearth.card.editSource", "Edit source")}</button>}
        {onPermissions && <button type="button" onClick={onPermissions}><Icon name="shield" />{t("hearth.card.permissions", "Permissions")}</button>}
        <span className="hearth-card-actions__planned" aria-disabled="true">{t("hearth.card.sharePlanned", "Public sharing · Planned")}</span>
        {onRemove && <button type="button" className="danger" onClick={() => void onRemove()}><Icon name="trash" />{t("hearth.card.remove", "Remove card")}</button>}
      </nav>
    </details>
    {notice && <span role="status" className="hearth-card-actions__notice">{notice}</span>}
    {editing && <dialog ref={editDialog} className="hearth-library hearth-library--edit" aria-label={t("hearth.card.editSource", "Edit source")}
      onCancel={(event) => { event.preventDefault(); setEditing(false); }}>
      <header className="hearth-library__header"><div><p className="hearth-library__eyebrow">{t("hearth.card.editSource", "EDIT SOURCE")}</p><h2>{title}</h2></div>
        <button type="button" className="hearth-library__close" aria-label={t("common.close", "Close")} onClick={() => setEditing(false)}><Icon name="x" /></button></header>
      <label className="hearth-library__editor"><span>{t("hearth.card.source", "HTML source")}</span><textarea value={draft} onChange={(event) => setDraft(event.currentTarget.value)} spellCheck={false} /></label>
      {error && <p className="hearth-library__alert" role="alert">{error}</p>}
      <footer className="hearth-library__footer"><span>{t("hearth.card.revisionCheck", "Your changes are saved through the vault revision check.")}</span>
        <button type="button" className="hearth-library__text-button" onClick={() => setEditing(false)}>{t("common.cancel", "Cancel")}</button>
        <button type="button" className="hearth-library__primary" disabled={busy || draft === source} onClick={() => void saveEdit()}>{busy ? t("common.saving", "Saving…") : t("common.save", "Save")}</button>
      </footer>
    </dialog>}
  </>;
}
