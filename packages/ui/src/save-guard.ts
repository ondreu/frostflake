// The last look before the editor writes: a save may change only what the user
// edited. Two things can break that, and both are checked here without asking
// how the plan came to be: the editor's blocks no longer belong to the blocks
// on the page (or to the note's bytes), or a patch reaches into a block nobody
// touched. Pure, so `node --test` runs it.
import type { LiveBlock } from "./block-writer.ts";
import type { Patch, UnitLike } from "./edit-map.ts";

/** A block as the editor keeps it, beside the node that is on the page. */
type Kept<C> = { kind: "text" | "code" | "atom"; unit: { hash: string } | null; base: C | null };
type Drawn<C> = { type: { name: string }; attrs: Record<string, unknown>; content: C };

const NODES = { text: "textUnit", code: "codeUnit", atom: "atomUnit" };

/**
 * Whether each entry is that of the node at its place, and each unit one of
 * the note as it was last read. Content is compared as objects: the page keeps
 * the very object of a block that was not edited, wherever it moves.
 */
export function inStep<C extends { size: number }>(entries: readonly Kept<C>[], nodes: readonly Drawn<C>[], units: readonly object[]): boolean {
  if (entries.length !== nodes.length) return false;
  const known = new Set(units);
  return entries.every((entry, i) => {
    const node = nodes[i];
    if (node.type.name !== NODES[entry.kind] || (entry.unit && !known.has(entry.unit))) return false;
    if (entry.kind === "atom") return !entry.unit || node.attrs.hash === entry.unit.hash;
    // An edited block; were it another one's untouched text, the two would have changed places.
    return node.content === entry.base || !node.content.size || !entries.some(({ base }) => base === node.content);
  });
}

/**
 * Whether `patches` leave every untouched block of the note as it is, byte for
 * byte, and in its place among the others. A patch may end where such a block
 * starts, and start where it ends.
 */
export function sparesUntouched(bytes: Uint8Array, units: readonly UnitLike[], blocks: readonly LiveBlock[], patches: readonly Patch[]): boolean {
  const order = new Map(units.map((unit, i) => [unit, i]));
  let last = -1;
  const kept: { start: number; end: number }[] = [];
  for (const { unit, clean } of blocks) {
    if (!unit) {
      if (clean) return false;
      continue;
    }
    const at = order.get(unit) ?? -1;
    if (at <= last) return false;
    last = at;
    if (!clean) continue;
    let { end } = unit;
    // The line ending belongs to what follows: a block put under the last one of a note needs its own.
    while (end > unit.start && (bytes[end - 1] === 0x0a || bytes[end - 1] === 0x0d)) end -= 1;
    kept.push({ start: unit.start, end });
  }
  let k = 0;
  let from = 0;
  for (const { startByte, endByte } of patches) {
    if (startByte < from || endByte < startByte || endByte > bytes.length) return false;
    from = endByte;
    while (k < kept.length && kept[k].end <= startByte) k += 1;
    if (k < kept.length && kept[k].start < endByte) return false;
    // Text put into the middle of one.
    if (k < kept.length && startByte === endByte && kept[k].start < startByte) return false;
  }
  return true;
}
