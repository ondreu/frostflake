import { arrowPath, canvasColor, drawCurve, edgeCurve, groupsInOrder, LABEL_LINE, labelLines, pictureBounds, type Canvas, type CanvasNode, type Rect } from "./canvas";
import { hasScheme, isRemoteSource, imageSrcToVaultPath } from "./attachment-paths";
import { plain } from "./canvas-words";
import { soleFence } from "./canvas-embed";
import { isDrawingPath, loadExcalidrawFonts, parseScene } from "./drawing-model";
import { downloadBytes } from "./grid-controls";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { svgPng } from "./svg-png";
import { titleOf } from "./note-names.ts";
import { kindFromName } from "./tree";

type Board = Pick<Canvas, "nodes" | "edges">;
const font = "Arial, Helvetica, sans-serif";

function place(element: SVGElement, attrs: Record<string, string | number>) {
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
}

function add<K extends keyof SVGElementTagNameMap>(parent: SVGElement, tag: K, attrs: Record<string, string | number>) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  place(element, attrs);
  parent.append(element);
  return element;
}

function box({ x, y, width, height }: Rect) { return { x, y, width, height }; }

// Only vault bytes go into image elements. Decode before committing the card
// so missing, corrupt and unsupported images all get the same named fallback.
async function picture(host: NoteHost, path: string) {
  const kind = kindFromName(path);
  if (kind.kind !== "image" || !host.readAttachment) return null;
  const { bytes } = await host.readAttachment(path, { localOnly: true });
  const image = new Image();
  image.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(new Blob([bytes], { type: kind.mime }));
  });
  await image.decode();
  return image;
}

async function media(svg: SVGSVGElement, host: NoteHost, node: CanvasNode, index: number) {
  const path = node.type === "file" ? node.file : node.type === "group" ? node.background : undefined;
  if (!path || hasScheme(path) || isRemoteSource(path)) return false;
  try {
    if (isDrawingPath(path)) {
      const note = await host.readNote(path);
      const scene = parseScene((await host.readDrawing(path, note.source)).scene);
      loadExcalidrawFonts();
      const { drawingPicture } = await import("./drawing-picture");
      const drawing = await drawingPicture(scene);
      if (drawing.querySelector("foreignObject, script") || !drawing.querySelector("path, text, image, rect, ellipse")) return false;
      // Repeated drawings can have the same clip and image IDs.
      for (const el of drawing.querySelectorAll("*")) {
        if (el.id) el.id = `d${index}-${el.id}`;
        for (const attr of Array.from(el.attributes)) {
          if (attr.localName === "href" && attr.value.startsWith("#")) attr.value = `#d${index}-${attr.value.slice(1)}`;
          if (attr.value.includes("url(#")) attr.value = attr.value.replaceAll("url(#", `url(#d${index}-`);
        }
      }
      // Match the theme treatment of .drawing-picture in ui.css.
      if (document.documentElement.dataset.theme === "dark") drawing.style.filter = "invert(93%) hue-rotate(180deg)";
      place(drawing, box(node));
      svg.append(drawing);
      return true;
    }
    const image = await picture(host, path);
    if (!image) return false;
    const style = node.type === "group" ? node.backgroundStyle ?? "cover" : "ratio";
    const tile = style === "repeat";
    const size = { width: image.naturalWidth, height: image.naturalHeight };
    const parent = tile ? add(svg, "pattern", { id: "tile" + index, patternUnits: "userSpaceOnUse", ...size }) : svg;
    const element = add(parent, "image", { ...(tile ? size : box(node)), preserveAspectRatio: style === "cover" ? "xMidYMid slice" : "xMidYMid meet" });
    element.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", image.src);
    if (tile) add(svg, "rect", { ...box(node), fill: `url(#tile${index})` });
    return true;
  } catch { return false; }
}

