import { Fragment, memo, useMemo, type CSSProperties, type ReactNode } from "react";
import type { NoteHost, Unit } from "./host";
import { calloutSource } from "./callouts";
import { iframeEmbed, markdownImageEmbed, type WebEmbedSpec } from "./web-embed-url";
import { fenceKind, artifactFence } from "./fence-info";
import { Icon } from "./icons";
import { t } from "./i18n";
import { MathSpan } from "./math";
import { MermaidDiagram } from "./mermaid-view";
import { asksForPage } from "./pdf-options";
import { cellInline } from "./note-parts";
import { BlockBody, CalloutBlock, InlineView, type PartsContext } from "./preview-parts";
import { PrintContext } from "./print-context";
import { sanitizeHtmlBlock } from "./sanitized-html";
import { StatusMark, TaskChips } from "./task-parts";
import { isCancelled, isDone, plainTitle, statusInfo, statusOf } from "./tasks-model";
import { headingInline, headingLevel, displayMarkers, footnoteDefinition, mathBlockOf, sliceBytes, visible, type Inline } from "./units";

// A note as one long column for paper: the same parts that draw it in the app,
// with nothing to press, fold or scroll. Its pages are cut in pdf-measure.ts.

/** Blocks of a document, each with a name that stays while its text does. */
export type Piece = { key: string; units: Unit[]; heading?: { level: number; text: string } };

const HIDDEN = new Set(["bom", "frontmatter", "blank", "reference"]);
const words = (nodes: Inline[]): string => nodes.map((node) => "children" in node ? words(node.children)
  : node.t === "text" || node.t === "code" || node.t === "glyph" ? node.text : node.t === "wikilink" ? node.label : node.t === "math" ? node.tex : node.t === "br" ? " " : "").join("");

export function piecesOf(units: Unit[], source: string): { pieces: Piece[]; breaks: string[] } {
  const seen = new Map<string, number>(), pieces: Piece[] = [], breaks: string[] = [];
  let pending: string | null = null;
  for (const unit of units) {
    if (HIDDEN.has(unit.kind) || (unit.kind === "paragraph" && !unit.inline.some((node) => node.t !== "comment"))) continue;
    if (unit.kind === "html" && asksForPage(sliceBytes(source, unit.content_start, unit.content_end))) { pending = `${pieces.length}`; continue; }
    const nth = seen.get(unit.hash) ?? 0;
    seen.set(unit.hash, nth + 1);
    const key = `${unit.hash.slice(0, 16)}.${nth}`;
    if (pending !== null) { breaks.push(key); pending = null; }
    const level = headingLevel(unit);
    pieces.push({ key, units: [unit], ...(level && { heading: { level, text: words(headingInline(unit)).trim() } }) });
  }
  return { pieces, breaks };
}

/** What stands for a thing paper cannot show: its name, and its address where it has one. */
function Card({ icon, title, detail, href }: { icon: "play" | "file"; title: string; detail: string; href?: string }) {
  const name = <b>{title}</b>;
  return <div className="pdf-card pdf-whole"><Icon name={icon === "play" ? "external" : "file"} /><span>{href ? <a href={href}>{name}</a> : name}<small>{detail}</small></span></div>;
}

const webCard = ({ provider, title, host, open }: WebEmbedSpec) =>
  <Card icon="play" title={title || (provider === "youtube" ? "YouTube" : provider === "x" ? "X" : host)} detail={open} href={open} />;

/** Web pages in a note are cards; everything else in a line is drawn as in the note. */
function Words({ nodes, ctx }: { nodes: Inline[]; ctx: PartsContext }): ReactNode {
  return nodes.map((node, index) => {
    const web = node.t === "image" ? markdownImageEmbed(node.src, location.origin) : null;
    if (web) return <Fragment key={index}>{webCard(web)}</Fragment>;
    return <InlineView key={index} nodes={[node]} ctx={ctx} />;
  });
}

