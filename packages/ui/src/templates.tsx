import { isDrawingPath } from "./drawing-model";
import { useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost, type TemplateList } from "./host";
import { t } from "./i18n";
import { isTemplatePath } from "./objects-model";

// Template pickers, shared by every surface: the vault's detected templates
// folder (Obsidian core Templates, then Templater, else a root Templates/)
// is what `listTemplates` reports; these components never invent a folder.

/** Loads the vault's templates once for a picker; null while loading. */
export function useTemplates(host: NoteHost): TemplateList | null {
  const [list, setList] = useState<TemplateList | null>(null);
  useEffect(() => {
    if (typeof host.listTemplates !== "function") return;
    let live = true;
    void host.listTemplates().then((next) => { if (live) setList(next); }, () => { if (live) setList({ templates_folder: null, templates: [] }); });
    return () => { live = false; };
  }, [host]);
  return list;
}

const templateFolders = new WeakMap<NoteHost, Promise<string | null>>();
/** Whether a note is a template of a folder notebook, which lie in one folder; `path` is null where types have their own. */
export function usePlainTemplate(host: NoteHost, path: string | null): boolean {
  const [folder, setFolder] = useState<string | null>(null);
  const asks = path !== null && /\/.*\.md$/i.test(path) && !host.cardOnly && !!host.listTemplates;
  useEffect(() => {
    if (!asks) return;
    let live = true;
    let found = templateFolders.get(host);
    if (!found) templateFolders.set(host, found = host.listTemplates!().then((list) => list.templates_folder, () => { templateFolders.delete(host); return null; }));
    void found.then((next) => { if (live) setFolder(next); });
    return () => { live = false; };
  }, [host, asks]);
  return asks && isTemplatePath(path!, folder);
}

/** The folder a new template goes in: the detected one, else `Templates`. */
export function templateFolder(list: TemplateList | null): string {
  return list?.templates_folder ?? "Templates";
}

/** A template is shown by its plain name; the path remains the option value. */
export function templateLabel(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.[^.]+$/, "");
}

/**
 * The template picker for the New note dialog: "None" plus the folder's
 * notes. With no templates yet it explains where they live and offers to
 * make the first one instead of listing every note in the vault.
 */
export function TemplatePicker({ list, value, disabled, onChange, onNewTemplate }: {
  list: TemplateList | null;
  value: string;
  disabled?: boolean;
  onChange: (path: string) => void;
  onNewTemplate?: (folder: string) => void;
}) {
  const folder = templateFolder(list);
  if (list && list.templates.length === 0) {
    return (
      <div className="template-empty">
        <p>{t("templates.noneYet", "No templates yet. Templates are notes in {folder}.", { folder })}</p>
        {onNewTemplate && (
          <button type="button" className="secondary" disabled={disabled}
            onClick={() => onNewTemplate(folder)}>{t("templates.newFirst", "New template")}</button>
        )}
      </div>
    );
  }
  return (
    <label>{t("note.template", "Template")}
      <select aria-label={t("note.template", "Template")} value={value} disabled={disabled || !list}
        onChange={(event) => onChange(event.currentTarget.value)}>
        <option value="">{t("note.noTemplate", "None")}</option>
        {(list?.templates ?? []).map((template) => (
          <option key={template.path} value={template.path}>{templateLabel(template.path)}</option>
        ))}
      </select>
    </label>
  );
}

/**
 * "Insert template…": a dialog listing the vault's templates, for the
 * quick-switcher command. The slash menu picks inline in the editor; this
 * is the same list for the command palette and the phone (no slash typing).
 */
export function InsertTemplateDialog({ host, onClose, onPick }: {
  host: NoteHost;
  onClose: () => void;
  onPick: (templatePath: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useTemplates(host);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  // A drawing is a whole file and no text to put into a note.
  const templates = (list?.templates ?? []).filter((template) => !isDrawingPath(template.path) &&
    template.name.toLowerCase().includes(query.trim().toLowerCase()));
  function pick(path: string) {
    onPick(path);
    dialog.current?.close();
  }
  return (
    <dialog ref={dialog} className="new-object" aria-label={t("templates.insert", "Insert template")}
      onClose={onClose}>
      <form className="new-object-box" onSubmit={(event) => { event.preventDefault(); const first = templates[selected]; if (first) pick(first.path); }}>
        <h2>{t("templates.insert", "Insert template")}</h2>
        <label>{t("templates.search", "Search templates")}
          <input autoFocus value={query} disabled={!list} placeholder={t("templates.searchPlaceholder", "Template name")}
            onChange={(event) => { setQuery(event.currentTarget.value); setSelected(0); }} />
        </label>
        {!list && <p role="status">{t("templates.loading", "Reading templates…")}</p>}
        {list && list.templates.length === 0 && (
          <p role="status">{t("templates.noneYet", "No templates yet. Templates are notes in {folder}.", { folder: templateFolder(list) })}</p>
        )}
        {list && templates.length === 0 && list.templates.length > 0 && (
          <p role="status">{t("templates.noMatch", "No template matches that name.")}</p>
        )}
        <div className="template-list" role="listbox" aria-label={t("templates.list", "Templates")}>
          {templates.map((template, index) => (
            <button key={template.path} type="button" role="option" aria-selected={index === selected}
              className={`slash-item${index === selected ? " selected" : ""}`}
              onPointerEnter={() => setSelected(index)}
              onMouseDown={(event) => { event.preventDefault(); setSelected(index); pick(template.path); }}>
              <span className="slash-text"><strong>{template.name}</strong><small>{template.path}</small></span>
            </button>
          ))}
        </div>
        {error && <p role="alert" className="notice">{error}</p>}
        <div className="actions">
          <button type="submit" disabled={!templates[selected]}>{t("templates.insert", "Insert template")}</button>
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
        </div>
      </form>
    </dialog>
  );
}