function* wrap(ctx: CanvasRenderingContext2D, text: string, width: number) {
  let line = "";
  for (const part of text.split(/(\s+)/)) {
    if (ctx.measureText(line + part).width <= width) { line += part; continue; }
    if (line) yield line.trimEnd();
    line = "";
    for (const letter of part.trimStart()) {
      if (line && ctx.measureText(line + letter).width > width) { yield line; line = ""; }
      line += letter;
    }
  }
  yield line;
}

function words(svg: SVGSVGElement, ctx: CanvasRenderingContext2D, node: CanvasNode, text: string) {
  const size = node.type === "text" && node.textSize === "large" ? 22 : 15;
  const card = add(svg, "svg", { ...box(node), overflow: "hidden" });
  let y = 12;
  for (const line of text.split(/\r?\n/)) {
    const heading = node.type === "text" && /^(#{1,6})\s+(.*)$/.exec(line);
    const value = node.type !== "text" ? line : plain(heading ? heading[2] : line);
    const height = heading ? size * ([1, 1.6, 1.35, 1.15][heading[1].length] ?? 1) : size;
    const weight = heading || node.type === "file" ? 700 : 400;
    ctx.font = `${weight} ${height}px ${font}`;
    for (const row of wrap(ctx, value, node.width - 32)) {
      if (y >= node.height) return;
      add(card, "text", { x: 16, y: y + height, "font-size": height, "font-weight": weight }).textContent = row;
      y += height * 1.45;
    }
  }
}

async function canvasSvg(host: NoteHost, path: string, board: Board, style: CSSStyleDeclaration) {
  const bounds = pictureBounds(board);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!bounds || !ctx) throw new Error("no picture");
  const token = (key: string) => style.getPropertyValue(key).trim();
  const ink = token("--ink"), ground = token("--color-canvas"), panel = token("--panel");
  const color = (node: { color?: string }) => canvasColor(node.color)?.replace(/var\(([^,]+), (.+)\)/, (_, key, fallback) => token(key) || fallback);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  place(svg, { "font-family": font, fill: ink });
  const background = add(svg, "rect", { fill: ground });
  let left = bounds.x, right = left + bounds.width;
  function label(value: string, x: number, y: number, center: boolean) {
    const size = center ? 14 : 15;
    ctx!.font = `${size}px ${font}`;
    // Broken into lines as the board shows it, around the middle of its line.
    const lines = center ? labelLines(value) : [value], step = size * LABEL_LINE;
    if (!lines.length) return;
    const width = Math.ceil(Math.max(...lines.map((line) => ctx!.measureText(line).width))) + 16;
    y -= (lines.length - 1) / 2 * step;
    const start = center ? x - width / 2 : x;
    left = Math.min(left, start);
    right = Math.max(right, start + width);
    add(svg, "rect", { x: start, y: y - 17, width, height: 24 + (lines.length - 1) * step, rx: 6, fill: center ? ground : panel });
    lines.forEach((line, at) => {
      add(svg, "text", { x: center ? x : start + 8, y: y + at * step, "font-size": size, fill: token("--ink-2"), ...(center ? { "text-anchor": "middle" } : {}) }).textContent = line;
    });
  }

  let index = 0;
  for (const node of groupsInOrder(board.nodes)) {
    if (node.type !== "group") continue;
    const hue = color(node);
    add(svg, "rect", { ...box(node), rx: 10, stroke: hue ?? token("--line-2"), "stroke-width": 1.5,
      fill: hue ?? ink, "fill-opacity": hue ? .08 : .03 });
    const shown = await media(svg, host, node, index++);
    if (node.label) label(node.label, node.x, node.y - 12, false);
    if (node.background && !shown) words(svg, ctx, node, node.background.split("/").pop()!);
  }
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  for (const edge of board.edges) {
    const from = byId.get(edge.fromNode), to = byId.get(edge.toNode);
    if (!from || !to) continue;
    const curve = edgeCurve(from, to, edge.fromSide, edge.toSide);
    const { path, middle } = drawCurve(curve);
    const hue = color(edge);
    const group = add(svg, "g", { opacity: hue ? 1 : .45 });
    add(group, "path", { d: path, fill: "none", stroke: hue ?? ink, "stroke-width": 2.5 });
    const heads = arrowPath(curve, { from: edge.fromArrow, to: edge.toArrow });
    if (heads) add(group, "path", { d: heads, fill: hue ?? ink });
    if (edge.label) label(edge.label, middle.x, middle.y + 5, true);
  }
  for (const node of board.nodes) {
    if (node.type === "group") continue;
    let content = node.type === "link" ? node.url : node.type === "file" ? node.file.split("/").pop()! + (node.subpath ?? "") : node.text;
    let written = false;
    if (node.type === "file") {
      if (await media(svg, host, node, index++)) continue;
      if (/\.md$/i.test(node.file) && !node.subpath && !isDrawingPath(node.file) && !hasScheme(node.file) && !isRemoteSource(node.file)) {
        const note = await host.readNote(node.file).catch(() => null);
        // As the card shows it: its name and its text, without the properties and a title that says the name again.
        const name = titleOf(node.file) ?? node.file.split("/").pop()!.replace(/\.md$/i, "");
        const body = (note?.source ?? "").replace(/^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/, "").trimStart();
        const first = /^#[ \t]+(.*?)[ \t]*(?:\r?\n|$)/.exec(body);
        content = `### ${name}\n${first?.[1] === name ? body.slice(first[0].length).trimStart() : body}`;
        written = true;
      }
    } else if (node.type === "text") {
      const live = soleFence(node.text);
      const wiki = /^!\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/.exec(node.text.trim());
      const image = /^!\[([^\]]*)\]\((.+)\)$/.exec(node.text.trim());
      if (wiki || image) {
        const file = wiki ? wiki[1] : imageSrcToVaultPath(path, image![2]);
        if (file && await media(svg, host, { ...node, type: "file", file }, index++)) continue;
        content = (wiki?.[1] || image?.[1] || image?.[2] || node.text).split("/").pop()!;
      } else if (live) content = live.kind === "hearth" ? live.body.split("\n")[1] || live.kind : live.kind;
    }
    const hue = color(node);
    add(svg, "rect", { ...box(node), rx: 10, fill: panel, stroke: hue ?? token("--line-2"), "stroke-width": 1.5 });
    if (hue) add(svg, "rect", { ...box(node), rx: 10, fill: hue, opacity: .09 });
    words(svg, ctx, written ? { ...node, type: "text", text: content } as CanvasNode : node, content);
  }
  const width = Math.ceil(right - left) + 48, height = Math.ceil(bounds.height) + 48;
  const x = left - 24, y = bounds.y - 24;
  place(background, { x, y, width, height });
  place(svg, { viewBox: `${x} ${y} ${width} ${height}`, width, height });
  return { svg, width, height };
}

export async function saveCanvasImage(host: NoteHost, path: string, board: Board, style: CSSStyleDeclaration, format: "svg" | "png") {
  const { svg, width, height } = await canvasSvg(host, path, board, style);
  const scale = Math.min(2, 8000 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
  const w = Math.floor(width * scale), h = Math.floor(height * scale);
  if (format === "png") {
    if (!w || !h) throw new Error("too large");
    if (scale < 2 && !window.confirm(t("canvas.reducePng",
      "This canvas is too large for a 2× PNG. Save a smaller PNG ({width} × {height} px)? Choose SVG for full detail.",
      { width: w, height: h }))) return;
    // Keep the entire viewBox. Decode at the target size even for boards
    // whose unscaled dimensions exceed the browser's image limits.
    place(svg, { width: w, height: h, preserveAspectRatio: "none" });
  }
  const text = new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "�");
  const bytes = format === "svg" ? new TextEncoder().encode(text) : await svgPng(text, w, h, true);
  const name = path.split("/").pop()!.replace(/\.canvas$/i, "") + "." + format;
  if (host.saveFile) await host.saveFile(name, bytes);
  else downloadBytes(name, bytes, format === "svg" ? "image/svg+xml" : "image/png");
}
