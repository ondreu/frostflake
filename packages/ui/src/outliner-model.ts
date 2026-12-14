import type { Patch } from "./units";

export type OutlineLine = {
  index: number; start: number; end: number; indent: number; depth: number;
  marker: string; text: string; eol: string;
};
export type Outline = { lines: OutlineLine[]; byteLength: number };
export type OutlineOp = "indent" | "outdent" | "move-up" | "move-down" | "edit";
export function parseOutline(_source: string): Outline { return { lines: [], byteLength: 0 }; }
export function subtreeRange(_lines: OutlineLine[], _index: number): { first: number; last: number } { return { first: 0, last: 0 }; }
export function outlinePatches(_source: string, _op: OutlineOp, _id: number, _value?: string): Patch[] { return []; }
export function visibleLines(_lines: OutlineLine[], _folded: number[], _zoom: number | null): number[] { return []; }
export function applyOutlinePatches(source: string, _patches: Patch[]): string { return source; }
