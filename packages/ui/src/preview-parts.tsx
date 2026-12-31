import { FileIcon, LinkIcon } from "./file-icon";
import { namedBase } from "./base-block.ts";
import { createElement, createContext, lazy, Suspense, useContext, useEffect, useId, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { closesFence, readings } from "./edit-map";
import { useSettings } from "./settings";
import { createPortal } from "react-dom";
import "./embeds.css";
import { MermaidDiagram } from "./mermaid-view";
import type { MermaidParts } from "./mermaid-editor";
import { ArtefactFrame } from "./artefact-view";
import { ArtifactView } from "./artifact-view";
import type { UndoStep } from "./base-write.ts";
import { BaseView, type BaseTarget } from "./bases";
import { useCellSelection } from "./cell-selection";
import { nextInNoteCell } from "./grid";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth";
import { CsvFenceView, CsvFileEmbed } from "./sheet";
import { ConvertTableDialog } from "./grid-dialog";
import { EdgeAdd, LineHandle, lineItems, TableDock, useLineDrag, type Line } from "./table-parts";
import { Icon } from "./icons";
import { shownLink, shownName, shownPath } from "./note-names.ts";
import { useNames } from "./use-note-names.ts";
import { t } from "./i18n";
import { TagLink } from "./open-tag";
import { AttachmentImage, useAttachmentUrl } from "./attachments";
import { pictureData, pictureEntries, picturesAround, useFileOpening } from "./file-opening";
import { type BarButton, EmbedActionsContext, EmbedPlaceContext, type EmbedPlace, EmbedBar, FileRow, FramedEmbed, MediaFrame, shapeItems, MissingFile, useFileItems, useNear, waitingStyle } from "./embed-frame";
import { MediaEmbed } from "./sound-embed";
import { PopMenu, pointBox, type MenuPoint, type PopItem } from "./pop-menu";
import { cardOf, pageOf } from "./embed-edit";
import { linkShapes } from "./menu-targets";
import { plainSnippet } from "./display-copy";
import { addressesIn, hasScheme, imageSrcToVaultPath, isImageName, isRemoteSource, noteLinkTarget } from "./attachment-paths";
import { baseViews } from "./base-rows.ts";
import type { FileKind, NoteHost, PropertyEdit, Snapshot, TableEdit, Unit } from "./host";
import { csvFromTableFence, noteEol } from "./csv-fence";
import { footnoteWords, jumpToFootnote } from "./footnotes";
import { headingInline, headingSection, dateLink, footnoteDefinitions, mathBlockOf, relativeDate, safeHref, sliceBytes, visible, webHref, type Cell, type Inline } from "./units";
import { artifactFence, fenceKind } from "./fence-info";
import { sanitizeHtmlBlock } from "./sanitized-html";
import { highlightedParts, highlightTokens, type HighlightToken } from "./highlight";
import { MathSpan } from "./math";
import { markdownImageEmbed, safeWebUrl, iframeEmbed } from "./web-embed-url";
import { WebEmbed } from "./web-embed";
import { DrawingEmbed } from "./drawing-embed";
import { isDrawingPath } from "./drawing-model";
import { TaskQueryBlock } from "./task-query";
import { CheckStatus, TaskInline, TaskPanel, useHold, useHiddenTag, useTaskStore } from "./task-parts";
import { attachTasks, linkedObject } from "./tasks-model";
import type { Anchor } from "./preview";
import { PrintContext } from "./print-context";
import { calloutIcon, calloutLabel } from "./callout-form";
import { calloutByte, calloutSource } from "./callouts";

const PdfNoteEmbed = lazy(() => import("./pdf-embed"));
const CanvasEmbed = lazy(() => import("./canvas-picture"));

/** The `found.mime` of a drawing embed (its file is not an image). */
const DRAWING = "drawing";

/** What the parts need from the note view. */
export type PartsContext = {
  host: NoteHost;
  notePath: string;
  settings: { relativeDates: boolean; loadRemote: boolean };
  /** The note can be written; left out where it is only shown. */
  canWrite?: boolean;
  /** Only the status of a task may be written: the note is embedded in one that can be written. */
  setsStatus?: boolean;
  /** Follows a wikilink (Preview's `follow`). */
  follow: (target: string) => void;
  openPath: (path: string, anchor?: Anchor) => void;
  editBaseProperty?: (path: string, edit: PropertyEdit) => Promise<UndoStep | null>;
  taskRefresh?: number;
  /** Changes when files changed elsewhere, so an embedded base reads them again; left out where it is shown once. */
  refresh?: number;
  /** Rewrites one block's own text, as one undoable step; false when it was refused. */
  editBlock?: (unit: Unit, value: string) => Promise<boolean>;
  /** Applies a core-planned patch as one undoable editor step (block conversions). */
  applyPatches?: (patches: { startByte: number; endByte: number; replacement: string }[]) => Promise<boolean>;
  /** Set when the note view can write; opens the visual editor from a block's menu. */
  mermaid?: MermaidParts;
  /** Table→CSV conversion writes outside the Tiptap transaction; the open note must adopt it. */
  onConverted?: (saved: Snapshot) => void;
  openWorkbook?: (unit: Unit) => void;
};

/** Obsidian's `![alt|300](img.png)` and `![alt|300x200](img.png)` size suffix. */
export function imageSizeFromAlt(alt: string): { alt: string; width?: number; height?: number } {
  const parts = alt.split("|");
  if (parts.length < 2) return { alt };
  const last = parts[parts.length - 1].trim();
  const size = /^(\d+)(?:x(\d+))?$/i.exec(last);
  if (!size) return { alt };
  return {
    alt: parts.slice(0, -1).join("|"),
    width: Number(size[1]),
    ...(size[2] ? { height: Number(size[2]) } : {}),
  };
}

type EmbedAnchor = { heading?: string; block?: string };

/** Note embeds nested in note embeds stop at this depth, before a cycle repeats forever. */
const EmbedDepth = createContext(0);
const MAX_EMBED_DEPTH = 3;

/** The units an embed shows: all of them, one block, or a heading and its section. */
function embeddedUnits(units: Unit[], source: string, anchor: EmbedAnchor): Unit[] {
  if (anchor.block) {
    const escaped = anchor.block.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`\\^${escaped}\\s*$`);
    const at = units.findIndex((unit) => pattern.test(sliceBytes(source, unit.start, unit.end)));
    return at < 0 ? [] : [units[at]];
  }
  if (!anchor.heading) return units;
  return headingSection(units, anchor.heading) ?? [];
}

/** A vault image's file, confirmed by the core: its MIME type, or "missing" when it is not an image. */
function useImageFile(host: NoteHost, path: string | null): { mime: string } | "missing" | null {
  const [state, setState] = useState<{ mime: string } | "missing" | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    if (!path) {
      setState("missing");
      return;
    }
    host.fileKind(path).then((kind: FileKind) => {
      if (live) setState(kind.kind === "image" ? { mime: kind.mime } : "missing");
    }, () => {
      if (live) setState("missing");
    });
    return () => { live = false; };
  }, [host, path]);
  return state;
}

/** An image in a note with its bar and grip; a click opens its own tab. */
function NoteImage({ host, path, mime, link, alt, width, height, className, open }: {
  host: NoteHost; path: string; mime: string;
  /** The note, and how its embed names the picture. */
  link: { from: string; target: string; wiki: boolean };
  alt: string; width?: number; height?: number; className: string; open: (path: string) => void;
}) {
  const { items, problem, run } = useFileItems(host, path, open);
  const openFile = useFileOpening();
  const frame = useRef<HTMLSpanElement>(null);
  const marks = pictureEntries({ host, path, mime, link, actions: useContext(EmbedActionsContext), attempt: run,
    annotate: () => openFile({ path, annotate: true, ...picturesAround(frame.current!) }) });
  const [failed, setFailed] = useState<{ note: string } | "missing" | null>(null);
  useEffect(() => { setFailed(null); }, [path]);
  if (failed === "missing") return <MissingFile target={path} />;
  if (failed) return <FileRow host={host} path={path} open={open} note={failed.note} />;
  const fallback = (note: string) => {
    if (!host.fileInfo) { setFailed({ note }); return; }
    host.fileInfo(path).then(() => setFailed({ note }), () => setFailed("missing"));
  };
  return <LargeImage frame={frame} from={link.from} path={path} name={path.split("/").pop() ?? path} width={width} buttons={marks.buttons} items={[...marks.items, ...items]} problem={problem}>
    {(enlarge) => <AttachmentImage host={host} path={path} mime={mime} alt={alt} width={width} height={height}
      className={className} onActivate={enlarge} fallback={fallback} />}
  </LargeImage>;
}

