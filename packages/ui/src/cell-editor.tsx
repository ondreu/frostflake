// The text of one table cell while it is edited: a small ProseMirror view with
// the note's own marks and inline atoms, in the cell's place. It shows what the
// cell showed; only the characters that change are rewritten in its Markdown.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { PARAGRAPH } from "./block-model";
import { planDocument } from "./block-writer";
import { buildUnit } from "./edit-map";
import type { FormatMark } from "./format-bar";
import { applyPatches } from "./history";
import type { Inline, Unit } from "./units";
import { contentNodes, inlineShortcut, plainText, textAndMarks, toMark, toggleMark } from "./inline-edit";
import { InlineAtomView, type OpenCell, type PartsContext } from "./preview-parts";

/** What the format bar does to the open cell. */
export type CellTools = {
  mark: (name: FormatMark) => void;
  plain: () => void;
  link: (address: string) => void;
  insert: (markdown: string) => void;
  active: () => FormatMark[];
};

const decoder = new TextDecoder();
const MARKS: FormatMark[] = ["strong", "em", "del", "mark", "code"];

type Props = Omit<OpenCell, "key"> & {
  schema: Schema; bytes: Uint8Array; ctx: PartsContext;
  onTools: (tools: CellTools | null) => void; undo: () => void; redo: () => void;
};

export function CellEditor(props: Props): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  // One view for the cell's whole edit: a save meanwhile only moves its bytes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => openView(box.current!, latest), []);
  return <div ref={box} className="cell-text" />;
}

