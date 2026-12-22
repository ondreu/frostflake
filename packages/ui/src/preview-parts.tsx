import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { MermaidDiagram } from "./mermaid-view";
import type { MermaidParts } from "./mermaid-editor";
import { ArtefactFrame } from "./artefact-view";
import { ArtifactView } from "./artifact-view";
import { BaseView, type BaseTarget } from "./bases";
import { nextInNoteCell, tableTabIndex } from "./grid";
import { planExpandedTable } from "./grid-growth";
import { FullScreen } from "./fullscreen";
import { CsvFenceView, CsvFileEmbed } from "./sheet";
import { Icon } from "./icons";
import { GRID_TOOLS, filteredRowIndices, inPlaceCellEditable, inferColumnType, sortedRowIndices } from "./grid-tools";
import { t } from "./i18n";
import { AttachmentImage, useAttachmentUrl } from "./attachments";
import { hasScheme, imageSrcToVaultPath, isImageName, isRemoteSource } from "./attachment-paths";
import type { FileKind, NoteHost, PropertyEdit, Snapshot, TableEdit, Unit } from "./host";
import type { TableOp } from "./edit-map";
import { csvFromTableFence, noteEol } from "./csv-fence";
import { dateLink, footnoteDefinition, mathBlockOf, relativeDate, safeHref, sliceBytes, webHref, type Cell, type Inline } from "./units";
import { artifactFence, fenceKind } from "./fence-info";
import { sanitizeHtmlBlock } from "./sanitized-html";
import { highlightedParts, highlightTokens, type HighlightToken } from "./highlight";
import { MathSpan } from "./math";
import { markdownImageEmbed, safeWebUrl, iframeEmbed } from "./web-embed-url";
import { WebEmbed } from "./web-embed";
import { DrawingEmbed } from "./drawing-embed";
import { isDrawingPath } from "./drawing-model";
import { TaskQueryBlock } from "./tasks-view";
import type { Anchor } from "./preview";
import { calloutSource } from "./callouts";

const MarkdownGrid = lazy(() => import("./markdown-grid").then((module) => ({ default: module.MarkdownGrid })));

/** The `found.mime` of a drawing embed (its file is not an image). */
const DRAWING = "drawing";