function LargeImage({ frame: own, from, path, name, width, buttons: more = [], items, problem, children }: {
  frame?: RefObject<HTMLSpanElement | null>;
  /** The note, for a picture in the vault. */
  from?: string;
  /** Its path, or its address on the internet. */
  path: string;
  name: string; width?: number; buttons?: BarButton[]; items: PopItem[]; problem?: string | null;
  children: (enlarge: () => void) => ReactNode;
}) {
  const made = useRef<HTMLSpanElement>(null);
  const frame = own ?? made;
  const openFile = useFileOpening();
  const enlarge = () => openFile({ path, ...picturesAround(frame.current!) });
  const buttons = [{ label: t("viewer.open", "View larger"), icon: "expand" as const, run: enlarge }, ...more];
  return <span ref={frame} className="note-image" {...pictureData(from ?? "", path)} data-picture-name={name}>
    <MediaFrame name={name} width={width} items={items}
      buttons={buttons}>{children(enlarge)}</MediaFrame>
    {problem && <small role="alert">{problem}</small>}
  </span>;
}

/**
 * A Markdown image: a vault image shown inline, a web page Obsidian embeds (YouTube, X) as a
 * web embed, a remote image (shown only when remote content is on), or alt text.
 */
export function MarkdownImage({ host, from, src, alt, open, loadRemote }: {
  host: NoteHost;
  /** The note's path; relative image paths start here. */
  from: string;
  src: string;
  alt: string;
  open: (path: string) => void;
  /** The "Load remote content" setting. */
  loadRemote: boolean;
}) {
  const path = isRemoteSource(src) || hasScheme(src) ? null : imageSrcToVaultPath(from, src);
  const image = useImageFile(host, path);
  const embed = markdownImageEmbed(src, location.origin);
  const size = imageSizeFromAlt(alt);
  const actions = useContext(EmbedActionsContext);
  if (embed) {
    return <WebEmbed embed={embed} host={host} load={loadRemote} openUrl={(url) => void host.openUrl(url)} />;
  }
  if (isRemoteSource(src)) {
    const url = safeWebUrl(src, location.origin)?.href;
    if (loadRemote && url) {
      // Remote images load only when the setting is on; no referrer is sent to the site.
      const items: PopItem[] = [{ id: "browser", icon: "external", label: t("embed.openBrowser", "Open in browser"), run: () => void host.openUrl(url) }];
      if (actions) items.push("-", ...shapeItems(actions));
      return <LargeImage path={url} name={size.alt || url} width={size.width} items={items}>
        {(enlarge) => <img src={url} alt={size.alt} width={size.width} height={size.height} referrerPolicy="no-referrer"
          loading="lazy" className="att-markdown" data-remote-image="" onClick={(event) => {
            // A picture that is itself a link keeps its link.
            if (event.currentTarget.closest("a")) return;
            event.stopPropagation();
            enlarge();
          }} />}
      </LargeImage>;
    }
    // Off: the link opens the address in a new tab, and the image is never fetched.
    const href = safeHref(src);
    const web = webHref(src);
    return (
      <span className="att-remote">
        {size.alt}
        {href && <>{" "}<a href={href} target="_blank" rel="noreferrer noopener"
          onClick={web ? (event) => { event.preventDefault(); void host.openUrl(web); } : undefined}>{size.alt || href}</a></>}
      </span>
    );
  }
  if (hasScheme(src)) return <span className="link-local">{size.alt}</span>;
  if (!path) return <MissingFile target={size.alt || src} />;
  if (image === null) return <span className="att-pending">{size.alt}</span>;
  if (image === "missing") return <MissingFile target={path} />;
  return <NoteImage host={host} path={path} mime={image.mime} link={{ from, target: src, wiki: false }} alt={size.alt}
    width={size.width} height={size.height} className="att-markdown" open={open} />;
}

/** A table of an embedded note: read, never edited from here. */
function EmbeddedTable({ unit, ctx }: { unit: Unit; ctx: PartsContext }) {
  const [head = [], ...rows] = unit.cells;
  const row = (cells: Cell[], Tag: "th" | "td") => head.map((_, column) => <Tag key={column} style={{ textAlign: unit.aligns[column] ?? undefined }}>
    {cells[column] && <InlineView nodes={cellInline(cells[column].inline)} ctx={ctx} />}</Tag>);
  return <div className="embed-table"><table>
    <thead><tr>{row(head, "th")}</tr></thead>
    <tbody>{rows.map((cells, index) => <tr key={index}>{row(cells, "td")}</tr>)}</tbody>
  </table></div>;
}

/** The read-only units of an embedded note, drawn with the same inline parts as the note itself. */
export function EmbeddedBlocks({ units, source, ctx, insideCallout = false, setMark }: {
  units: Unit[]; source: string; ctx: PartsContext; insideCallout?: boolean;
  /** Writes an ordinary checkbox's mark; left out where only the place of the block can (a callout). */
  setMark?: (unit: Unit, mark: string) => void;
}) {
  const place = useContext(EmbedPlaceContext);
  const store = useTaskStore();
  const print = useContext(PrintContext);
  if (print) return print({ units, source, ctx });
  return <>{units.map((unit, index) => {
    if (unit.vaultTask && store) return <TaskPanel key={index} task={unit.vaultTask} actions={store.actions}
      canWrite={insideCallout && store.canWrite && !!ctx.canWrite} setsStatus={store.canWrite && !!ctx.setsStatus} title={unit.titleInline && <InlineView nodes={unit.titleInline} ctx={ctx} />} />;
    if (unit.kind === "bom" || unit.kind === "frontmatter" || unit.kind === "blank") return null;
    if (unit.kind === "heading") {
      const Tag = `h${Math.min(6, Math.max(1, unit.level))}` as "h1";
      return <Tag key={index} className="embed-heading"><InlineView nodes={unit.inline} ctx={ctx} /></Tag>;
    }
    if (unit.kind === "quote" && calloutSource(sliceBytes(source, unit.start, unit.end))) {
      return <EmbedPlaceContext.Provider key={index}
        value={place && ((embed) => place({ ...embed, start: embed.start + unit.start, end: embed.end + unit.start }))}>
        <CalloutBlock raw={sliceBytes(source, unit.start, unit.end)} ctx={ctx} />
      </EmbedPlaceContext.Provider>;
    }
    if (unit.kind === "quote") {
      return <blockquote key={index}><InlineView nodes={unit.inline} ctx={ctx} /></blockquote>;
    }
    if (unit.kind === "table") return <EmbeddedTable key={index} unit={unit} ctx={ctx} />;
    if (["fence", "indented_code", "math_block", "rule", "html", "reference", "footnote_definition"].includes(unit.kind)) {
      return <BlockBody key={index} unit={unit} content={visible(sliceBytes(source, unit.content_start, unit.content_end))} ctx={ctx} />;
    }
    // The parser gives a formula on lines of its own as a paragraph.
    const tex = unit.kind === "paragraph" ? mathBlockOf(visible(sliceBytes(source, unit.content_start, unit.content_end))) : null;
    if (tex) return <MathSpan key={index} tex={tex} display />;
    const Title = unit.listHeading ? `h${unit.listHeading}` as "h1" : "span";
    if (unit.listHeading && !unit.task) return <div key={index} className="u-item" style={{ paddingInlineStart: `${unit.level * 0.5}em` }}>
      <span className="u-marker">{unit.ordered ? sliceBytes(source, unit.start, unit.content_start).trim().split(/\s/)[0] : "•"}</span>
      <Title className="u-heading u-text"><InlineView nodes={headingInline(unit)} ctx={ctx} /></Title>
    </div>;
    const { task } = unit;
    if (task) {
      const box = setMark ? null : place?.({ t: "text", text: "", start: task.offset - 1, end: task.offset + 2 });
      const write = setMark ? (mark: string) => setMark(unit, mark) : box ? box.setMark : null;
      return <div key={index} className="embed-line embed-check" style={{ paddingInlineStart: `${unit.level * 0.5}em` }}>
        <CheckStatus mark={task.mark} name={sliceBytes(source, unit.content_start, unit.content_end)} onMark={write} />
        <Title className={`u-text${unit.listHeading ? " embed-heading" : ""}${/[xX-]/.test(task.mark) ? " done" : ""}`}><InlineView nodes={headingInline(unit)} ctx={ctx} /></Title>
      </div>;
    }
    return <p key={index} className="embed-line"><InlineView nodes={unit.inline} ctx={ctx} /></p>;
  })}</>;
}

