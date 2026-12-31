import { FileIcon } from "./file-icon";
import { useNotebook } from "./notebook-kind";
import { Fragment, lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { contextLinks, type ContextLink, type ContextLinks } from "./context-links";
import type { BacklinkContext, FileInfo, FileKind, NoteHost, Properties } from "./host";
import { wordCount } from "./daily-model";
import { t } from "./i18n";
import { wordsAround } from "./note-parts";
import { useRead } from "./use-read";
import { Icon } from "./icons";
import {
  ALL_SECTIONS, isCollapsed, isHidden, linkRequests, loadSections, resolveSections, withCollapsed, type SectionId, type SectionState,
} from "./panel-layout";
import { storeSections, usePanelSections } from "./panel-sections";
import { attachmentKind, fileBacklinkRows, fileSize, modifiedTime, type FileBacklinkRow } from "./attachment-info";
export { CustomiseSections } from "./panel-sections";
import { useSettings } from "./settings";
import { shownName, shownPath } from "./note-names.ts";
import { useNoteWords } from "./task-parts";

/** Read only for a PDF that is open. */
const PdfAnnotations = lazy(() => import("./pdf-annotation-list"));

type Similar = { path: string; score: number }[];

function nameOf(path: string): { name: string; folder: string } {
  const parts = path.split("/");
  parts.pop();
  return { name: shownName(path), folder: parts.join(" / ") };
}

const aroundLink = (host: NoteHost, asked: string) => {
  const [text, start, end] = JSON.parse(asked) as [string, number, number];
  return wordsAround(host, text, start, end);
};

/** One block around a link, with the link's words marked. */
function Snippet({ host, context }: { host: NoteHost; context: BacklinkContext }) {
  const text = context.context;
  const words = useNoteWords();
  const plain = useRead(host, JSON.stringify([text, context.highlight.byte_start, context.highlight.byte_end]), aroundLink);
  if (!text.trim()) return null;
  // Its room is held until the words are there.
  if (!plain) return <p className="ctx-snippet" aria-hidden="true">{"\u00a0"}</p>;
  return <p className="ctx-snippet">
    {words(plain.before)}<mark>{plain.hit}</mark>{words(plain.after)}
  </p>;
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
    <button type="button" className="ctx-row" data-note-path={link.path} onClick={() => onOpen(link.path)} title={shownPath(link.path)}>
      <FileIcon path={link.path} /><span className="ctx-row-name">{link.name}</span>
      {link.folder && <span className="ctx-row-meta">{link.folder}</span>}
    </button>
  );
}

/** A backlink as the draft shows it: title, folder, and the surrounding text. */
function Backlink({ host, link, onOpen }: { host: NoteHost; link: ContextLink; onOpen: (path: string) => void }) {
  if (link.missing) return <Row link={link} onOpen={onOpen} />;
  return <article className="ctx-backlink">
    <div className="ctx-backlink-head">
      <button type="button" className="ctx-backlink-title" data-note-path={link.path} onClick={() => onOpen(link.path)} title={shownPath(link.path)}><FileIcon path={link.path} /><span>{link.name}</span></button>
      {link.folder && <small>{link.folder}</small>}
    </div>
    {link.contexts.slice(0, 2).map((context, index) => <Snippet key={index} host={host} context={context} />)}
    {link.contexts.length > 2 && <small className="ctx-more">and {link.contexts.length - 2} more mentions</small>}
  </article>;
}

// The properties card ships with the rich editor's lazy chunk; keep it out of the main bundle.
const PropertiesCard = lazy(() => import("./properties").then((module) => ({ default: module.PropertiesCard })));

function deviceStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/**
 * The given sections in this device's order, without hidden ones. A section
 * whose node is undefined is not available here (for example Similar without
 * an embedding index); null means available but empty right now.
 */
export function SectionList({ nodes, saved }: { nodes: Partial<Record<SectionId, ReactNode>>; saved: SectionState[] }) {
  const available = ALL_SECTIONS.filter((id) => nodes[id] !== undefined);
  return <>{resolveSections(saved, available).filter((entry) => !entry.hidden)
    .map((entry) => <Fragment key={entry.id}>{nodes[entry.id]}</Fragment>)}</>;
}

