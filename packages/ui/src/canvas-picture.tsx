import { useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { canvasColor, arrowPath, drawCurve, edgeCurve, groupsInOrder, parseCanvas, pictureBounds, type Canvas, type CanvasNode } from "./canvas";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import "./canvas-picture.css";
import { titleOf } from "./note-names.ts";
import { linesOf, partsOf, startOf } from "./note-parts";
import { useRead } from "./use-read";

// A canvas as a picture: its cards with their words, its groups and its
// connections. Drawn from the file alone, so a note that embeds a canvas
// loads neither the editor nor what the cards hold.

const nameOf = (path: string) => titleOf(path) ?? (path.split("/").pop() ?? path).replace(/\.(md|canvas)$/i, "");

/** The lines of a card; more than its first words would not be seen. */
const cardLines = async (host: NoteHost, text: string) => linesOf(await partsOf(host, startOf(text, 2000)), { pictures: true, code: true });

/** What a card says, as far as a picture needs it. */
function Words({ host, node }: { host: NoteHost; node: CanvasNode }) {
  const lines = useRead(host, node.type === "text" ? node.text : null, cardLines);
  if (node.type === "file") return <b>{nameOf(node.file)}</b>;
  if (node.type === "link") return <>{node.url.replace(/^https?:\/\//, "")}</>;
  return <>{lines?.map(({ kind, text }, index) => <span key={index}>{kind === "heading" ? <b>{text}</b> : text}{"\n"}</span>)}</>;
}

/** The canvas of a file, read again with `refresh`. */
function useCanvas(host: NoteHost, path: string, refresh?: number) {
  const [canvas, setCanvas] = useState<Canvas | "missing" | null>(null);
  useEffect(() => {
    let live = true;
    host.readNote(path).then((note) => { if (live) setCanvas(parseCanvas(note.source)); }).catch(() => { if (live) setCanvas("missing"); });
    return () => { live = false; };
  }, [host, path, refresh]);
  return canvas;
}

/** Room around a picture for the lines and shadows at its edge. */
const EDGE = 8;

export function Drawing({ host, canvas, own = false, marks }: { host: NoteHost; canvas: Canvas; own?: boolean;
  /** What became of its cards, beside another version of it. */
  marks?: ReadonlyMap<string, string> }) {
  const box = pictureBounds(canvas);
  if (!box) return null;
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const paint = (color?: string) => { const found = canvasColor(color); return found ? { "--card": found } as CSSProperties : undefined; };
  const [width, height] = [box.width + 2 * EDGE, box.height + 2 * EDGE];
  return <svg className="canvas-mini" viewBox={`${box.x - EDGE} ${box.y - EDGE} ${width} ${height}`} aria-hidden="true" style={own ? { maxWidth: width } : undefined}>
    {groupsInOrder(canvas.nodes).map((node) => <g key={node.id} className={node.color ? "group colored" : "group"} data-mark={marks?.get(node.id)} style={paint(node.color)}>
      <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={10} />
      {node.type === "group" && node.label && <text x={node.x + 4} y={node.y - 12}>{node.label}</text>}
    </g>)}
    {canvas.edges.map((edge) => {
      const [from, to] = [byId.get(edge.fromNode)!, byId.get(edge.toNode)!];
      const curve = edgeCurve(from, to, edge.fromSide, edge.toSide), { path, middle } = drawCurve(curve);
      const heads = arrowPath(curve, { from: edge.fromArrow, to: edge.toArrow });
      return <g key={edge.id} style={paint(edge.color)}>
        <path className={edge.color ? "colored" : undefined} d={path} />
        {heads && <path className={edge.color ? "head colored" : "head"} d={heads} />}
        {edge.label && <text className="label" x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="middle">{edge.label}</text>}
      </g>;
    })}
    {canvas.nodes.filter((node) => node.type !== "group").map((node) => <g key={node.id} className={node.color ? `${node.type} colored` : node.type} data-mark={marks?.get(node.id)} style={paint(node.color)}>
      <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={10} />
      <foreignObject x={node.x} y={node.y} width={node.width} height={node.height}><div className={node.type === "text" && node.textSize === "large" ? "canvas-mini-words large" : "canvas-mini-words"}><Words host={host} node={node} /></div></foreignObject>
    </g>)}
  </svg>;
}

/** Another canvas on a card: its picture, as large as the card. */
export function CanvasPicture({ host, path, refresh }: { host: NoteHost; path: string; refresh?: number }) {
  const canvas = useCanvas(host, path, refresh);
  if (canvas === "missing") return <p className="canvas-missing">{path}</p>;
  if (canvas && !canvas.nodes.length) return <p className="canvas-missing">{t("canvas.empty", "Empty canvas")}</p>;
  return canvas && <Drawing host={host} canvas={canvas} />;
}

/** A canvas embedded in a note (`![[Board.canvas]]`): the whole picture opens it. */
export default function CanvasEmbed({ host, path, label, width, onOpen }: {
  host: NoteHost; path: string;
  /** The embed as written, shown when the canvas cannot be read. */
  label: string;
  width?: number;
  onOpen: () => void;
}) {
  const canvas = useCanvas(host, path);
  if (canvas === null) return <span className="att-pending">{label}</span>;
  if (canvas === "missing") return <span className="att-missing">{label}</span>;
  const onKey = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); }
  };
  return <span className="canvas-shown" role="button" tabIndex={0} data-canvas-embed={path} style={width ? { width } : undefined}
    aria-label={t("canvas.openNamed", "Open canvas {name}", { name: nameOf(path) })} onClick={onOpen} onKeyDown={onKey}>
    {canvas.nodes.length ? <Drawing host={host} canvas={canvas} own /> : <span className="canvas-shown-empty"><Icon name="canvas" /> {t("canvas.empty", "Empty canvas")}</span>}
  </span>;
}
