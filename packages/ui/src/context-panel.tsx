import { useEffect, useRef, useState, type ReactNode } from "react";
import { contextLinks, type ContextLink, type ContextLinks } from "./context-links";
import type { NoteHost } from "./host";
import { Icon } from "./icons";

type Similar = { path: string; score: number }[];

function nameOf(path: string): { name: string; folder: string } {
  const parts = path.split("/");
  const file = parts.pop() ?? path;
  return { name: file.replace(/\.excalidraw\.md$|\.(md|csv|canvas|excalidraw)$/i, ""), folder: parts.join(" / ") };
}

function Row({ link, onOpen }: { link: ContextLink; onOpen: (path: string) => void }) {
  if (link.missing) {
    return (
      <div className="ctx-row missing" title="This note does not exist yet">
        <Icon name="file" /><span className="ctx-row-name">{link.name}</span><span className="ctx-row-meta">missing</span>
      </div>
    );
  }
  return (
    <button type="button" className="ctx-row" onClick={() => onOpen(link.path)} title={link.path}>
      <Icon name="file" /><span className="ctx-row-name">{link.name}</span>
      {link.folder && <span className="ctx-row-meta">{link.folder}</span>}
    </button>
  );
}

function Section({ title, count, label, children }: { title: string; count: number; label: string; children: ReactNode }) {
  return (
    <div className="ctx-section" role="group" aria-label={label}>
      <h4>{title}<span className="count">{count}</span></h4>
      {children}
    </div>
  );
}

/**
 * Backlinks, outgoing links, and (when the host has it) similar notes of the
 * open note. Lists stay while a reload runs; a late answer for an older note
 * or reload is ignored.
 */
export function ContextPanel({ host, path, revision, refresh, onOpen }: {
  host: NoteHost;
  path: string;
  revision: string;
  /** Changes when files were added, moved, or removed. */
  refresh: number;
  onOpen: (path: string) => void;
}) {
  const [links, setLinks] = useState<ContextLinks | null>(null);
  const [similar, setSimilar] = useState<Similar | null>(null);
  const latest = useRef(0);
  const shown = useRef(path);
  const hasSimilar = typeof host.similar === "function";

  useEffect(() => {
    // Another note starts empty rather than showing the previous note's lists.
    if (shown.current !== path) { shown.current = path; setLinks(null); setSimilar(null); }
    const request = ++latest.current;
    const current = () => request === latest.current;
    host.graph(path, 1).then(
      (graph) => { if (current()) setLinks(contextLinks(graph, path)); },
      () => { if (current()) setLinks({ backlinks: [], outgoing: [] }); },
    );
    if (host.similar) {
      host.similar(path, 5).then(
        (rows) => { if (current()) setSimilar(rows); },
        () => { if (current()) setSimilar([]); },
      );
    }
  }, [host, path, revision, refresh]);

  return (
    <>
      <Section title="Backlinks" count={links?.backlinks.length ?? 0} label="Backlinks">
        {links && links.backlinks.length === 0 && <p className="ctx-empty">No notes link here yet.</p>}
        {links?.backlinks.map((link) => <Row key={link.path} link={link} onOpen={onOpen} />)}
      </Section>
      {links && links.outgoing.length > 0 && (
        <Section title="Links" count={links.outgoing.length} label="Links from this note">
          {links.outgoing.map((link) => <Row key={link.path} link={link} onOpen={onOpen} />)}
        </Section>
      )}
      {hasSimilar && similar && (
        <Section title="Similar" count={similar.length} label="Similar notes">
          {similar.length === 0 && <p className="ctx-empty">No similar notes found.</p>}
          {similar.map((row) => {
            const { name, folder } = nameOf(row.path);
            return (
              <button key={row.path} type="button" className="ctx-row" onClick={() => onOpen(row.path)} title={row.path}>
                <Icon name="file" /><span className="ctx-row-name">{name}</span>
                {folder && <span className="ctx-row-meta">{folder}</span>}
                <span className="ctx-score">{row.score.toFixed(2)}</span>
              </button>
            );
          })}
        </Section>
      )}
    </>
  );
}
