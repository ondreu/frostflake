import { arrowPath, canvasColor, drawCurve, edgeCurve, groupsInOrder, LABEL_LINE, labelLines, pictureBounds, gridSpacing, type Canvas, type CanvasNode } from "./canvas";
import { DomPicture, put } from "./dom-picture";
import { downloadBytes } from "./grid-controls";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { svgPng } from "./svg-png";

type Board = Pick<Canvas, "nodes" | "edges">;

/** Shows some cards as the board shows them, at 100%, and gives each to `take` while it stands there. */
export type ShowCards = (nodes: CanvasNode[], take: (node: CanvasNode, card: HTMLElement, scale: number) => void) => Promise<void>;

/** The board as the screen shows it, whole: the dots, the groups, the connections and the cards on top. */
async function canvasSvg(board: Board, style: CSSStyleDeclaration, show: ShowCards) {
  const bounds = pictureBounds(board);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!bounds || !ctx) throw new Error("no picture");
  const token = (key: string) => style.getPropertyValue(key).trim();
  const ink = token("--ink"), ground = style.backgroundColor, font = style.fontFamily;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("font-family", font);
  const defs = put(svg, "defs", {}), picture = new DomPicture(defs);
  const back = put(svg, "g", {}), groups = put(svg, "g", {}), lines = put(svg, "g", {}), cards = put(svg, "g", {});
  let left = bounds.x, right = left + bounds.width;

  // They come in any order and stand in the board's.
  const places = new Map<string, SVGElement>();
  const order = [...groupsInOrder(board.nodes).map((node) => [node, groups] as const), ...board.nodes.filter((node) => node.type !== "group").map((node) => [node, cards] as const)];
  for (const [node, layer] of order) places.set(node.id, put(layer, "g", { transform: `translate(${node.x} ${node.y})` }));
  await show(order.map(([node]) => node), (node, card, scale) => {
    picture.draw(card, places.get(node.id)!, scale);
    const label = card.querySelector(".canvas-group-label")?.getBoundingClientRect();
    if (label) right = Math.max(right, node.x + label.width / scale);
  });

  const byId = new Map(board.nodes.map((node) => [node.id, node]));
  for (const edge of board.edges) {
    const from = byId.get(edge.fromNode), to = byId.get(edge.toNode);
    if (!from || !to) continue;
    const curve = edgeCurve(from, to, edge.fromSide, edge.toSide), { path, middle } = drawCurve(curve);
    const hue = canvasColor(edge.color)?.replace(/var\(([^,]+), (.+)\)/, (_, key, fallback) => token(key) || fallback);
    const group = put(lines, "g", { opacity: hue ? 1 : .45 });
    put(group, "path", { d: path, fill: "none", stroke: hue ?? ink, "stroke-width": 2.5 });
    const heads = arrowPath(curve, { from: edge.fromArrow, to: edge.toArrow });
    if (heads) put(group, "path", { d: heads, fill: hue ?? ink });
    const words = labelLines(edge.label ?? "");
    if (!words.length) continue;
    ctx.font = `14px ${font}`;
    const width = Math.max(...words.map((line) => ctx.measureText(line).width)) + 6, step = 14 * LABEL_LINE;
    left = Math.min(left, middle.x - width / 2);
    right = Math.max(right, middle.x + width / 2);
    words.forEach((line, at) => {
      put(lines, "text", { x: middle.x, y: middle.y + 5 + (at - (words.length - 1) / 2) * step, "text-anchor": "middle", "font-size": 14, fill: token("--ink-2") || ink,
        stroke: ground, "stroke-width": 6, "paint-order": "stroke" }).textContent = line;
    });
  }
  await picture.done();
  const width = Math.ceil(right - left) + 48, height = Math.ceil(bounds.height) + 48;
  const x = left - 24, y = bounds.y - 24;
  put(back, "rect", { x, y, width, height, fill: ground });
  const step = gridSpacing(1);
  const dots = put(defs, "pattern", { id: "dots", patternUnits: "userSpaceOnUse", x: -step / 2, y: -step / 2, width: step, height: step });
  put(dots, "circle", { cx: step / 2, cy: step / 2, r: 1.1, fill: ink, "fill-opacity": ".13" });
  put(back, "rect", { x, y, width, height, fill: "url(#dots)" });
  for (const [key, value] of Object.entries({ viewBox: `${x} ${y} ${width} ${height}`, width, height })) svg.setAttribute(key, String(value));
  return { svg, width, height };
}

export async function saveCanvasImage(host: NoteHost, path: string, board: Board, style: CSSStyleDeclaration, format: "svg" | "png", show: ShowCards) {
  const { svg, width, height } = await canvasSvg(board, style, show);
  const scale = Math.min(2, 8000 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
  const w = Math.floor(width * scale), h = Math.floor(height * scale);
  if (format === "png") {
    if (!w || !h) throw new Error("too large");
    if (scale < 2 && !window.confirm(t("canvas.reducePng",
      "This canvas is too large for a 2× PNG. Save a smaller PNG ({width} × {height} px)? Choose SVG for full detail.",
      { width: w, height: h }))) return;
    // Keep the entire viewBox. Decode at the target size even for boards
    // whose unscaled dimensions exceed the browser's image limits.
    for (const [key, value] of Object.entries({ width: w, height: h, preserveAspectRatio: "none" })) svg.setAttribute(key, String(value));
  }
  const text = new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "\ufffd");
  const bytes = format === "svg" ? new TextEncoder().encode(text) : await svgPng(text, w, h, true);
  const name = path.split("/").pop()!.replace(/\.canvas$/i, "") + "." + format;
  if (host.saveFile) await host.saveFile(name, bytes);
  else downloadBytes(name, bytes, format === "svg" ? "image/svg+xml" : "image/png");
}
