import { useEffect, useId, useState, type CSSProperties, type KeyboardEvent } from "react";
import { canvasColor, edgeGeometry, groupsInOrder, parseCanvas, pictureBounds, type Canvas, type CanvasNode } from "./canvas";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import "./canvas-picture.css";
import { titleOf } from "./note-names.ts";

// A canvas as a picture: its cards with their words, its groups and its
// connections. Drawn from the file alone, so a note that embeds a canvas
// loads neither the editor nor what the cards hold.

const nameOf = (path: string) => titleOf(path) ?? (path.split("/").pop() ?? path).replace(/\.(md|canvas)$/i, "");

/** The words of a line of Markdown without its marks. */
const plain = (line: string) => line.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/^(\s*)[-*+] \[( |x)\] /i, (_, space: string, mark: string) => `${space}${mark === " " ? "☐" : "☑"} `).replace(/^(\s*)[-*+] /, "$1• ").replace(/\*\*|__|[*`]/g, "");

/** What a card says, as far as a picture needs it. */
function Words({ node }: { node: CanvasNode }) {
  if (node.type === "file") return <b>{nameOf(node.file)}</b>;
  if (node.type === "link") return <>{node.url.replace(/^https?:\/\//, "")}</>;
  if (node.type !== "text") return null;
  return <>{node.text.slice(0, 2000).split("\n").map((line, index) => {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    return <span key={index}>{heading ? <b>{plain(heading[1])}</b> : plain(line)}{"\n"}</span>;
  })}</>;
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

function Drawing({ canvas, own = false }: { canvas: Canvas; own?: boolean }) {
  const uid = useId().replace(/[^\w-]/g, "");
  const box = pictureBounds(canvas);
  if (!box) return null;
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const paint = (color?: string) => { const found = canvasColor(color); return found ? { "--card": found } as CSSProperties : undefined; };
  const [width, height] = [box.width + 2 * EDGE, box.height + 2 * EDGE];
  return <svg className="canvas-mini" viewBox={`${box.x - EDGE} ${box.y - EDGE} ${width} ${height}`} aria-hidden="true" style={own ? { maxWidth: width } : undefined}>
    <defs><marker id={`mini-${uid}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" /></marker></defs>
    {groupsInOrder(canvas.nodes).map((node) => <g key={node.id} className={node.color ? "group colored" : "group"} style={paint(node.color)}>
      <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={10} />
      {node.type === "group" && node.label && <text x={node.x + 4} y={node.y - 12}>{node.label}</text>}
    </g>)}
    {canvas.edges.map((edge) => {
      const [from, to] = [byId.get(edge.fromNode)!, byId.get(edge.toNode)!];
      const { path, middle } = edgeGeometry(from, to, edge.fromSide, edge.toSide);
      return <g key={edge.id} style={paint(edge.color)}>
        <path className={edge.color ? "colored" : undefined} d={path} markerEnd={edge.toArrow ? `url(#mini-${uid})` : undefined} markerStart={edge.fromArrow ? `url(#mini-${uid})` : undefined} />
        {edge.label && <text className="label" x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="middle">{edge.label}</text>}
      </g>;
    })}
    {canvas.nodes.filter((node) => node.type !== "group").map((node) => <g key={node.id} className={node.color ? `${node.type} colored` : node.type} style={paint(node.color)}>
      <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={10} />
      <foreignObject x={node.x} y={node.y} width={node.width} height={node.height}><div className={node.type === "text" && node.textSize === "large" ? "canvas-mini-words large" : "canvas-mini-words"}><Words node={node} /></div></foreignObject>
    </g>)}
  </svg>;
}

/** Another canvas on a card: its picture, as large as the card. */
export function CanvasPicture({ host, path, refresh }: { host: NoteHost; path: string; refresh?: number }) {
  const canvas = useCanvas(host, path, refresh);
  if (canvas === "missing") return <p className="canvas-missing">{path}</p>;
  if (canvas && !canvas.nodes.length) return <p className="canvas-missing">{t("canvas.empty", "Empty canvas")}</p>;
  return canvas && <Drawing canvas={canvas} />;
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
    {canvas.nodes.length ? <Drawing canvas={canvas} own /> : <span className="canvas-shown-empty"><Icon name="canvas" /> {t("canvas.empty", "Empty canvas")}</span>}
  </span>;
}
