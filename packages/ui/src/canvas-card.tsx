import { calloutIcon, calloutLabel } from "./callout-form";
import { namedBase } from "./base-block.ts";
import { calloutSource } from "./callouts";
import { closesFence } from "./edit-map";
import { Icon } from "./icons";
import { createContext, Fragment, memo, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { NoteHost, Snapshot, Unit } from "./host";
import { BaseBlock, BaseEmbed, BlockBody, InlineView, PdfEmbed, type PartsContext } from "./preview-parts";
import { sanitizeHtmlBlock } from "./sanitized-html";
import { headingInline, headingSection, mathBlockOf, sliceBytes, type Inline } from "./units";
import { MathSpan } from "./math";
import { StatusButton, StatusMark, TaskChips, useTaskStore } from "./task-parts";
import { attachTasks, isCancelled, isDone, plainTitle, statusInfo } from "./tasks-model";
import { AttachmentImage, TextView, useAttachmentUrl } from "./attachments";
import { artifactFence, fenceKind } from "./fence-info";
import { queryTitle } from "./task-query-model";
import { ArtifactView } from "./artifact-view";
import { CsvFileEmbed } from "./sheet";
import { DrawingEmbed } from "./drawing-embed";
import { isDrawingPath } from "./drawing-model";
import { StillContext } from "./floating";
import { MediaEmbed } from "./sound-embed";
import { HearthCardContent } from "./hearth-card";
import type { HearthCard } from "./hearth-types";
import { MermaidDiagram } from "./mermaid-view";
import { kindFromName } from "./tree";
import { t } from "./i18n";
import { cardHost } from "./canvas-card-host";
import { hearthFence, soleFence, type SoleFence } from "./canvas-embed";
import { useRead } from "./use-read";
import type { BackgroundStyle } from "./canvas";
import { CanvasPicture } from "./canvas-picture";
import { titleOf } from "./note-names.ts";

// What a canvas card shows: Markdown rendered by the shared core's block
// parser and the note view's inline renderer (text cards and note cards), and
// for a file the same live view of it a note embeds: a base, a CSV table, a
// drawing, a PDF, sound and video, a page. What can be used in a card takes
// the pointer only while its card is the one selected, so a board full of
// them still drags, pans and zooms.

/** What a card's content needs from the canvas around it. */
export type CardContext = PartsContext & {
  openTasks?: () => void;
  onVaultChanged?: () => void;
};

/** Whether the card is the one selected, and whether it is in sight. */
const CardState = createContext({ active: false, visible: true });

/** Something in a card that can be used once the card is selected. */
function Live({ children, className = "" }: { children: ReactNode; className?: string }) {
  const { active } = useContext(CardState);
  return <div className={`canvas-live ${className}`} inert={!active || undefined}><StillContext.Provider value={!active}>{children}</StillContext.Provider></div>;
}

/** Parsed blocks per text, per host, so a redraw does not parse again. */
const parsed = new WeakMap<NoteHost, Map<string, Unit[]>>();

function cached(host: NoteHost, text: string): Unit[] | undefined {
  return parsed.get(host)?.get(text);
}

function remember(host: NoteHost, text: string, units: Unit[]) {
  let map = parsed.get(host);
  if (!map) parsed.set(host, (map = new Map()));
  if (map.size > 500) map.clear();
  map.set(text, units);
}

/** The core's blocks for `text`, or null while they are being parsed. */
function useBlocks(host: NoteHost, text: string, path = "", revision = ""): Unit[] | null {
  const filter = useTaskStore()?.filter ?? null;
  const key = `${filter ?? ""}\n${path}\n${revision}\n${text}`;
  const [state, setState] = useState<{ text: string; units: Unit[] } | null>(() => {
    const units = cached(host, key);
    return units ? { text, units } : null;
  });
  useEffect(() => {
    const known = cached(host, key);
    if (known) { setState({ text, units: known }); return; }
    let live = true;
    host.blocks(text).then((units) => attachTasks(host, units, text, path, revision, filter)).then((units) => {
      remember(host, key, units);
      if (live) setState({ text, units });
    }, () => { if (live) setState({ text, units: [] }); });
    return () => { live = false; };
  }, [host, text, key, filter, path, revision]);
  return state && state.text === text ? state.units : null;
}

/**
 * The blocks of a text that is still being written. The last ones stay on the
 * screen, with the text they were read from, until the next are ready: raw
 * Markdown never flashes in between, and a fast answer cannot keep the
 * parser from ever finishing.
 */
function useLiveBlocks(host: NoteHost, text: string, writing: boolean): { text: string; units: Unit[] } | null {
  const filter = useTaskStore()?.filter ?? null;
  const key = `${filter ?? ""}\n\n\n${text}`;
  const [shown, setShown] = useState<{ text: string; units: Unit[] } | null>(() => {
    const units = cached(host, key);
    return units ? { text, units } : null;
  });
  const wanted = useRef(text);
  const busy = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    wanted.current = text;
    if (busy.current) return;
    busy.current = true;
    void (async () => {
      let done: string | null = null;
      while (live.current && done !== wanted.current) {
        const now = done = wanted.current;
        // A text the parser refuses is shown as it is.
        const units = await host.blocks(now).then((found) => attachTasks(host, found, now, "", "", filter)).catch(() => null);
        if (live.current) setShown(units && { text: now, units });
      }
      busy.current = false;
    })();
  }, [host, text, filter]);
  // Only whole texts are kept for the next time.
  useEffect(() => { if (!writing && shown?.text === text) remember(host, key, shown.units); }, [host, key, text, shown, writing]);
  return shown;
}

