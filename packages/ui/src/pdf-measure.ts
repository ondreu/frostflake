// The laid-out column of a note for paper: where it can be cut, and its pages
// as elements. The preview shows these elements and the PDF is written from
// them, so what is seen is what is saved.
import { gapCosts, mergeAtoms, type Atom, type Cut, type Page } from "./pdf-pages.ts";
import type { Break, Geometry } from "./pdf-options.ts";
import { boxesOf, boxOf, paper, type Box } from "./pdf-zoom.ts";

/** What is only for the screen. */
const SCREEN = ".embed-bar, .diagram-options, .drawing-edit, .embed-more-rows, .table-handle, .table-edge-add, .media-handle, .callout-fold, .sr-only, .bv-tabs .icobtn, .bv-tools, .bv-find, .bv-show-more, .pdf-steps, dialog";
const WHOLE = "img, svg, canvas, hr, video, .pdf-whole, .file-row, .katex, .katex-display, .drawing-embed, .mermaid, .pdf-embed, .canvas-embed, .tchips, .bv-card, .bv-board, .bv-calendar";
const OWNER = "p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote, header, summary, figcaption, .pdf-p, .pdf-item-text, div";
const HEADING = "h1, h2, h3, h4, h5, h6, header, summary, figcaption, thead, .embed-head, .embed-base-head, .bv-tabs, .bv-group-head";
const PAD = 8;

export type Column = {
  blocks: HTMLElement[];
  tops: number[]; bottoms: number[];
  cuts: Cut[];
  /** For a cut inside a block: the frames around it, and what comes right after it. */
  around: Map<Cut, { frames: HTMLElement[]; after: Atom & { node: Node } }>;
};

type Found = Atom & { node: Node };

export function measure(root: HTMLElement, room: { width: number; height: number }): Column {
  const zero = boxOf(root).top;
  const blocks = [...root.querySelectorAll<HTMLElement>(":scope > .pdf-block")].filter((block) => boxOf(block).height > .5);
  const boxes = blocks.map((block) => boxOf(block));
  const tops = boxes.map((box) => box.top - zero), bottoms = boxes.map((box) => box.bottom - zero);
  const cuts: Cut[] = [], around: Column["around"] = new Map();
  blocks.forEach((block, index) => {
    const before = blocks[index - 1];
    cuts.push({ y: index ? bottoms[index - 1] : 0, next: tops[index], block: index, inside: false, cost: before ? costAfter(before, block) : 0 });
    const tall = boxes[index].height / room.height;
    const found = atomsOf(block, zero, room.height), lines = mergeAtoms(found) as Found[];
    gapCosts(lines, tall).forEach((cost, gap) => {
      const over = lines[gap], after = lines[gap + 1];
      const row = after.kind === "row" ? after.node as HTMLElement : null;
      const table = row?.closest("table") ?? (after.node.parentElement?.closest("table") || null);
      const shared: HTMLElement[] = [];
      for (let element = after.node.parentElement; element && block.contains(element); element = element.parentElement) if (element.contains(over.node)) shared.push(element);
      const frames = shared.filter((element) => !element.closest("table") && framed(element));
      const head = table?.tHead && table.tHead.rows.length < 4 && shared.includes(table) ? boxOf(table.tHead) : null;
      const y = Math.max(over.bottom, ...edges(over.node, after.node).map((box) => box.bottom - zero)), next = Math.max(y, Math.min(after.top, ...edges(after.node, over.node).map((box) => box.top - zero)));
      const cut: Cut = { y, next, block: index, inside: true, cost,
        // A heading row that is itself most of a page is not repeated.
        ...(head && head.height > 0 && head.height < room.height * .3 && head.bottom - zero <= after.top + 1 && { head: { top: head.top - zero, bottom: head.bottom - zero } }),
        ...(frames.length && { pad: PAD }) };
      cuts.push(cut);
      around.set(cut, { frames, after });
    });
  });
  const end = bottoms[bottoms.length - 1] ?? 0;
  cuts.push({ y: end, next: end, block: blocks.length, inside: false, cost: 0 });
  return { blocks, tops, bottoms, cuts, around };
}

/** The frames that hold one of two neighbours only: a callout after a paragraph starts with its edge, not with its first line. */
function edges(node: Node, other: Node): Box[] {
  const out: Box[] = [];
  for (let element = node.parentElement; element && !element.contains(other); element = element.parentElement)
    if (!element.closest("table") && !getComputedStyle(element).display.startsWith("inline") && framed(element)) out.push(boxOf(element));
  return out;
}

