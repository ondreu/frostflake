// A selection of whole blocks. Selecting text inside one block is the
// browser's; as soon as a selection reaches a second block it is this one, so
// Delete, copy, move, indent and "turn into" always act on complete blocks.
import { Selection, type SelectionBookmark } from "@tiptap/pm/state";
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from "@tiptap/pm/model";
import type { Mappable } from "@tiptap/pm/transform";

/** The index of the top-level block at a position; `side` picks one between two blocks. */
export function blockIndexAt($pos: ResolvedPos, side: 1 | -1 = 1): number {
  const index = $pos.index(0);
  if ($pos.depth > 0) return index;
  return Math.max(0, Math.min($pos.doc.childCount - 1, side < 0 ? index - 1 : index));
}

/** The document position in front of the block at `index`. */
export function blockStart(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index && i < doc.childCount; i += 1) pos += doc.child(i).nodeSize;
  return pos;
}

export class BlockSelection extends Selection {
  /** The first and last selected block. */
  readonly first: number;
  readonly last: number;
  /** The block the selection was started from, and the one it reaches to. */
  readonly anchorBlock: number;
  readonly headBlock: number;

  constructor(doc: PMNode, anchorBlock: number, headBlock: number) {
    const clamp = (index: number): number => Math.max(0, Math.min(doc.childCount - 1, index));
    const a = clamp(anchorBlock);
    const h = clamp(headBlock);
    const from = blockStart(doc, Math.min(a, h));
    const to = blockStart(doc, Math.max(a, h) + 1);
    super(doc.resolve(a <= h ? from : to), doc.resolve(a <= h ? to : from));
    this.anchorBlock = a;
    this.headBlock = h;
    this.first = Math.min(a, h);
    this.last = Math.max(a, h);
  }

  map(doc: PMNode, mapping: Mappable): Selection {
    if (doc.childCount === 0) return Selection.near(doc.resolve(0));
    const from = mapping.mapResult(this.from, 1);
    const to = mapping.mapResult(this.to, -1);
    if (from.pos >= to.pos) return Selection.near(doc.resolve(Math.min(from.pos, doc.content.size)));
    const first = blockIndexAt(doc.resolve(from.pos));
    const last = blockIndexAt(doc.resolve(to.pos), -1);
    return this.anchorBlock <= this.headBlock ? new BlockSelection(doc, first, last) : new BlockSelection(doc, last, first);
  }

  eq(other: Selection): boolean {
    return other instanceof BlockSelection && other.anchor === this.anchor && other.head === this.head;
  }

  content(): Slice {
    return new Slice(Fragment.from(this.$from.doc.slice(this.from, this.to).content), 0, 0);
  }

  toJSON(): { type: string; anchor: number; head: number } {
    return { type: "blocks", anchor: this.anchorBlock, head: this.headBlock };
  }

  static fromJSON(doc: PMNode, json: { anchor: number; head: number }): BlockSelection {
    return new BlockSelection(doc, json.anchor, json.head);
  }

  getBookmark(): SelectionBookmark {
    return new BlockBookmark(this.anchor, this.head);
  }
}

class BlockBookmark implements SelectionBookmark {
  private readonly anchor: number;
  private readonly head: number;

  constructor(anchor: number, head: number) {
    this.anchor = anchor;
    this.head = head;
  }

  map(mapping: Mappable): SelectionBookmark {
    return new BlockBookmark(mapping.map(this.anchor), mapping.map(this.head));
  }

  resolve(doc: PMNode): Selection {
    if (doc.childCount === 0) return Selection.near(doc.resolve(0));
    const at = (pos: number, side: 1 | -1): number => blockIndexAt(doc.resolve(Math.min(pos, doc.content.size)), side);
    return this.anchor <= this.head ? new BlockSelection(doc, at(this.anchor, 1), at(this.head, -1))
      : new BlockSelection(doc, at(this.anchor, -1), at(this.head, 1));
  }
}

Selection.jsonID("blocks", BlockSelection as unknown as Parameters<typeof Selection.jsonID>[1]);
// The browser's own highlight would mark text; the blocks are drawn instead.
BlockSelection.prototype.visible = false;
