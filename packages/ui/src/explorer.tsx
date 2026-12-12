import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { errorMessage, type FolderEntry, type NoteHost, type ObjectType, type VaultTag, type VaultTags } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { drawingName } from "./drawing-model";
import { useSettings } from "./settings";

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

export function Explorer({ host, current, open, openBeside, refresh = 0, disabled, newDrawing, onImported }: {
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
}) {
  const { settings } = useSettings();
  const [listings, setListings] = useState<Map<string, Listing>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(loadOpen);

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
    if (!files.length) return;
    event.preventDefault();
    const importer = host.importAttachment;
    if (!importer || disabled) return;
    for (const file of files) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imported = await importer({ bytes, name: file.name, folder });
        onImported?.(imported.path);
        void load(folder);
      } catch (error) {
        onImported?.(errorMessage(error));
      }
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
          <li key={entry.path}>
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

/** The object types, each opening its base (or saying there is none yet). */
function ObjectsList({ host, types, current, open, refresh }: {
  host: NoteHost; types: ObjectType[]; current?: string; open: (path: string) => void; refresh: number;
}) {
  const [missing, setMissing] = useState("");
  async function choose(type: ObjectType) {
    try {
      if (!(await host.listPaths()).includes(type.base)) {
        setMissing(`${type.name} has no base yet. It is created with the first object.`);
        return;
      }
    } catch { /* open it and let the base view say what is wrong */ }
    setMissing("");
    open(type.base);
  }
  useEffect(() => setMissing(""), [refresh]);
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
      {missing && <p className="tree-note" role="status">{missing}</p>}
    </nav>
  );
}

function TagRows({ tags }: { tags: VaultTag[] }) {
  return <ul className="tag-tree">{tags.map((tag) => {
    const label = <><span title={tag.name}>#{tag.segment}</span><small aria-label={t("explorer.tagCount", "{count} notes", {
      count: tag.total_notes,
    })}>{tag.total_notes}</small></>;
    return <li key={tag.name} data-tag={tag.name}>
      {tag.children.length ? <details><summary className="row tag-row"><Icon name="chevron" />{label}</summary>
        <TagRows tags={tag.children} /></details> : <div className="row tag-row">{label}</div>}
    </li>;
  })}</ul>;
}

function TagExplorer({ host, refresh }: { host: NoteHost; refresh: number }) {
  const [tree, setTree] = useState<VaultTags | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void host.tagTree?.().then((value) => {
      if (active) { setTree(value); setError(""); }
    }, (failure) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host, refresh]);
  return <nav aria-label={t("explorer.tags", "Tags")} aria-busy={!tree && !error}>
    {error && <p className="notice" role="alert">{error}</p>}
    {!tree && !error && <p role="status">{t("explorer.loadingTags", "Loading tags…")}</p>}
    {tree && (tree.tags.length ? <TagRows tags={tree.tags} /> : <p>{t("explorer.noTags", "No tags yet.")}</p>)}
    <p className="planned-feature">{t("explorer.tagActionsPlanned", "Tagged note lists and tag renaming · Planned")}</p>
  </nav>;
}

/** Explorer modes are kept on this device. */
export function ExplorerPanel({ host, current, open, refresh = 0, disabled, objects, newDrawing, openBeside, tools, onImported }: {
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
}) {
  const tagsPlan = useId();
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
          <button type="button" aria-pressed={mode === "tags"} aria-describedby={host.tagTree ? undefined : tagsPlan}
            disabled={!host.tagTree} onClick={() => choose("tags")}>{t("explorer.tags", "Tags")}</button>
          {objects && <button type="button" aria-pressed={mode === "objects"} onClick={() => choose("objects")}>Objects</button>}
        </div>
        {tools}
      </div>
      {!host.tagTree && <p className="planned-feature" id={tagsPlan}>{t("explorer.tagsPlanned", "Tag explorer · Planned")}</p>}
      {mode === "files"
        ? <Explorer host={host} current={current} refresh={refresh} disabled={disabled} open={open} openBeside={openBeside} newDrawing={newDrawing} onImported={onImported} />
        : mode === "tags" ? <TagExplorer host={host} refresh={refresh} />
          : <ObjectsList host={host} types={objects ?? []} current={current} open={open} refresh={refresh} />}
    </section>
  );
}
