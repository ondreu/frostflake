import { memo, useLayoutEffect, useRef, type CSSProperties, type FocusEvent, type MouseEvent, type ReactNode } from "react";
import {
  arrowPath, canvasColor, drawCurve, labelLines, LABEL_LINE, edgeCurve, edgeSides, looseEdgeCurve,
  type CanvasEdge, type CanvasNode, type Corner, type Curve, type EdgeEnd, type Point, type Rect, type Side,
} from "./canvas";
import { FileCard, GroupBackground, TextCard, fileName, type CardContext } from "./canvas-card";
import { LinkCard } from "./canvas-link";
import type { NoteHost, Snapshot } from "./host";
import { t } from "./i18n";
import { previewOf } from "./note-parts";
import { useRead } from "./use-read";

// One card and one connection as the board draws them. Each is drawn again
// only when something about it changed, so a board of hundreds follows the
// hand while one card is dragged.

export const SIDES: Side[] = ["top", "right", "bottom", "left"];
const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

/** The first line of a card, as words. */
const firstWords = async (host: NoteHost, text: string) => (await previewOf(host, text, "", 160, 1)).replace(/^[•☑☐] /u, "");

/** How a card is named to assistive technology and in connection labels. */
function useNodeLabel(host: NoteHost, node: CanvasNode): string {
  const words = useRead(host, node.type === "text" ? node.text : null, firstWords);
  return node.type === "text" ? words || t("canvas.textCard", "Text card")
    : node.type === "file" ? fileName(node.file) : node.type === "link" ? node.url : node.label ?? t("canvas.group", "Group");
}

/** What a card or a connection tells the board; the same functions from one drawing to the next. */
export type BoardCalls = {
  focused: (id: string) => void;
  edgeFocused: (id: string) => void;
  hoverEdge: (id: string | null) => void;
  /** A double click on a card, not on something in it. */
  edit: (id: string, event: MouseEvent) => void;
  /** Starts to name a group, on its label. */
  startName: (id: string) => void;
  /** The name written for a group; null when it was given up. */
  name: (id: string, name: string | null) => void;
};

export type CardLook = {
  selected: boolean;
  /** It is the only thing selected, so what is live in it takes the pointer. */
  active: boolean;
  /** Its corners can be taken. */
  corners: boolean;
  /** It is being moved or resized. */
  moving: boolean;
  /** An edge in the hand would land on it, on this side. */
  aim: Side | null;
  edited: boolean;
  /** Its name is being written: a group. */
  naming?: boolean;
  /** It has been in sight, and it is now. */
  ready: boolean;
  visible: boolean;
};

/** The field a group's name is written in, where the label stands: Enter and a press elsewhere keep the name, Escape gives it up. */
function GroupName({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (value: string | null) => { if (!done.current) { done.current = true; onDone(value); } };
  useLayoutEffect(() => { field.current?.focus({ preventScroll: true }); field.current?.select(); }, []);
  return <input ref={field} className="canvas-group-label canvas-group-name" aria-label={t("canvas.groupName", "Group name")}
    placeholder={t("canvas.groupName", "Group name")} defaultValue={name} size={Math.max(12, name.length + 2)}
    onInput={(event) => { event.currentTarget.size = Math.min(60, Math.max(12, event.currentTarget.value.length + 2)); }}
    onDoubleClick={(event) => event.stopPropagation()}
    onBlur={(event) => finish(event.currentTarget.value)}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.key === "Enter" ? event.currentTarget.value : null);
    }} />;
}

