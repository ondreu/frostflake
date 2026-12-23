// Inline text of the note editor, shared by its blocks and a table's cells:
// between ProseMirror nodes and Markdown pieces, and the marks typed or toggled.
import type { Mark as PMMark, Node as PMNode, Schema } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { inlineRule } from "./block-model";
import { ATOM, atomKey, markKey, type CharMap, type MarkSpec, type Piece } from "./edit-map";
import type { FormatMark } from "./format-bar";
import type { Inline } from "./units";
import { NOT_IN_CODE, codeSpanAt, expandToCodeSpans, hasCode, markRanges, planMark } from "./inline-format-model";

export function markSpec(mark: PMMark): MarkSpec {
  return { type: mark.type.name as MarkSpec["type"], href: mark.attrs.href as string | undefined };
}

/** The text, mark keys (one per UTF-16 unit) and atoms' Markdown of a text or code node. */
export function textAndMarks(node: PMNode): { text: string; marks: string[]; raws: Record<number, string> } {
  let text = "";
  const marks: string[] = [];
  const raws: Record<number, string> = {};
  node.forEach((child) => {
    const specs = child.marks.map(markSpec);
    if (child.isText) {
      const key = markKey(specs);
      const value = child.text ?? "";
      for (let i = 0; i < value.length; i += 1) marks.push(key);
      text += value;
    } else if (child.type.name === "inlineAtom") {
      raws[text.length] = String(child.attrs.raw ?? "");
      text += ATOM;
      marks.push(atomKey(specs));
    }
  });
  return { text, marks, raws };
}

/** An inline node JSON with its byte ranges removed, as the `inlineAtom` attribute stores it. */
export function stripRanges(node: Inline): Record<string, unknown> {
  const { start: _start, end: _end, ...rest } = node as Inline & Record<string, unknown>;
  void _start;
  void _end;
  if (Array.isArray(rest.children)) rest.children = (rest.children as Inline[]).map(stripRanges);
  return rest;
}

export function toMark(schema: Schema, spec: MarkSpec): PMMark {
  return schema.marks[spec.type].create(spec.type === "link" ? { href: spec.href ?? "" } : null);
}

/** Inline nodes for a text unit's pieces: text with marks, and atoms with their own Markdown (`raw` reads note bytes). */
export function contentNodes(schema: Schema, pieces: Piece[], map: CharMap, raw: (start: number, end: number) => string): PMNode[] {
  let at = 0;
  return pieces.map((piece) => {
    const marks = (piece.marks ?? []).map((spec) => toMark(schema, spec));
    if (piece.kind === "atom") {
      at += 1;
      return schema.nodes.inlineAtom.create({ node: stripRanges(piece.node), raw: raw(map.right[at - 1], map.left[at]) }, null, marks);
    }
    at += piece.text.length;
    return schema.text(piece.text, marks);
  });
}

/** Turns the Markdown just closed before the caret into what it stands for. */
export function inlineShortcut(state: EditorState): Transaction | null {
  const { $from } = state.selection;
  const { schema } = state;
  const before = $from.parent.textBetween(0, $from.parentOffset, "", ATOM);
  const rule = inlineRule(before);
  if (!rule) return null;
  const start = $from.start() + rule.from;
  const end = $from.pos;
  const keys = textAndMarks($from.parent).marks.slice(rule.from, $from.parentOffset);
  if (keys.some(hasCode)) return null;
  const tr = state.tr;
  if (rule.atom) return tr.replaceWith(start, end, schema.nodes.inlineAtom.create({ node: rule.atom.node, raw: rule.atom.raw }));
  if (!rule.spec) return null;
  if (rule.spec.type === "code" && before.slice(rule.from).includes(ATOM)) return null;
  const mark = toMark(schema, rule.spec);
  tr.delete(end - rule.close, end);
  if (rule.spec.type === "code") for (const type of Object.values(schema.marks)) tr.removeMark(start + rule.open, end - rule.close, type);
  tr.addMark(start + rule.open, end - rule.close, mark).delete(start, start + rule.open);
  return tr.setStoredMarks((state.storedMarks ?? $from.marks()).filter((each) => each.type !== mark.type));
}

/** Whether all the text between two positions has a mark; space alone does not count. */
export function wears(doc: PMNode, from: number, to: number, name: string): boolean {
  const found: boolean[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return;
    const start = pos + 1;
    const { text, marks } = textAndMarks(node);
    const [first, last] = [Math.max(0, from - start), Math.min(text.length, to - start)];
    if (text.slice(first, last).trim()) found.push(markRanges(marks, text, name, first, last).off);
    return false;
  });
  return found.length > 0 && found.every(Boolean);
}

/** Puts a mark on a range of one block's text, never on code (`NOT_IN_CODE`), and never such a mark under new code; or takes it off. */
export function setMark(tr: Transaction, from: number, to: number, name: FormatMark, off: boolean): Transaction {
  const $from = tr.doc.resolve(from);
  const start = $from.start();
  const { marks } = $from.doc.type.schema;
  if (off) return tr.removeMark(from, to, marks[name]);
  const { text, marks: keys } = textAndMarks($from.parent);
  const plan = markRanges(keys, text, name, from - start, to - start);
  for (const range of plan.off ? [] : plan.ranges) {
    if (name === "code") for (const other of NOT_IN_CODE) tr.removeMark(start + range.from, start + range.to, marks[other]);
    tr.addMark(start + range.from, start + range.to, marks[name].create());
  }
  return tr;
}

/** Puts a mark on the selected text of one block, or takes it off when all of it has it; at a bare caret, for what is typed next. */
export function toggleMark(state: EditorState, name: FormatMark): Transaction | null {
  const { selection, schema } = state;
  const mark = schema.marks[name];
  // Finding 5: a code span is never split; marks wrap it whole, and code at
  // a bare caret inside a span removes the span (Obsidian behaviour).
  const start = selection.$from.start();
  const plan = planMark(textAndMarks(selection.$from.parent).marks, name, selection.$from.parentOffset, selection.$to.parentOffset);
  if (plan.kind === "none") return null;
  const tr = state.tr;
  if (plan.kind === "stored") {
    const now = state.storedMarks ?? selection.$from.marks();
    if (mark.isInSet(now)) return tr.removeStoredMark(mark);
    if (NOT_IN_CODE.includes(name) && schema.marks.code.isInSet(now)) return null;
    if (name === "code") for (const other of NOT_IN_CODE) tr.removeStoredMark(schema.marks[other]);
    return tr.addStoredMark(mark.create());
  }
  const [from, to] = [start + plan.from, start + plan.to];
  setMark(tr, from, to, name, wears(state.doc, from, to, name));
  return tr.docChanged ? tr : null;
}

/** Removes every mark from the selected text of one block, or the code span at the caret. */
export function plainText(state: EditorState): Transaction | null {
  const { selection, schema } = state;
  const keys = textAndMarks(selection.$from.parent).marks;
  const range = selection.empty ? codeSpanAt(keys, selection.$from.parentOffset)
    : expandToCodeSpans(keys, selection.$from.parentOffset, selection.$to.parentOffset);
  if (!range || range.from === range.to) return null;
  const start = selection.$from.start();
  const tr = state.tr;
  for (const mark of Object.values(schema.marks)) tr.removeMark(start + range.from, start + range.to, mark);
  return tr;
}
