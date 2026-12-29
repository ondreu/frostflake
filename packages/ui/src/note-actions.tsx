import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, type BrokenLink, type NoteHost, type Snapshot } from "./host";
import { companionOwner } from "./companion.ts";
import { withDrawingDeleted, withDrawingSaved } from "./drawing-model";
import { t } from "./i18n";
import { initialNoteFolder, moveTargetPath } from "./note-actions-model";
import { foldersOfVault } from "./vault-paths.ts";

// Rename or move, and delete with its link preview: the organising actions
// the host already provides (web and desktop rewrite inbound links in
// one revision-checked move). Every write goes through the host; this
// file only asks and reports, in words a person can act on.

function titleOf(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.excalidraw\.md$|\.artifact\.html$|\.(md|csv|tsv|base|canvas|excalidraw)$/i, "");
}

/** The folders a note can move to: vault root first, then every folder that holds a note. */
function folderOptions(paths: string[], current: string): string[] {
  const folders = new Set<string>([""]);
  folders.add(current);
  for (const path of paths) {
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, index) => folders.add(parts.slice(0, index + 1).join("/")));
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}

/** "Rename or move" for the open note: a title within its folder, or another folder. */
export function RenameMoveDialog({ host, note, onClose, onMoved }: {
  host: NoteHost;
  note: Snapshot;
  onClose: () => void;
  /** The note now lives at its new path; the caller retargets tabs and says so. */
  onMoved: (moved: Snapshot, from: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(() => titleOf(note.path));
  const [folder, setFolder] = useState(() => initialNoteFolder(note.path));
  const [paths, setPaths] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    let live = true;
    void foldersOfVault(host).then((items) => { if (live) setPaths(items.map((folder) => `${folder}/`)); }, () => {});
    return () => { live = false; if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, [host]);
  const target = moveTargetPath(note.path, folder, title);
  const unchanged = target === note.path;
  return (
    <dialog ref={dialog} className="new-object" aria-label={t("note.renameMove", "Rename or move")}
      onClose={onClose} onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={async (event: FormEvent) => {
        event.preventDefault();
        if (saving || !target || unchanged || !host.moveNote) return;
        setSaving(true);
        setError("");
        try {
          const moved = await withDrawingSaved(note.path, (saved) => host.moveNote!(note.path, (saved ?? note).revision, target));
          onMoved(moved, note.path);
        } catch (problem) {
          setError(errorMessage(problem));
          setSaving(false);
        }
      }}>
        <h2>{t("note.renameMove", "Rename or move")}</h2>
        <p className="instruction">{t("note.renameMoveHint", "Renaming updates links to this note in other notes. Nothing is rewritten by hand.")}</p>
        <label>{t("note.title", "Title")}
          <input value={title} autoFocus required disabled={saving}
            onChange={(event) => setTitle(event.currentTarget.value)} />
        </label>
        <label>{t("note.folder", "Folder")}
          <select aria-label={t("note.folder", "Folder")} value={folder} disabled={saving}
            onChange={(event) => setFolder(event.currentTarget.value)}>
            {folderOptions(paths, initialNoteFolder(note.path)).map((path) => (
              <option key={path || "root"} value={path}>{path || t("note.vaultRoot", "Main notebook")}</option>
            ))}
          </select>
        </label>
        <p className="instruction">{t("note.willBecome", "This note will become {path}.", { path: target ?? note.path })}</p>
        {error && <p role="alert" className="notice">{error}</p>}
        <div className="actions">
          <button type="submit" disabled={saving || !target || unchanged}>
            {saving ? t("note.moving", "Moving…") : t("note.moveNote", "Move note")}
          </button>
          <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>
            {t("common.cancel", "Cancel")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** "Delete this note", after showing the inbound links it would break. */
export function DeleteNoteDialog({ host, note, onClose, onDeleted }: {
  host: NoteHost;
  note: Snapshot;
  onClose: () => void;
  /** The note is gone (or in the trash); the caller closes its tab and says so. */
  onDeleted: (path: string, brokenLinks: BrokenLink[], trashPath?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [links, setLinks] = useState<BrokenLink[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    let live = true;
    if (host.planDelete) {
      void host.planDelete(note.path).then(
        (found) => { if (live) setLinks(found); },
        (problem) => { if (live) setError(errorMessage(problem)); },
      );
    } else {
      setLinks([]);
    }
    return () => { live = false; if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, [host, note.path]);
  const toTrash = typeof (host as { listTrash?: unknown }).listTrash === "function";
  const title = toTrash ? t("note.trashTitle", "Move to trash") : t("note.deleteTitle", "Delete this note");
  return (
    <dialog ref={dialog} className="new-object" aria-label={title}
      onClose={onClose} onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={async (event: FormEvent) => {
        event.preventDefault();
        if (saving || !host.deleteNote) return;
        setSaving(true);
        setError("");
        try {
          const result = await withDrawingDeleted(note.path, (saved) =>
            host.deleteNote!({ path: note.path, expectedRevision: (saved ?? note).revision }));
          onDeleted(note.path, result.brokenLinks, result.trashPath);
        } catch (problem) {
          setError(errorMessage(problem));
          setSaving(false);
        }
      }}>
        <h2>{title}</h2>
        <p className="instruction">
          {toTrash ? t("note.trashConsequence", "Move {name} ({path}) to the trash? You can restore it from there.", { name: titleOf(note.path), path: note.path }) : t("note.deleteConsequence", "Delete {name} ({path})? This cannot be undone.", { name: titleOf(note.path), path: note.path })}
        </p>
        {links === null && !error && <p className="instruction" role="status">{t("note.checkingLinks", "Checking links to this note…")}</p>}
        {links !== null && links.length === 0 && (
          <p className="instruction">{t("note.deleteNoLinks", "No other notes link to this one, so nothing will break.")}</p>
        )}
        {links !== null && links.length > 0 && (
          <div role="status">
            <p>{t("note.deleteBreaks", "These links to it will stop working:")}</p>
            <ul className="batch-items">
              {links.map((link, index) => <li key={`${link.path}:${index}`}>{companionOwner(link.path) ?? link.path}: {link.link}</li>)}
            </ul>
          </div>
        )}
        {error && <p role="alert" className="notice">{error}</p>}
        <div className="actions">
          <button type="submit" className="danger" disabled={saving || links === null || !host.deleteNote}>
            {saving ? (toTrash ? t("note.trashing", "Moving to trash…") : t("note.deleting", "Deleting…")) : (toTrash ? t("note.trash", "Move to trash") : t("note.delete", "Delete note"))}
          </button>
          <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>
            {t("common.cancel", "Cancel")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
