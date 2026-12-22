import { closesFence } from "./edit-map";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { NoteHost, Unit } from "./host";
import { InlineView, type PartsContext } from "./preview-parts";
import { sanitizeHtmlBlock } from "./sanitized-html";
import { sliceBytes } from "./units";
import { StatusMark, TaskChips, useTaskStore } from "./task-parts";
import { attachTasks, isCancelled, isDone, plainTitle, statusInfo } from "./tasks-model";
import { AttachmentImage, useAttachmentUrl } from "./attachments";
import { kindFromName } from "./tree";
import type { BackgroundStyle } from "./canvas";

// What a canvas card shows: Markdown rendered by the shared core's block
// parser and the note view's inline renderer (text cards and note cards),
// an image for an image file, or the file's name for anything else.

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
function useBlocks(host: NoteHost, text: string): Unit[] | null {
  const filter = useTaskStore()?.filter ?? null;
  const key = `${filter ?? ""}\n${text}`;
  const [state, setState] = useState<{ text: string; units: Unit[] } | null>(() => {
    const units = cached(host, key);
    return units ? { text, units } : null;
  });
  useEffect(() => {
    const known = cached(host, key);
    if (known) { setState({ text, units: known }); return; }
    let live = true;
    host.blocks(text).then((units) => attachTasks(host, units, text, "", "", filter)).then((units) => {
      remember(host, key, units);
      if (live) setState({ text, units });
    }, () => { if (live) setState({ text, units: [] }); });
    return () => { live = false; };
  }, [host, text, key, filter]);
  return state && state.text === text ? state.units : null;
}

/** A fence's code without its opening and closing lines. */
function fenceCode(content: string): string {
  const lines = content.split("\n");
  const closed = lines.length > 1 && closesFence(lines[0], lines[lines.length - 1]);
  return lines.slice(1, closed ? -1 : undefined).join("\n");
}

/** Blocks as reading-mode HTML: headings, lists (with tasks), quotes, code, rules, tables, paragraphs. */
function Blocks({ units, source, ctx }: { units: Unit[]; source: string; ctx: PartsContext }) {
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
        const style = { marginInlineStart: `${Math.max(0, item.level - base) * 1.25}em` } as CSSProperties;
        items.push(
          <li key={index} style={style} className={item.task ? "task" : undefined}>
            {task ? <>
              <span role="img" aria-label={statusInfo(task.status).label}><StatusMark status={task.status} /></span>
              <span className={isDone(task) || isCancelled(task) ? "task-title done" : "task-title"}>
                {item.titleInline ? <InlineView nodes={item.titleInline} ctx={ctx} /> : plainTitle(task)}</span>
              <span className="tchips"><TaskChips task={task} /></span>
            </> : <>
            {item.task && <input type="checkbox" checked={item.task.checked} disabled readOnly aria-label="Task" />}
            <InlineView nodes={item.inline} ctx={ctx} />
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
        out.push(<blockquote key={index}><InlineView nodes={unit.inline} ctx={ctx} /></blockquote>);
        break;
      case "fence":
        out.push(<pre key={index}><code>{fenceCode(sliceBytes(source, unit.content_start, unit.content_end))}</code></pre>);
        break;
      case "indented_code":
        out.push(<pre key={index}><code>{sliceBytes(source, unit.content_start, unit.content_end).replace(/^( {4}|\t)/gm, "")}</code></pre>);
        break;
      case "math_block":
        out.push(<pre key={index}><code>{sliceBytes(source, unit.content_start, unit.content_end)}</code></pre>);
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
          <table key={index}><tbody>
            {unit.cells.map((row, r) => (
              <tr key={r}>{row.map((cell, c) => r === 0
                ? <th key={c}><InlineView nodes={cell.inline} ctx={ctx} /></th>
                : <td key={c}><InlineView nodes={cell.inline} ctx={ctx} /></td>)}</tr>
            ))}
          </tbody></table>,
        );
        break;
      default:
        out.push(<p key={index}><InlineView nodes={unit.inline} ctx={ctx} /></p>);
    }
  }
  return <>{out}</>;
}

/** Markdown text rendered as in the note view's reading mode. */
export function CardMarkdown({ text, ctx }: { text: string; ctx: PartsContext }) {
  const units = useBlocks(ctx.host, text);
  if (units === null) return <div className="canvas-md pending">{text}</div>;
  return <div className="canvas-md"><Blocks units={units} source={text} ctx={ctx} /></div>;
}

/** The units of one heading's section (`#Heading`), or every unit for no or another subpath. */
function section(units: Unit[], source: string, subpath: string | undefined): Unit[] {
  const heading = subpath?.startsWith("#") && !subpath.startsWith("#^") ? subpath.slice(1).trim() : "";
  if (!heading) return units;
  const start = units.findIndex((unit) => unit.kind === "heading" &&
    sliceBytes(source, unit.content_start, unit.content_end).trim() === heading);
  if (start < 0) return units;
  const level = units[start].level;
  const end = units.findIndex((unit, index) => index > start && unit.kind === "heading" && unit.level <= level);
  return units.slice(start, end < 0 ? undefined : end);
}

/** A note on a canvas: its content, read-only, as in Obsidian's note cards. */
function NoteCard({ path, subpath, ctx }: { path: string; subpath?: string; ctx: PartsContext }) {
  const [note, setNote] = useState<string | null | "missing">(null);
  useEffect(() => {
    let live = true;
    ctx.host.readNote(path).then((snapshot) => { if (live) setNote(snapshot.source); },
      () => { if (live) setNote("missing"); });
    return () => { live = false; };
  }, [ctx.host, path]);
  const units = useBlocks(ctx.host, typeof note === "string" ? note : "");
  if (note === "missing") return <p className="canvas-missing">{path}</p>;
  if (note === null || units === null) return null;
  return <div className="canvas-md"><Blocks units={section(units, note, subpath)} source={note} ctx={{ ...ctx, notePath: path }} /></div>;
}

/** The name shown for a file: its last segment, without `.md`. */
export function fileName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** File types this app opens in a tab. */
const OPENS = /\.(md|csv|tsv|base|canvas)$/i;

/** A file card's content: a note, an image, or the file's name. */
export function FileCard({ path, subpath, ctx }: { path: string; subpath?: string; ctx: PartsContext }) {
  const kind = kindFromName(path);
  const opens = OPENS.test(path);
  const title = (
    opens ? (
      <button type="button" className="canvas-file" title={path}
        onClick={() => ctx.openPath(path + (subpath ?? ""))}>{fileName(path)}{subpath ?? ""}</button>
    ) : <span className="canvas-file" title={path}>{fileName(path)}</span>
  );
  if (/\.md$/i.test(path)) {
    return (
      <>
        <div className="canvas-file-head">{title}</div>
        <div className="canvas-file-body"><NoteCard path={path} subpath={subpath} ctx={ctx} /></div>
      </>
    );
  }
  if (kind.kind === "image") {
    return <AttachmentImage host={ctx.host} path={path} mime={kind.mime} alt={fileName(path)} className="canvas-image" />;
  }
  return <div className="canvas-file-only">{title}</div>;
}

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
