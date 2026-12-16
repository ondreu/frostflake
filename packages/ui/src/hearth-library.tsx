import { newId } from "./id.ts";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from "react";
import type { ArtifactRecord } from "./artifact-types";
import type { HearthLibraryTemplate } from "./hearth-templates";
import { Icon } from "./icons";
import { t } from "./i18n";
import { plainArtifactDescription } from "./artifact-grants.ts";
import { artifactStateSnapshot as parseArtifactStateSnapshot } from "./hearth-state";
import { placeCardMenu } from "./hearth-menu";
import "./hearth-library.css";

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
};

export type HearthAddItem = HearthLibraryTemplate | HearthArtifactDefinition | HearthLibraryDefinition;

export type HearthLibraryProps = {
  open: boolean;
  onClose: () => void;
  vaultKey: string;
  templates: readonly HearthLibraryTemplate[];
  onAdd: (item: HearthAddItem, meta: HearthAddMeta) => Promise<void>;
  onCreateWithAI?: () => void;
};

const PREFIX = "frostflake-hearth-library:v1:";
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_ITEMS = 200;
const STATE_RE = /<script\b(?=[^>]*\bdata-frostflake-state\s*=\s*["']ndjson["'])[^>]*>[\s\S]*?<\/script\s*>/i;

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

export function cleanArtifactSource(source: string): string {
  return source.replace(STATE_RE, (section) => section.replace(/>([\s\S]*?)(<\/script\s*>)$/i, ">$2"));
}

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

export function HearthLibrary({ open, onClose, vaultKey, templates, onAdd, onCreateWithAI }: HearthLibraryProps) {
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
  useEffect(() => { if (open) { setSearch(""); setError(null); setSuccess(null); setImported(null); } }, [open]);

  const query = search.trim().toLocaleLowerCase();
  const visible = useMemo(() => (tab === "templates" ? templates : items).filter((item) =>
    !query || `${item.title} ${item.description}`.toLocaleLowerCase().includes(query)), [tab, templates, items, query]);

  async function addItem(item: HearthAddItem, source: HearthAddMeta["source"], state?: ArtifactRecord[]) {
    if (pending) return;
    setPending(true); setError(null); setSuccess(null);
    try {
      await onAdd(item, { source, ...(state ? { restoreState: state } : {}) });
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
    if (!saveArtifactToLibrary(vaultKey, definition)) { setError(t("hearth.library.saveFailed", "Could not save this artifact to My artifacts on this device.")); return; }
    setSuccess(t("hearth.library.saved", "Saved to My artifacts.")); setImported(null); setTab("mine"); setSearch("");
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

  if (!open) return null;
  return <dialog ref={dialog} className="hearth-library" aria-modal="true" aria-label={t("hearth.library.title", "Add artifact")}
    onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="hearth-library__header">
      <div><p className="hearth-library__eyebrow">{t("hearth.library.eyebrow", "HEARTH LIBRARY")}</p><h2>{t("hearth.library.title", "Add artifact")}</h2></div>
      <button type="button" className="hearth-library__close" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
    </header>
    <label className="hearth-library__search"><Icon name="search" /><span className="visually-hidden">{t("hearth.library.search", "Search artifacts")}</span>
      <input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder={t("hearth.library.searchPlaceholder", "Search templates and My artifacts")} autoFocus />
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
          {t("hearth.library.templates", "Templates")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "mine"} aria-controls="hearth-library-panel" onClick={() => { setTab("mine"); setImported(null); }}>
          {t("hearth.library.mine", "My artifacts")}<span className="hearth-library__count">{items.length}</span>
        </button>
      </div>
      <div className="hearth-library__tools">
        <input ref={fileInput} className="visually-hidden" type="file" accept=".html,.htm,.xhtml,text/html,application/xhtml+xml" onChange={(event) => void readImport(event)} />
        <button type="button" className="hearth-library__secondary" onClick={() => fileInput.current?.click()}>{t("hearth.library.import", "Import HTML")}</button>
        <button type="button" className="hearth-library__secondary" disabled aria-disabled="true" title={t("hearth.library.aiPlannedHint", "Artifact creation with AI is not available yet.")} onClick={onCreateWithAI}>
          {t("hearth.library.aiPlanned", "Create with AI · Planned")}
        </button>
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
          <button type="button" className="hearth-library__secondary" disabled={pending} onClick={saveImported}>{t("hearth.library.saveToMine", "Save to My artifacts")}</button>
          <button type="button" className="hearth-library__primary" disabled={pending} onClick={() => void addItem(imported.item, "import", restore[imported.item.id] ? imported.stateSnapshot : undefined)}>
            {pending ? t("common.adding", "Adding…") : t("hearth.library.addToHearth", "Add to Hearth")}
          </button>
        </div>
      </>}
    </section>}
    <div id="hearth-library-panel" className="hearth-library__list" role="tabpanel" aria-label={tab === "templates" ? t("hearth.library.templates", "Templates") : t("hearth.library.mine", "My artifacts")}>
      {visible.length === 0 ? <div className="hearth-library__empty">
        <Icon name={tab === "templates" ? "spark" : "file"} />
        <p>{query ? t("hearth.library.noMatches", "No artifacts match your search.") : tab === "templates" ? t("hearth.library.noTemplates", "No templates are available.") : t("hearth.library.emptyMine", "Save an artifact from a card or import an HTML file to build your personal library.")}</p>
      </div> : visible.map((item) => {
        const definition = tab === "mine" ? item as HearthLibraryDefinition : null;
        return <article className="hearth-library__item" key={`${tab}:${item.id}`}
          data-hearth-library-entry={definition ? "true" : undefined} data-hearth-library-id={definition?.id}>
          <div className="hearth-library__item-icon"><Icon name={tab === "templates" ? "spark" : "file"} /></div>
          <div className="hearth-library__item-content"><h3>{item.title}</h3><p>{plainArtifactDescription(item.description)}</p>
            <details className="hearth-library__source"><summary>{t("hearth.library.previewSource", "Show the card's code (not run)")}</summary><pre><code>{item.source.slice(0, 40_000)}</code></pre></details>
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
            <button type="button" className="hearth-library__remove" aria-label={t("hearth.library.removeLabel", "Remove {title} from My artifacts", { title: item.title })}
              onClick={() => {
                if (!window.confirm(t("hearth.library.removeConfirm", "Remove {title} from My artifacts? This does not remove any card that already uses it.", { title: item.title }))) return;
                if (removeArtifactFromLibrary(vaultKey, item.id)) setItems(listHearthArtifacts(vaultKey));
              }}>{t("common.remove", "Remove")}</button>
          </div>}
          <button type="button" className="hearth-library__primary" disabled={pending}
            onClick={() => void addItem(item, definition ? "library" : "template", definition && restore[definition.id] ? definition.stateSnapshot : undefined)}>
            {pending ? t("common.adding", "Adding…") : t("hearth.library.add", "Add")}
          </button>
        </article>;
      })}
    </div>
    <footer className="hearth-library__footer"><span>{t("hearth.library.cleanState", "New cards start with clean state. Saved state can be restored explicitly. Grants never travel with a card.")}</span>
      <button type="button" className="hearth-library__text-button" onClick={onClose}>{t("common.cancel", "Cancel")}</button></footer>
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
};

export function HearthCardActions({ vaultKey, artifactId, title, description = "", source, revision, profile, onExport, onEditSave, getSource,
  onConfigure, onCopyToNote, onCopyToVault, onPermissions, onRemove, onSaved }: HearthCardActionsProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(source);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const editDialog = useRef<HTMLDialogElement>(null);
  const editRevision = useRef<string | undefined>(undefined);
  const actions = useRef<HTMLDetailsElement>(null);
  const menu = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  useEffect(() => {
    if (!open) { setMenuStyle(null); return; }
    const reposition = () => {
      const details = actions.current;
      const element = menu.current;
      const summary = details?.querySelector("summary");
      if (!details?.open || !element || !summary || !window.matchMedia("(max-width: 680px)").matches) {
        setMenuStyle(null);
        return;
      }
      const dock = document.querySelector(".phone-dock");
      const placement = placeCardMenu(summary.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        dock?.getBoundingClientRect().top ?? window.innerHeight,
        { width: element.offsetWidth, height: element.scrollHeight });
      setMenuStyle({ position: "fixed", top: placement.top, left: placement.left, width: placement.width,
        maxHeight: placement.maxHeight, overflowY: placement.scrollable ? "auto" : undefined,
        overscrollBehavior: "contain", zIndex: 1100 });
    };
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => { window.removeEventListener("resize", reposition); window.removeEventListener("scroll", reposition, true); };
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
    catch (reason) { setNotice(reason instanceof Error ? reason.message : t("hearth.library.saveFailed", "Could not save this artifact to My artifacts on this device.")); return; }
    const saved = saveArtifactToLibrary(vaultKey, { id: artifactId, title, description, source: latest, ...(profile ? { profile } : {}), stateSnapshot: artifactStateSnapshot(latest) });
    setNotice(saved ? t("hearth.library.saved", "Saved to My artifacts.") : t("hearth.library.saveFailed", "Could not save this artifact to My artifacts on this device."));
    if (saved) onSaved?.();
  }

  return <>
      <details ref={actions} className="hearth-card-actions" onToggle={(event) => setOpen(event.currentTarget.open)} onClick={(event) => {
        if (event.target instanceof HTMLButtonElement) event.currentTarget.open = false;
      }}>
      <summary aria-label={t("hearth.card.actions", "Artifact actions")}>⋯</summary>
      <nav ref={menu} style={menuStyle ?? undefined} className="hearth-card-actions__menu" aria-label={t("hearth.card.actions", "Artifact actions")}>
        {onEditSave && <button type="button" onClick={() => { editRevision.current = revision; setDraft(source); setError(null); setEditing(true); }}>{t("hearth.card.editSource", "Edit source")}</button>}
        {onConfigure && <button type="button" onClick={onConfigure}>{t("hearth.card.configure", "Configure")}</button>}
        <button type="button" onClick={() => onExport ? void onExport(source) : downloadHtml(title, source)}>{t("hearth.card.export", "Export artifact")}</button>
        {onCopyToNote && <button type="button" onClick={() => void onCopyToNote()}>{t("hearth.card.copyToNote", "Copy to note")}</button>}
        {onCopyToVault && <button type="button" onClick={() => {
          if (window.confirm(t("hearth.card.copyVaultConfirm", "Copy {title} into another vault? Its permissions will not be copied.", { title }))) void onCopyToVault();
        }}>{t("hearth.card.copyToVault", "Copy to another vault")}</button>}
        {onPermissions && <button type="button" onClick={onPermissions}>{t("hearth.card.permissions", "Permissions")}</button>}
        <button type="button" onClick={() => void saveToMine()}>{t("hearth.card.saveToLibrary", "Save to My artifacts")}</button>
        <span className="hearth-card-actions__planned" aria-disabled="true">{t("hearth.card.sharePlanned", "Public sharing · Planned")}</span>
        {onRemove && <button type="button" className="hearth-card-actions__danger" onClick={() => void onRemove()}>{t("hearth.card.remove", "Remove card")}</button>}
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
