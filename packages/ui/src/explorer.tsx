import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, type FolderEntry, type NoteHost, type ObjectType, type VaultTag, type VaultTags } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { drawingName } from "./drawing-model";
import { useSettings } from "./settings";
import { renameSummary, type TagRenamePreview, type TagRenameReceipt } from "./tag-actions";

// The file explorer: the vault's folders and notes as a tree, loaded one
// folder at a time. Which folders are open is kept on this device.

type Listing = { entries: FolderEntry[]; next: string | null; error?: string };

const OPEN_KEY = "pkm-explorer-open";

function loadOpen(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]")); } catch { return new Set(); }
}

function ancestors(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

export function Explorer({ host, current, open, openBeside, refresh = 0, disabled, newDrawing, onImported, onDeleted }: {
  host: NoteHost;
  current?: string;
  open: (path: string) => void;
  openBeside?: (path: string) => void;
  /** Changes when files may have been added, moved, or removed. */
  refresh?: number;
  disabled?: boolean;
  /** Creates a drawing in a folder ("" is the root); shown only when the app can write drawings. */
  newDrawing?: (folder: string) => void;
  /** Files were imported by a drop: the shell refreshes the tree and says so. */
  onImported?: (path: string) => void;
  /** A file was moved to the trash from a row: the shell says so and
   * refreshes (closing an open tab for it). */
  onDeleted?: (path: string, trashPath?: string) => void;
}) {
  const { settings } = useSettings();
  const [listings, setListings] = useState<Map<string, Listing>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(loadOpen);
  const folderInput = useRef<HTMLInputElement | null>(null);

  /** Imports a chosen folder's files, keeping its shape; the core plans the
   * paths and nothing is overwritten. Called with the folder's files as
   * `[path, bytes]` (the web picker) or through `importFolderPath` below. */
  async function importChosen(files: FileList | null) {
    if (!files?.length || !host.importFolder || disabled) return;
    const list: [string, Uint8Array][] = [];
    for (const file of Array.from(files)) {
      const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath
        || file.name;
      list.push([relative, new Uint8Array(await file.arrayBuffer())]);
    }
    try {
      const report = await host.importFolder(list);
      const skipped = report.skipped.length;
      onImported?.(t("files.folderImported", "Imported {copied} files from the folder.", {
        copied: report.copied.length,
      }) + (skipped
        ? ` ${t("files.folderSkipped", "Skipped {count}: {names}.", {
            count: skipped,
            names: report.skipped.map(([path]) => path).join(", "),
          })}`
        : ""));
      void load("");
    } catch (error) {
      onImported?.(errorMessage(error));
    }
  }

  const load = useCallback(async (folder: string, cursor?: string | null) => {
    try {
      const page = await host.listFolder(folder, cursor);
      setListings((all) => {
        const next = new Map(all);
        const before = cursor ? next.get(folder)?.entries ?? [] : [];
        next.set(folder, { entries: [...before, ...page.entries], next: page.next_cursor });
        return next;
      });
    } catch (error) {
      setListings((all) => new Map(all).set(folder, { entries: [], next: null, error: errorMessage(error) }));
    }
  }, [host]);

  // The root and every open folder, again whenever files may have changed.
  useEffect(() => {
    void load("");
    for (const folder of expanded) void load(folder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, refresh]);

  // Show where the open note is.
  useEffect(() => {
    if (!current) return;
    const missing = ancestors(current).filter((folder) => !expanded.has(folder));
    if (!missing.length) return;
    setExpanded((all) => new Set([...all, ...missing]));
    for (const folder of missing) void load(folder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  useEffect(() => {
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...expanded])); } catch { /* not kept */ }
  }, [expanded]);

  /** A file dropped on the explorer: import it into `folder` (a note row means its folder, empty space the root). */
  async function dropFiles(event: React.DragEvent, folder: string) {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) {
      // A dropped link is not a file: say so instead of failing silently.
      const uriList = event.dataTransfer?.getData("text/uri-list") ?? "";
      const link = uriList.split(/\r?\n/).map((line: string) => line.trim())
        .find((line: string) => line && !line.startsWith("#"))
        ?? (event.dataTransfer?.getData("text/plain") ?? "").trim();
      if (link) {
        event.preventDefault();
        onImported?.(t("files.linkNotImported", "Links are not imported. Open the link and save the file, then drop it here."));
      }
      return;
    }
    event.preventDefault();
    const importer = host.importAttachment;
    if (!importer || disabled) return;
    for (const file of files) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imported = await importer({ bytes, name: file.name, folder });
        onImported?.(t("files.importedTo", "Imported {path} to {folder}.", {
          path: imported.path,
          folder: folder === "" ? t("files.vaultRoot", "the vault root") : folder,
        }));
        void load(folder);
      } catch (error) {
        onImported?.(errorMessage(error));
      }
    }
  }

  const [deleting, setDeleting] = useState<string | null>(null);

  /** Moves a row's file to the trash at its current revision. */
  async function deleteFromRow(path: string) {
    if (!host.deleteNote || deleting) return;
    setDeleting(path);
    try {
      const snap = await host.readNote(path);
      const result = await host.deleteNote({ path, expectedRevision: snap.revision });
      onDeleted?.(path, result.trashPath);
      void load(path.slice(0, Math.max(0, path.lastIndexOf("/"))));
    } catch {
      // The shell keeps the error text; a refused delete changes nothing.
    } finally {
      setDeleting(null);
    }
  }

  function toggle(folder: string) {
    const next = new Set(expanded);
    if (next.has(folder)) next.delete(folder);
    else {
      next.add(folder);
      if (!listings.has(folder)) void load(folder);
    }
    setExpanded(next);
  }

  function render(folder: string, depth: number) {
    const listing = listings.get(folder);
    if (!listing) return <p className="tree-note" style={{ paddingLeft: depth * 14 + 8 }}>Loading…</p>;
    if (listing.error) return <p className="tree-note" role="alert">{listing.error}</p>;
    if (!listing.entries.length) {
      return <p className="tree-note" style={{ paddingLeft: depth * 14 + 26 }}>{folder ? "Empty folder" : "No notes yet"}</p>;
    }
    return (
      <ul className="tree" role={depth === 0 ? undefined : "group"}>
        {listing.entries.map((entry) => entry.kind === "folder" ? (
          <li key={entry.path}>
            <button type="button" className="row tree-row" aria-expanded={expanded.has(entry.path)} title={entry.path} data-drop-folder={entry.path}
              style={{ paddingLeft: depth * 14 + 6 }} onClick={() => toggle(entry.path)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => void dropFiles(event, entry.path)}>
              <span className="twist" aria-hidden="true"><Icon name="chevron" /></span>
              <Icon name="folder" /><span>{entry.name}</span>
            </button>
            {newDrawing && expanded.has(entry.path) && (
              <button type="button" className="ghost drawing-new-here" style={{ marginLeft: depth * 14 + 22 }}
                disabled={disabled} onClick={() => newDrawing(entry.path)}>
                New drawing here
              </button>
            )}
            {expanded.has(entry.path) && render(entry.path, depth + 1)}
          </li>
        ) : (
          <li key={entry.path} className="tree-file">
            <button type="button" className="row tree-row" aria-current={entry.path === current} title={entry.path}
              data-open-path={entry.path} aria-keyshortcuts={openBeside ? "Control+Enter" : undefined}
              data-drop-folder={entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/")))}
              draggable onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData("application/x-frostflake-path", entry.path);
                event.dataTransfer.setData("text/plain", entry.path);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => void dropFiles(event, event.currentTarget.dataset.dropFolder ?? "")}
              disabled={disabled} style={{ paddingLeft: depth * 14 + 22 }}
              onKeyDown={(event) => {
                if (openBeside && event.ctrlKey && event.key === "Enter") { event.preventDefault(); openBeside(entry.path); }
              }} onClick={(event) => {
                if (event.ctrlKey && openBeside) openBeside(entry.path);
                else open(entry.path);
              }}>
              <Icon name={entry.kind === "base" || entry.kind === "sheet" ? "table" : entry.kind === "canvas" ? "canvas" : entry.kind === "drawing" ? "drawing" : "file"} />
              <span>{entry.kind === "drawing" ? drawingName(entry.name) : entry.name.replace(/\.(md|base|csv|canvas)$/i, "")}</span>
            </button>
            {host.deleteNote && !disabled && /\.(md|csv|tsv|base|canvas|excalidraw)$/i.test(entry.path) && (
              <button type="button" className="icobtn tree-delete"
                aria-label={t("trash.deleteNamed", "Delete {name}", { name: entry.name })}
                title={t("trash.delete", "Delete note")} disabled={deleting === entry.path}
                onClick={() => void deleteFromRow(entry.path)}>
                <Icon name="trash" />
              </button>
            )}
          </li>
        ))}
        {listing.next && (
          <li>
            <button type="button" className="ghost tree-more" style={{ marginLeft: depth * 14 + 22 }}
              onClick={() => void load(folder, listing.next)}>Show more</button>
          </li>
        )}
      </ul>
    );
  }

  return (
    <>
      {newDrawing && (
        <div className="explorer-actions">
          <button type="button" className="ghost" disabled={disabled} onClick={() => newDrawing(settings.excalidrawFolder)}>
            <Icon name="drawing" /><span>New drawing</span>
          </button>
        </div>
      )}
      {host.importFolder && !disabled && (
        <div className="explorer-actions">
          <input ref={folderInput} type="file" multiple hidden
            {...({ webkitdirectory: "" } as Record<string, string>)}
            aria-label={t("files.importFolder", "Import a folder")}
            onChange={(event) => {
              const files = event.currentTarget.files;
              event.currentTarget.value = "";
              void importChosen(files);
            }} />
          <button type="button" className="ghost" disabled={disabled}
            onClick={() => folderInput.current?.click()}>
            <Icon name="folder" /><span>{t("files.importFolder", "Import a folder")}</span>
          </button>
        </div>
      )}
      <nav aria-label="Files" onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => void dropFiles(event, "")}>{render("", 0)}</nav>
    </>
  );
}

