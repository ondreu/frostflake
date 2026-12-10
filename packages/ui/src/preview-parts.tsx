import { useEffect, useRef, useState, type ReactNode } from "react";
import { MermaidDiagram } from "./mermaid-view";
import { ArtefactFrame } from "./artefact-view";
import { FullScreen } from "./fullscreen";
import { AttachmentImage } from "./attachments";
import { hasScheme, imageSrcToVaultPath, isImageName, isRemoteSource } from "./attachment-paths";
import type { FileKind, NoteHost } from "./host";
import type { TableOp } from "./edit-map";
import { dateLink, relativeDate, safeHref, type Cell, type Inline, type Unit } from "./units";
import { markdownImageEmbed, safeWebUrl, iframeEmbed } from "./web-embed-url";
import { WebEmbed } from "./web-embed";
import { DrawingEmbed } from "./drawing-embed";
import { isDrawingPath } from "./drawing-model";

/** The `found.mime` of a drawing embed (its file is not an image). */
const DRAWING = "drawing";

/** What the parts need from the note view. */
export type PartsContext = {
  host: NoteHost;
  notePath: string;
  settings: { relativeDates: boolean; loadRemote: boolean };
  /** Follows a wikilink (Preview's `follow`). */
  follow: (target: string) => void;
  openPath: (path: string) => void;
};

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
  if (embed) {
    return <WebEmbed embed={embed} load={loadRemote} openUrl={(url) => void host.openUrl(url)} />;
  }
  if (isRemoteSource(src)) {
    const url = safeWebUrl(src, location.origin)?.href;
    if (loadRemote && url) {
      // Remote images load only when the setting is on; no referrer is sent to the site.
      return <img src={url} alt={alt} referrerPolicy="no-referrer" loading="lazy" className="att-markdown"
        data-remote-image="" />;
    }
    // Off: the link opens the address in a new tab, and the image is never fetched.
    const href = safeHref(src);
    return (
      <span className="att-remote">
        {alt}
        {href && <>{" "}<a href={href} target="_blank" rel="noreferrer noopener">{alt || href}</a></>}
      </span>
    );
  }
  if (hasScheme(src)) return <span className="link-local">{alt}</span>;
  if (!path) return <span className="att-missing">{alt || src}</span>;
  if (image === null) return <span className="att-pending">{alt}</span>;
  if (image === "missing") return <span className="att-missing">{alt || path}</span>;
  return <AttachmentImage host={host} path={path} mime={image.mime} alt={alt}
    className="att-markdown" onActivate={() => open(path)} />;
}