function openView(mount: HTMLElement, latest: { current: Props }): () => void {
  const { schema, bytes, cell, name, points, ctx, onTools } = latest.current;
  const read = (start: number, end: number) => decoder.decode(bytes.subarray(start, end));
  const raw = read(cell.start, cell.end);
  // A cell is one line of text, like a heading: nothing at its start makes a block.
  const unit = { kind: "heading", level: 1, start: cell.start, end: cell.end, content_start: cell.start, content_end: cell.end,
    inline: cell.inline, task: null, hash: "", cells: [], aligns: [], ordered: false } as unknown as Unit;
  const { pieces, map } = buildUnit(bytes, unit);
  const start = schema.nodes.textUnit.create({ ...PARAGRAPH }, contentNodes(schema, pieces, map, read));

  const markdown = (doc: PMNode): string => {
    const line = doc.child(0);
    if (line.content.eq(start.content)) return raw;
    const { patches } = planDocument(bytes, [unit], [{ type: "heading", unit, lead: null, map, ...textAndMarks(line) }]);
    return applyPatches(raw, patches.map((patch) => ({ ...patch, startByte: patch.startByte - cell.start, endByte: patch.endByte - cell.start }))).trim()
      // A bar would end the cell, inside code and links as well.
      .replace(/(\\*)\|/g, (bar, slashes: string) => slashes.length % 2 ? bar : `${slashes}\\|`);
  };
  let closed = false;
  const done = (value: boolean, key?: "Tab" | "Enter", shift = false) => {
    if (closed) return;
    closed = true;
    latest.current.onDone(value ? markdown(view.state.doc) : null, key, shift);
  };
  const apply = (tr: Transaction | null) => { if (tr) view.dispatch(tr); };
  const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");
  const typed = (from: number, to: number, text: string) => {
    view.dispatch(view.state.tr.insertText(text, from, to));
    if (/[*_~=`)\]]$/.test(text)) apply(inlineShortcut(view.state));
  };
  const view: EditorView = new EditorView({ mount }, {
    state: EditorState.create({ doc: schema.nodes.doc.create(null, start) }),
    attributes: { role: "textbox", "aria-label": name, spellcheck: "false" },
    nodeViews: {
      textUnit: () => { const dom = document.createElement("div"); return { dom, contentDOM: dom }; },
      inlineAtom: (node) => {
        const dom = document.createElement("span");
        dom.contentEditable = "false";
        const root = createRoot(dom);
        const inline = node.attrs.node as Inline;
        root.render(inline.t === "text" ? inline.text : inline.t === "code" ? <code>{inline.text}</code> : <InlineAtomView node={inline} ctx={ctx} />);
        return { dom, ignoreMutation: () => true, stopEvent: () => true, destroy: () => queueMicrotask(() => root.unmount()) };
      },
    },
    dispatchTransaction: (tr) => {
      view.updateState(view.state.apply(tr));
      latest.current.onTools(tools);
    },
    handleTextInput: (_view, from, to, text) => {
      if (from !== to || view.composing || !/[*_~=`)\]]$/.test(text)) return false;
      typed(from, to, text);
      return true;
    },
    handlePaste: (_view, event) => {
      const text = oneLine(event.clipboardData?.getData("text/plain") ?? "").trim();
      if (text) { event.preventDefault(); view.dispatch(view.state.tr.insertText(text)); }
      return true;
    },
    handleDrop: () => true,
    handleKeyDown: (_view, event) => {
      if (event.isComposing) return false;
      const command = (event.ctrlKey || event.metaKey) && !event.altKey;
      const key = event.key.toLowerCase();
      const run = (): boolean => {
        if (key === "enter" || key === "tab") done(true, key === "tab" ? "Tab" : "Enter", event.shiftKey);
        else if (key === "escape") done(false);
        else if (key === "home" || key === "end") {
          // The browser does not find a line's start in an editor inside a table inside an editor.
          const { doc, selection } = view.state;
          const to = key === "home" ? 1 : doc.content.size - 1;
          view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, event.shiftKey ? selection.anchor : to, to)));
        }
        else if (!command) return false;
        else if (key === "a") view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, view.state.doc.content.size - 1)));
        else if (key === "b") tools.mark("strong");
        else if (key === "i") tools.mark("em");
        else if (key === "e") tools.mark("code");
        else if (key === "x" && event.shiftKey) tools.mark("del");
        else if (key === "z" || key === "y") {
          // What was typed here goes first; then the note's own steps.
          const typedHere = markdown(view.state.doc) !== raw;
          if (typedHere && key === "z" && !event.shiftKey) view.dispatch(view.state.tr.replaceWith(1, view.state.doc.content.size - 1, start.content));
          else if (!typedHere) { done(false); (key === "y" || event.shiftKey ? latest.current.redo : latest.current.undo)(); }
        } else return false;
        return true;
      };
      return run();
    },
    handleDOMEvents: {
      keydown: (_view, event) => { event.stopPropagation(); return false; },
      blur: (_view, event) => {
        // The format bar's fields and menus work on this cell: it stays open behind them.
        if ((event.relatedTarget as Element | null)?.closest?.(".format-stack")) return false;
        done(true);
        return false;
      },
    },
  });
  // The note's own editor is the one with this class.
  view.dom.classList.remove("ProseMirror");
  const tools: CellTools = {
    mark: (mark) => { apply(toggleMark(view.state, mark)); view.focus(); },
    plain: () => { apply(plainText(view.state)); view.focus(); },
    link: (address) => {
      const { from, to, empty } = view.state.selection;
      const mark = toMark(schema, { type: "link", href: address });
      apply(empty ? view.state.tr.replaceSelectionWith(schema.text(address, [mark]), false) : view.state.tr.addMark(from, to, mark));
      view.focus();
    },
    insert: (text) => {
      apply(view.state.tr.insertText(text));
      apply(inlineShortcut(view.state));
      view.focus();
    },
    active: () => MARKS.filter((mark) => (view.state.storedMarks ?? view.state.selection.$from.marks()).some((each) => each.type.name === mark)),
  };
  const at = (point: { x: number; y: number }) => {
    const pos = view.posAtCoords({ left: point.x, top: point.y })?.pos ?? view.state.doc.content.size - 1;
    return Math.min(Math.max(pos, 1), view.state.doc.content.size - 1);
  };
  const end = view.state.doc.content.size - 1;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, points ? at(points[0]) : end, points ? at(points[1]) : end)));
  view.focus();
  return () => {
    // Taken off the page with an edit still open (another note, a reload of the table): it is kept.
    done(true);
    latest.current.onTools(null);
    view.destroy();
  };
}