/** Whether a fence has its closing line, so what is in it is whole. */
function closed(content: string): boolean {
  const lines = content.trimEnd().split("\n");
  return lines.length > 1 && closesFence(lines[0], lines[lines.length - 1]);
}

/** A fence's code without its opening and closing lines. */
function fenceCode(content: string): string {
  const lines = content.split("\n");
  const closed = lines.length > 1 && closesFence(lines[0], lines[lines.length - 1]);
  return lines.slice(1, closed ? -1 : undefined).join("\n");
}

/** Whether a line holds an embed or a picture. */
const hasEmbed = (nodes: Inline[]): boolean =>
  nodes.some((node) => node.t === "embed" || node.t === "image" || ("children" in node && hasEmbed(node.children)));

/** A card's own text as a note, for the parts that read the note around them. */
type OwnText = Pick<PartsContext, "host" | "notePath">;

/** A fence as a card shows it: live, as a picture, or null for plain code. */
function fenceView(unit: Unit, content: string, ctx: CardContext, own: OwnText | undefined): ReactNode {
  const info = content.split("\n")[0].replace(/^\s*(`{3,}|~{3,})/, "").trim();
  const code = fenceCode(content);
  const hearth = hearthFence(info, code);
  if (hearth) return <Live><HearthEmbed id={hearth.id} title={hearth.title} ctx={ctx} /></Live>;
  const body = <BlockBody unit={unit} content={content} ctx={ctx} />;
  switch (fenceKind(info)) {
    case "mermaid": return <div className="canvas-picture" inert>{body}</div>;
    case "tasks": return <Live>{body}</Live>;
    case "base": {
      const path = namedBase(code);
      return <Live>{path === null ? <BaseBlock code={code} ctx={ctx} own /> : path ? <BaseEmbed host={ctx.host} path={path} ctx={ctx} own /> : body}</Live>;
    }
    // A page kept in the canvas file itself has no place its saved state could go.
    case "artifact": return own && artifactFence(info)?.type === "html" ? null : <Live>{body}</Live>;
    default: return !/^(csv|tsv)$/i.test(info) ? null
      : <Live>{own ? <BlockBody unit={unit} content={content} ctx={{ ...ctx, ...own, canWrite: false }} /> : body}</Live>;
  }
}

/** Several answers can hold a diagram at the same place, and their pictures must not share IDs. */
function AnswerDiagram({ code }: { code: string }) {
  const id = useId().replace(/[^\w-]/g, "");
  return <MermaidDiagram code={code} id={`answer-${id}`} />;
}

/** A callout stands open in a card. Its text has no `>` marks, so nothing in it can be ticked: the places in the note would be wrong. */
function CardCallout({ raw, ctx }: { raw: string; ctx: CardContext }) {
  const { name, title, body } = calloutSource(raw)!;
  const units = useBlocks(ctx.host, body);
  return <aside className="glacier-callout" data-kind={name}>
    <header><Icon name={calloutIcon(name)} /><span>{title || calloutLabel(name)}</span></header>
    {body.trim() && <div>{units ? <Blocks units={units} source={body} ctx={ctx} own={{ host: ctx.host, notePath: ctx.notePath }} /> : body}</div>}
  </aside>;
}

/** Blocks as reading-mode HTML: headings, lists (with tasks), quotes, code, rules, tables, paragraphs, embeds. */
function Blocks({ units, source, ctx, own, plain = false }: {
  units: Unit[]; source: string; ctx: CardContext;
  /** Set when the text is the card's own, not a note's. */
  own?: OwnText;
  /** Only words and diagrams: nothing live, other fences as code. */
  plain?: boolean;
}) {
  const store = useTaskStore();
  const out: ReactNode[] = [];
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    if (unit.kind === "bom" || unit.kind === "frontmatter" || unit.kind === "blank" || unit.kind === "reference") continue;
    if (unit.kind === "list_item") {
      // Consecutive items form one list; nesting shows as indentation.
      const ordered = unit.ordered;
      const items: ReactNode[] = [];
      const base = unit.level;
      for (; index < units.length && units[index].kind === "list_item"; index += 1) {
        const item = units[index];
        const task = item.vaultTask;
        const Title = `h${item.listHeading}` as "h1";
        const style = { marginInlineStart: `${Math.max(0, item.level - base) * 1.25}em` } as CSSProperties;
        items.push(
          <li key={index} style={style} className={item.task ? "task" : undefined}>
            {task ? <>
              {store && !own ? <StatusButton task={task} canWrite={store.canWrite && !!ctx.canWrite}
                onStatus={(status) => void store.actions.setStatus(task, status)} />
                : <span role="img" aria-label={statusInfo(task.status).label}><StatusMark status={task.status} object={task.object} /></span>}
              <span className={isDone(task) || isCancelled(task) ? "task-title done" : "task-title"}>
                {item.titleInline ? <InlineView nodes={item.titleInline} ctx={ctx} /> : plainTitle(task)}</span>
              <span className="tchips"><TaskChips task={task} /></span>
            </> : <>
            {item.task && <input type="checkbox" checked={item.task.checked} disabled readOnly aria-label="Task" />}
            {item.listHeading ? <Title><InlineView nodes={headingInline(item)} ctx={ctx} /></Title> : <InlineView nodes={item.inline} ctx={ctx} />}
            </>}
          </li>,
        );
      }
      index -= 1;
      out.push(ordered ? <ol key={`l${index}`}>{items}</ol> : <ul key={`l${index}`}>{items}</ul>);
      continue;
    }
    switch (unit.kind) {
      case "heading": {
        const Tag = `h${Math.min(6, Math.max(1, unit.level))}` as "h1";
        out.push(<Tag key={index}><InlineView nodes={unit.inline} ctx={ctx} /></Tag>);
        break;
      }
      case "quote":
        if (!plain && calloutSource(sliceBytes(source, unit.start, unit.end).trimEnd())) {
          out.push(<CardCallout key={index} raw={sliceBytes(source, unit.start, unit.end).trimEnd()} ctx={ctx} />);
          break;
        }
        out.push(<blockquote key={index}><InlineView nodes={unit.inline} ctx={ctx} /></blockquote>);
        break;
      case "fence": {
        const content = sliceBytes(source, unit.content_start, unit.content_end);
        // Words alone show a diagram too, once its text is whole.
        const shown = !plain ? fenceView(unit, content, ctx, own)
          : fenceKind(content.split("\n")[0].replace(/^\s*(`{3,}|~{3,})/, "").trim()) === "mermaid" && closed(content)
            ? <AnswerDiagram code={fenceCode(content)} /> : null;
        out.push(shown ? <Fragment key={index}>{shown}</Fragment> : <pre key={index}><code>{fenceCode(content)}</code></pre>);
        break;
      }
      case "indented_code":
        out.push(<pre key={index}><code>{sliceBytes(source, unit.content_start, unit.content_end).replace(/^( {4}|\t)/gm, "")}</code></pre>);
        break;
      case "math_block":
        out.push(<BlockBody key={index} unit={unit} content={sliceBytes(source, unit.content_start, unit.content_end)} ctx={ctx} />);
        break;
      case "rule":
        out.push(<hr key={index} />);
        break;
      case "html":
        out.push(<div key={index} dangerouslySetInnerHTML={{
          __html: sanitizeHtmlBlock(sliceBytes(source, unit.content_start, unit.content_end)),
        }} />);
        break;
      case "table":
        out.push(
          // Nothing typed yet: it keeps the room its editor gave it, or the table would fold up to a few points.
          <table key={index} className={unit.cells.every((row) => row.every((cell) => !cell.inline.length)) ? "blank" : undefined}><tbody>
            {unit.cells.map((row, r) => (
              <tr key={r}>{row.map((cell, c) => r === 0
                ? <th key={c}><InlineView nodes={cell.inline} ctx={ctx} /></th>
                : <td key={c}><InlineView nodes={cell.inline} ctx={ctx} /></td>)}</tr>
            ))}
          </tbody></table>,
        );
        break;
      default: {
        // A formula on lines of its own is a paragraph to the parser.
        const tex = unit.kind === "paragraph" ? mathBlockOf(sliceBytes(source, unit.content_start, unit.content_end).trim()) : null;
        if (tex !== null) { out.push(<MathSpan key={index} tex={tex} display />); break; }
        out.push(!plain && hasEmbed(unit.inline) ? <Live key={index} className="canvas-embeds"><InlineView nodes={unit.inline} ctx={ctx} /></Live>
          : <p key={index}><InlineView nodes={unit.inline} ctx={ctx} /></p>);
      }
    }
  }
  return <>{out}</>;
}

