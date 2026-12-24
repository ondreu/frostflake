import {
  GRID, bounds, movedWith, newCanvasId, type Canvas, type CanvasEdge, type CanvasNode, type Point,
} from "./canvas.ts";
import type { CanvasChange, CanvasNewEdge, CanvasNewNode } from "./host";

// Copying and pasting on a canvas. Copied cards travel twice: as themselves,
// for a canvas, and as their words, for anything else. What comes from
// elsewhere becomes a text card, or a link card when it is an address.

/** The clipboard type that holds the cards themselves. */
export const CARDS = "application/x-frostflake-canvas";

export type Clip = { nodes: CanvasNode[]; edges: CanvasEdge[] };

/** What was copied last and how it reads as words, for a clipboard that keeps only words. */
let last: { words: string; data: string } | null = null;

/** The selected cards, what stands in a selected group, and the connections among them; null for none. */
export function clipOf(canvas: Pick<Canvas, "nodes" | "edges">, ids: string[]): Clip | null {
  const taken = movedWith(canvas.nodes, ids);
  const nodes = canvas.nodes.filter((node) => taken.has(node.id));
  return nodes.length ? { nodes, edges: canvas.edges.filter((edge) => taken.has(edge.fromNode) && taken.has(edge.toNode)) } : null;
}

/** A color the core accepts; any other stays behind. */
const paint = (color?: string) => (color && /^([1-6]|#[0-9a-f]{6})$/i.test(color) ? { color } : {});

/**
 * Whether a paste gives back all of the clip. A group's background image, a
 * color written another way and fields of another program are not carried, so
 * such cards are copied, never cut.
 */
export const wholeClip = (clip: Clip) => ![...clip.nodes, ...clip.edges].some((item) =>
  item.more || (item.color && !paint(item.color).color) || ("background" in item && item.background));

const wordsOf = (node: CanvasNode) => node.type === "text" ? node.text.replace(/\n+$/, "")
  : node.type === "file" ? `[[${node.file.replace(/\.md$/i, "")}${node.subpath ?? ""}]]`
    : node.type === "link" ? node.url : node.label ?? "";

/** What goes on the clipboard for a clip; it is remembered for a paste that gets the words alone. */
export function copied(clip: Clip): { words: string; data: string } {
  last = { words: clip.nodes.map(wordsOf).filter(Boolean).join("\n\n"), data: JSON.stringify(clip) };
  return last;
}

/** The cards on the clipboard, or null when it holds something else. */
export function readClip(data: string, words: string): Clip | null {
  const same = (text: string) => text.replace(/\r\n?/g, "\n");
  const source = data || (last && same(words) === same(last.words) ? last.data : "");
  if (!source) return null;
  try {
    const clip = JSON.parse(source) as Clip;
    return Array.isArray(clip.nodes) && clip.nodes.length && Array.isArray(clip.edges) ? clip : null;
  } catch { return null; }
}

/** Words from elsewhere as a card: an address alone is a link card. Null for nothing to paste. */
export function wordsClip(words: string): Clip | null {
  const text = words.replace(/\r\n?/g, "\n");
  if (!text.trim()) return null;
  const place = { id: "words", x: 0, y: 0 };
  return { edges: [], nodes: [/^https?:\/\/\S+$/i.test(text.trim())
    ? { ...place, type: "link", url: text.trim(), width: 400, height: 300 }
    // A few words are a new text card like any other; a passage, or a task, has the usual text.
    : text.trim().length <= 200 && !/^[ \t]*(```|~~~)/m.test(text)
      ? { ...place, type: "text", text, textSize: "large", width: 320, height: Math.min(480, Math.max(140, 40 + 32 * text.split("\n").length)) }
      : { ...place, type: "text", text, width: 260, height: Math.min(400, Math.max(140, 40 + 24 * text.split("\n").length)) }] };
}

/** The changes that add a clip around `at` under new ids, and the ids of its cards. */
export function pasteChanges(clip: Clip, canvas: Pick<Canvas, "nodes" | "edges">, at: Point): { changes: CanvasChange[]; ids: string[] } {
  const box = bounds(clip.nodes);
  if (!box) return { changes: [], ids: [] };
  const taken = new Set([...canvas.nodes, ...canvas.edges].map((item) => item.id));
  const fresh = () => { const id = newCanvasId(taken); taken.add(id); return id; };
  let [dx, dy] = [at.x - box.width / 2, at.y - box.height / 2].map((value, axis) =>
    Math.round(value / GRID) * GRID - (axis ? box.y : box.x));
  // A paste where the last one landed goes down and right, so both are seen.
  while (clip.nodes.some((node) => canvas.nodes.some((other) => other.x === node.x + dx && other.y === node.y + dy))) { dx += 2 * GRID; dy += 2 * GRID; }
  const ids = new Map(clip.nodes.map((node) => [node.id, fresh()]));
  const changes = clip.nodes.map((node): CanvasChange => {
    const base = { id: ids.get(node.id)!, x: node.x + dx, y: node.y + dy, width: node.width, height: node.height, ...paint(node.color) };
    const added: CanvasNewNode = node.type === "text" ? { ...base, type: "text", text: node.text, ...(node.textSize ? { textSize: node.textSize } : {}) }
      : node.type === "file" ? { ...base, type: "file", file: node.file, ...(node.subpath ? { subpath: node.subpath } : {}) }
        : node.type === "link" ? { ...base, type: "link", url: node.url }
          : { ...base, type: "group", ...(node.label ? { label: node.label } : {}) };
    return { op: "add", node: added };
  });
  for (const edge of clip.edges) {
    const [fromNode, toNode] = [ids.get(edge.fromNode), ids.get(edge.toNode)];
    if (!fromNode || !toNode) continue;
    const added: CanvasNewEdge = { id: fresh(), fromNode, toNode,
      ...(edge.fromSide ? { fromSide: edge.fromSide } : {}), ...(edge.toSide ? { toSide: edge.toSide } : {}),
      ...(edge.fromArrow ? { fromEnd: "arrow" } : {}), ...(edge.toArrow ? {} : { toEnd: "none" }),
      ...(edge.label ? { label: edge.label } : {}), ...paint(edge.color) };
    changes.push({ op: "connect", edge: added });
  }
  return { changes, ids: [...ids.values()] };
}
