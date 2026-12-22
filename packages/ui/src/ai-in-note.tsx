// The AI at work in the open note: its suggestion shown in place, its cursor
// moving and typing after a save, and one bar with the answer or the Undo.
// Nothing here writes: the chat's own change applies and undoes, checked
// against the note's revision.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { changeOf, chatState, currentConversation, decideChange, stopChat, subscribeChat, undoChange } from "./ai-chat-store";
import type { NoteEdit } from "./ai-tools";
import { showWriting, subscribeWriting, takeWriting, writingNow } from "./ai-writing";
import { Icon } from "./icons";
import { t } from "./i18n";

const KEY = new PluginKey<DecorationSet>("frostflake-ai");
/** How long the longest text takes to appear, in ms. */
const LONGEST = 6_000;
/** Milliseconds per character for short texts. */
const PACE = 24;

export type NoteRange = { from: number; to: number };
export type AiInNoteProps = {
  editor: Editor;
  root: React.RefObject<HTMLDivElement | null>;
  /** The note as the editor shows it now. */
  base: () => { path: string; revision: string; bytes: Uint8Array } | null;
  revision: string;
  /** The document range that shows these bytes. */
  rangeOf: (startByte: number, endByte: number) => NoteRange | null;
  /** Reloads the note after an Undo. */
  onChanged: (path: string) => void;
};

