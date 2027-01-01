// Decorations a block has from its own text alone: addresses, variables, the
// colours of code. They move with the text, and after a change only the blocks
// that changed are read again. Reading the whole note for every letter took
// time that grew with the note.
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** What a block shows; `start` is the place its content starts at. */
export type Finder = (block: PMNode, start: number) => Decoration[];

/** The blocks `[from, to)` of `next` that are not the ones of `old`, and where they start. Blocks are compared as objects: an edit keeps the others. */
export function changedBlocks(old: PMNode, next: PMNode): { from: number; to: number; pos: number } {
  const most = Math.min(old.childCount, next.childCount);
  let from = 0, pos = 0;
  while (from < most && old.child(from) === next.child(from)) { pos += next.child(from).nodeSize; from += 1; }
  let end = 0;
  while (end < most - from && old.child(old.childCount - 1 - end) === next.child(next.childCount - 1 - end)) end += 1;
  return { from, to: next.childCount - end, pos };
}

/** Everything `find` sees in the note. */
export function readBlocks(doc: PMNode, find: Finder): DecorationSet {
  const found: Decoration[] = [];
  doc.forEach((block, offset) => { found.push(...find(block, offset + 1)); });
  return DecorationSet.create(doc, found);
}

/** `set` after `tr`, with the changed blocks read again. */
export function rereadBlocks(set: DecorationSet, tr: Transaction, find: Finder): DecorationSet {
  if (!tr.docChanged) return set;
  const { from, to, pos } = changedBlocks(tr.before, tr.doc);
  let next = set.map(tr.mapping, tr.doc);
  let at = pos;
  const found: Decoration[] = [];
  for (let index = from; index < to; index += 1) {
    const block = tr.doc.child(index);
    found.push(...find(block, at + 1));
    at += block.nodeSize;
  }
  const gone = at > pos ? next.find(pos, at) : [];
  if (gone.length) next = next.remove(gone);
  return found.length ? next.add(tr.doc, found) : next;
}

/** A table, a callout, a task and the like, in the wrapper React draws them in; formulas and footnotes stand as text does. */
const isDrawn = (block: PMNode) => block.type.name === "atomUnit" && !STANDS_AS_TEXT.has(String(block.attrs.kind));
export const STANDS_AS_TEXT: ReadonlySet<string> = new Set(["footnote_definition", "math_block"]);

/**
 * The space above a block where it is not the usual one, as a class. A style
 * rule that looks at the block before (`.unit + .unit`) has Chromium work out
 * every block of the note again whenever one is added.
 */
function spaceAbove(block: PMNode, above: PMNode | null): string | null {
  const atom = isDrawn(block), aboveAtom = !!above && isDrawn(above);
  if (above && atom !== aboveAtom && (atom ? block : above).attrs.kind === "task") return "task-apart";
  if (atom) return null;
  const item = block.attrs.kind === "list_item";
  // The first block, and one under a drawn block, which keeps its own distance.
  if (!above || aboveAtom) return item ? null : "close";
  return item && above.attrs.kind !== "list_item" ? "spaced" : null;
}

function spacesIn(doc: PMNode, from: number, to: number, pos: number): Decoration[] {
  const found: Decoration[] = [];
  for (let index = from, at = pos; index < to; at += doc.child(index).nodeSize, index += 1) {
    const name = spaceAbove(doc.child(index), index ? doc.child(index - 1) : null);
    if (name) found.push(Decoration.node(at, at + doc.child(index).nodeSize, { class: name }, { space: name }));
  }
  return found;
}

/**
 * A set of decorations that are each on a whole block, and none on anything in
 * one. The editor asks it for every block what it has inside, and goes through
 * all of its decorations each time: for thousands of both that took longer than
 * everything else a letter does. The answer is always the same.
 */
export function onBlocks(set: DecorationSet): DecorationSet {
  if (set !== DecorationSet.empty) (set as unknown as { forChild: () => DecorationSet }).forChild = () => DecorationSet.empty;
  return set;
}

export const readSpaces = (doc: PMNode): DecorationSet => onBlocks(DecorationSet.create(doc, spacesIn(doc, 0, doc.childCount, 0)));

/** The spaces after `tr`: those of the changed blocks and of the one under them are read again. */
export function rereadSpaces(set: DecorationSet, tr: Transaction): DecorationSet {
  if (!tr.docChanged) return set;
  const { from, to, pos } = changedBlocks(tr.before, tr.doc);
  const last = Math.min(tr.doc.childCount, to + 1);
  let end = pos;
  for (let index = from; index < last; index += 1) end += tr.doc.child(index).nodeSize;
  const found = spacesIn(tr.doc, from, last, pos);
  const moved = set.map(tr.mapping, tr.doc);
  // A block that ends where the first of these begins is not one of them.
  const had = moved.find(pos, end).filter((each) => each.from >= pos && each.from < end);
  const same = had.length === found.length && had.every((each, at) => each.from === found[at]!.from && each.to === found[at]!.to && each.spec.space === found[at]!.spec.space);
  return onBlocks(same ? moved : moved.remove(had).add(tr.doc, found));
}
