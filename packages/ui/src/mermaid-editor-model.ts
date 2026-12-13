/** Pure helpers behind the visual Mermaid editor: no React, no host, no I/O. */
import type { MermaidModel } from "./host";
import type { Patch } from "./units";

export type EditorNode = { id: string; label: string; shape: string };
export type EditorEdge = { from: string; to: string; label: string | null };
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
    edges: (model.edges ?? []).map((edge) => ({ from: edge.from, to: edge.to, label: edge.label })),
  };
}

/** Which mermaid fence of a note starts before `start` (byte offset). */
export function mermaidFenceIndex(source: string, start: number): number {
  const fences = /^(`{3,}|~{3,})[ \t]*mermaid\b/gim;
  const encoder = new TextEncoder();
  let index = 0;
  for (const match of source.matchAll(fences)) {
    const byte = encoder.encode(source.slice(0, match.index ?? 0)).length;
    if (byte >= start) break;
    index += 1;
  }
  return index;
}

/**
 * A minimal patch for a hand-edited diagram body. Prefix and suffix bytes the
 * user did not touch are never written; CRLF and other fences stay byte-exact.
 */
export function mermaidSourcePatch(body: string, bodyStart: number, bodyEnd: number, next: string): Patch | null {
  if (body === next) return null;
  const limit = Math.min(body.length, next.length);
  let prefix = 0;
  while (prefix < limit && body[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < limit - prefix && body[body.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1;
  return {
    startByte: bodyStart + prefix,
    endByte: bodyEnd - suffix,
    replacement: next.slice(prefix, next.length - suffix),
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
