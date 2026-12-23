// Where an embed stands in a note's bytes. A block may change between drawing
// an embed and changing it (typed text is saved first), so an embed is looked
// up at the moment of the write; when it is not surely there, it is not found.
// Pure, so `node --test` runs it.
import type { Inline, Unit } from "./units.ts";

type Range = { start: number; end: number };
/** Finds one embed again in its block as the block is now. */
export type EmbedSpot = (unit: Unit, bytes: Uint8Array) => Range | null;

/** Which file an embed or a wiki link names; null for any other node. */
export const embedAddress = (inline: Inline): string | null =>
  inline.t === "embed" ? `![[${inline.target}` : inline.t === "image" ? `![](${inline.src}`
    : inline.t === "wikilink" ? `[[${inline.target}` : null;

/** The embed of the same file that starts at byte `start`, inside bold and the like included. */
export function embedAt(nodes: Inline[], embed: Inline, start: number): Range | null {
  for (const node of nodes) {
    const found = "children" in node ? embedAt(node.children, embed, start)
      : node.start === start && embedAddress(node) === embedAddress(embed) ? node : null;
    if (found) return found;
  }
  return null;
}

const text = (bytes: Uint8Array, start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));

/** An embed in a block that is only drawn (a callout): found while the whole block is as it was. */
export function exactEmbed(unit: Unit, bytes: Uint8Array, start: number, end: number): EmbedSpot {
  const raw = text(bytes, unit.start, unit.end);
  const at = start - unit.start;
  return (now, latest) => text(latest, now.start, now.end) === raw
    ? { start: now.start + at, end: now.start + at + end - start } : null;
}

/** An embed in a table's cell: found while its own cell is as it was; other cells may have changed. */
export function cellEmbed(unit: Unit, bytes: Uint8Array, start: number, end: number): EmbedSpot | null {
  const row = unit.cells.findIndex((cells) => cells.some((cell) => cell.start <= start && end <= cell.end));
  if (row < 0) return null;
  const column = unit.cells[row].findIndex((cell) => cell.start <= start && end <= cell.end);
  const cell = unit.cells[row][column];
  const raw = text(bytes, cell.start, cell.end);
  return (now, latest) => {
    const found = now.kind === "table" && now.cells.length === unit.cells.length ? now.cells[row][column] : undefined;
    if (!found || text(latest, found.start, found.end) !== raw) return null;
    return { start: found.start + start - cell.start, end: found.start + end - cell.start };
  };
}