export const BoardCard = memo(function BoardCard({ node, text, look, host, ctx, canWrite, saved, editor, onText, calls }: {
  node: CanvasNode;
  /** The words of a text card, with those still on their way into the file. */
  text?: string;
  look: CardLook;
  host: NoteHost;
  ctx: CardContext;
  canWrite: boolean;
  /** The card's note as its editor last wrote it. */
  saved?: Snapshot;
  editor?: ReactNode;
  onText?: (text: string, was: string) => Promise<boolean>;
  calls: BoardCalls;
}) {
  const { selected, active, corners, aim, edited, ready, visible } = look;
  const color = canvasColor(node.color);
  const label = useNodeLabel(host, node);
  const large = node.type === "text" && node.textSize === "large";
  const editable = canWrite && (node.type === "text" || node.type === "file");
  const common = {
    className: `canvas-node ${node.type}${color ? " colored" : ""}${large ? " large" : ""}${look.moving ? " moving" : ""}`
      + `${selected ? " selected" : ""}${aim ? " link-target" : ""}${edited ? " editing" : ""}${active ? " live" : ""}`,
    style: { left: node.x, top: node.y, width: node.width, height: node.height, ...(color ? { "--card": color } : {}) } as CSSProperties,
    "data-id": node.id, tabIndex: 0,
    "aria-label": `${node.type === "group" ? t("canvas.groupNamed", "Group") : t("canvas.cardNamed", "Card")}: ${label}`,
    "aria-selected": selected,
    // Focus on something inside the card is not on the card.
    onFocus: (event: FocusEvent) => { if (event.target === event.currentTarget) calls.focused(node.id); },
    onDoubleClick: editable ? (event: MouseEvent) => calls.edit(node.id, event) : undefined,
  };
  const handles = canWrite && <>
    {SIDES.map((side) => <span key={side} className={`canvas-dot ${side}${aim === side ? " hot" : ""}`} data-side={side} aria-hidden="true" />)}
    {corners && CORNERS.map((corner) => <span key={corner} className={`canvas-corner ${corner}`} data-corner={corner} aria-hidden="true" />)}
  </>;
  switch (node.type) {
    case "group":
      return <div {...common}>
        {node.background && <GroupBackground host={host} path={node.background} fill={node.backgroundStyle} />}
        {look.naming ? <GroupName name={node.label ?? ""} onDone={(name) => calls.name(node.id, name)} />
          : node.label ? <span className="canvas-group-label" onDoubleClick={canWrite ? () => calls.startName(node.id) : undefined}>{node.label}</span>
            : canWrite && active && <button type="button" className="canvas-group-label unnamed" onClick={() => calls.startName(node.id)}>{t("canvas.nameGroup", "Name the group")}</button>}
        {handles}
      </div>;
    case "text":
      return <div {...common}>
        <div className="canvas-card">
          {editor ?? <TextCard id={node.id} text={text ?? node.text} ctx={ctx} ready={ready} active={active} visible={visible} onText={onText} />}
        </div>
        {handles}
      </div>;
    case "link":
      return <div {...common}>
        <div className="canvas-card">{ready && <LinkCard host={host} url={node.url} interactive={selected} />}</div>
        {handles}
      </div>;
    case "file":
      return <div {...common}>
        <div className="canvas-card"><FileCard path={node.file} subpath={node.subpath} ctx={ctx} ready={ready} active={active} visible={visible}
          saved={saved} editor={editor} /></div>
        {handles}
      </div>;
  }
}, (before, now) => (Object.keys(now) as (keyof typeof now)[]).every((key) => (key === "look"
  ? (Object.keys(now.look) as (keyof CardLook)[]).every((part) => before.look[part] === now.look[part]) : before[key] === now[key]))
  && Object.keys(before).length === Object.keys(now).length);

/** An end of an edge held where there is no card. */
export type LooseEnd = { end: EdgeEnd; point: Point };

/** The way an edge is drawn between two cards. */
export function drawnCurve(edge: CanvasEdge, from: Rect, to: Rect, loose: LooseEnd | null, sides = edgeSides(edge, from, to)): Curve {
  if (!loose) return edgeCurve(from, to, sides.fromSide, sides.toSide);
  const [kept, side] = loose.end === "to" ? [from, sides.fromSide] as const : [to, sides.toSide] as const;
  return looseEdgeCurve(kept, side, loose.end, loose.point);
}

export const BoardEdge = memo(function BoardEdge({ host, edge, from, to, loose, selected, held, calls }: {
  host: NoteHost; edge: CanvasEdge; from: CanvasNode; to: CanvasNode; loose: LooseEnd | null; selected: boolean; held: boolean; calls: BoardCalls;
}) {
  const curve = drawnCurve(edge, from, to, loose);
  const { path, middle } = drawCurve(curve);
  const [fromLabel, toLabel] = [useNodeLabel(host, from), useNodeLabel(host, to)];
  const words = labelLines(edge.label ?? "");
  const color = canvasColor(edge.color);
  const arrows = [edge.fromArrow && "from", edge.toArrow && "to"].filter(Boolean).join(" ");
  return (
    <g className={`canvas-edge${selected ? " selected" : ""}${held ? " held" : ""}`}
      onPointerEnter={(event) => { if (event.pointerType !== "touch") calls.hoverEdge(edge.id); }} onPointerLeave={() => calls.hoverEdge(null)}
      data-id={edge.id} data-glide={edge.id}
      style={color ? { color } : undefined} tabIndex={0} role="img" aria-selected={selected}
      aria-label={`${t("canvas.connection", "Connection")}: ${fromLabel} → ${toLabel}${edge.label ? ` (${edge.label})` : ""}`}
      onFocus={() => calls.edgeFocused(edge.id)}>
      <path className="canvas-edge-hit" d={path} />
      <path className="canvas-edge-line" d={path} />
      {arrows && <path className="canvas-edge-arrow" data-arrows={arrows} d={arrowPath(curve, { from: edge.fromArrow, to: edge.toArrow })} />}
      {words.length > 0 && <text x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="middle">
        {words.map((line, at) => <tspan key={at} x={middle.x} dy={`${at ? LABEL_LINE : -(words.length - 1) / 2 * LABEL_LINE}em`}>{line}</tspan>)}</text>}
    </g>
  );
});