/** Text that leads into what follows stays with it: a heading always, `… as follows:` when it can. */
function costAfter(before: HTMLElement, after: HTMLElement): number {
  if (before.dataset.kind === "heading") return 4;
  if (before.classList.contains("pdf-title")) return 3;
  if (/:\s*$/.test(before.textContent ?? "") && !/heading|rule/.test(after.dataset.kind ?? "")) return .8;
  // A list keeps its first and last lines together.
  return /^list/.test(before.dataset.kind ?? "") && /^list/.test(after.dataset.kind ?? "") ? .1 : 0;
}

function framed(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor) || parseFloat(style.borderLeftWidth) > 0;
}

/** The lines, rows and pictures of a block. */
function atomsOf(block: HTMLElement, zero: number, page: number): Found[] {
  const out: Found[] = [], range = document.createRange();
  const add = (box: Box, node: Node, kind: Atom["kind"], owner: object = node) => {
    if (box.height > .5 && box.width > 0) out.push({ top: box.top - zero, bottom: box.bottom - zero, node, owner, kind });
  };
  const walk = (node: Node, heading: boolean) => {
    if (node instanceof Text) {
      if (!node.data.trim()) return;
      range.selectNodeContents(node);
      const owner = node.parentElement!.closest(OWNER) ?? block;
      for (const box of boxesOf(range)) add(box, node, heading ? "heading" : "line", owner);
      return;
    }
    if (!(node instanceof Element)) return;
    const box = boxOf(node), style = getComputedStyle(node);
    if (style.display === "none" || style.position === "absolute" && node.matches(SCREEN)) return;
    if (node.matches(WHOLE)) {
      // A picture in a line of text belongs to that line.
      const line = style.display.startsWith("inline") && node.parentElement!.closest(OWNER) || node;
      add(box, node, heading ? "heading" : line === node ? "whole" : "line", line);
      return;
    }
    if (node.nodeName === "TR" && box.height < page * .45) { add(box, node, node.closest("thead") ? "heading" : "row", node.closest("table")!); return; }
    const under = heading || node.matches(HEADING);
    for (const child of node.childNodes) walk(child, under);
  };
  walk(block, block.dataset.kind === "heading");
  return out;
}

/** A canvas loses its picture when it is copied. */
export type Stills = Map<HTMLCanvasElement, string>;

function copyOf(block: HTMLElement, stills: Stills): HTMLElement {
  const copy = block.cloneNode(true) as HTMLElement;
  const painted = copy.querySelectorAll("canvas");
  block.querySelectorAll("canvas").forEach((canvas, index) => {
    const image = document.createElement("img"), box = boxOf(canvas);
    image.src = stills.get(canvas) ?? "";
    image.alt = canvas.getAttribute("aria-label") ?? "";
    image.className = "pdf-still";
    image.style.width = `${box.width}px`;
    image.style.height = `${box.height}px`;
    painted[index].replaceWith(image);
  });
  copy.querySelectorAll(SCREEN).forEach((element) => element.remove());
  copy.removeAttribute("data-key");
  return copy;
}

const place = (element: HTMLElement, at: { left: number; top: number; width: number; height: number }) => {
  for (const [name, value] of Object.entries(at)) element.style.setProperty(name, `${value}px`);
  return element;
};
const make = (className: string) => { const element = document.createElement("div"); element.className = className; return element; };

/** What the page's own styles are worked out from. */
export const paperStyle = ({ size, room }: Geometry) => ({ "--pdf-size": `${size}px`, "--pdf-room": `${Math.floor(room.height - 2)}px`, zoom: `${paper.zoom}` });

/** An empty sheet of the paper's size, at 1:1. */
export function sheetOf(geometry: Geometry): HTMLElement {
  const sheet = make("pdf-sheet pdf-paper");
  for (const [name, value] of Object.entries({ width: `${geometry.width}px`, height: `${geometry.height}px`, ...paperStyle(geometry) })) sheet.style.setProperty(name, value);
  return sheet;
}

