import { useCallback, useEffect, useState } from "react";
import { errorMessage, type FolderEntry, type NoteHost } from "./host";
import { Icon } from "./icons";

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

export function Explorer({ host, current, open, refresh = 0, disabled }: {
  host: NoteHost;
  current?: string;
  open: (path: string) => void;
  /** Changes when files may have been added, moved, or removed. */
  refresh?: number;
  disabled?: boolean;
}) {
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
            <button type="button" className="row tree-row" aria-expanded={expanded.has(entry.path)} title={entry.path}
              style={{ paddingLeft: depth * 14 + 6 }} onClick={() => toggle(entry.path)}>
              <span className="twist" aria-hidden="true"><Icon name="chevron" /></span>
              <Icon name="folder" /><span>{entry.name}</span>
            </button>
            {expanded.has(entry.path) && render(entry.path, depth + 1)}
          </li>
        ) : (
          <li key={entry.path}>
            <button type="button" className="row tree-row" aria-current={entry.path === current} title={entry.path}
              disabled={disabled} style={{ paddingLeft: depth * 14 + 22 }} onClick={() => open(entry.path)}>
              <Icon name={entry.kind === "base" || entry.kind === "sheet" ? "table" : entry.kind === "canvas" ? "canvas" : "file"} /><span>{entry.name.replace(/\.(md|base|csv|canvas)$/i, "")}</span>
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
    <section className="explorer" aria-labelledby="files-heading">
      <h2 id="files-heading" className="cap">Files</h2>
      <nav aria-label="Files">{render("", 0)}</nav>
    </section>
  );
}