/** An embed (`![[target]]`): an image or a drawing's preview shown inline; anything else as the link it was before. */
export function EmbedSpan({ host, from, target, label, width, height, follow, open }: {
  host: NoteHost;
  from: string;
  target: string;
  label: string;
  width?: number;
  height?: number;
  follow: (target: string) => void;
  open: (path: string) => void;
}) {
  const [found, setFound] = useState<{ path: string; mime: string } | "missing" | "other" | null>(null);
  useEffect(() => {
    let live = true;
    setFound(null);
    host.resolveLink(from, target).then(async (link) => {
      if (!live) return;
      if (link && isDrawingPath(link.path)) return setFound({ path: link.path, mime: DRAWING });
      if (!link && /\.excalidraw$/i.test(target)) {
        // Obsidian links `![[Name.excalidraw]]` to `Name.excalidraw.md`.
        const drawing = await host.resolveLink(from, `${target}.md`).catch(() => null);
        if (live) setFound(drawing && isDrawingPath(drawing.path) ? { path: drawing.path, mime: DRAWING } : "missing");
        return;
      }
      if (!link) {
        setFound("missing");
        return;
      }
      if (!isImageName(link.path)) {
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
  if (found !== null && found !== "missing" && found !== "other" && found.mime === DRAWING) {
    return <DrawingEmbed host={host} path={found.path} label={label} onOpen={() => open(found.path)} />;
  }
  if (found === null) return <span className="att-pending">{label}</span>;
  if (found === "missing") return <span className="att-missing">{target}</span>;
  if (found === "other") {
    return <>!<button type="button" className="wikilink" title={target} onClick={() => follow(target)}>{label}</button></>;
  }
  return <AttachmentImage host={host} path={found.path} mime={found.mime} alt={label} width={width} height={height}
    className="att-embed" onActivate={() => open(found.path)} />;
}

/**
 * A Markdown table's Full screen view: a scrollable grid with a sticky header
 * row, styled like the CSV grid (`sheet.tsx`). READ-ONLY for now: cells are
 * not editable here. Editing waits for the syntax tree, which will give each
 * cell's exact range for a cell patch.
 */
export function FullScreenTable({ head, rows, align, render, tools }: {
  head: Cell[];
  rows: Cell[][];
  align: ("center" | "right" | undefined)[];
  render: (cell: Cell) => ReactNode;
  /** Buttons shown before "Full screen" (table structure edits). */
  tools?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="table-tools">
        {tools}
        <button type="button" className="secondary" onClick={() => setOpen(true)}>Full screen</button>
      </div>
      {open && (
        <FullScreen title="Table" onClose={() => setOpen(false)}>
          <div className="base-scroll fullscreen-table">
            <table className="base-grid" role="grid" aria-label="Table" aria-readonly="true">
              <thead>
                <tr>{head.map((cell, i) => <th key={i} scope="col" style={{ textAlign: align[i] }}>{render(cell)}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((row, r) => (
                  <tr key={r}>
                    {head.map((_, i) => <td key={i} style={{ textAlign: align[i] }}>{render(row[i] ?? "")}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </FullScreen>
      )}
    </>
  );
}

/** One inline atom (wikilink, embed, image, tag, field, comment, br) exactly as InlineView renders it. */
export function InlineAtomView({ node, ctx }: { node: Inline; ctx: PartsContext }): ReactNode {
  switch (node.t) {
    case "br": return <br />;
    case "comment": return <span className="u-comment" title="Comment">%% {node.text} %%</span>;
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
        open={ctx.openPath} />
    );
    case "image": return (
      <MarkdownImage host={ctx.host} from={ctx.notePath} src={node.src} alt={node.alt}
        open={ctx.openPath} loadRemote={ctx.settings.loadRemote} />
    );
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
        return href
          ? <a key={index} href={href} target="_blank" rel="noreferrer noopener"><InlineView nodes={node.children} ctx={ctx} /></a>
          : <span key={index} className="link-local" title={node.href}><InlineView nodes={node.children} ctx={ctx} /></span>;
      }
      case "br":
      case "comment":
      case "field":
      case "tag":
      case "wikilink":
      case "embed":
      case "image":
        return <InlineAtomView key={index} node={node} ctx={ctx} />;
    }
  });
}


/**
 * A Markdown table with in-place cell editing (today's `tableCell` logic and the `table` case of `body()`,
 * including FullScreenTable). The cell being edited is local state of this component.
 * `text(start, end)` decodes note bytes. `onCellEdit` writes a cell (today's `editTableCell`).
 */
export function TableGrid({ unit, text, canWrite, ctx, onCellEdit, onStructure }: {
  unit: Unit; text: (start: number, end: number) => string; canWrite: boolean; ctx: PartsContext;
  onCellEdit: (unit: Unit, row: number, column: number, value: string) => Promise<void>;
  /** Table structure edits (add or remove a row or column); shown only when given. */
  onStructure?: (unit: Unit, op: TableOp) => void;
}): ReactNode {
  /** A table cell being edited in place: its table unit's start, row (0 is the header), and column. */
  const [cell, setCellState] = useState<{ start: number; row: number; column: number; draft: string } | null>(null);
  const cellOpen = useRef(false);
  const setCell = (next: typeof cell) => {
    cellOpen.current = next !== null;
    setCellState(next);
  };

  /** A table cell: shown formatted, edited in place on click, Enter, or F2. */
  function tableCell(unit: Unit, row: number, column: number, cellData: Cell, width: number, align?: "center" | "right") {
    const raw = text(cellData.start, cellData.end);
    const Tag = row === 0 ? "th" : "td";
    const editing = cell?.start === unit.start && cell.row === row && cell.column === column;
    const editableCell = canWrite && column < width;
    const name = `Row ${row === 0 ? "header" : row}, column ${column + 1}`;
    if (editing) {
      const next = (draft: string, step: number) => {
        setCell(null);
        void onCellEdit(unit, row, column, draft);
        if (step) {
          const index = row * width + column + step;
          if (index >= 0) setCell({ start: unit.start, row: Math.floor(index / width), column: index % width, draft: "" });
        }
      };
      return (
        <Tag key={column} style={{ textAlign: align }}>
          <input className="cell-input" aria-label={name} autoFocus defaultValue={raw}
            onBlur={(event) => { if (cellOpen.current) next(event.currentTarget.value, 0); }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") { event.preventDefault(); setCell(null); }
              if (event.key === "Enter") { event.preventDefault(); next(event.currentTarget.value, 0); }
              if (event.key === "Tab") { event.preventDefault(); next(event.currentTarget.value, event.shiftKey ? -1 : 1); }
            }} />
        </Tag>
      );
    }
    return (
      <Tag key={column} style={{ textAlign: align }} data-cell={`${row}:${column}`}
        tabIndex={editableCell ? 0 : undefined} aria-label={editableCell ? `Edit ${name}` : undefined}
        onClick={editableCell ? (event) => {
          if ((event.target as HTMLElement).closest("a, button")) return;
          event.stopPropagation();
          setCell({ start: unit.start, row, column, draft: raw });
        } : undefined}
        onKeyDown={editableCell ? (event) => {
          if (event.key !== "Enter" && event.key !== "F2") return;
          event.preventDefault();
          event.stopPropagation();
          setCell({ start: unit.start, row, column, draft: raw });
        } : undefined}>
        <InlineView nodes={cellData.inline} ctx={ctx} />
      </Tag>
    );
  }

  const rows = unit.cells;
  const head = rows[0] ?? [];
  const align = unit.aligns.map((value) =>
    value === "center" ? "center" as const : value === "right" ? "right" as const : undefined);
  const bodyRows = rows.length - 1;
  const tools = canWrite && onStructure ? (
    <>
      <button type="button" className="secondary" onClick={() => onStructure(unit, { kind: "addRow" })}>Add row</button>
      <button type="button" className="secondary" onClick={() => onStructure(unit, { kind: "addColumn" })}>Add column</button>
      {bodyRows > 0 && (
        <button type="button" className="secondary" onClick={() => onStructure(unit, { kind: "removeRow", row: rows.length - 1 })}>
          Remove row
        </button>
      )}
      {head.length > 1 && (
        <button type="button" className="secondary"
          onClick={() => onStructure(unit, { kind: "removeColumn", column: head.length - 1 })}>
          Remove column
        </button>
      )}
    </>
  ) : undefined;
  return (
    <>
      <div className="u-table">
        <table>
          <thead><tr>{head.map((cell, i) => tableCell(unit, 0, i, cell, head.length, align[i]))}</tr></thead>
          <tbody>
            {rows.slice(1).map((row, r) => (
              <tr key={r}>{row.map((cell, i) => tableCell(unit, r + 1, i, cell, head.length, align[i]))}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <FullScreenTable head={head} rows={rows.slice(1)} align={align} tools={tools}
        render={(cell) => <InlineView nodes={cell.inline} ctx={ctx} />} />
    </>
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
      if (/^mermaid\b/i.test(info)) return <MermaidDiagram code={code} id={String(unit.start)} />;
      if (/^artefact\b/i.test(info)) return <ArtefactFrame html={code} id={String(unit.start)} />;
      return (
        <figure className="u-code">
          {info && <figcaption>{info}</figcaption>}
          <pre><code>{code}</code></pre>
        </figure>
      );
    }
    case "indented_code":
      return <figure className="u-code"><pre><code>{content.replace(/^( {4}|\t)/gm, "")}</code></pre></figure>;
    case "rule":
      return <hr />;
    case "html": {
      // A raw HTML block that is exactly one iframe shows as a web embed; anything else stays text.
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
      return <pre className="u-raw">{content}</pre>;
    }
    case "reference":
      return <pre className="u-raw">{content}</pre>;
    default:
      return null;
  }
}