/**
 * One section of the side panel: a header button with title, count and
 * chevron, and a body. Collapse is remembered on this device. The body stays
 * mounted while collapsed (Properties is a portal target).
 */
export function PanelSection({ id, title, count, label, busy, children }: {
  id: SectionId;
  title: string;
  /** Shown once known; a loading section shows none. */
  count?: number | null;
  label?: string;
  busy?: boolean;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => {
    const store = deviceStorage();
    return isCollapsed(store ? loadSections(store) : [], id);
  });
  const body = useId();
  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    const store = deviceStorage();
    storeSections(withCollapsed(store ? loadSections(store) : [], id, next));
  }
  return (
    <div className="panel-section ctx-section" data-panel-section={id} role="group" aria-label={label ?? title}
      aria-busy={busy || undefined} data-collapsed={collapsed || undefined}>
      <header>
        <button type="button" className="panel-section-toggle" aria-expanded={!collapsed} aria-controls={body} onClick={toggle}>
          <Icon name="chevron" className="panel-section-chevron" />
          <span className="panel-section-title">{title}</span>
          {count !== undefined && count !== null && <span className="count">{count}</span>}
        </button>
      </header>
      <div className="panel-section-body" id={body} hidden={collapsed}>{children}</div>
    </div>
  );
}

/**
 * The open note's properties, when they are placed in the side panel. In the
 * rich editor it portals its properties card (or its empty state) into the
 * target; in the Source view the panel shows them read-only.
 */
export function PropertiesSection(props: { target: (element: HTMLDivElement | null) => void }
  | { host: NoteHost; source: string; onOpen?: (path: string) => void } | { children: ReactNode }) {
  const { settings } = useSettings();
  const objects = useNotebook() === "objects";
  const placement = objects ? settings.objectProperties : settings.propertyPlacement;
  // A canvas, drawing or table has no other place for them than here.
  if (placement !== "side" && !("children" in props && placement !== "hidden")) return null;
  return (
    <PanelSection id="properties" title={t("panel.properties", "Properties")}>
      {"children" in props ? props.children : "target" in props ? <div ref={props.target} className="properties-target" />
        : <SourceProperties host={props.host} source={props.source} onOpen={props.onOpen} relativeDates={settings.relativeDates} />}
    </PanelSection>
  );
}

/** Read-only properties of the text in the Source view; editing them happens in the text itself. */
function SourceProperties({ host, source, relativeDates, onOpen }: { host: NoteHost; source: string; onOpen?: (path: string) => void; relativeDates: boolean }) {
  const [properties, setProperties] = useState<Properties | null>(null);
  useEffect(() => {
    let live = true;
    host.properties(source).then((next) => { if (live) setProperties(next); }, () => { if (live) setProperties(null); });
    return () => { live = false; };
  }, [host, source]);
  if (!properties) return null;
  if (properties.properties?.length === 0) return <p className="ctx-empty">{t("panel.noProperties", "No properties.")}</p>;
  return <div className="properties-target source-properties">
    <p className="ctx-empty">{t("panel.propertiesInSource", "Read-only in the Source view.")}</p>
    <div className="unit k-frontmatter">
      <Suspense fallback={null}>
        <PropertiesCard properties={properties} host={host} onOpen={onOpen} onUrl={(url) => void host.openUrl(url)} canWrite={false} relativeDates={relativeDates} onEdit={async () => false} />
      </Suspense>
    </div>
  </div>;
}

