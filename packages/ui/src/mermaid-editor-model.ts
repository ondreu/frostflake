/** Pure helpers behind the visual Mermaid editor: no React, no host, no I/O. */
import type { MermaidModel } from "./host";
import type { Patch } from "./units";

export type EditorNode = { id: string; label: string; shape: string };
/** `index` is the arrow's place among all arrows: two arrows can join the same nodes. */
export type EditorEdge = { index: number; from: string; to: string; label: string | null };
export type EditorModel = { direction: string; nodes: EditorNode[]; edges: EditorEdge[] };

/** The subset the visual flowchart editor draws. Unknown shapes keep their id and text. */
export function editorModel(model: MermaidModel): EditorModel {
  return {
    direction: model.direction || "TD",
    nodes: (model.nodes ?? []).map((node) => ({
      id: node.id,
      label: node.label ?? node.id,
      shape: node.shape,
    })),
    edges: (model.edges ?? []).map((edge) => ({ index: edge.index, from: edge.from, to: edge.to, label: edge.label })),
  };
}

/**
 * How many mermaid fences of a note open before `start` (a byte offset): the
 * index of the one that opens there. Fences are paired as the shared core
 * pairs them, so a diagram shown as text inside a longer fence is not counted.
 */
export function mermaidFenceIndex(source: string, start: number): number {
  const encoder = new TextEncoder();
  let index = 0;
  let byte = 0;
  let open: { mark: string; run: number } | null = null;
  for (const line of source.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (byte >= start) break;
    const fence = /^\s*(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      const mark = fence[1][0];
      if (!open) {
        open = { mark, run: fence[1].length };
        if (fence[2].trim().split(/\s+/)[0].toLowerCase() === "mermaid") index += 1;
      } else if (mark === open.mark && fence[1].length >= open.run) open = null;
    }
    byte += encoder.encode(line).length;
  }
  return index;
}

/** Words Mermaid reads as part of its own syntax, so a node cannot be called that. */
const RESERVED = new Set(["end", "graph", "flowchart", "subgraph", "style", "linkstyle", "classdef", "class",
  "click", "call", "href", "interpolate", "default", "direction"]);

/** Why `name` cannot be a node's name in the source, or null when it can. */
export function nodeNameProblem(name: string, taken: readonly string[]): "empty" | "syntax" | "taken" | null {
  if (!name) return "empty";
  if (!/^[\p{L}\p{N}_]+(-[\p{L}\p{N}_]+)*$/u.test(name) || RESERVED.has(name.toLowerCase())) return "syntax";
  return taken.includes(name) ? "taken" : null;
}

/** Whether two texts are the same apart from line endings, which a text field does not keep. */
export function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n?/g, "\n") === b.replace(/\r\n?/g, "\n");
}

/**
 * A minimal patch for a hand-edited diagram body, in the note's bytes. What
 * the user did not touch is never written. A text field hands back LF for
 * every line ending, so the texts are compared with LF and mapped back: the
 * file keeps its own endings, and new lines take the diagram's.
 */
export function mermaidSourcePatch(body: string, bodyStart: number, bodyEnd: number, next: string): Patch | null {
  const old = body.replace(/\r\n?/g, "\n");
  const now = next.replace(/\r\n?/g, "\n");
  if (old === now) return null;
  const limit = Math.min(old.length, now.length);
  let prefix = 0;
  while (prefix < limit && old[prefix] === now[prefix]) prefix += 1;
  // Never cut a surrogate pair: half an emoji has no bytes of its own.
  if (/[\uD800-\uDBFF]/.test(old[prefix - 1] ?? "")) prefix -= 1;
  let suffix = 0;
  while (suffix < limit - prefix && old[old.length - 1 - suffix] === now[now.length - 1 - suffix]) suffix += 1;
  if (/[\uDC00-\uDFFF]/.test(old[old.length - suffix] ?? "")) suffix -= 1;
  // The same places in the body as the file has it, with its CRLFs.
  const endings = [...body.matchAll(/\r\n/g)].map((match, index) => (match.index ?? 0) - index);
  const inBody = (at: number) => at + endings.filter((ending) => ending < at).length;
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const inserted = now.slice(prefix, now.length - suffix);
  return {
    startByte: bodyStart + bytes(body.slice(0, inBody(prefix))),
    endByte: bodyEnd - bytes(body.slice(inBody(old.length - suffix))),
    replacement: endings.length ? inserted.replace(/\n/g, "\r\n") : inserted,
  };
}

/** Node positions from the approved reference (viewBox 560x460). */
export function flowchartLayout(ids: string[], direction: string): Record<string, { x: number; y: number }> {
  const count = ids.length;
  if (!count) return {};
  const lr = direction === "LR" || direction === "RL";
  const columns = lr ? Math.min(count, 3) : Math.ceil(count / 4);
  const rows = lr ? Math.ceil(count / 3) : Math.min(count, 4);
  const positions: Record<string, { x: number; y: number }> = {};
  ids.forEach((id, i) => {
    const column = lr ? i % columns : Math.floor(i / rows);
    const row = lr ? Math.floor(i / columns) : i % rows;
    positions[id] = {
      x: 70 + (420 / Math.max(1, columns - 1)) * column,
      y: 75 + (310 / Math.max(1, rows - 1)) * row,
    };
  });
  return positions;
}