/** The dot or number of a list item, and how deep it stands. */
type Place = { marker: string; depth: number };

function Block({ unit, place: { marker, depth }, source, ctx }: { unit: Unit; place: Place; source: string; ctx: PartsContext }): ReactNode {
  const content = visible(sliceBytes(source, unit.content_start, unit.content_end));
  if (unit.kind === "heading") {
    const Tag = `h${Math.min(6, Math.max(1, unit.level))}` as "h1";
    return <Tag><InlineView nodes={unit.inline} ctx={ctx} /></Tag>;
  }
  if (unit.kind === "list_item" || unit.kind === "list_paragraph") {
    const Title = unit.listHeading ? `h${unit.listHeading}` as "h1" : "div";
    const task = unit.vaultTask, mark = unit.task?.mark ?? null, status = task?.status ?? statusOf(mark ?? " ");
    const done = task ? isDone(task) || isCancelled(task) : mark !== null && /[xX-]/.test(mark);
    return <div className="pdf-item" style={{ "--depth": depth } as CSSProperties}>
      {unit.kind === "list_paragraph" ? <span className="pdf-marker" /> : task || mark !== null
        ? <span className="pdf-marker" role="img" aria-label={statusInfo(status).label}><StatusMark status={status} object={task?.object} /></span>
        : <span className={unit.ordered ? "pdf-marker number" : "pdf-marker"}>{marker}</span>}
      <Title className={done ? "pdf-item-text done" : "pdf-item-text"}>{task ? <>
        <span>{unit.titleInline ? <InlineView nodes={unit.titleInline} ctx={ctx} /> : plainTitle(task)}</span> <span className="tchips"><TaskChips task={task} /></span></>
        : <Words nodes={headingInline(unit)} ctx={ctx} />}</Title>
    </div>;
  }
  if (unit.kind === "quote") {
    const raw = sliceBytes(source, unit.start, unit.end).trimEnd();
    return calloutSource(raw) ? <CalloutBlock raw={raw} ctx={ctx} />
      : <blockquote><Words nodes={unit.inline} ctx={ctx} /></blockquote>;
  }
  if (unit.kind === "table") {
    const [head = [], ...rows] = unit.cells;
    const row = (cells: Unit["cells"][number], Tag: "th" | "td") => head.map((_, column) => <Tag key={column} style={{ textAlign: unit.aligns[column] ?? undefined }}>
      {cells[column] && <InlineView nodes={cellInline(cells[column].inline)} ctx={ctx} />}</Tag>);
    return <div className="pdf-table"><table><thead><tr>{row(head, "th")}</tr></thead>
      <tbody>{rows.map((cells, index) => <tr key={index}>{row(cells, "td")}</tr>)}</tbody></table></div>;
  }
  if (unit.kind === "html") {
    const frame = iframeEmbed(content, location.origin);
    if (frame) return "embed" in frame ? webCard(frame.embed) : null;
    return <div className="u-html" dangerouslySetInnerHTML={{ __html: listed(sanitizeHtmlBlock(content)) }} />;
  }
  if (unit.kind === "footnote_definition" || unit.kind === "paragraph") {
    const note = footnoteDefinition(content);
    if (note) return <div className="footnote-def" id={`fn-${note.id}`}><a href={`#fnref-${note.id}`} className="footnote-label">{note.id}</a><span>{note.body}</span></div>;
  }
  if (unit.kind === "fence") {
    const info = content.split("\n")[0].replace(/^\s*(`{3,}|~{3,})/, "").trim(), kind = fenceKind(info);
    if (kind === "mermaid") return <MermaidDiagram code={fenceText(content)} id={`pdf-${unit.start}`} />;
    // A small program has no picture on paper.
    if (kind === "artifact" && artifactFence(info)?.type !== "math") return <Card icon="file" title={artifactFence(info)?.title ?? t("pdf.artifact", "Interactive page")} detail={t("pdf.inNote", "Open the note to use it.")} />;
  }
  if (["fence", "indented_code", "math_block", "rule", "footnote_definition"].includes(unit.kind)) return <BlockBody unit={unit} content={content} ctx={ctx} />;
  const tex = unit.kind === "paragraph" ? mathBlockOf(content) : null;
  if (tex) return <MathSpan tex={tex} display />;
  return <div className="pdf-p"><Words nodes={unit.inline} ctx={ctx} /></div>;
}

function fenceText(content: string): string {
  const lines = content.split("\n");
  return lines.slice(1, /^\s*(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1]) ? -1 : undefined).join("\n");
}

/** The dots and numbers of an HTML list as words, which can be written to a page. */
function listed(html: string): string {
  const root = new DOMParser().parseFromString(html, "text/html").body;
  for (const item of root.querySelectorAll("li")) {
    const list = item.parentElement!, mark = root.ownerDocument.createElement("span");
    mark.className = "pdf-marker";
    mark.textContent = list.nodeName === "OL" ? `${[...list.children].indexOf(item) + (Number(list.getAttribute("start")) || 1)}.` : "•";
    item.prepend(mark);
  }
  return root.innerHTML;
}

function placesOf(units: Unit[], source: string): Place[] {
  const markers = displayMarkers(units, units.map((unit) => /^\s*(\d+[.)]|[-*+])/.exec(sliceBytes(source, unit.start, unit.content_start))?.[1] ?? "-"));
  // Notes are indented by two, three or four spaces: only what is under what counts.
  let open: number[] = [];
  return units.map(({ kind, level }, index) => {
    if (kind === "list_item") open = [...open.filter((each) => each < level), level];
    else if (kind !== "list_paragraph") open = [];
    return { marker: markers[index], depth: Math.min(Math.max(0, open.length - 1), 8) };
  });
}

/** Blocks inside a callout or a note shown in this one. */
function Inner({ units, source, ctx }: { units: Unit[]; source: string; ctx: PartsContext }) {
  const places = useMemo(() => placesOf(units, source), [units, source]);
  return <>{units.map((unit, index) => HIDDEN.has(unit.kind) ? null
    : <div key={index} className="pdf-block" data-kind={unit.kind}><Block unit={unit} place={places[index]} source={source} ctx={ctx} /></div>)}</>;
}

export type PdfSource = { units: Unit[]; source: string; path: string; revision: string; pieces: Piece[] };

/** The whole note, one element per piece. `title`: the words above it, or null. */
/** Drawn once for a note, however often the dialog around it changes. */
export const PdfDocument = memo(function PdfDocument({ host, note, title, bigFirst, loadRemote, relativeDates }: {
  host: NoteHost; note: PdfSource; title: string | null;
  /** The note's own first heading is its title. */
  bigFirst: boolean; loadRemote: boolean; relativeDates: boolean }) {
  const { units, source, path, pieces } = note;
  const ctx = useMemo((): PartsContext => ({ host, notePath: path, settings: { relativeDates, loadRemote }, canWrite: false, follow: () => {}, openPath: () => {} }), [host, path, relativeDates, loadRemote]);
  const places = useMemo(() => new Map(placesOf(units, source).map((place, index) => [units[index], place])), [units, source]);
  return <PrintContext.Provider value={(shown) => <Inner {...shown} />}>
    {title !== null && <div className="pdf-block pdf-title" data-key="title"><h1>{title}</h1></div>}
    {pieces.map(({ key, units: [unit], heading }, index) => <div key={key} className={bigFirst && !index ? "pdf-block pdf-title" : "pdf-block"} data-key={key} data-kind={unit.kind} data-level={heading?.level} data-heading={heading?.text}>
      <Block unit={unit} place={places.get(unit)!} source={source} ctx={ctx} />
    </div>)}
  </PrintContext.Provider>;
});