export type ExplorerMode = "files" | "objects" | "tags";

const MODE_KEY = "pkm-explorer-mode";

function loadMode(): ExplorerMode {
  try {
    const mode = localStorage.getItem(MODE_KEY);
    return mode === "objects" || mode === "tags" ? mode : "files";
  } catch { return "files"; }
}

/** The object types, each opening its base; a type with no base yet can create its list. */
function ObjectsList({ host, types, current, open, refresh }: {
  host: NoteHost; types: ObjectType[]; current?: string; open: (path: string) => void; refresh: number;
}) {
  const [missing, setMissing] = useState<ObjectType | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState("");
  async function choose(type: ObjectType) {
    setProblem("");
    try {
      if (!(await host.listPaths()).includes(type.base)) {
        setMissing(type);
        return;
      }
    } catch { /* open it and let the base view say what is wrong */ }
    setMissing(null);
    open(type.base);
  }
  async function createList(type: ObjectType) {
    if (!host.ensureObjectBase || creating) return;
    setCreating(true);
    setProblem("");
    try {
      const base = await host.ensureObjectBase(type.name);
      setCreating(false);
      if (base.status === "failed") {
        setMissing(type);
        setProblem(base.message ?? t("objects.baseFailed", "The list could not be created."));
        return;
      }
      setMissing(null);
      if (base.status === "base_modified") {
        setProblem(t("objects.baseHandEdited", "{name}'s list was edited by hand, so it was left as it is.", { name: type.name }));
        open(type.base);
        return;
      }
      open(type.base);
    } catch (error) {
      setCreating(false);
      setMissing(type);
      setProblem(errorMessage(error));
    }
  }
  useEffect(() => { setMissing(null); setProblem(""); }, [refresh]);
  return (
    <nav aria-label="Objects">
      {types.length === 0 && <p className="tree-note">No object types yet. Add one in Settings → Objects.</p>}
      <ul className="tree">
        {types.map((type) => (
          <li key={type.name}>
            <button type="button" className="row tree-row" data-base={type.base} aria-current={type.base === current}
              style={{ paddingLeft: 10 }} onClick={() => void choose(type)}>
              <Icon name={iconFor(type.icon)} /><span>{type.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {missing && <p className="tree-note" role="status">
        {t("objects.noBaseYet", "{name} has no list yet.", { name: missing.name })}
        {host.ensureObjectBase && <> <button type="button" className="secondary" disabled={creating}
          onClick={() => void createList(missing)}>
          {creating ? t("objects.creatingList", "Creating…") : t("objects.createList", "Create the {name} list", { name: missing.name })}
        </button></>}
        {!host.ensureObjectBase && <span> {t("objects.baseWithFirstObject", "It is created with the first object.")}</span>}
      </p>}
      {problem && <p className="tree-note" role="alert">{problem}</p>}
    </nav>
  );
}

function TagRows({ tags, selected, canRename, onSelect, onRename }: {
  tags: VaultTag[];
  selected: string | null;
  canRename: boolean;
  onSelect: (name: string) => void;
  onRename: (name: string) => void;
}) {
  return <ul className="tag-tree">{tags.map((tag) => {
    const label = <>
      <button type="button" className="tag-link" data-tag-link={tag.name}
        aria-current={selected === tag.name ? "true" : undefined}
        title={tag.name} onClick={() => onSelect(tag.name)}>#{tag.segment}</button>
      <small aria-label={t("explorer.tagCount", "{count} notes", { count: tag.total_notes })}>{tag.total_notes}</small>
    </>;
    const rename = canRename && <button type="button" className="ghost tag-rename"
      data-rename-tag={tag.name} aria-label={t("explorer.renameTag", "Rename {tag}", { tag: `#${tag.name}` })}
      onClick={() => onRename(tag.name)}>{t("explorer.renameShort", "Rename")}</button>;
    return <li key={tag.name} data-tag={tag.name}>
      {tag.children.length ? <details><summary className="row tag-row"><Icon name="chevron" />{label}{rename}</summary>
        <TagRows tags={tag.children} selected={selected} canRename={canRename} onSelect={onSelect} onRename={onRename} /></details>
        : <div className="row tag-row">{label}{rename}</div>}
    </li>;
  })}</ul>;
}

/** Tags, their notes, and a previewed subtree rename. Every write goes
 * through the host's shared-core batch path; read-only vaults only browse. */
function TagExplorer({ host, refresh, open }: { host: NoteHost; refresh: number; open: (path: string) => void }) {
  const [tree, setTree] = useState<VaultTags | null>(null);
  const [error, setError] = useState("");
  const [canWrite, setCanWrite] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [notes, setNotes] = useState<{ path: string; title: string }[] | null>(null);
  const [notesError, setNotesError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<TagRenamePreview | null>(null);
  const [receipt, setReceipt] = useState<TagRenameReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const loadTree = useCallback(() => {
    let active = true;
    void host.tagTree?.().then((value) => {
      if (active) { setTree(value); setError(""); }
    }, (failure) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host]);

  useEffect(() => {
    const stop = loadTree();
    let active = true;
    void host.capabilities().then((caps) => { if (active) setCanWrite(caps.write && !!host.planTagRename && !!host.applyTagRename); }, () => {});
    return () => { active = false; stop(); };
  }, [host, refresh, loadTree]);

  function select(name: string) {
    setSelected(name);
    setNotes(null);
    setNotesError("");
    setReceipt(null);
    if (!host.tagNotes) {
      setNotesError(t("explorer.tagListUnavailable", "This host cannot list tagged notes."));
      return;
    }
    void host.tagNotes(name).then(
      (paths) => setNotes(paths.map((path) => ({ path,
        title: path.split("/").pop()?.replace(/\.md$/i, "") ?? path })).sort((a, b) => a.title.localeCompare(b.title))),
      (failure) => setNotesError(errorMessage(failure)),
    );
  }

  function startRename(name: string) {
    setRenaming(name);
    setTarget("");
    setPreview(null);
    setReceipt(null);
    setStatus("");
  }

  async function showPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renaming || !host.planTagRename) return;
    setBusy(true);
    setStatus("");
    setReceipt(null);
    try {
      const plan = await host.planTagRename(renaming, target.trim());
      setPreview(plan);
      if (!plan.updates.length) setStatus(t("explorer.renameNoChanges", "No notes carry this tag."));
    } catch (failure) {
      setPreview(null);
      setStatus(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function confirmRename() {
    if (!preview || !host.applyTagRename) return;
    setBusy(true);
    setStatus("");
    try {
      const result = await host.applyTagRename(preview);
      setReceipt(result);
      setStatus(t("explorer.renameDone", "#{from} renamed to #{to} in {count} notes. Saved under {id} for recovery.", {
        from: preview.from, to: preview.to, count: result.updated.length, id: result.batch_id,
      }));
      setSelected(null);
      setNotes(null);
      setPreview(null);
      setRenaming(null);
      loadTree();
    } catch (failure) {
      setStatus(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <nav aria-label={t("explorer.tags", "Tags")} aria-busy={!tree && !error}>
    {error && <p className="notice" role="alert">{error}</p>}
    {!tree && !error && <p role="status">{t("explorer.loadingTags", "Loading tags…")}</p>}
    {tree && (tree.tags.length ? <TagRows tags={tree.tags} selected={selected} canRename={canWrite}
      onSelect={select} onRename={startRename} /> : <p>{t("explorer.noTags", "No tags yet.")}</p>)}
    {selected && <section className="tag-notes" aria-label={t("explorer.taggedNotes", "Notes tagged #{tag}", { tag: selected })}>
      <h3>#{selected}</h3>
      {notesError && <p className="notice" role="alert">{notesError}</p>}
      {!notes && !notesError && <p role="status">{t("explorer.loadingTaggedNotes", "Loading notes…")}</p>}
      {notes?.length === 0 && <p>{t("explorer.noTaggedNotes", "No notes carry this tag yet.")}</p>}
      {!!notes?.length && <ul className="tree">
        {notes.map((hit) => <li key={hit.path}>
          <button type="button" className="row tree-row" data-tag-note={hit.path} onClick={() => open(hit.path)}>
            <Icon name="file" /><span>{hit.title}</span><small>{hit.path}</small>
          </button>
        </li>)}
      </ul>}
    </section>}
    {renaming && canWrite && <form className="tag-rename" onSubmit={(event) => void showPreview(event)}>
      <h3>{t("explorer.renameTitle", "Rename tag")}</h3>
      <label>{t("explorer.renameFrom", "From")}<input value={renaming} readOnly aria-label={t("explorer.renameFrom", "From")} /></label>
      <label>{t("explorer.renameTo", "To")}<input value={target} required aria-label={t("explorer.renameTo", "To")}
        onChange={(event) => { setTarget(event.currentTarget.value); setPreview(null); }} /></label>
      <button type="submit" className="secondary" disabled={busy || !target.trim()}>
        {t("explorer.previewRename", "Preview rename")}</button>
      {preview && <div className="tag-rename-preview" role="status">
        <p>{renameSummary(preview).text}</p>
        <ul className="batch-items" aria-label={t("explorer.affectedNotes", "Notes to change")}>
          {renameSummary(preview).paths.map((path) => <li key={path}>{path}</li>)}
        </ul>
        {preview.skipped.map((item) => <p key={item.path}>{item.path}: {item.reason}</p>)}
        {renameSummary(preview).updated > 0 && <button type="button" disabled={busy} onClick={() => void confirmRename()}>
          {t("explorer.confirmRename", "Rename {count} notes", { count: renameSummary(preview).updated })}</button>}
      </div>}
    </form>}
    {status && <p className="notice" role="status" data-rename-status>{status}</p>}
    {receipt?.conflicts.length ? <p role="alert">{receipt.conflicts.join(", ")}</p> : null}
    {!canWrite && <p className="tag-readonly">{t("explorer.tagsReadOnly", "Read-only: tags can be browsed but not renamed.")}</p>}
  </nav>;
}

/** Explorer modes are kept on this device. */
export function ExplorerPanel({ host, current, open, refresh = 0, disabled, objects, newDrawing, openBeside, tools, onImported, onDeleted }: {
  host: NoteHost;
  current?: string;
  open: (path: string) => void;
  openBeside?: (path: string) => void;
  refresh?: number;
  disabled?: boolean;
  /** The vault's object types, or null when the host has none. */
  objects: ObjectType[] | null;
  tools?: ReactNode;
  /** Creates a drawing in a folder; absent when the host cannot create drawings. */
  newDrawing?: (folder: string) => void;
  /** Files were imported by a drop: the shell refreshes the tree and says so. */
  onImported?: (path: string) => void;
  /** A file was moved to the trash from a row (see `Explorer`). */
  onDeleted?: (path: string, trashPath?: string) => void;
}) {
  const [stored, setMode] = useState<ExplorerMode>(loadMode);
  const mode = stored === "objects" && objects ? "objects" : stored === "tags" && host.tagTree ? "tags" : "files";
  function choose(next: ExplorerMode) {
    setMode(next);
    try { localStorage.setItem(MODE_KEY, next); } catch { /* not kept */ }
  }
  return (
    <section className="explorer" aria-label="Explorer">
      <div className="explorer-head">
        <h2 className="cap">Explorer</h2>
        <div className="seg" role="group" aria-label="Explorer mode">
          <button type="button" aria-pressed={mode === "files"} onClick={() => choose("files")}>Files</button>
          <button type="button" aria-pressed={mode === "tags"}
            disabled={!host.tagTree} onClick={() => choose("tags")}>{t("explorer.tags", "Tags")}</button>
          {objects && <button type="button" aria-pressed={mode === "objects"} onClick={() => choose("objects")}>Objects</button>}
        </div>
        {tools}
      </div>
      {mode === "files"
        ? <Explorer host={host} current={current} refresh={refresh} disabled={disabled} open={open} openBeside={openBeside} newDrawing={newDrawing} onImported={onImported} onDeleted={onDeleted} />
        : mode === "tags" ? <TagExplorer host={host} refresh={refresh} open={open} />
          : <ObjectsList host={host} types={objects ?? []} current={current} open={open} refresh={refresh} />}
    </section>
  );
}