export function buildPage(column: Column, { start, end }: Page, geometry: Geometry, folio: string | null, stills: Stills): HTMLElement {
  const { height, side, top, bottom, room } = geometry, sheet = sheetOf(geometry);
  const body = place(make("pdf-body"), { left: side, top, width: room.width, height: room.height });
  const root = column.blocks[0]?.parentElement, left = root ? boxOf(root).left : 0;
  const slice = (index: number, from: number, to: number, at: number) => {
    const block = column.blocks[index], cut = from > column.tops[index] + .1 || to < column.bottoms[index] - .1;
    const window = place(make("pdf-slice"), { left: 0, top: at, width: room.width, height: to - from });
    if (cut) window.dataset.cut = "";
    const copy = copyOf(block, stills);
    copy.style.top = `${column.tops[index] - from}px`;
    window.append(copy);
    body.append(window);
  };
  const strip = (cut: Cut, at: number) => {
    for (const frame of [...column.around.get(cut)?.frames ?? []].reverse()) {
      const box = boxOf(frame), style = getComputedStyle(frame);
      const piece = place(make("pdf-strip"), { left: box.left - left, top: at, width: box.width, height: PAD });
      piece.style.background = style.backgroundColor;
      piece.style.borderLeft = `${style.borderLeftWidth} ${style.borderLeftStyle} ${style.borderLeftColor}`;
      piece.style.borderRight = `${style.borderRightWidth} ${style.borderRightStyle} ${style.borderRightColor}`;
      body.append(piece);
    }
  };
  let at = 0;
  if (start.head) { slice(start.block, start.head.top, start.head.bottom, 0); at += start.head.bottom - start.head.top; }
  if (start.pad) { strip(start, at); at += start.pad; }
  for (let index = start.block; index < column.blocks.length; index++) {
    const from = Math.max(start.next, column.tops[index]), to = Math.min(end.y, column.bottoms[index]);
    if (column.tops[index] >= end.y) break;
    if (to - from > .1) slice(index, from, to, at + from - start.next);
  }
  if (end.pad) strip(end, at + end.y - start.next);
  sheet.append(body);
  if (folio) {
    const line = place(make("pdf-folio"), { left: side, top: height - bottom, width: room.width, height: bottom });
    line.append(Object.assign(document.createElement("span"), { textContent: folio }));
    sheet.append(line);
  }
  return sheet;
}

/** How far down the column a point of a page is. */
export function downColumn({ start }: Page, y: number): number {
  return start.next + y - (start.head ? start.head.bottom - start.head.top : 0) - (start.pad ?? 0);
}
/** Where something in the column stands on its page. */
export const onPage = (page: Page, y: number) => y - downColumn(page, 0);

/** The name of a cut that outlives a change of paper or text size: the letter it stands before. */
export function breakAt(column: Column, cut: Cut): Break {
  const block = column.blocks[cut.block], key = block.dataset.key!;
  if (!cut.inside) return { key, offset: 0, nth: 0 };
  const offset = offsetOf(column, cut);
  const same = column.cuts.filter((each) => each.block === cut.block && each.inside && Math.abs(each.y - cut.y) < 4000 && offsetOf(column, each) === offset);
  return { key, offset, nth: same.indexOf(cut) };
}

export function cutFor(column: Column, { key, offset, nth }: Break): Cut | null {
  const index = column.blocks.findIndex((block) => block.dataset.key === key);
  if (index < 0) return null;
  const own = column.cuts.filter((cut) => cut.block === index);
  if (!offset && !nth) return own[0] ?? null;
  const inside = own.filter((cut) => cut.inside);
  let best: Cut | null = null, distance = Infinity;
  const same: Cut[] = [];
  for (const cut of inside) {
    const away = Math.abs(offsetOf(column, cut) - offset);
    if (!away) same.push(cut);
    if (away < distance) { best = cut; distance = away; }
  }
  return same[nth] ?? same[same.length - 1] ?? best;
}

const offsets = new WeakMap<Cut, number>();
function offsetOf(column: Column, cut: Cut): number {
  const known = offsets.get(cut);
  if (known !== undefined) return known;
  const { after } = column.around.get(cut)!, block = column.blocks[cut.block];
  const zero = boxOf(block.parentElement!).top;
  let count = 0;
  const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    if (node === after.node) { count += letterAt(node, after.top + zero); break; }
    if (after.node.contains(node) || after.node.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) break;
    count += node.data.length;
  }
  offsets.set(cut, count);
  return count;
}

/** The first letter of a text that stands at or below `top`. */
function letterAt(node: Text, top: number): number {
  const range = document.createRange();
  let low = 0, high = node.data.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    range.setStart(node, middle);
    range.setEnd(node, middle + 1);
    const boxes = boxesOf(range), box = boxes[boxes.length - 1];
    // Spaces that end a line have no box of their own: they belong to it.
    if (box ? box.top < top - 2 : true) low = middle + 1; else high = middle;
  }
  return low;
}