/** The main note's sections while a note is peeked: one fold, closed at first. */
export function PeekMain({ name, children }: { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const body = useId();
  return (
    <div className="peek-main" role="group" aria-label={t("panel.peekMain", "Details of {name}", { name })}>
      <button type="button" className="panel-section-toggle peek-main-toggle" aria-expanded={open} aria-controls={body}
        onClick={() => setOpen(!open)}>
        <Icon name="chevron" className="panel-section-chevron" />
        <span className="panel-section-title">{t("panel.peekMain", "Details of {name}", { name })}</span>
      </button>
      <div id={body} hidden={!open}>{children}</div>
    </div>
  );
}

/** Facts about the open note: kind, folder, and length. No path, no revision. */
export function InfoSection({ kind, path, source }: { kind: string; path: string; source: string }) {
  const folder = path.includes("/") ? path.split("/").slice(0, -1).join(" / ") : t("panel.vaultRoot", "Vault");
  const words = wordCount(source);
  return (
    <PanelSection id="info" title={t("panel.info", "Info")}>
      <dl className="panel-info">
        <dt>{t("panel.kind", "Kind")}</dt><dd>{kind}</dd>
        <dt>{t("panel.folder", "Folder")}</dt><dd>{folder}</dd>
        <dt>{t("panel.length", "Length")}</dt><dd>{t("panel.words", "{count} words", { count: String(words) })}</dd>
      </dl>
    </PanelSection>
  );
}

/**
 * The open note's links and (when the host has it, and asked for) similar
 * notes. Lists stay while a reload runs; a late answer for an older note or
 * reload is ignored.
 */
export function useNoteLinks(host: NoteHost, path: string, revision: string, refresh: number,
  want: { links: boolean; similar: boolean } = { links: true, similar: true }) {
  const withLinks = want.links;
  const withSimilar = want.similar;
  const [links, setLinks] = useState<ContextLinks | null>(null);
  const [similar, setSimilar] = useState<Similar | null>(null);
  const latest = useRef(0);
  const shown = useRef(path);

  useEffect(() => {
    // Another note starts empty rather than showing the previous note's lists.
    if (shown.current !== path) { shown.current = path; setLinks(null); setSimilar(null); }
    const request = ++latest.current;
    const stop = new AbortController();
    const current = () => request === latest.current && !stop.signal.aborted;
    if (withLinks) {
      host.graph(path, 1, stop.signal).then(
        (graph) => { if (current()) setLinks(contextLinks(graph, path)); },
        () => { if (current()) setLinks({ backlinks: [], outgoing: [] }); },
      );
    }
    if (withSimilar && host.similar) {
      host.similar(path, 5).then(
        (rows) => { if (current()) setSimilar(rows); },
        () => { if (current()) setSimilar([]); },
      );
    }
    return () => stop.abort();
  }, [host, path, revision, refresh, withLinks, withSimilar]);
  return { links, similar };
}

/**
 * The note's side-panel sections in this device's order: the given
 * Properties, Outline and Info, plus Backlinks, Links from this note and (when
 * the host has it) Similar. Hidden sections are not fetched.
 */
export function NoteSections({ host, path, revision, refresh, onOpen, properties, outline, info }: {
  host: NoteHost;
  path: string;
  revision: string;
  /** Changes when files were added, moved, or removed. */
  refresh: number;
  onOpen: (path: string) => void;
  properties?: ReactNode;
  outline?: ReactNode;
  info?: ReactNode;
}) {
  const saved = usePanelSections();
  const { links, similar } = useNoteLinks(host, path, revision, refresh, linkRequests(saved));
  const hasSimilar = typeof host.similar === "function";

  return <SectionList saved={saved} nodes={{
    properties: properties ?? undefined,
    outline: outline ?? undefined,
    backlinks: (
      <PanelSection id="backlinks" title={t("panel.backlinks", "Backlinks")} count={links?.backlinks.length} busy={!links}>
        {links && links.backlinks.length === 0 && <p className="ctx-empty">{t("panel.noBacklinks", "No notes link here yet.")}</p>}
        {links?.backlinks.map((link) => <Backlink host={host} key={link.path} link={link} onOpen={onOpen} />)}
      </PanelSection>
    ),
    outgoing: (
      <PanelSection id="outgoing" title={t("panel.outgoing", "Links from this note")} count={links?.outgoing.length} busy={!links}>
        {links && links.outgoing.length === 0 && <p className="ctx-empty">{t("panel.noOutgoing", "This note links to no other notes.")}</p>}
        {links?.outgoing.map((link) => <Row key={link.path} link={link} onOpen={onOpen} />)}
      </PanelSection>
    ),
    similar: !hasSimilar ? undefined : (
        <PanelSection id="similar" title={t("panel.similar", "Similar")} label={t("panel.similarNotes", "Similar notes")}
          count={similar?.length} busy={!similar}>
          {similar && similar.length === 0 && <p className="ctx-empty">{t("panel.noSimilar", "No similar notes found.")}</p>}
          {similar?.map((row) => {
            const { name, folder } = nameOf(row.path);
            const score = Math.max(0, Math.min(1, row.score));
            return (
              <button key={row.path} type="button" className="ctx-row ctx-similar" data-note-path={row.path} onClick={() => onOpen(row.path)} title={shownPath(row.path)}>
                <FileIcon path={row.path} /><span className="ctx-row-name">{name}</span>
                {folder && <span className="ctx-row-meta">{folder}</span>}
                <span className="ctx-score">{Math.round(score * 100)}%</span>
                <span className="ctx-score-bar" aria-hidden="true"><i style={{ width: `${score * 100}%` }} /></span>
              </button>
            );
          })}
        </PanelSection>
    ),
    info: info ?? undefined,
  }} />;
}

type FileLinks = { rows: FileBacklinkRow[]; total: number; shown: number } | { failed: true };

/**
 * An open attachment's panel: Backlinks (the notes that link to or embed the
 * file, from the shared core's query over every file type, with the same rows
 * as a note's backlinks) and Info (kind, folder, size, modified), always
 * open. Backlinks appear only when the host can run that query, so "No notes
 * link here" always means the vault was searched; Size and Modified appear
 * once the host reports them.
 */
export function AttachmentSections({ host, path, kind, refresh, onOpen, onPlace }: {
  host: NoteHost;
  path: string;
  kind: FileKind;
  /** Changes when files were added, moved, or removed. */
  refresh: number;
  onOpen: (path: string) => void;
  /** A place in the open file itself was chosen. */
  onPlace?: () => void;
}) {
  const folder = path.includes("/") ? path.split("/").slice(0, -1).join(" / ") : t("panel.vaultRoot", "Vault");
  const saved = usePanelSections();
  const withLinks = typeof host.attachmentBacklinks === "function" && !isHidden(saved, "backlinks");
  const [links, setLinks] = useState<FileLinks | null>(null);
  const [info, setInfo] = useState<FileInfo | null>(null);
  useEffect(() => {
    let live = true;
    if (withLinks) {
      host.attachmentBacklinks!(path).then(
        (found) => { if (live) setLinks({ rows: fileBacklinkRows(found.links), total: found.total, shown: found.links.length }); },
        () => { if (live) setLinks({ failed: true }); },
      );
    }
    host.fileInfo?.(path).then((next) => { if (live) setInfo(next); }, () => { if (live) setInfo(null); });
    return () => { live = false; };
  }, [host, path, refresh, withLinks]);
  const found = links && !("failed" in links) ? links : null;
  return (
    <>
      {kind.kind === "pdf" && <Suspense fallback={null}><PdfAnnotations path={path} onOpened={onPlace} /></Suspense>}
      {withLinks && (
        <PanelSection id="backlinks" title={t("panel.backlinks", "Backlinks")} count={found?.rows.length} busy={!links}>
          {links && "failed" in links && <p className="ctx-empty" role="status">{t("panel.backlinksFailed", "Backlinks could not be read.")}</p>}
          {found && found.rows.length === 0 && <p className="ctx-empty">{t("panel.noBacklinks", "No notes link here yet.")}</p>}
          {found?.rows.map((row) => <Backlink host={host} key={row.path} link={{ ...row, missing: false }} onOpen={onOpen} />)}
          {found && found.total > found.shown && <small className="ctx-more">
            {t("panel.firstLinks", "Showing the first {shown} of {total} links.", { shown: found.shown, total: found.total })}
          </small>}
        </PanelSection>
      )}
      <div className="panel-section ctx-section" data-panel-section="info" role="group" aria-label={t("panel.info", "Info")}>
        <header><h3 className="panel-section-heading">{t("panel.info", "Info")}</h3></header>
        <div className="panel-section-body">
          <dl className="panel-info">
            <dt>{t("panel.kind", "Kind")}</dt><dd>{attachmentKind(path, kind)}</dd>
            <dt>{t("panel.folder", "Folder")}</dt><dd>{folder}</dd>
            {info && <><dt>{t("panel.size", "Size")}</dt><dd>{fileSize(info.size)}</dd></>}
            {info && typeof info.modified === "number" && <>
              <dt>{t("panel.modified", "Modified")}</dt><dd>{modifiedTime(info.modified)}</dd>
            </>}
          </dl>
        </div>
      </div>
    </>
  );
}