/** Markdown text rendered as in the note view's reading mode, for words shown outside a card. */
export function CardMarkdown({ text, ctx, writing = false }: { text: string; ctx: PartsContext; /** More of it is still coming. */ writing?: boolean }) {
  const shown = useLiveBlocks(ctx.host, text, writing);
  if (shown === null) return <div className="canvas-md pending">{text}</div>;
  return <div className="canvas-md"><Blocks units={shown.units} source={shown.text} ctx={ctx} plain /></div>;
}

/** A text card: its Markdown as in the note view's reading mode. */
export const TextCard = memo(function TextCard({ id, text, ctx, ready, active, visible, onText }: {
  id: string; text: string; ctx: CardContext;
  /** What is live in it has been in sight. */
  ready: boolean; active: boolean; visible: boolean;
  /** Writes the card's text, when it still is what is shown; false when it was not written. */
  onText?: (text: string, was: string) => Promise<boolean>;
}) {
  const units = useBlocks(ctx.host, text);
  const state = useMemo(() => ({ active, visible }), [active, visible]);
  const own = useMemo(() => {
    const notePath = `${ctx.notePath}#card-${id}.md`;
    return { host: cardHost(ctx.host, notePath, ctx.notePath, text, () => {}).host, notePath };
  }, [ctx, id, text]);
  const parts = useMemo((): CardContext => ({ ...ctx, canWrite: !!onText,
    editBlock: onText && ((unit, value) => {
      const bytes = new TextEncoder().encode(text);
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      // A block ends after the empty lines under it, and those stay.
      const end = /(?:\r?\n[ \t]*)*$/.exec(sliceBytes(text, unit.start, unit.end))![0];
      return onText(decoder.decode(bytes.slice(0, unit.start)) + value + end + decoder.decode(bytes.slice(unit.end)), text);
    }) }), [ctx, text, onText]);
  const sole = useRead(ctx.host, text, soleFence);
  if (units === null || sole === undefined) return <div className="canvas-md pending">{/^\s*(?:`{3}|~{3})/.test(text) ? "" : text}</div>;
  const live = units.some((unit) => unit.kind === "fence" || hasEmbed(unit.inline));
  const body = live && !ready ? null : <Blocks units={units} source={text} ctx={parts} own={own} />;
  return <CardState.Provider value={state}>
    {sole ? <>
      <div className="canvas-file-head"><SoleTitle fence={sole} ctx={ctx} /></div>
      <div className="canvas-file-body canvas-sole">{body}</div>
    </> : <div className="canvas-md">{body}</div>}
  </CardState.Provider>;
});

/** What a card that holds nothing but one live block is called; the card is dragged by it. */
function SoleTitle({ fence, ctx }: { fence: SoleFence; ctx: CardContext }) {
  const card = useHearthCard(ctx.host, fence.kind === "hearth" ? fence.body.split("\n")[0].trim() : null, ctx.refresh);
  if (fence.kind === "tasks") {
    return <button type="button" className="canvas-file" onClick={() => ctx.openTasks?.()}>{queryTitle(fence.body) || t("tasks.title", "Tasks")}</button>;
  }
  if (fence.kind === "base") {
    const path = namedBase(fence.body);
    if (path === null) return <span className="canvas-file">{t("bases.base", "Base")}</span>;
    return <button type="button" className="canvas-file" title={path} onClick={() => ctx.openPath(path)}>{fileName(path).replace(/\.base$/i, "")}</button>;
  }
  return <span className="canvas-file">{(typeof card === "object" && card?.title) || fence.body.split("\n")[1]?.trim() || t("hearth.title", "Hearth")}</span>;
}

/** A card of the user's Hearth by its id: undefined while it is looked up, null when there is none. */
function useHearthCard(host: NoteHost, id: string | null, refresh: number | undefined): HearthCard | null | undefined {
  const [card, setCard] = useState<HearthCard | null | undefined>(undefined);
  useEffect(() => {
    if (!id) return;
    let live = true;
    const read = host.hearthRead?.() ?? Promise.resolve(null);
    read.then((found) => { if (live) setCard(found?.layout.cards.find((item) => item.id === id) ?? null); }, () => { if (live) setCard(null); });
    return () => { live = false; };
  }, [host, id, refresh]);
  return card;
}

/** A card of the user's Hearth, on the canvas: the same card, with what it is allowed there. */
function HearthEmbed({ id, title, ctx }: { id: string; title: string; ctx: CardContext }) {
  const { visible } = useContext(CardState);
  const card = useHearthCard(ctx.host, id, ctx.refresh);
  if (card === undefined) return null;
  if (card === null) return <p className="canvas-missing">{t("canvas.noHearthCard", "{name} is not in your Hearth.", { name: title || id })}</p>;
  return <div className="hearth-card-body canvas-hearth">
    <HearthCardContent host={ctx.host} card={card} visible={visible} refreshKey={ctx.refresh}
      selectedNotePath={typeof card.notePath === "string" ? card.notePath : undefined}
      onOpenNote={(path) => ctx.openPath(path)} onOpenTasks={ctx.openTasks} onVaultChanged={ctx.onVaultChanged} />
  </div>;
}

/** The units of one heading's section (`#Heading`), or every unit for no or another subpath. */
function section(units: Unit[], subpath: string | undefined): Unit[] {
  const heading = subpath?.startsWith("#") && !subpath.startsWith("#^") ? subpath.slice(1).trim() : "";
  if (!heading) return units;
  return headingSection(units, heading) ?? units;
}

/** A note on a canvas: its content as in reading mode; its tasks can be ticked. */
function NoteCard({ path, subpath, ctx, saved }: { path: string; subpath?: string; ctx: CardContext; saved?: Snapshot }) {
  const [note, setNote] = useState<Snapshot | null | "missing">(saved ?? null);
  useEffect(() => {
    let live = true;
    ctx.host.readNote(path).then((snapshot) => { if (live) setNote(snapshot); },
      () => { if (live) setNote("missing"); });
    return () => { live = false; };
  }, [ctx.host, path, ctx.refresh]);
  // What was just written here is newer than what was read.
  useEffect(() => { if (saved) setNote(saved); }, [saved]);
  const read = note !== "missing" ? note : null;
  const units = useBlocks(ctx.host, read?.source ?? "", path, read?.revision);
  const parts = useMemo(() => ({ ...ctx, notePath: path, canWrite: !!ctx.canWrite }), [ctx, path]);
  // The last blocks stay while newer ones are parsed.
  const [shown, setShown] = useState<{ source: string; units: Unit[] } | null>(null);
  useEffect(() => { if (read && units) setShown({ source: read.source, units }); }, [read, units]);
  if (note === "missing") return <p className="canvas-missing">{path}</p>;
  const drawn = read && units ? { source: read.source, units } : shown;
  if (!drawn) return null;
  return <div className="canvas-md"><Blocks units={section(drawn.units, subpath)} source={drawn.source} ctx={parts} /></div>;
}

/** The name shown for a file: its last segment, without `.md`, or a capture's title. */
export function fileName(path: string): string {
  return titleOf(path) ?? (path.split("/").pop() ?? path).replace(/(\.excalidraw)?\.md$/i, "");
}

/** What a file card shows of its file, or null for a file the app cannot show. */
function fileBody(path: string, subpath: string | undefined, ctx: CardContext, saved?: Snapshot): ReactNode {
  const kind = kindFromName(path);
  if (isDrawingPath(path)) {
    return <div className="canvas-picture" inert><DrawingEmbed host={ctx.host} path={path} label={fileName(path)} onOpen={() => {}} /></div>;
  }
  if (/\.md$/i.test(path)) return <NoteCard path={path} subpath={subpath} ctx={ctx} saved={saved} />;
  if (/\.base$/i.test(path)) {
    return <Live><BaseEmbed host={ctx.host} path={path} view={subpath?.replace(/^#/, "") || undefined} ctx={ctx} own /></Live>;
  }
  if (/\.(csv|tsv)$/i.test(path)) {
    return <Live><CsvFileEmbed host={ctx.host} path={path} canWrite={!!ctx.canWrite} open={ctx.openPath} refresh={ctx.refresh} /></Live>;
  }
  if (/\.canvas$/i.test(path)) return <CanvasPicture host={ctx.host} path={path} refresh={ctx.refresh} />;
  if (/\.html$/i.test(path) && ctx.host.readArtifact) return <Live><ArtifactView host={ctx.host} path={path} selection={FILE} /></Live>;
  if (kind.kind === "pdf") {
    return <Live><PdfEmbed host={ctx.host} path={path} page={Number(/page=(\d+)/.exec(subpath ?? "")?.[1] ?? 1)} open={ctx.openPath} /></Live>;
  }
  if (kind.kind === "media") return <Live className="canvas-media"><MediaEmbed host={ctx.host} path={path} mime={kind.mime} open={ctx.openPath} /></Live>;
  if (kind.kind === "text") return <Live className="canvas-text"><TextView host={ctx.host} path={path} language={kind.language} /></Live>;
  return null;
}
const FILE = { kind: "file" } as const;

/** A file card: its name, which opens it, over what the app shows of it. */
export const FileCard = memo(function FileCard({ path, subpath, ctx, ready, active, visible, saved, editor }: {
  path: string; subpath?: string; ctx: CardContext;
  /** It has been in sight; until then only its name is there. */
  ready: boolean; active: boolean; visible: boolean;
  /** The note as an editor in this card last wrote it. */
  saved?: Snapshot;
  /** The note's editor, over its content. */
  editor?: ReactNode;
}) {
  const kind = kindFromName(path);
  const state = useMemo(() => ({ active, visible }), [active, visible]);
  if (kind.kind === "image") {
    return ready ? <AttachmentImage host={ctx.host} path={path} mime={kind.mime} alt={fileName(path)} className="canvas-image" /> : null;
  }
  const title = <button type="button" className="canvas-file" title={path}
    onClick={() => { if (kind.kind === "other" && !APP.test(path)) void ctx.host.openExternal(path); else ctx.openPath(path + (subpath ?? "")); }}>
    {fileName(path)}{subpath ?? ""}</button>;
  const body = fileBody(path, subpath, ctx, saved);
  if (body === null) return <div className="canvas-file-only">{title}</div>;
  return <CardState.Provider value={state}>
    <div className="canvas-file-head">{title}</div>
    <div className="canvas-file-body">{ready && body}{editor}</div>
  </CardState.Provider>;
});
const APP = /\.(md|csv|tsv|base|canvas|excalidraw|html)$/i;

/** A group's background image, filling it as `backgroundStyle` says. */
export function GroupBackground({ host, path, fill }: { host: NoteHost; path: string; fill?: BackgroundStyle }) {
  const kind = kindFromName(path);
  const { url } = useAttachmentUrl(host, path, kind.kind === "image" ? kind.mime : "application/octet-stream");
  if (!url || kind.kind !== "image") return null;
  const style: CSSProperties = {
    backgroundImage: `url("${url}")`,
    backgroundSize: fill === "ratio" ? "contain" : fill === "repeat" ? "auto" : "cover",
    backgroundRepeat: fill === "repeat" ? "repeat" : "no-repeat",
    backgroundPosition: "center",
  };
  return <div className="canvas-group-bg" style={style} aria-hidden="true" />;
}