export function CalloutBlock({ raw, ctx }: { raw: string; ctx: PartsContext }) {
  const callout = calloutSource(raw);
  const body = callout?.body;
  const place = useContext(EmbedPlaceContext);
  /** The body has no `>` marks: an embed in it stands further on in the callout itself. */
  const inBody: EmbedPlace | null = place && body !== undefined ? (embed) => {
    const start = calloutByte(raw, embed.start, sliceBytes(body, embed.start, embed.end));
    return start === null ? null : place({ ...embed, start, end: start + embed.end - embed.start });
  } : null;
  const [parsed, setParsed] = useState<{ body: string; units: Unit[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const print = useContext(PrintContext) !== null;
  const { host, notePath } = ctx;
  const filter = useTaskStore()?.filter ?? null;
  useEffect(() => {
    if (!body?.trim()) return;
    let active = true;
    setFailed(false);
    void host.blocks(body).then((units) => attachTasks(host, units, body, notePath, "", filter)).then((units) => { if (active) setParsed({ body, units }); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [body, host, notePath, filter]);
  if (!callout) return <pre className="u-raw">{raw}</pre>;
  const header = <><Icon name={calloutIcon(callout.name)} /><span>{callout.title || calloutLabel(callout.name)}</span></>;
  const content = parsed && parsed.body === callout.body ? <EmbedPlaceContext.Provider value={inBody}>
    <EmbeddedBlocks units={parsed.units} source={parsed.body} insideCallout ctx={{ ...ctx, editBaseProperty: undefined, editBlock: undefined }} />
  </EmbedPlaceContext.Provider> : failed ? <pre>{body}</pre>
    : body?.trim() ? <p role="status">{t("callout.loading", "Rendering callout…")}</p> : null;
  return callout.folding && !print
    ? <details className="glacier-callout" data-kind={callout.name} open={callout.folding === "open"}>
      <summary>{header}<Icon name="chevron" className="callout-fold" /></summary><div>{content}</div>
    </details>
    : <aside className="glacier-callout" data-kind={callout.name}><header>{header}</header><div>{content}</div></aside>;
}

/** `![[Note]]`, `![[Note#Heading]]` and `![[Note#^block]]`: read-only content and an Open link. */
export function NoteEmbed({ host, path, anchor, ctx }: {
  host: NoteHost; path: string; anchor: EmbedAnchor; ctx: PartsContext;
}) {
  const depth = useContext(EmbedDepth);
  const print = useContext(PrintContext) !== null;
  const [note, setNote] = useState<{ path: string; revision: string; source: string; units: Unit[] } | "missing" | null>(null);
  const store = useTaskStore();
  const filter = store?.filter ?? null;
  // A task ticked here or anywhere else is read again; what is shown stays until then.
  const [marked, setMarked] = useState(0);
  const tasks = store?.tasks;
  useEffect(() => { setNote(null); }, [host, path]);
  useEffect(() => {
    let live = true;
    host.readNote(path).then(async (snapshot) => {
      const units = await attachTasks(host, await host.blocks(snapshot.source), snapshot.source, path, snapshot.revision, filter);
      if (live) setNote({ path, revision: snapshot.revision, source: snapshot.source, units });
    }, () => { if (live) setNote("missing"); });
    return () => { live = false; };
  }, [host, path, filter, tasks, marked]);
  const name = shownName(path) + (anchor.heading ? ` › ${anchor.heading}` : "");
  const depthReached = depth >= MAX_EMBED_DEPTH;
  const shown = note && note !== "missing" ? embeddedUnits(note.units, note.source, anchor) : [];
  // What an embedded note shows is not written from here, but for the status of its tasks.
  const setsStatus = !!store?.canWrite && !!ctx.canWrite;
  const nested = useMemo(() => ({ ...ctx, notePath: path, canWrite: false, setsStatus }), [ctx, path, setsStatus]);
  const setMark = setsStatus && note && note !== "missing" ? (unit: Unit, mark: string) => {
    void store!.actions.setMark(note.path, note.revision, unit.task!.offset, unit.task!.mark, mark).then(() => setMarked((count) => count + 1));
  } : undefined;
  return (
    <article className="embed-note" data-embed-note="" data-embed-path={path} data-embed-depth={depth}
      data-embed-heading={anchor.heading} data-embed-block={anchor.block}>
      <header className="embed-head"><button type="button" className="embed-open" data-note-path={path} title={shownPath(path)} onClick={() => ctx.openPath(path)}>
        <FileIcon path={path} /><span>{name}</span></button></header>
      {depthReached ? <p className="diagram-note">Embedding depth limit reached.</p>
        : note === null ? <p className="att-pending">Loading {path}…</p>
          : note === "missing" ? <p className="att-missing">No file named “{path}” yet.</p>
            : shown.length === 0 ? <p className="att-missing">Nothing found in {path}.</p>
              : <Clamped whole={depth > 0 || print}>
                <EmbedDepth.Provider value={depth + 1}>
                  <EmbedPlaceContext.Provider value={null}>
                    <EmbedActionsContext.Provider value={null}>
                      <EmbeddedBlocks units={shown} source={note.source} ctx={nested} setMark={setMark} />
                    </EmbedActionsContext.Provider>
                  </EmbedPlaceContext.Provider>
                </EmbedDepth.Provider>
              </Clamped>}
    </article>
  );
}

/** An embedded note's content: a long one starts folded, with the rest one click away. */
function Clamped({ whole, children }: { whole: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [all, setAll] = useState(whole);
  useEffect(() => {
    const inner = body.current?.firstElementChild;
    if (!inner || whole) return;
    const watch = new ResizeObserver(() => setLong(inner.scrollHeight > 420));
    watch.observe(inner);
    return () => watch.disconnect();
  }, [whole]);
  return <>
    <div ref={body} className="embed-body" data-folded={long && !all ? "" : undefined}><div>{children}</div></div>
    {long && <button type="button" className="embed-more-rows" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? t("embed.showLess", "Show less") : t("embed.showAll", "Show all")}</button>}
  </>;
}

/** A `.base` file embedded in a note with the same view and permission checks as the workspace. */
export function BaseEmbed({ host, path, view, ctx, own = false }: {
  host: NoteHost; path: string; view?: string; ctx: PartsContext;
  /** There is no note around it to keep its undo: it writes and undoes by itself. */
  own?: boolean;
}) {
  const [found, setFound] = useState<boolean | null>(null);
  const [target, setTarget] = useState<BaseTarget>({ base: path, view: 0 });
  useEffect(() => {
    let live = true;
    setFound(null);
    host.readText(path).then(async () => {
      // `![[Projects.base#Board]]` opens on the view of that name.
      const views = view ? await baseViews(host, path).then((result) => result.views, () => []) : [];
      const named = views.findIndex((item) => item.name.toLowerCase() === view?.toLowerCase());
      if (!live) return;
      setTarget({ base: path, view: Math.max(0, named) });
      setFound(true);
    }, () => { if (live) setFound(false); });
    return () => { live = false; };
  }, [host, path, view]);
  return (
    <article className="base-embed" data-base-embed="" data-base-path={path}>
      <header className="embed-base-head">
        <button type="button" className="embed-open" title={path}
          aria-label={t("bases.openNamed", "Open {path}", { path })} onClick={() => ctx.openPath(path)}>
          <Icon name="table" /><span>{path.split("/").pop()?.replace(/\.base$/i, "")}</span></button>
      </header>
      {found === null ? <p className="att-pending" role="status">{t("bases.loadingNamed", "Loading {path}…", { path })}</p>
        : found === false ? <p className="att-missing" role="status">{t("bases.missingNamed", "No file named {path} yet.", { path })}</p>
          : <BaseView host={host} target={target.base === path ? target : { base: path, view: 0 }}
            embedded thisPath={ctx.notePath} canWrite={own ? !!ctx.canWrite : !!ctx.editBaseProperty} applyProperty={own ? undefined : ctx.editBaseProperty} refresh={ctx.refresh ?? 0}
            onOpen={ctx.openPath} onTarget={setTarget} />}
    </article>
  );
}

/** A base written in a note itself, with the note as its `this`. Its text is not shown; Edit source opens it. */
export function BaseBlock({ code, ctx, own = false, onSource }: {
  code: string; ctx: PartsContext;
  /** There is no note around it to keep its undo: it writes and undoes by itself. */
  own?: boolean;
  /** Writes the block; false when it was refused. */
  onSource?: (source: string) => Promise<boolean>;
}) {
  const [target, setTarget] = useState<BaseTarget>({ base: null, view: 0 });
  const now = useRef(code);
  now.current = code;
  const same = (text: string) => text.replace(/\r\n/g, "\n").trimEnd();
  return <article className="base-embed" data-base-embed="" data-base-block="">
    <BaseView host={ctx.host} target={{ ...target, base: null, fence: code }} embedded thisPath={ctx.notePath}
      canWrite={own ? !!ctx.canWrite : !!ctx.editBaseProperty} applyProperty={own ? undefined : ctx.editBaseProperty} refresh={ctx.refresh ?? 0}
      onFence={onSource && (async (source, was) => same(now.current) === same(was) && !/^ {0,3}(```|~~~)/m.test(source) && onSource(source.trimEnd()))}
      onOpen={ctx.openPath} onTarget={(next) => setTarget({ base: null, view: next.view })} />
  </article>;
}

type FoundEmbed =
  | { path: string; mime: string }
  | { path: string; kind: "file"; inApp: boolean }
  | { path: string; kind: "note" | "base" | "artifact" | "pdf" | "media" | "sheet" | "canvas"; heading?: string; block?: string; mime?: string }
  | "missing" | null;

/** An embed (`![[target]]`): an image, drawing, canvas, note or base inline; anything else stays a link. */
export function EmbedSpan({ host, from, target, label, width, height, follow, open, editBaseProperty, canWrite = false }: {
  host: NoteHost;
  from: string;
  target: string;
  label: string;
  width?: number;
  height?: number;
  follow: (target: string) => void;
  open: (path: string) => void;
  editBaseProperty?: PartsContext["editBaseProperty"];
  canWrite?: boolean;
}) {
  const [found, setFound] = useState<FoundEmbed>(null);
  const { settings } = useSettings();
  useEffect(() => {
    let live = true;
    setFound(null);
    host.resolveLink(from, target).then(async (link) => {
      if (!live) return;
      if (link && /\.html$/i.test(link.path)) return setFound({ path: link.path, kind: "artifact" });
      if (link && isDrawingPath(link.path)) return setFound({ path: link.path, mime: DRAWING });
      if (link && /\.md$/i.test(link.path) && !/\.md$/i.test(target)) {
        // `![[Name]]` can point at a drawing stored as Name.excalidraw.md.
        try {
          const note = await host.readNote(link.path);
          await host.readDrawing(link.path, note.source);
          if (live) setFound({ path: link.path, mime: DRAWING });
          return;
        } catch { /* a normal note embed */ }
      }
      if (!link && /\.excalidraw$/i.test(target)) {
        // Obsidian links `![[Name.excalidraw]]` to `Name.excalidraw.md`.
        const drawing = await host.resolveLink(from, `${target}.md`).catch(() => null);
        if (live) setFound(drawing && isDrawingPath(drawing.path) ? { path: drawing.path, mime: DRAWING } : "missing");
        return;
      }
      if (!link) {
        if (/\.html$/i.test(target) && host.readArtifact) {
          const folder = from.split("/").slice(0, -1).join("/");
          for (const candidate of [...new Set([folder ? `${folder}/${target}` : target, target])]) {
            if (await host.readArtifact(candidate, { kind: "file" }).then(() => true, () => false)) {
              if (live) setFound({ path: candidate, kind: "artifact" });
              return;
            }
          }
        }
        if (/\.(csv|tsv)$/i.test(target)) {
          const folder = from.split("/").slice(0, -1).join("/");
          for (const candidate of [folder && `${folder}/${target}`, `Attachments/${target}`, target]) {
            const exists = await host.readText(candidate).then(() => true, () => false);
            if (exists) {
              if (live) setFound({ path: candidate, kind: "sheet" });
              return;
            }
          }
        }
        // A bare `.base` or `.canvas` name does not get an implicit `.md` from the
        // link resolver; look in the note's folder as Obsidian does.
        if (/\.(base|canvas)$/i.test(target)) {
          const folder = from.split("/").slice(0, -1).join("/");
          for (const candidate of [target, folder && `${folder}/${target}`]) {
            const exists = await host.readText(candidate).then(() => true, () => false);
            if (exists) {
              if (live) setFound({ path: candidate, kind: /\.canvas$/i.test(candidate) ? "canvas" : "base" });
              return;
            }
          }
        }
        // A bare image name gets the same folder preference as a base.
        if (!link && /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(target)) {
          const folder = from.split("/").slice(0, -1).join("/");
          for (const candidate of [target, folder && `${folder}/${target}`]) {
            const kind = await host.fileKind(candidate).catch(() => null);
            if (kind?.kind === "image") {
              if (live) setFound({ path: candidate, mime: kind.mime });
              return;
            }
          }
        }
        setFound("missing");
        return;
      }
      if (/\.(csv|tsv)$/i.test(link.path)) {
        setFound({ path: link.path, kind: "sheet" });
        return;
      }
      if (/\.canvas$/i.test(link.path)) {
        setFound({ path: link.path, kind: "canvas" });
        return;
      }
      if (/\.base$/i.test(link.path)) {
        setFound({ path: link.path, kind: "base" });
        return;
      }
      if (/\.md$/i.test(link.path)) {
        setFound({ path: link.path, kind: "note", heading: link.heading, block: link.block });
        return;
      }
      if (!isImageName(link.path)) {
        // A PDF or media embed stays a preview, not a plain link: the import
        // embed writes ![[...]] for those kinds, so the note shows the file
        // (first PDF page, audio/video player where the platform allows)
        // instead of a bare link. Anything else keeps the link form.
        const kind = await host.fileKind(link.path).catch(() => null);
        if (live && kind?.kind === "pdf") return setFound({ path: link.path, kind: "pdf" });
        if (live && kind?.kind === "media") return setFound({ path: link.path, kind: "media", mime: kind.mime });
        if (live) setFound({ path: link.path, kind: "file", inApp: kind !== null && kind.kind !== "other" && kind.kind !== "media" });
        return;
      }
      const kind = await host.fileKind(link.path).catch(() => null);
      if (live) setFound(kind?.kind === "image" ? { path: link.path, mime: kind.mime } : { path: link.path, kind: "file", inApp: false });
    }, () => {
      if (live) setFound("missing");
    });
    return () => { live = false; };
  }, [host, from, target]);
  const card = cardOf(label, target);
  if (card && found !== null && found !== "missing") {
    return "kind" in found && found.kind === "note"
      ? <NoteCard host={host} path={found.path} heading={found.heading ?? found.block} words={card.words} open={open} />
      : <FileRow host={host} path={found.path} open={open} title={card.words ?? undefined} inApp={!("kind" in found) || found.kind !== "file" || found.inApp} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "sheet") {
    return <CsvFileEmbed host={host} path={found.path} canWrite={canWrite} open={open} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "canvas") {
    return <FramedEmbed host={host} path={found.path} open={open}><Suspense fallback={<span className="att-pending">{label}</span>}>
      <CanvasEmbed host={host} path={found.path} label={label} width={width} onOpen={() => open(found.path)} />
    </Suspense></FramedEmbed>;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "artifact") {
    return <FramedEmbed host={host} path={found.path} open={open}><ArtifactView host={host} path={found.path} selection={{ kind: "file" }} fit /></FramedEmbed>;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "pdf") {
    return <PdfEmbed host={host} path={found.path} page={pageOf(target)} open={open} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "media") {
    return <MediaEmbed host={host} path={found.path} mime={found.mime ?? "application/octet-stream"} open={open} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found
    && (found.kind === "note" || found.kind === "base")) {
    const ctx: PartsContext = {
      host, notePath: from,
      settings: { relativeDates: settings.relativeDates, loadRemote: settings.loadRemote },
      follow, openPath: open, canWrite,
    };
    return <FramedEmbed host={host} path={found.path} open={open}>{found.kind === "note"
      ? <NoteEmbed host={host} path={found.path} anchor={{ heading: found.heading, block: found.block }} ctx={ctx} />
      : <BaseEmbed host={host} path={found.path} view={target.split("#")[1]?.split("|")[0].trim() || undefined} ctx={{ ...ctx, editBaseProperty }} />}</FramedEmbed>;
  }
  if (found !== null && typeof found === "object" && "mime" in found && found.mime === DRAWING) {
    return <FramedEmbed host={host} path={found.path} open={open}
      buttons={[{ label: t("drawing.edit", "Edit"), text: t("drawing.edit", "Edit"), icon: "drawing", run: () => open(found.path) }]}><DrawingEmbed host={host} path={found.path} label={label} onOpen={() => open(found.path)} /></FramedEmbed>;
  }
  if (found === null) return <span className="att-pending" style={waitingStyle(target)}>{label}</span>;
  if (found === "missing") return <MissingFile target={target} />;
  if ("kind" in found && found.kind === "file") {
    return <FileRow host={host} path={found.path} open={open} inApp={found.inApp} />;
  }
  if (!("mime" in found) || found.mime === undefined) return <MissingFile target={target} />;
  return <NoteImage host={host} path={found.path} mime={found.mime} link={{ from, target, wiki: true }} alt={label} width={width} height={height}
    className="att-embed" open={open} />;
}

/** `![[Note|card]]`: the note's name, where it is, and its first words. */
function NoteCard({ host, path, heading, words, open }: { host: NoteHost; path: string; heading?: string; words: string | null; open: (path: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setText(null);
    host.readNote(path).then((note) => {
      if (live) setText(plainSnippet(note.source.replace(/^#\s+.*$/m, "")));
    }, () => { if (live) setText(""); });
    return () => { live = false; };
  }, [host, path]);
  const folder = path.split("/").slice(0, -1).join(" / ");
  const name = shownName(path) + (heading ? ` › ${heading}` : "");
  return <FileRow host={host} path={path} open={open} inApp title={words ?? name}>
    {text && <span className="file-excerpt">{text}</span>}
    {folder && <small>{folder}</small>}
  </FileRow>;
}

/** A PDF embed (`![[file.pdf]]`, `![[file.pdf#page=3]]`), read once it is near the visible part of the note. */
export function PdfEmbed({ host, path, page, open }: { host: NoteHost; path: string; page: number; open: (path: string) => void }) {
  const [box, near] = useNear<HTMLSpanElement>();
  const print = useContext(PrintContext) !== null;
  return <span ref={box} className="pdf-room">{(near || print) && <PdfFile host={host} path={path} page={page} open={open} />}</span>;
}

function PdfFile({ host, path, page, open }: { host: NoteHost; path: string; page: number; open: (path: string) => void }) {
  const { url, error } = useAttachmentUrl(host, path, "application/pdf");
  const name = path.split("/").pop() ?? path;
  if (error) return <FileRow host={host} path={path} open={open} note={error} />;
  const waiting = <span className="att-pending" style={waitingStyle(path)}>{name}</span>;
  return url ? <Suspense fallback={waiting}><PdfNoteEmbed host={host} path={path} url={url} name={name} startPage={page} open={open} /></Suspense> : waiting;
}

/** #26: a reference links down to its definition; the definition links back. */
function FootnoteRef({ id, label }: { id: string; label: string }): ReactNode {
  const [card, setCard] = useState<{ words: string; left: number; top?: number; bottom?: number } | null>(null);
  const cardId = useId();
  const show = (link: HTMLElement) => {
    const words = footnoteWords(link, id);
    const at = link.getBoundingClientRect();
    const below = at.bottom + 180 < window.innerHeight;
    if (words) setCard({ words, left: Math.max(12, Math.min(at.left - 12, window.innerWidth - 352)), ...(below ? { top: at.bottom + 6 } : { bottom: window.innerHeight - at.top + 6 }) });
  };
  useEffect(() => {
    if (!card) return;
    const hide = () => setCard(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [card]);
  return (
    <sup className="footnote-ref" data-footnote-ref={id}>
      {card && createPortal(<span className="footnote-card" role="tooltip" id={cardId}
        style={{ left: card.left, top: card.top, bottom: card.bottom }}>{card.words}</span>, document.body)}
      <a href={`#fn-${id}`} aria-label={`Footnote ${label}`} aria-describedby={card ? cardId : undefined}
        // Over, not enter: a save draws the reference anew under a pointer that rests, and React tells no enter then.
        onPointerOver={(event) => { if (event.pointerType === "mouse") show(event.currentTarget); }} onPointerLeave={() => setCard(null)}
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget); }} onBlur={() => setCard(null)}
        onClick={(event) => {
          event.preventDefault();
          setCard(null);
          jumpToFootnote(event.currentTarget, id, "text");
        }}>{label}</a>
    </sup>
  );
}

function FootnoteDef({ id, body }: { id: string; body: string }): ReactNode {
  return (
    <div className="footnote-def" id={`fn-${id}`}>
      <span className="footnote-label">{id}</span> {body}{" "}
      <a href={`#fnref-${id}`} className="footnote-backref" aria-label="Back to the footnote reference"
        onClick={(event) => {
          event.preventDefault();
          jumpToFootnote(event.currentTarget, id, "reference");
        }}>↩</a>
    </div>
  );
}

/** #18: highlighted code, loaded lazily; the source text is never changed. */
function CodeBlock({ code, info }: { code: string; info: string }): ReactNode {
  const lang = (info.split(/\s+/)[0] ?? "").replace(/^\./, "");
  const [tokens, setTokens] = useState<HighlightToken[]>([]);
  useEffect(() => {
    let live = true;
    setTokens([]);
    void highlightTokens(code, lang).then((next) => { if (live) setTokens(next); });
    return () => { live = false; };
  }, [code, lang]);
  const parts = highlightedParts(code, tokens);
  return (
    <figure className="u-code">
      {info && <figcaption>{info}</figcaption>}
      <pre><code>{parts.map((part, i) => part.className
        ? <span key={i} className={part.className}>{part.text}</span>
        : part.text)}</code></pre>
    </figure>
  );
}

/** One inline atom (wikilink, embed, image, tag, field, br) exactly as InlineView renders it. */
export function InlineAtomView({ node, ctx }: { node: Inline; ctx: PartsContext }): ReactNode {
  switch (node.t) {
    case "br": return <br />;
    // A %%…%% comment (the %%>%% range marker included) is hidden in
    // reading mode: it renders nothing, so neither its text nor its
    // markers reach the reader. The note bytes are untouched.
    case "comment": return null;
    case "glyph": return node.text;
    case "field": {
      const date = ctx.settings.relativeDates ? dateLink(node.value) : null;
      return (
        <span className="u-field" title={date ?? undefined}>
          <b>{node.key}</b> {date ? relativeDate(date, new Date()) : node.value}
        </span>
      );
    }
    case "tag": return <TagChip tag={node.tag} />;
    case "wikilink": return <NoteLink node={node} ctx={ctx} />;
    case "embed": return (
      <EmbedSpan host={ctx.host} from={ctx.notePath} target={node.target} label={node.label}
        width={node.width} height={node.height} follow={ctx.follow}
        open={ctx.openPath} editBaseProperty={ctx.editBaseProperty} canWrite={ctx.canWrite} />
    );
    case "image": return (
      <MarkdownImage host={ctx.host} from={ctx.notePath} src={node.src} alt={node.alt}
        open={ctx.openPath} loadRemote={ctx.settings.loadRemote} />
    );
    case "footnote": return <FootnoteRef id={node.id} label={node.label || node.id} />;
    case "math": return <MathSpan tex={node.tex} display={node.display} />;
    default: return null;
  }
}

/** A tag; the one that only marks tasks for the app is never shown. */
function TagChip({ tag }: { tag: string }) {
  return useHiddenTag()(tag) ? null : <TagLink tag={tag} className="u-tag" />;
}

/** Draws a link given whether it is all its line says: a task's own note then shows as a panel. Null: it never is. */
export const SoleLinkContext = createContext<((draw: (alone: boolean) => ReactNode) => ReactNode) | null>(null);

/** A link to a note. One to a task's own note is that task, and can be ticked where it stands. */
function NoteLink({ node, ctx }: { node: Extract<Inline, { t: "wikilink" }>; ctx: PartsContext }) {
  useNames();
  const store = useTaskStore();
  const sole = useContext(SoleLinkContext);
  const actions = useContext(EmbedActionsContext);
  const button = useRef<HTMLButtonElement>(null);
  // The app's own link menu offers what the link can become. Not every phone opens it for a held finger.
  const hold = useHold((box) => button.current?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom })));
  useEffect(() => { if (button.current && actions) linkShapes.set(button.current, () => shapeItems(actions)); });
  const task = useMemo(() => store && linkedObject(node.target, store.tasks), [store, node.target]);
  if (store && task && task.path !== ctx.notePath) {
    const canWrite = store.canWrite && !!ctx.canWrite;
    const setsStatus = canWrite || (store.canWrite && !!ctx.setsStatus);
    const draw = (alone: boolean) => alone ? <TaskPanel task={task} actions={store.actions} canWrite={canWrite} setsStatus={setsStatus} linked />
      : <TaskInline task={task} label={node.label === node.target ? task.text : node.label} canWrite={setsStatus} open={() => store.open(task)} />;
    return sole ? sole(draw) : draw(false);
  }
  const date = ctx.settings.relativeDates && node.label === node.target ? dateLink(node.target) : null;
  return <button ref={button} type="button" className={date ? "wikilink date" : "wikilink"} data-menu-link={node.target} title={shownLink(node.target) === node.target.split("/").pop() ? node.target : shownLink(node.target)} onClick={() => void ctx.follow(node.target)}
    {...(actions ? hold : {})}>
    <LinkIcon target={node.target} />{date ? relativeDate(date, new Date()) : node.label === node.target ? shownLink(node.target) : node.label}
  </button>;

}

/** An embed or image inside a larger block, with what may be done to its text there. */
function PlacedEmbed({ node, ctx }: { node: Inline; ctx: PartsContext }): ReactNode {
  const place = useContext(EmbedPlaceContext);
  const view = <InlineAtomView node={node} ctx={ctx} />;
  return place && !(node.t === "wikilink" && node.target.startsWith("#")) ? <EmbedActionsContext.Provider value={place(node)}>{view}</EmbedActionsContext.Provider> : view;
}

/** In a table's cell a wiki link's own `|` is written `\|`; the parser leaves that `\` on the word before it. */
export function cellInline(nodes: Inline[]): Inline[] {
  const clean = (text: string) => text.replace(/\\(?=\||$)/g, "");
  return nodes.map((node) => "children" in node ? { ...node, children: cellInline(node.children) }
    : node.t === "embed" || node.t === "wikilink" ? { ...node, target: clean(node.target), label: clean(node.label) } : node);
}

/** Inline nodes as React elements (today's renderInline). */
/** Text with its HTML tags and entities read: words dressed as the tags say, never the tags. */
/** Words with the web addresses among them as links; inside a link there are none. */
function AddressText({ text, ctx }: { text: string; ctx: PartsContext }): ReactNode {
  const found = addressesIn(text);
  if (!found.length) return <ReadableText text={text} />;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { from, to, href } of found) {
    const web = webHref(href);
    if (!web) continue;
    parts.push(<ReadableText key={at} text={text.slice(at, from)} />,
      <a key={from} href={web} target="_blank" rel="noreferrer noopener" onClick={(event) => { event.preventDefault(); void ctx.host.openUrl(web); }}>{href}</a>);
    at = to;
  }
  return <>{parts}<ReadableText key="rest" text={text.slice(at)} /></>;
}

function ReadableText({ text }: { text: string }): ReactNode {
  const found = readings(text);
  if (!found.length) return text;
  const stack: { tag: string; parts: ReactNode[] }[] = [{ tag: "", parts: [] }];
  const close = () => {
    const { tag, parts } = stack.pop()!;
    stack[stack.length - 1].parts.push(createElement(tag, { key: stack[stack.length - 1].parts.length }, ...parts));
  };
  let at = 0;
  for (const { from, to, node, tag } of found) {
    if (from < at) continue;
    const { parts } = stack[stack.length - 1];
    parts.push(text.slice(at, from));
    at = to;
    if (node) { parts.push(node.t === "br" ? <br key={from} /> : node.t === "glyph" ? node.text : null); continue; }
    const name = /^<(\/?)([a-z]+)/i.exec(tag ?? "");
    if (!name) continue;
    if (!name[1]) stack.push({ tag: name[2].toLowerCase(), parts: [] });
    else if (stack.some((each) => each.tag === name[2].toLowerCase())) { while (stack[stack.length - 1].tag !== name[2].toLowerCase()) close(); close(); }
  }
  stack[stack.length - 1].parts.push(text.slice(at));
  while (stack.length > 1) close();
  return <>{stack[0].parts}</>;
}

export function InlineView({ nodes, ctx, linked = false }: { nodes: Inline[]; ctx: PartsContext; /** These are the words of a link. */ linked?: boolean }): ReactNode {
  return nodes.map((node, index) => {
    switch (node.t) {
      case "text": return linked ? <ReadableText key={index} text={node.text} /> : <AddressText key={index} text={node.text} ctx={ctx} />;
      case "code": return <code key={index}>{node.text}</code>;
      case "strong": return <strong key={index}><InlineView nodes={node.children} ctx={ctx} linked={linked} /></strong>;
      case "em": return <em key={index}><InlineView nodes={node.children} ctx={ctx} linked={linked} /></em>;
      case "del": return <del key={index}><InlineView nodes={node.children} ctx={ctx} linked={linked} /></del>;
      case "mark": return <mark key={index}><InlineView nodes={node.children} ctx={ctx} linked={linked} /></mark>;
      case "link": {
        const href = safeHref(node.href);
        const web = webHref(node.href);
        const inside = href ? null : noteLinkTarget(ctx.notePath, node.href);
        return href
          ? <a key={index} href={href} target="_blank" rel="noreferrer noopener"
              onClick={web ? (event) => { event.preventDefault(); void ctx.host.openUrl(web); } : undefined}>
              <InlineView nodes={node.children} ctx={ctx} linked /></a>
          : inside ? <a key={index} className="link-note" role="link" tabIndex={0} data-menu-link={inside} title={node.href} onClick={() => void ctx.follow(inside)}
              onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); void ctx.follow(inside); } }}>
              <InlineView nodes={node.children} ctx={ctx} linked /></a>
          : <span key={index} className="link-local" title={node.href}><InlineView nodes={node.children} ctx={ctx} linked /></span>;
      }
      case "br":
      case "comment":
      case "field":
      case "tag":
      case "footnote":
      case "math":
        return <InlineAtomView key={index} node={node} ctx={ctx} />;
      case "wikilink":
      case "embed":
      case "image":
        return <PlacedEmbed key={index} node={node} ctx={ctx} />;
    }
  });
}


/** A table cell open for editing. */
export type OpenCell = {
  key: string;
  cell: Cell;
  name: string;
  /** Where the click that opened it began and ended. */
  points?: [{ x: number; y: number }, { x: number; y: number }];
  /** The cell's new Markdown, or null to leave it as it was. */
  onDone: (value: string | null, key?: "Tab" | "Enter", shift?: boolean) => void;
};

/**
 * A Markdown table with in-place cell editing (today's `tableCell` logic and the `table` case of `body()`,
 * including FullScreenTable). The cell being edited is local state of this component.
 * `text(start, end)` decodes note bytes. `onCellEdit` writes a cell (today's `editTableCell`).
 */
export function TableGrid({ unit, text, canWrite, ctx, onCellEdit, onPlanEdit, onCells, undo, redo, embedPlace = null, cellEditor }: {
  unit: Unit; text: (start: number, end: number) => string; canWrite: boolean; ctx: PartsContext;
  onCellEdit: (unit: Unit, row: number, column: number, value: string) => Promise<void>;
  onPlanEdit?: (unit: Unit, edit: TableEdit) => void;
  /** Writes several cells as one change, and says whether they were saved. */
  onCells?: (unit: Unit, cells: { row: number; column: number; before: string; value: string }[]) => Promise<boolean>;
  undo?: () => void;
  redo?: () => void;
  /** What may be done with an embed in a cell, by its bytes in the note. */
  embedPlace?: EmbedPlace | null;
  /** Draws the cell being edited, in the cell's own place. */
  cellEditor: (cell: OpenCell) => ReactNode;
}): ReactNode {
  /** A table cell being edited in place: its table unit's start, row (0 is the header), and column. */
  const [cell, setCellState] = useState<{ start: number; row: number; column: number; points?: OpenCell["points"] } | null>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const cellOpen = useRef(false);
  const cellToken = useRef(0);
  /** The open structure menu: of a row, of a column, or of both for a cell. */
  const [menu, setMenu] = useState<{ row?: number; column?: number; at: MenuPoint } | null>(null);
  const drag = useLineDrag((edit) => onPlanEdit?.(unit, edit));
  const [convert, setConvert] = useState<Unit | null>(null);
  const setCell = (next: typeof cell) => {
    cellOpen.current = next !== null;
    // A blur from the cell just left must not close the one Tab just opened.
    if (next) cellToken.current += 1;
    setCellState(next);
  };

  const stored = useMemo(() => unit.cells.map((line) => line.map((item) => text(item.start, item.end))), [unit]); // eslint-disable-line react-hooks/exhaustive-deps
  const picked = useCellSelection({ rows: stored, columns: unit.cells[0]?.length ?? 0, canWrite: canWrite && !!onCells,
    room: { rows: GRID_MAX_ROWS, columns: GRID_MAX_COLUMNS },
    write: (cells) => onCells!(unit, cells.map(({ at, value }) => ({ ...at, value, before: stored[at.row]?.[at.column] ?? "" }))),
    open: ({ row, column }) => setCell({ start: unit.start, row, column }), undo, redo });

  /** A table cell: shown formatted, edited in place on click, Enter, or F2. */
  function tableCell(unit: Unit, row: number, column: number, cellData: Cell, width: number, align?: "center" | "right", handle?: ReactNode) {
    const raw = text(cellData.start, cellData.end);
    const Tag = row === 0 ? "th" : "td";
    const editing = cell?.start === unit.start && cell.row === row && cell.column === column;
    const editableCell = canWrite && column < width;
    const name = `Row ${row === 0 ? "header" : row}, column ${column + 1}`;
    if (editing) {
      const opened = cellToken.current;
      const done: OpenCell["onDone"] = (value, key, shift = false) => {
        if (!cellOpen.current || opened !== cellToken.current) return;
        setCell(null);
        if (value !== null && value !== raw) void onCellEdit(unit, row, column, value);
        if (!key) return;
        const lines = unit.cells.map((line) => line.map((item) => text(item.start, item.end)));
        while (lines.length <= row) lines.push(Array(width).fill(""));
        const target = nextInNoteCell(lines, { row, column }, key, shift);
        if (!target || (target.insertRow && !onPlanEdit)) return;
        if (target.insertRow) onPlanEdit?.(unit, { op: "insert_row", row: target.row });
        setCell({ start: unit.start, row: target.row, column: target.column });
      };
      // The text turns editable where it stands: same markup, same width.
      return (
        <Tag key={column} style={{ textAlign: align }} data-cell={`${row}:${column}`} data-editing="">
          {handle}
          {cellEditor({ key: `${row}:${column}:${opened}`, cell: cellData, name, points: cell.points, onDone: done })}
        </Tag>
      );
    }
    const marked = (menu?.row === row || menu?.column === column) && !(menu.row !== undefined && menu.column !== undefined);
    return (
      <Tag key={column} style={{ textAlign: align }} {...picked.cell({ row, column })} data-cell={`${row}:${column}`} data-marked={marked ? "" : undefined} data-drop={drag.target(row, column, unit.cells.length, width)}
        tabIndex={editableCell ? 0 : -1} aria-label={editableCell ? `Edit ${name}` : undefined}
        onClick={editableCell ? (event) => {
          if ((event.target as HTMLElement).closest("a, button, summary, details")) return;
          event.stopPropagation();
          setCell({ start: unit.start, row, column, points: [pressed.current ?? { x: event.clientX, y: event.clientY }, { x: event.clientX, y: event.clientY }] });
        } : undefined}
        onMouseDown={editableCell ? (event) => { pressed.current = { x: event.clientX, y: event.clientY }; } : undefined}
        onKeyDown={editableCell ? (event) => {
          if (onPlanEdit && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
            event.preventDefault();
            event.stopPropagation();
            setMenu({ row, column, at: event.currentTarget.getBoundingClientRect() });
            return;
          }
          if (event.key !== "Enter" && event.key !== "F2") return;
          // Enter on something in the cell (a picture's menu, a link) is for that.
          if (event.target !== event.currentTarget && (event.target as HTMLElement).closest("a, button, summary, details")) return;
          event.preventDefault();
          event.stopPropagation();
          setCell({ start: unit.start, row, column });
        } : undefined}
        onContextMenu={editableCell && onPlanEdit ? (event: ReactMouseEvent<HTMLTableCellElement>) => {
          // A link has its own menu; the cell's stands beside it, and on the row and column handles.
          const link = (event.target as Element).closest("button.wikilink");
          if (link && linkShapes.has(link)) return;
          event.preventDefault(); event.stopPropagation(); setMenu({ row, column, at: pointBox(event.clientX, event.clientY) }); } : undefined}>
        {handle}
        <EmbedPlaceContext.Provider value={embedPlace}><InlineView nodes={cellInline(cellData.inline)} ctx={ctx} /></EmbedPlaceContext.Provider>
        {picked.grip({ row, column })}
      </Tag>
    );
  }

  async function convertTable(target: Unit, kind: "block" | "file") {
    setConvert(null);
    if (!ctx.host.importAttachment && kind === "file") return;
    const note = await ctx.host.readNote(ctx.notePath);
    const patch = await ctx.host.tableToCsvBlock(note.source, target.start, target.end, "csv");
    if (!patch) return;
    if (kind === "block") {
      if (ctx.applyPatches) await ctx.applyPatches([patch]);
      else {
        // Without an editor transaction the host writes the file, so the open
        // editor must adopt the saved note or it keeps showing the old table.
        const saved = await ctx.host.editNote({ path: note.path, revision: note.revision, patches: [patch] });
        ctx.onConverted?.(saved);
      }
      return;
    }
    const csv = csvFromTableFence(patch.replacement);
    const name = (ctx.notePath.split("/").pop() ?? "Table").replace(/\.md$/i, "") + ".csv";
    const imported = await ctx.host.importAttachment?.({ bytes: new TextEncoder().encode(csv), name });
    if (!imported) return;
    const csvName = imported.path.split("/").pop() ?? name;
    const embed = { startByte: target.start, endByte: target.end, replacement: `![[${csvName}]]${noteEol(note.source)}` };
    if (ctx.applyPatches) await ctx.applyPatches([embed]);
    else {
      const saved = await ctx.host.editNote({ path: note.path, revision: note.revision, patches: [embed] });
      ctx.onConverted?.(saved);
    }
  }

  const rows = unit.cells;
  const head = rows[0] ?? [];
  // The row Tab just asked for: there to type in before the note has it.
  const coming: Cell[][] = cell?.start === unit.start && cell.row === rows.length ? [head.map(() => ({ start: 0, end: 0, inline: [] }))] : [];
  const align = unit.aligns.map((value) =>
    value === "center" ? "center" as const : value === "right" ? "right" as const : undefined);
  const plan = (edit: TableEdit) => () => onPlanEdit?.(unit, edit);
  const handle = (kind: Line, index: number) => <LineHandle kind={kind} index={index} open={menu?.[kind] === index} drag={drag}
    onMenu={(at) => setMenu({ [kind]: index, at })} />;
  const withHandles = canWrite && !!onPlanEdit;
  /** The Grid is a tab of its own; a table shown from another note has none. */
  const openGrid = ctx.openWorkbook && (() => ctx.openWorkbook?.(unit));
  const tableItems: PopItem[] = canWrite ? [{ id: "formula", icon: "code", label: t("grid.addFormula", "Add formula"), run: () => setConvert(unit) }] : [];
  return (
    <div className="note-table">
      <EmbedBar name={t("grid.table", "Table")} className="above"
        buttons={openGrid ? [{ label: t("table.openGrid", "Open in Grid"), icon: "table", text: t("table.grid", "Grid"), run: openGrid }] : []} items={tableItems} />
      {convert && <ConvertTableDialog onClose={() => setConvert(null)} onBlock={() => void convertTable(convert, "block")}
        onFile={ctx.host.importAttachment ? () => void convertTable(convert, "file") : undefined} />}
      <div className="table-body" data-adding={withHandles ? "" : undefined}>
        <div className="u-table">
          <table {...picked.table}>
            <thead><tr>
              {head.map((cell, i) => tableCell(unit, 0, i, cell, head.length, align[i], withHandles ? handle("column", i) : undefined))}
            </tr></thead>
            <tbody>
              {[...rows.slice(1), ...coming].map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => tableCell(unit, r + 1, i, cell, head.length, align[i], withHandles && i === 0 && r + 1 < rows.length ? handle("row", r + 1) : undefined))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {withHandles && <EdgeAdd row={plan({ op: "insert_row", row: rows.length })} column={plan({ op: "insert_column", column: head.length })} />}
      </div>
      {menu && <PopMenu at={menu.at} label={t("grid.actions", "Cell actions")} onClose={() => setMenu(null)}
        items={[...(menu.row !== undefined && menu.column !== undefined ? [...picked.items({ row: menu.row, column: menu.column }), "-" as const] : []),
          ...lineItems(menu, { rows: rows.length, columns: head.length }, plan, unit.aligns[menu.column ?? 0] ?? "none")]} />}
      {picked.bar}
      {withHandles && cell && <TableDock onRow={(at) => setMenu({ row: cell.row, at })} onColumn={(at) => setMenu({ column: cell.column, at })}
        onGrid={openGrid} onFormula={() => setConvert(unit)} />}
    </div>
  );
}

/**
 * The read-only body of a non-text unit: `fence` (Mermaid, artefact, or a code figure), `indented_code`,
 * `html` (web embed, refused embed note, or raw), `reference`, `rule`. Null for other kinds.
 * `content` is the visible text of `content_start..content_end` (today: visible(text(...))).
 */
export function BlockBody({ unit, content, ctx }: { unit: Unit; content: string; ctx: PartsContext }): ReactNode {
  switch (unit.kind) {
    case "fence": {
      const lines = content.split("\n");
      const info = lines[0].replace(/^\s*(`{3,}|~{3,})/, "").trim();
      const closed = lines.length > 1 && closesFence(lines[0], lines[lines.length - 1]);
      const code = lines.slice(1, closed ? -1 : undefined).join("\n");
      const kind = fenceKind(info);
      if (kind === "mermaid") {
        if (!ctx.mermaid) return <MermaidDiagram code={code} id={String(unit.start)} />;
        const parts = ctx.mermaid;
        const index = parts.indexAt(unit.start);
        return <MermaidDiagram code={code} id={String(unit.start)} autoOpen={Boolean(parts.visualRequest)}
          onAutoOpened={parts.clearVisualRequest} editor={{ ...parts, index,
          apply: (operations) => parts.apply(index, operations),
          applySource: (body, from) => parts.applySource(index, body, from),
          openSource: () => parts.openSource(unit.start),
        }} />;
      }
      if (kind === "artifact") {
        const fence = artifactFence(info);
        if (fence?.legacy && fence.type === "html") return <ArtefactFrame html={code} id={String(unit.start)} />;
        if (fence?.type === "html") return <ArtifactView host={ctx.host} path={ctx.notePath}
          selection={{ kind: "inline", fenceStartByte: unit.content_start }} fence={fence} fallbackSource={code} />;
        if (fence?.type === "math") return <MathSpan tex={code} display />;
        if (fence?.type === "svg") return <ArtefactFrame html={code} id={String(unit.start)} />;
      }
      if (info.trim().toLowerCase() === "csv" || info.trim().toLowerCase() === "tsv") {
        return <CsvFenceView host={ctx.host} notePath={ctx.notePath} unitStart={unit.start} canWrite={ctx.canWrite} onStatus={() => {}}
          openPath={ctx.openPath} onConverted={ctx.onConverted} />;
      }
      if (kind === "tasks") return <TaskQueryBlock host={ctx.host} source={code} path={ctx.notePath} refresh={ctx.taskRefresh}
        onEdit={ctx.canWrite && ctx.editBlock ? (query) => ctx.editBlock!(unit, [lines[0], query, ...(closed ? [lines[lines.length - 1]] : [])].join("\n")) : undefined} />;
      if (kind === "base") {
        const path = namedBase(code);
        return path === null
          ? <BaseBlock code={code} ctx={ctx} onSource={ctx.canWrite && ctx.editBlock
            ? (source) => ctx.editBlock!(unit, [lines[0], source, ...(closed ? [lines[lines.length - 1]] : [])].join("\n")) : undefined} />
          : path ? <BaseEmbed host={ctx.host} path={path} ctx={ctx} />
          : <figure className="u-code"><figcaption>base</figcaption>
            <p className="diagram-note">Name a .base file inside the fence.</p></figure>;
      }
      return <CodeBlock code={code} info={info} />;
    }
    case "indented_code":
      return <CodeBlock code={content.replace(/^( {4}|\t)/gm, "")} info="" />;
    case "footnote_definition": {
      const definitions = footnoteDefinitions(content);
      return definitions.length
        ? <>{definitions.map(({ id, body }) => <FootnoteDef key={id} id={id} body={body} />)}</>
        : <pre className="u-raw">{content}</pre>;
    }
    case "math_block": {
      const tex = mathBlockOf(content);
      return tex === null ? <pre className="u-raw">{content}</pre> : <MathSpan tex={tex} display />;
    }
    case "rule":
      return <hr />;
    case "html": {
      // A raw HTML block that is exactly one iframe shows as a web embed.
      // Everything else is sanitized HTML, as in Obsidian: markup becomes
      // markup, with no scripts, event handlers, styles or remote loads.
      const result = iframeEmbed(content, location.origin);
      if (result && "embed" in result) {
        return <WebEmbed embed={result.embed} host={ctx.host} load={ctx.settings.loadRemote}
          openUrl={(url) => void ctx.host.openUrl(url)} />;
      }
      if (result && "refused" in result) {
        return (
          <>
            <p className="diagram-note">This embed's address is not allowed: {result.refused}</p>
          </>
        );
      }
      return <div className="u-html" dangerouslySetInnerHTML={{ __html: sanitizeHtmlBlock(content) }} />;
    }
    case "reference": {
      const link = /^\s*\[((?:\\.|[^\]\\])+)\]:\s*<?([^\s>]+)>?/.exec(content);
      return link ? <p className="u-reference"><span>{link[1]}</span> {link[2]}</p> : <pre className="u-raw">{content}</pre>;
    }
    default:
      return null;
  }
}