function stillMotion(): boolean {
  return document.documentElement.dataset.motion === "reduce" || matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function added(text: string): () => HTMLElement {
  return () => {
    const node = document.createElement(text.trim().includes("\n") ? "div" : "span");
    node.className = "ai-suggested";
    node.contentEditable = "false";
    node.textContent = text.trim();
    return node;
  };
}

function removed(text: string, name: string): () => HTMLElement {
  return () => {
    const node = document.createElement("span");
    node.className = name;
    node.contentEditable = "false";
    node.textContent = text;
    return node;
  };
}

/** What only shows the change: the old text struck through, the new one marked. */
export function suggestionParts(edit: NoteEdit): { strike: boolean; text: string } {
  return { strike: edit.endByte > edit.startByte, text: edit.added };
}

export default function AiInNote({ editor, root, base, revision, rangeOf, onChanged }: AiInNoteProps) {
  const chat = useSyncExternalStore(subscribeChat, chatState, chatState);
  const writing = useSyncExternalStore(subscribeWriting, writingNow, writingNow);
  const [caret, setCaret] = useState<{ left: number; top: number; height: number; travel: boolean } | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [compared, setCompared] = useState<string | null>(null);
  const latest = useRef({ base, rangeOf });
  latest.current = { base, rangeOf };

  useEffect(() => {
    editor.registerPlugin(new Plugin<DecorationSet>({
      key: KEY,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, value) => tr.getMeta(KEY) ?? (tr.docChanged ? DecorationSet.empty : value),
      },
      props: { decorations: (state) => KEY.getState(state) },
    }));
    return () => { if (!editor.isDestroyed) editor.unregisterPlugin(KEY); };
  }, [editor]);

  const decorate = (list: Decoration[]) => {
    if (editor.isDestroyed || !KEY.getState(editor.state)) return;
    editor.view.dispatch(editor.state.tr.setMeta(KEY, list.length ? DecorationSet.create(editor.state.doc, list) : DecorationSet.empty));
  };

  // The cursor: it starts the moment the saved note is drawn, before the
  // browser paints it, so the new text is never seen whole first.
  useEffect(() => {
    let stop: (() => void) | null = null;
    const play = (id: string, edit: NoteEdit) => {
      const encoder = new TextEncoder();
      const lead = edit.added.length - edit.added.trimStart().length;
      const start = edit.startByte + encoder.encode(edit.added.slice(0, lead)).length;
      const range = latest.current.rangeOf(start, edit.startByte + encoder.encode(edit.added.trimEnd()).length);
      if (!range || !edit.added.trim() || stillMotion()) return;
      const doc = editor.state.doc;
      const timers: ReturnType<typeof setTimeout>[] = [];
      let frame = 0;
      const place = (pos: number, travel = false) => {
        const box = root.current?.getBoundingClientRect();
        if (!box) return;
        const coords = editor.view.coordsAtPos(Math.min(pos, doc.content.size));
        setCaret({ left: coords.left - box.left, top: coords.top - box.top, height: Math.max(1, coords.bottom - coords.top), travel });
      };
      const hide = (from: number, extra: Decoration[] = []) => {
        const list = [...extra];
        if (from < range.to) list.push(Decoration.inline(from, range.to, { class: "ai-unseen" }));
        // Whole blocks not reached yet: their bullets, frames and tables too.
        doc.forEach((node, offset) => {
          if (offset > from && offset < range.to) list.push(Decoration.node(offset, offset + node.nodeSize, { class: "ai-unseen-block" }));
        });
        decorate(list);
      };
      const finish = () => {
        if (!stop) return;
        stop = null;
        timers.forEach(clearTimeout);
        cancelAnimationFrame(frame);
        for (const name of ["keydown", "beforeinput", "pointerdown"]) editor.view.dom.removeEventListener(name, finish);
        editor.off("transaction", moved);
        decorate([]);
        timers.push(setTimeout(() => { if (!stop) setCaret(null); }, 700));
        showWriting(null);
      };
      const moved = ({ transaction }: { transaction: { docChanged: boolean } }) => { if (transaction.docChanged) finish(); };
      stop = finish;
      // Typing or a click always wins: the text is already there.
      for (const name of ["keydown", "beforeinput", "pointerdown"]) editor.view.dom.addEventListener(name, finish);
      // The note's own change is being handled now; only a later one counts.
      queueMicrotask(() => { if (stop === finish) editor.on("transaction", moved); });
      const short = edit.removed.trim() && !edit.removed.trim().includes("\n") && edit.removed.length <= 400;
      const old = short && range.from < doc.content.size ? [Decoration.widget(range.from, removed(edit.removed.trim(), "ai-selected"), { side: -1, key: `${id}-old` })] : [];
      hide(range.from, old);
      const box = root.current?.getBoundingClientRect();
      const dom = editor.view.domAtPos(Math.min(range.from + 1, doc.content.size)).node;
      const element = dom instanceof Element ? dom : dom.parentElement;
      const at = element?.getBoundingClientRect();
      if (element && at && !editor.view.hasFocus() && (at.top < 80 || at.bottom > innerHeight - 80)) element.scrollIntoView({ block: "center" });
      if (box) setCaret((now) => now ?? { left: 0, top: Math.max(0, 80 - box.top), height: 20, travel: true });
      showWriting({ id, finish });
      timers.push(setTimeout(() => place(range.from, true), 30));
      timers.push(setTimeout(() => {
        hide(range.from);
        const length = range.to - range.from;
        const time = Math.min(LONGEST, Math.max(400, length * PACE));
        const began = performance.now();
        let shown = range.from;
        const step = (now: number) => {
          if (!stop) return;
          // Never past the end, and always onward, one frame at a time.
          const next = Math.min(range.to, range.from + Math.ceil(((now - began) / time) * length));
          if (next > shown) { shown = next; hide(shown); place(shown); }
          if (shown >= range.to) finish(); else frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
      }, old.length ? 850 : 420));
    };
    const saved = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      const note = transaction.docChanged && latest.current.base();
      const taken = note ? takeWriting(note.path, note.bytes) : null;
      if (!taken) return;
      stop?.();
      play(taken.id, taken.edit);
    };
    editor.on("transaction", saved);
    return () => { editor.off("transaction", saved); stop?.(); setCaret(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // What the bar is about: a suggestion that waits, else the last change here that can be undone.
  const path = base()?.path ?? "";
  const entries = currentConversation()?.entries ?? [];
  const lastAsked = entries.map((entry) => entry.kind).lastIndexOf("user");
  const here = entries.slice(Math.max(0, lastAsked)).flatMap((entry) => {
    const edit = entry.kind === "change" ? changeOf(entry.id)?.edit : undefined;
    return entry.kind === "change" && edit?.path === path && !dismissed.has(entry.id) ? [{ entry, edit }] : [];
  });
  const suggestion = here.find(({ entry, edit }) => entry.status === "pending" && edit.revision === revision);
  const done = suggestion ? undefined : here.filter(({ entry }) => entry.status === "applied" && entry.canUndo).at(-1);
  const comparing = !!done && compared === done.entry.id && !writing;
  const shown = suggestion ?? (comparing ? done : undefined);
  const shownKey = shown ? `${shown.entry.id}:${shown.entry.status}:${revision}` : "";
  const drawn = useRef(false);

  useLayoutEffect(() => {
    if (writing) return;
    if (!shown) { if (drawn.current) { drawn.current = false; decorate([]); } return; }
    const { edit } = shown;
    const list: Decoration[] = [];
    if (suggestion) {
      const range = latest.current.rangeOf(edit.startByte, edit.endByte);
      if (range) {
        if (suggestionParts(edit).strike && range.to > range.from) list.push(Decoration.inline(range.from, range.to, { class: "ai-struck" }));
        if (edit.added.trim()) list.push(Decoration.widget(range.to, added(edit.added), { side: 1, key: shownKey }));
      }
    } else {
      const encoder = new TextEncoder();
      const lead = edit.added.length - edit.added.trimStart().length;
      const range = latest.current.rangeOf(edit.startByte + encoder.encode(edit.added.slice(0, lead)).length,
        edit.startByte + encoder.encode(edit.added.trimEnd()).length);
      if (range) {
        if (edit.removed.trim()) list.push(Decoration.widget(range.from, removed(edit.removed.trim(), "ai-struck"), { side: -1, key: shownKey }));
        if (range.to > range.from) list.push(Decoration.inline(range.from, range.to, { class: "ai-suggested" }));
      }
    }
    drawn.current = true;
    decorate(list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, !!writing]);

  const bar = writing
    ? <><span className="ai-bar-text" role="status"><Icon name="chat" />{t("ai.note.writing", "Writing in this note…")}</span>
      <button type="button" className="secondary" onClick={() => { writing.finish(); if (chat.running) stopChat(); }}>{t("ai.stop", "Stop")}</button></>
    : suggestion ? <><span className="ai-bar-text" role="status"><Icon name="chat" />{t("ai.note.suggests", "The AI suggests this")}</span>
      <button type="button" className="secondary" onClick={() => void decideChange(suggestion.entry.id, false)}>{t("ai.change.discard", "Discard")}</button>
      <button type="button" className="primary" onClick={() => void decideChange(suggestion.entry.id, true)}>{t("ai.change.apply", "Apply")}</button></>
    : done ? <><span className="ai-bar-text" role="status"><Icon name="chat" />{t("ai.note.changed", "AI changed this note")}</span>
      <button type="button" className="link" aria-pressed={comparing} onClick={() => setCompared(comparing ? null : done.entry.id)}>
        {comparing ? t("ai.note.hideChange", "Hide change") : t("ai.note.showChange", "Show change")}</button>
      <button type="button" className="secondary" onClick={() => void undoChange(done.entry.id, onChanged)}>{t("ai.change.undo", "Undo")}</button>
      <button type="button" className="icobtn" aria-label={t("common.dismiss", "Dismiss")}
        onClick={() => setDismissed(new Set([...dismissed, ...here.map(({ entry }) => entry.id)]))}><Icon name="x" /></button></>
    : null;
  return <>
    {caret && <span className={`smooth-caret ai-caret${caret.travel ? " travel" : ""}`} aria-hidden="true"
      style={{ transform: `translate(${caret.left}px, ${caret.top}px)`, height: caret.height }}><b>{t("ai.title", "AI")}</b></span>}
    {bar && <div className="ai-note-bar" contentEditable={false}>{bar}</div>}
  </>;
}