/** What the parts need from the note view. */
export type PartsContext = {
  host: NoteHost;
  notePath: string;
  settings: { relativeDates: boolean; loadRemote: boolean };
  /** Follows a wikilink (Preview's `follow`). */
  follow: (target: string) => void;
  openPath: (path: string, anchor?: Anchor) => void;
  editBaseProperty?: (path: string, edit: PropertyEdit) => Promise<void>;
  taskRefresh?: number;
  /** Applies a core-planned patch as one undoable editor step (block conversions). */
  applyPatches?: (patches: { startByte: number; endByte: number; replacement: string }[]) => Promise<boolean>;
  /** Set when the note view can write; opens the visual editor from a block's menu. */
  mermaid?: MermaidParts;
  /** Table→CSV conversion writes outside the Tiptap transaction; the open note must adopt it. */
  onConverted?: (saved: Snapshot) => void;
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

function inlineText(nodes: Inline[]): string {
  return nodes.map((node) => {
    if (node.t === "text" || node.t === "code") return node.text;
    if ("children" in node) return inlineText(node.children);
    return "";
  }).join("");
}

const normalized = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/** The units an embed shows: all of them, one block, or a heading and its section. */
function embeddedUnits(units: Unit[], source: string, anchor: EmbedAnchor): Unit[] {
  if (anchor.block) {
    const escaped = anchor.block.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`\\^${escaped}\\s*$`);
    const at = units.findIndex((unit) => pattern.test(sliceBytes(source, unit.start, unit.end)));
    return at < 0 ? [] : [units[at]];
  }
  if (!anchor.heading) return units;
  const wanted = normalized(anchor.heading);
  const at = units.findIndex((unit) => unit.kind === "heading" && normalized(inlineText(unit.inline)) === wanted);
  if (at < 0) return [];
  const level = units[at].level;
  const section = [units[at]];
  for (let index = at + 1; index < units.length; index += 1) {
    if (units[index].kind === "heading" && units[index].level <= level) break;
    section.push(units[index]);
  }
  return section;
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
  if (embed) {
    return <WebEmbed embed={embed} load={loadRemote} openUrl={(url) => void host.openUrl(url)} />;
  }
  if (isRemoteSource(src)) {
    const url = safeWebUrl(src, location.origin)?.href;
    if (loadRemote && url) {
      // Remote images load only when the setting is on; no referrer is sent to the site.
      return <img src={url} alt={size.alt} width={size.width} height={size.height} referrerPolicy="no-referrer"
        loading="lazy" className="att-markdown" data-remote-image="" />;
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
  if (!path) return <span className="att-missing">{size.alt || src}</span>;
  if (image === null) return <span className="att-pending">{size.alt}</span>;
  if (image === "missing") return <span className="att-missing">{size.alt || path}</span>;
  return <AttachmentImage host={host} path={path} mime={image.mime} alt={size.alt}
    width={size.width} height={size.height} className="att-markdown" onActivate={() => open(path)} />;
}

/** The read-only units of an embedded note, drawn with the same inline parts as the note itself. */
function EmbeddedBlocks({ units, source, ctx, insideCallout = false }: {
  units: Unit[]; source: string; ctx: PartsContext; insideCallout?: boolean;
}) {
  return <>{units.map((unit, index) => {
    if (unit.kind === "bom" || unit.kind === "frontmatter" || unit.kind === "blank") return null;
    if (unit.kind === "heading") {
      const Tag = `h${Math.min(6, Math.max(1, unit.level))}` as "h1";
      return <Tag key={index} className="embed-heading"><InlineView nodes={unit.inline} ctx={ctx} /></Tag>;
    }
    if (unit.kind === "quote" && calloutSource(sliceBytes(source, unit.start, unit.end))) {
      return <CalloutBlock key={index} raw={sliceBytes(source, unit.start, unit.end)} ctx={ctx} />;
    }
    if (insideCallout && unit.kind === "quote") {
      return <blockquote key={index}><InlineView nodes={unit.inline} ctx={ctx} /></blockquote>;
    }
    if (insideCallout && (unit.kind === "fence" || unit.kind === "rule" || unit.kind === "math_block")) {
      return <BlockBody key={index} unit={unit} content={sliceBytes(source, unit.content_start, unit.content_end)} ctx={ctx} />;
    }
    if (unit.kind === "fence" || unit.kind === "indented_code") {
      return <pre key={index}><code>{sliceBytes(source, unit.start, unit.end)}</code></pre>;
    }
    if (unit.kind === "html") {
      return <div key={index} className="u-html"
        dangerouslySetInnerHTML={{ __html: sanitizeHtmlBlock(sliceBytes(source, unit.content_start, unit.content_end)) }} />;
    }
    return <p key={index} className="embed-line"><InlineView nodes={unit.inline} ctx={ctx} /></p>;
  })}</>;
}

export function CalloutBlock({ raw, ctx }: { raw: string; ctx: PartsContext }) {
  const callout = calloutSource(raw);
  const body = callout?.body;
  const [parsed, setParsed] = useState<{ body: string; units: Unit[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const host = ctx.host;
  useEffect(() => {
    if (!body?.trim()) return;
    let active = true;
    setFailed(false);
    void host.blocks(body).then((units) => { if (active) setParsed({ body, units }); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [body, host]);
  if (!callout) return <pre className="u-raw">{raw}</pre>;
  const defaultTitle = callout.name === "note" ? t("callout.note", "Note") : callout.name;
  const header = <><Icon name="file" /><span>{callout.title || defaultTitle}</span></>;
  const content = parsed && parsed.body === callout.body ? <EmbeddedBlocks units={parsed.units} source={parsed.body} insideCallout
    ctx={{ ...ctx, editBaseProperty: undefined }} /> : failed ? <pre>{body}</pre>
    : body?.trim() ? <p role="status">{t("callout.loading", "Rendering callout…")}</p> : null;
  return callout.folding
    ? <details className="glacier-callout" data-kind={callout.name} open={callout.folding === "open"}>
      <summary>{header}</summary><div>{content}</div>
    </details>
    : <aside className="glacier-callout" data-kind={callout.name}><header>{header}</header><div>{content}</div></aside>;
}

/** `![[Note]]`, `![[Note#Heading]]` and `![[Note#^block]]`: read-only content and an Open link. */
export function NoteEmbed({ host, path, anchor, ctx }: {
  host: NoteHost; path: string; anchor: EmbedAnchor; ctx: PartsContext;
}) {
  const depth = useContext(EmbedDepth);
  const [note, setNote] = useState<{ source: string; units: Unit[] } | "missing" | null>(null);
  useEffect(() => {
    let live = true;
    setNote(null);
    host.readNote(path).then(async (snapshot) => {
      const units = await host.blocks(snapshot.source);
      if (live) setNote({ source: snapshot.source, units });
    }, () => { if (live) setNote("missing"); });
    return () => { live = false; };
  }, [host, path]);
  const open = <button type="button" className="embed-open" onClick={() => ctx.openPath(path)}>Open {path}</button>;
  const depthReached = depth >= MAX_EMBED_DEPTH;
  const shown = note && note !== "missing" ? embeddedUnits(note.units, note.source, anchor) : [];
  const nested = useMemo(() => ({ ...ctx, notePath: path }), [ctx, path]);
  return (
    <article className="embed-note" data-embed-note="" data-embed-path={path} data-embed-depth={depth}
      data-embed-heading={anchor.heading} data-embed-block={anchor.block}>
      <header className="embed-head">{open}<span>{path}</span></header>
      {depthReached ? <p className="diagram-note">Embedding depth limit reached.</p>
        : note === null ? <p className="att-pending">Loading {path}…</p>
          : note === "missing" ? <p className="att-missing">No file named “{path}” yet.</p>
            : shown.length === 0 ? <p className="att-missing">Nothing found in {path}.</p>
              : <div className="embed-body">
                <EmbedDepth.Provider value={depth + 1}>
                  <EmbeddedBlocks units={shown} source={note.source} ctx={nested} />
                </EmbedDepth.Provider>
              </div>}
    </article>
  );
}

/** A `.base` file embedded in a note with the same view and permission checks as the workspace. */
export function BaseEmbed({ host, path, view, ctx }: { host: NoteHost; path: string; view?: string; ctx: PartsContext }) {
  const [found, setFound] = useState<boolean | null>(null);
  const [target, setTarget] = useState<BaseTarget>({ base: path, view: 0 });
  useEffect(() => {
    let live = true;
    setFound(null);
    host.readText(path).then(async () => {
      // `![[Projects.base#Board]]` opens on the view of that name.
      const views = view ? await host.queryBase(path, 0).then((result) => result.views, () => []) : [];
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
        <span>{path.split("/").pop()?.replace(/\.base$/i, "")}</span>
        <button type="button" className="icobtn embed-open" title={path}
          aria-label={t("bases.openNamed", "Open {path}", { path })} onClick={() => ctx.openPath(path)}><Icon name="square" /></button>
      </header>
      {found === null ? <p className="att-pending" role="status">{t("bases.loadingNamed", "Loading {path}…", { path })}</p>
        : found === false ? <p className="att-missing" role="status">{t("bases.missingNamed", "No file named {path} yet.", { path })}</p>
          : <BaseView host={host} target={target.base === path ? target : { base: path, view: 0 }}
            embedded thisPath={ctx.notePath} canWrite={!!ctx.editBaseProperty} applyProperty={ctx.editBaseProperty} refresh={0}
            onOpen={ctx.openPath} onTarget={setTarget} />}
    </article>
  );
}

type FoundEmbed =
  | { path: string; mime: string }
  | { path: string; kind: "note" | "base" | "artifact" | "pdf" | "media" | "sheet"; heading?: string; block?: string; mime?: string }
  | "missing" | "other" | null;

/** An embed (`![[target]]`): an image, drawing, note or base inline; anything else stays a link. */
export function EmbedSpan({ host, from, target, label, width, height, follow, open, editBaseProperty }: {
  host: NoteHost;
  from: string;
  target: string;
  label: string;
  width?: number;
  height?: number;
  follow: (target: string) => void;
  open: (path: string) => void;
  editBaseProperty?: PartsContext["editBaseProperty"];
}) {
  const [found, setFound] = useState<FoundEmbed>(null);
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
        // A bare `.base` name does not get an implicit `.md` from the link
        // resolver; look for the base in the note's folder as Obsidian does.
        if (/\.base$/i.test(target)) {
          const folder = from.split("/").slice(0, -1).join("/");
          for (const candidate of [target, folder && `${folder}/${target}`]) {
            const exists = await host.readText(candidate).then(() => true, () => false);
            if (exists) {
              if (live) setFound({ path: candidate, kind: "base" });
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
        setFound("other");
        return;
      }
      const kind = await host.fileKind(link.path).catch(() => null);
      if (live) setFound(kind?.kind === "image" ? { path: link.path, mime: kind.mime } : "other");
    }, () => {
      if (live) setFound("missing");
    });
    return () => { live = false; };
  }, [host, from, target]);
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "sheet") {
    return <CsvFileEmbed host={host} path={found.path} onStatus={() => {}} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "artifact") {
    return <ArtifactView host={host} path={found.path} selection={{ kind: "file" }} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "pdf") {
    return <PdfEmbed host={host} path={found.path} open={open} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found && found.kind === "media") {
    return <MediaEmbed host={host} path={found.path} mime={found.mime ?? "application/octet-stream"} open={open} />;
  }
  if (found !== null && typeof found === "object" && "kind" in found
    && (found.kind === "note" || found.kind === "base")) {
    const ctx: PartsContext = {
      host, notePath: from,
      settings: { relativeDates: false, loadRemote: false },
      follow, openPath: open,
    };
    return found.kind === "note"
      ? <NoteEmbed host={host} path={found.path} anchor={{ heading: found.heading, block: found.block }} ctx={ctx} />
      : <BaseEmbed host={host} path={found.path} view={target.split("#")[1]?.split("|")[0].trim() || undefined} ctx={{ ...ctx, editBaseProperty }} />;
  }
  if (found !== null && typeof found === "object" && "mime" in found && found.mime === DRAWING) {
    return <DrawingEmbed host={host} path={found.path} label={label} onOpen={() => open(found.path)} />;
  }
  if (found === null) return <span className="att-pending">{label}</span>;
  if (found === "missing") return <span className="att-missing">{target}</span>;
  if (found === "other") {
    return <>!<button type="button" className="wikilink" title={target} onClick={() => follow(target)}>{label}</button></>;
  }
  if (!("mime" in found) || found.mime === undefined) return <span className="att-missing">{target}</span>;
  return <AttachmentImage host={host} path={found.path} mime={found.mime} alt={label} width={width} height={height}
    className="att-embed" onActivate={() => open(found.path)} />;
}

/** A PDF embed (`![[file.pdf]]`): its first page where the platform shows
 * PDFs inline (the browser viewer), else the file card. Clicking opens the
 * file's own view. The bytes come through the host like every attachment. */
export function PdfEmbed({ host, path, open }: {
  host: NoteHost;
  path: string;
  open: (path: string) => void;
}) {
  const { url, error } = useAttachmentUrl(host, path, "application/pdf");
  const name = path.split("/").pop() ?? path;
  if (error) {
    return (
      <span className="att-broken">
        {name} <span className="instruction">{error}</span>{" "}
        <button type="button" className="secondary" onClick={() => open(path)}>
          {t("attachments.openFile", "Open file")}
        </button>
      </span>
    );
  }
  if (!url) return <span className="att-pending">{name}</span>;
  return (
    <span className="att-pdf-embed">
      <iframe className="att-pdf" title={name} src={`${url}#page=1&view=Fit`}
        onClick={(event) => {
          // A click on the embed opens the file view, not the note editor.
          event.stopPropagation();
          open(path);
        }} />
      <button type="button" className="embed-open" onClick={() => open(path)}>
        {t("attachments.openFile", "Open {name}", { name })}
      </button>
    </span>
  );
}

/** An audio/video embed (`![[file.mp3]]`): the platform player where the
 * webview supports the type, else the file card. The embed text is the same
 * everywhere; only the rendering differs. */
export function MediaEmbed({ host, path, mime, open }: {
  host: NoteHost;
  path: string;
  mime: string;
  open: (path: string) => void;
}) {
  const { url, error } = useAttachmentUrl(host, path, mime);
  const name = path.split("/").pop() ?? path;
  const isVideo = mime.startsWith("video/");
  if (error) {
    return (
      <span className="att-broken">
        {name} <span className="instruction">{error}</span>{" "}
        <button type="button" className="secondary" onClick={() => open(path)}>
          {t("attachments.openFile", "Open file")}
        </button>
      </span>
    );
  }
  if (!url) return <span className="att-pending">{name}</span>;
  return isVideo ? (
    <video className="att-media" controls preload="metadata" src={url}
      onClick={(event) => event.stopPropagation()} />
  ) : (
    <audio className="att-media" controls preload="metadata" src={url}
      onClick={(event) => event.stopPropagation()} />
  );
}

/** #26: a reference links down to its definition; the definition links back. */
function FootnoteRef({ id, label }: { id: string; label: string }): ReactNode {
  return (
    <sup className="footnote-ref" data-footnote-ref={id}>
      <a href={`#fn-${id}`} aria-label={`Footnote ${label}`}
        onClick={(event) => {
          event.preventDefault();
          document.getElementById(`fn-${id}`)?.scrollIntoView();
        }}>{label}</a>
    </sup>
  );
}

function FootnoteDef({ id, body }: { id: string; body: string }): ReactNode {
  return (
    <div className="footnote-def" id={`fn-${id}`}>
      <span className="footnote-label">[^{id}]:</span> {body}{" "}
      <a href={`#fnref-${id}`} className="footnote-backref" aria-label="Back to the footnote reference"
        onClick={(event) => {
          event.preventDefault();
          const escaped = typeof CSS !== "undefined" ? CSS.escape(id) : id;
          document.querySelector(`[data-footnote-ref="${escaped}"]`)?.scrollIntoView();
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
    case "field": {
      const date = ctx.settings.relativeDates ? dateLink(node.value) : null;
      return (
        <span className="u-field" title={date ?? undefined}>
          <b>{node.key}</b> {date ? relativeDate(date, new Date()) : node.value}
        </span>
      );
    }
    case "tag": return <span className="u-tag">#{node.tag}</span>;
    case "wikilink": {
      const date = ctx.settings.relativeDates && node.label === node.target ? dateLink(node.target) : null;
      return (
        <button type="button" className={date ? "wikilink date" : "wikilink"} title={node.target}
          onClick={() => void ctx.follow(node.target)}>
          {date ? relativeDate(date, new Date()) : node.label}
        </button>
      );
    }
    case "embed": return (
      <EmbedSpan host={ctx.host} from={ctx.notePath} target={node.target} label={node.label}
        width={node.width} height={node.height} follow={ctx.follow}
        open={ctx.openPath} editBaseProperty={ctx.editBaseProperty} />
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

/** Inline nodes as React elements (today's renderInline). */
export function InlineView({ nodes, ctx }: { nodes: Inline[]; ctx: PartsContext }): ReactNode {
  return nodes.map((node, index) => {
    switch (node.t) {
      case "text": return node.text;
      case "code": return <code key={index}>{node.text}</code>;
      case "strong": return <strong key={index}><InlineView nodes={node.children} ctx={ctx} /></strong>;
      case "em": return <em key={index}><InlineView nodes={node.children} ctx={ctx} /></em>;
      case "del": return <del key={index}><InlineView nodes={node.children} ctx={ctx} /></del>;
      case "mark": return <mark key={index}><InlineView nodes={node.children} ctx={ctx} /></mark>;
      case "link": {
        const href = safeHref(node.href);
        const web = webHref(node.href);
        return href
          ? <a key={index} href={href} target="_blank" rel="noreferrer noopener"
              onClick={web ? (event) => { event.preventDefault(); void ctx.host.openUrl(web); } : undefined}>
              <InlineView nodes={node.children} ctx={ctx} /></a>
          : <span key={index} className="link-local" title={node.href}><InlineView nodes={node.children} ctx={ctx} /></span>;
      }
      case "br":
      case "comment":
      case "field":
      case "tag":
      case "wikilink":
      case "embed":
      case "image":
      case "footnote":
      case "math":
        return <InlineAtomView key={index} node={node} ctx={ctx} />;
    }
  });
}


/**
 * A Markdown table with in-place cell editing (today's `tableCell` logic and the `table` case of `body()`,
 * including FullScreenTable). The cell being edited is local state of this component.
 * `text(start, end)` decodes note bytes. `onCellEdit` writes a cell (today's `editTableCell`).
 */
export function TableGrid({ unit, tableUnits, text, canWrite, ctx, onCellEdit, onCellsEdit, waitForTableWrites, onPlanEdit, onUndo, onRedo }: {
  unit: Unit; text: (start: number, end: number) => string; canWrite: boolean; ctx: PartsContext;
  tableUnits?: Unit[];
  onCellEdit: (unit: Unit, row: number, column: number, value: string) => Promise<void>;
  onCellsEdit: (unit: Unit, cells: { row: number; column: number; value: string }[]) => Promise<void>;
  waitForTableWrites?: () => Promise<void>;
  /** Table structure edits (add or remove a row or column); shown only when given. */
  onStructure?: (unit: Unit, op: TableOp) => void;
  onPlanEdit?: (unit: Unit, edit: TableEdit) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}): ReactNode {
  /** A table cell being edited in place: its table unit's start, row (0 is the header), and column. */
  const [cell, setCellState] = useState<{ start: number; row: number; column: number; draft: string } | null>(null);
  const cellOpen = useRef(false);
  const cellToken = useRef(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [sheetRef, setSheetRef] = useState<{ start: number; hash: string } | null>(null);
  const [sheetVersion, setSheetVersion] = useState(0);
  const [handleMenu, setHandleMenu] = useState<{ kind: "row" | "column"; index: number; x: number; y: number } | null>(null);
  const [contextCell, setContextCell] = useState<{ row: number; column: number } | null>(null);
  const [convert, setConvert] = useState<Unit | null>(null);
  const [noteSuggest, setNoteSuggest] = useState<{ paths: string[]; tags: string[] }>({ paths: [], tags: [] });
  useEffect(() => {
    if (!fullscreen) return;
    let live = true;
    const paths = typeof ctx.host.listPaths === "function" ? ctx.host.listPaths().catch(() => [] as string[]) : Promise.resolve([] as string[]);
    const tags = typeof ctx.host.tagTree === "function"
      ? ctx.host.tagTree().then((tree) => tree.tags.map((tag) => tag.name)).catch(() => [] as string[])
      : Promise.resolve([] as string[]);
    void Promise.all([paths, tags]).then(([paths, tags]) => { if (live) setNoteSuggest({ paths, tags }); });
    return () => { live = false; };
  }, [fullscreen, ctx.host]);
  const setCell = (next: typeof cell) => {
    cellOpen.current = next !== null;
    // A blur from the cell just left must not close the one Tab just opened.
    if (next) cellToken.current += 1;
    setCellState(next);
  };

  /** A table cell: shown formatted, edited in place on click, Enter, or F2. */
  function tableCell(unit: Unit, row: number, column: number, cellData: Cell, width: number, align?: "center" | "right", handle?: ReactNode) {
    const raw = text(cellData.start, cellData.end);
    const Tag = row === 0 ? "th" : "td";
    const editing = cell?.start === unit.start && cell.row === row && cell.column === column;
    const editableCell = canWrite && column < width;
    const name = `Row ${row === 0 ? "header" : row}, column ${column + 1}`;
    if (editing) {
      const opened = cellToken.current;
      const next = (draft: string, key?: "Tab" | "Enter", shift = false) => {
        setCell(null);
        void onCellEdit(unit, row, column, draft);
        if (key) {
          const target = nextInNoteCell(unit.cells.map((line) => line.map((item) => text(item.start, item.end))),
            { row, column }, key, shift);
          if (target && (!target.insertRow || onPlanEdit)) {
            if (target.insertRow) onPlanEdit?.(unit, { op: "insert_row", row: target.row });
            setCell({ start: unit.start, row: target.row, column: target.column, draft: target.draft });
          }
        }
      };
      // The cell itself is the editor: an input here changes the table's column widths.
      return (
        <Tag key={column} style={{ textAlign: align }} {...inPlaceCellEditable(true, canWrite)}
          ref={(node: HTMLTableCellElement | null) => {
            if (node && document.activeElement !== node) node.focus();
          }}
          aria-label={name}
          onBlur={(event: ReactFocusEvent<HTMLTableCellElement>) => { if (cellOpen.current && opened === cellToken.current) next(event.currentTarget.textContent ?? ""); }}
          onKeyDown={(event: ReactKeyboardEvent<HTMLTableCellElement>) => {
            event.stopPropagation();
            if (event.key === "Escape") { event.preventDefault(); setCell(null); }
            if (event.key === "Enter") { event.preventDefault(); next(event.currentTarget.textContent ?? "", "Enter", event.shiftKey); }
            if (event.key === "Tab") {
              event.preventDefault();
              next(event.currentTarget.textContent ?? "", "Tab", event.shiftKey);
            }
          }}>{cell?.draft ?? ""}</Tag>
      );
    }
    return (
      <Tag key={column} style={{ textAlign: align }} data-cell={`${row}:${column}`}
        tabIndex={editableCell ? 0 : undefined} aria-label={editableCell ? `Edit ${name}` : undefined}
        onClick={editableCell ? (event) => {
          if ((event.target as HTMLElement).closest("a, button, summary, details")) return;
          event.stopPropagation();
          setCell({ start: unit.start, row, column, draft: raw });
        } : undefined}
        onKeyDown={editableCell ? (event) => {
          if (onPlanEdit && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
            event.preventDefault();
            setContextCell({ row, column });
            return;
          }
          if (event.key !== "Enter" && event.key !== "F2") return;
          event.preventDefault();
          event.stopPropagation();
          setCell({ start: unit.start, row, column, draft: raw });
        } : undefined}
        onContextMenu={editableCell && onPlanEdit ? (event: ReactMouseEvent<HTMLTableCellElement>) => { event.preventDefault(); setContextCell({ row, column }); } : undefined}>
        {handle}
        <InlineView nodes={cellData.inline} ctx={ctx} />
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

  /** The full-screen grid may grow the Markdown table into empty spreadsheet cells atomically. */
  async function writeGridCells(target: Unit, cells: { row: number; column: number; value: string }[]) {
    const columns = target.cells[0]?.length ?? 0;
    const grows = cells.some((cell) => cell.row >= target.cells.length || cell.column >= columns);
    if (!grows || !ctx.applyPatches || typeof ctx.host.planTableEdit !== "function") return onCellsEdit(target, cells);
    await waitForTableWrites?.();
    const note = await ctx.host.readNote(ctx.notePath);
    const units = await ctx.host.blocks(note.source);
    const current = units.find((candidate) => candidate.kind === "table"
      && (candidate.start === target.start || candidate.hash === target.hash));
    if (!current) throw new Error(t("grid.changed", "The table changed. Review the current cells and try again."));
    const shape = { rows: current.cells.length, columns: current.cells[0]?.length ?? 0 };
    const patch = await planExpandedTable(note.source, { start: current.start, end: current.end }, shape,
      cells.map(({ row, column, value }) => ({ at: { row, column }, value })),
      (source, range, edit) => ctx.host.planTableEdit!(source, range, edit),
      async (source, start) => (await ctx.host.blocks(source)).find((candidate) => candidate.kind === "table" && candidate.start === start)?.cells ?? null);
    if (!patch) return;
    if (!await ctx.applyPatches([patch])) throw new Error("save failed");
  }

  const rows = unit.cells;
  const tables = tableUnits ?? [unit];
  const activeSheet = sheetRef ? tableTabIndex(tables, sheetRef) : tableTabIndex(tables, unit);
  const sheet = activeSheet >= 0 ? tables[activeSheet] : null;
  useEffect(() => {
    if (fullscreen && sheet && sheetRef && (sheet.start !== sheetRef.start || sheet.hash !== sheetRef.hash)) {
      setSheetRef({ start: sheet.start, hash: sheet.hash });
    }
  }, [fullscreen, sheet?.start, sheet?.hash, sheetRef]);
  const head = rows[0] ?? [];
  const align = unit.aligns.map((value) =>
    value === "center" ? "center" as const : value === "right" ? "right" as const : undefined);
  const bodyRows = rows.length - 1;
  /** Opens the structure menu beside its handle, in a fixed layer above the table. */
  function openHandle(kind: "row" | "column", index: number, event: React.MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setHandleMenu({ kind, index, x: Math.max(8, Math.min(rect.left, window.innerWidth - 200)),
      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 180)) });
  }
  function structure(label: string, edit: TableEdit, disabled = false) {
    return <button type="button" role="menuitem" disabled={disabled}
      onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); onPlanEdit?.(unit, edit); setHandleMenu(null); }}>{label}</button>;
  }
  useEffect(() => {
    if (!handleMenu) return;
    const close = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest(".table-handle-menu, .table-handle-trigger")) setHandleMenu(null);
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setHandleMenu(null); };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", key);
    };
  }, [handleMenu]);
  /** A handle on a column: drag to reorder, click for insert/remove. */
  function columnHandle(column: number) {
    return <span className="table-handle table-col-handle">
      <button type="button" className="table-handle-trigger" draggable
        aria-label={t("grid.columnHandle", "Column {number}", { number: column + 1 })}
        title={t("grid.columnHandle", "Column {number}", { number: column + 1 })}
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); openHandle("column", column, event); }}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-frostflake-table-column", String(column));
        }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-table-column")) event.preventDefault(); }}
        onDrop={(event) => {
          const from = Number(event.dataTransfer.getData("application/x-frostflake-table-column"));
          if (!Number.isInteger(from)) return;
          event.preventDefault();
          event.stopPropagation();
          if (from !== column) onPlanEdit?.(unit, { op: "move_column", from, to: column });
        }}>⋮</button>
    </span>;
  }
  /** A handle on a body row: drag to reorder, click for insert/remove. */
  function rowHandle(row: number) {
    return <span className="table-handle table-row-handle">
      <button type="button" className="table-handle-trigger" draggable
        aria-label={t("grid.rowHandle", "Row {number}", { number: row })}
        title={t("grid.rowHandle", "Row {number}", { number: row })}
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); openHandle("row", row, event); }}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-frostflake-table-row", String(row));
        }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-table-row")) event.preventDefault(); }}
        onDrop={(event) => {
          const from = Number(event.dataTransfer.getData("application/x-frostflake-table-row"));
          if (!Number.isInteger(from)) return;
          event.preventDefault();
          event.stopPropagation();
          if (from !== row) onPlanEdit?.(unit, { op: "move_row", from, to: row });
        }}>⋮</button>
    </span>;
  }
  const withHandles = canWrite && !!onPlanEdit;
  return (
    <div className="note-table">
      <div className="table-tools">
        {canWrite && <button type="button" className="icobtn table-formula-open" data-add-formula
          aria-label={t("grid.addFormula", "Add formula")} title={t("grid.addFormula", "Add formula")}
          onClick={() => setConvert(unit)}><Icon name="code" /></button>}
        <button type="button" className="icobtn table-grid-open" aria-label={t("grid.fullScreen", "Full screen")}
          title={t("grid.fullScreen", "Full screen")} onClick={() => {
            setSheetRef({ start: unit.start, hash: unit.hash }); setFullscreen(true);
          }}><Icon name="table" /></button>
      </div>
      {canWrite && onPlanEdit && contextCell && <div className="table-context-actions" role="group" aria-label={t("grid.actions", "Cell actions")}>
        <button type="button" className="secondary" autoFocus onClick={() => {
          onPlanEdit(unit, { op: "insert_row", row: Math.max(1, contextCell.row) }); setContextCell(null);
        }}>{t("grid.rowAbove", "Insert row above")}</button>
        <button type="button" className="secondary" onClick={() => {
          onPlanEdit(unit, { op: "insert_row", row: contextCell.row + 1 }); setContextCell(null);
        }}>{t("grid.rowBelow", "Insert row below")}</button>
        {([["left", 0], ["right", 1]] as const).map(([side, shift]) => <button key={side} type="button" className="secondary"
          onClick={() => { onPlanEdit(unit, { op: "insert_column", column: contextCell.column + shift }); setContextCell(null); }}>
          {side === "left" ? t("grid.columnLeft", "Insert column left") : t("grid.columnRight", "Insert column right")}
        </button>)}
        <button type="button" className="secondary" disabled={contextCell.row === 0} onClick={() => {
          onPlanEdit(unit, { op: "delete_row", row: contextCell.row }); setContextCell(null);
        }}>{t("grid.removeRow", "Remove row")}</button>
        <button type="button" className="secondary" disabled={head.length < 2} onClick={() => {
          onPlanEdit(unit, { op: "delete_column", column: contextCell.column }); setContextCell(null);
        }}>{t("grid.removeColumn", "Remove column")}</button>
        {([[-1, "grid.moveRowUp", "Move row up"], [1, "grid.moveRowDown", "Move row down"]] as const).map(([step, key, label]) =>
          <button key={key} type="button" className="secondary"
            disabled={contextCell.row === 0 || contextCell.row + step < 1 || contextCell.row + step >= rows.length}
            onClick={() => { onPlanEdit(unit, { op: "move_row", from: contextCell.row, to: contextCell.row + step }); setContextCell(null); }}>
            {t(key, label)}</button>)}
        {([[-1, "grid.moveColumnLeft", "Move column left"], [1, "grid.moveColumnRight", "Move column right"]] as const).map(([step, key, label]) =>
          <button key={key} type="button" className="secondary"
            disabled={contextCell.column + step < 0 || contextCell.column + step >= head.length}
            onClick={() => { onPlanEdit(unit, { op: "move_column", from: contextCell.column, to: contextCell.column + step }); setContextCell(null); }}>
            {t(key, label)}</button>)}
        <label>{t("grid.alignment", "Column alignment")}
          <select aria-label={t("grid.alignment", "Column alignment")} value="" onChange={(event) => {
            const alignment = event.currentTarget.value as "none" | "left" | "center" | "right";
            onPlanEdit(unit, { op: "set_alignment", column: contextCell.column, alignment }); setContextCell(null);
          }}>
            <option value="" disabled>{t("grid.alignment", "Column alignment")}</option>
            <option value="none">{t("grid.unsetAlignment", "Default")}</option>
            <option value="left">{t("grid.left", "Left")}</option>
            <option value="center">{t("grid.center", "Center")}</option>
            <option value="right">{t("grid.right", "Right")}</option>
          </select>
        </label>
        <button type="button" className="secondary" onClick={() => setContextCell(null)}>{t("common.cancel", "Cancel")}</button>
      </div>}
      {convert && <div className="banner" role="dialog" aria-label="Convert table">
        <p>Formulas need a CSV table. Convert this table?</p>
        <button type="button" className="secondary" data-convert-block
          onClick={() => void convertTable(convert, "block")}>Convert to a CSV block in this note</button>
        <button type="button" className="secondary" data-convert-file
          onClick={() => void convertTable(convert, "file")}>Save as a CSV file in attachments</button>
        <button type="button" className="secondary" onClick={() => setConvert(null)}>Cancel</button>
      </div>}
      <div className="u-table">
        <table>
          <thead><tr>
            {withHandles && <th className="table-corner" aria-hidden="true" />}
            {head.map((cell, i) => tableCell(unit, 0, i, cell, head.length, align[i], withHandles ? columnHandle(i) : undefined))}
          </tr></thead>
          <tbody>
            {rows.slice(1).map((row, r) => (
              <tr key={r}>
                {withHandles && <th className="table-row-head">{rowHandle(r + 1)}</th>}
                {row.map((cell, i) => tableCell(unit, r + 1, i, cell, head.length, align[i]))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {withHandles && <div className="table-edge-actions">
        <button type="button" className="table-edge-add" aria-label={t("grid.addRow", "Add row")}
          title={t("grid.addRow", "Add row")} onClick={() => onPlanEdit?.(unit, { op: "insert_row", row: rows.length })}>+</button>
        <button type="button" className="table-edge-add" aria-label={t("grid.addColumn", "Add column")}
          title={t("grid.addColumn", "Add column")} onClick={() => onPlanEdit?.(unit, { op: "insert_column", column: head.length })}>+</button>
        <button type="button" className="table-edge-add" aria-label={t("grid.removeRow", "Remove row")}
          title={t("grid.removeRow", "Remove row")} disabled={bodyRows <= 0}
          onClick={() => onPlanEdit?.(unit, { op: "delete_row", row: rows.length - 1 })}>−</button>
        <button type="button" className="table-edge-add" aria-label={t("grid.removeColumn", "Remove column")}
          title={t("grid.removeColumn", "Remove column")} disabled={head.length <= 1}
          onClick={() => onPlanEdit?.(unit, { op: "delete_column", column: head.length - 1 })}>−</button>
      </div>}
      {handleMenu && (
        <div className="table-handle-menu floating" role="menu"
          style={{ left: handleMenu.x, top: handleMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}>
          {handleMenu.kind === "row" ? <>
            {structure(t("grid.insertRowAbove", "Insert row above"), { op: "insert_row", row: handleMenu.index })}
            {structure(t("grid.insertRowBelow", "Insert row below"), { op: "insert_row", row: handleMenu.index + 1 })}
            {structure(t("grid.deleteRow", "Delete row"), { op: "delete_row", row: handleMenu.index }, bodyRows <= 1)}
            {structure(t("grid.moveRowUp", "Move row up"), { op: "move_row", from: handleMenu.index, to: handleMenu.index - 1 }, handleMenu.index <= 1)}
            {structure(t("grid.moveRowDown", "Move row down"), { op: "move_row", from: handleMenu.index, to: handleMenu.index + 1 }, handleMenu.index >= rows.length - 1)}
          </> : <>
            {structure(t("grid.insertColumnLeft", "Insert column left"), { op: "insert_column", column: handleMenu.index })}
            {structure(t("grid.insertColumnRight", "Insert column right"), { op: "insert_column", column: handleMenu.index + 1 })}
            {structure(t("grid.deleteColumn", "Delete column"), { op: "delete_column", column: handleMenu.index }, head.length <= 1)}
            {structure(t("grid.moveColumnLeft", "Move column left"), { op: "move_column", from: handleMenu.index, to: handleMenu.index - 1 }, handleMenu.index === 0)}
            {structure(t("grid.moveColumnRight", "Move column right"), { op: "move_column", from: handleMenu.index, to: handleMenu.index + 1 }, handleMenu.index >= head.length - 1)}
            <label>{t("grid.alignment", "Column alignment")}
              <select aria-label={t("grid.alignment", "Column alignment")} value="" onChange={(event) => {
                const alignment = event.currentTarget.value as "none" | "left" | "center" | "right";
                onPlanEdit?.(unit, { op: "set_alignment", column: handleMenu.index, alignment });
                setHandleMenu(null);
              }}>
                <option value="" disabled>{t("grid.alignment", "Column alignment")}</option>
                <option value="none">{t("grid.unsetAlignment", "Default")}</option>
                <option value="left">{t("grid.left", "Left")}</option>
                <option value="center">{t("grid.center", "Center")}</option>
                <option value="right">{t("grid.right", "Right")}</option>
              </select>
            </label>
          </>}
        </div>
      )}
      {fullscreen && <FullScreen title={t("grid.table", "Table")} onClose={() => setFullscreen(false)} edgeToEdge>
        <Suspense fallback={<p role="status">{t("grid.loading", "Loading table…")}</p>}>
        {sheet ? <MarkdownGrid key={sheetVersion} rows={sheet.cells.map((row) => row.map((cell) => text(cell.start, cell.end)))}
          markdown={text(sheet.start, sheet.end)} canWrite={canWrite}
          sheets={tables.map((table, index) => ({ label: table.cells[0]?.map((cell) => text(cell.start, cell.end).trim()).filter(Boolean).join(" · ")
            || t("grid.tableNumber", "Table {number}", { number: index + 1 }) }))}
          activeSheet={activeSheet} onSheetChange={(index) => {
            const target = tables[index];
            if (target) { setSheetRef({ start: target.start, hash: target.hash }); setSheetVersion((value) => value + 1); }
          }}
          waitForWrites={waitForTableWrites}
          notePaths={noteSuggest.paths} tags={noteSuggest.tags}
          onFormula={canWrite ? () => { setFullscreen(false); setConvert(sheet); } : undefined}
          render={({ row, column }) => <InlineView nodes={sheet.cells[row]?.[column]?.inline ?? []} ctx={ctx} />}
          edit={({ row, column }, value) => writeGridCells(sheet, [{ row, column, value }])}
          verifyEdits={async (cells) => {
            const note = await ctx.host.readNote(ctx.notePath);
            const units = await ctx.host.blocks(note.source);
            const current = units.find((candidate) => candidate.kind === "table" && candidate.start === sheet.start);
            return cells.every(({ at, value }) => {
              const target = current?.cells[at.row]?.[at.column];
              return !!target && sliceBytes(note.source, target.start, target.end) === value;
            });
          }}
          editCells={(cells) => writeGridCells(sheet, cells.map(({ at, value }) => ({ ...at, value })))}
          plan={onPlanEdit && ((edit) => onPlanEdit(sheet, edit))}
          undo={onUndo} redo={onRedo}
          exportXlsx={ctx.host.exportXlsx && ((name, rows) => ctx.host.exportXlsx!(name, rows))} />
          : <p role="alert">{t("grid.tableMoved", "This table changed or moved. Close the grid and open it again.")}</p>}
        </Suspense>
      </FullScreen>}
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
      const closed = lines.length > 1 && /^\s*(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1]);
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
        return <CsvFenceView host={ctx.host} notePath={ctx.notePath} unitStart={unit.start} onStatus={() => {}}
          onConverted={ctx.onConverted} />;
      }
      if (kind === "tasks") return <TaskQueryBlock host={ctx.host} source={code} refresh={ctx.taskRefresh}
        open={(task) => ctx.openPath(task.path, { byte: task.start_byte })} />;
      if (kind === "base") {
        const path = code.trim().split("\n")[0]?.trim() ?? "";
        return path
          ? <BaseEmbed host={ctx.host} path={path} ctx={ctx} />
          : <figure className="u-code"><figcaption>base</figcaption>
            <p className="diagram-note">Name a .base file inside the fence.</p></figure>;
      }
      return <CodeBlock code={code} info={info} />;
    }
    case "indented_code":
      return <CodeBlock code={content.replace(/^( {4}|\t)/gm, "")} info="" />;
    case "footnote_definition": {
      const definition = footnoteDefinition(content);
      return definition
        ? <FootnoteDef id={definition.id} body={definition.body} />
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
        return <WebEmbed embed={result.embed} load={ctx.settings.loadRemote}
          openUrl={(url) => void ctx.host.openUrl(url)} />;
      }
      if (result && "refused" in result) {
        return (
          <>
            <p className="diagram-note">This embed's address is not allowed: {result.refused}</p>
            <pre className="u-raw">{content}</pre>
          </>
        );
      }
      return <div className="u-html" dangerouslySetInnerHTML={{ __html: sanitizeHtmlBlock(content) }} />;
    }
    case "reference":
      return <pre className="u-raw">{content}</pre>;
    default:
      return null;
  }
}
