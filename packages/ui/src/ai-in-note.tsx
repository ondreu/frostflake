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
import { movedBy, showWriting, subscribeWriting, takeWriting, writingNow } from "./ai-writing";
import { Icon } from "./icons";
import { t } from "./i18n";

const size = (text: string) => new TextEncoder().encode(text).length;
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
  /** While one change is taken back the button waits: a second press would be about the same change, and lost. */
  const [undoing, setUndoing] = useState(false);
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
  // browser paints it, so the new text is never seen whole first. A change that
  // comes while it still writes waits hidden for its turn.
  useEffect(() => {
    /** The bytes a change wrote, how it shows in the document, and how much of that can be seen. */
    type Job = { id: string; start: number; end: number; from: number; to: number; shown: number; removed: string };
    let jobs: Job[] = [];
    let timers: ReturnType<typeof setTimeout>[] = [];
    let frame = 0;
    let settled = true;
    const place = (pos: number, travel = false) => {
      const box = root.current?.getBoundingClientRect();
      if (!box) return;
      const coords = editor.view.coordsAtPos(Math.min(pos, editor.state.doc.content.size));
      setCaret({ left: coords.left - box.left, top: coords.top - box.top, height: Math.max(1, coords.bottom - coords.top), travel });
    };
    const hide = (extra: Decoration[] = []) => {
      const list = [...extra];
      for (const { shown, to } of jobs) {
        if (shown < to) list.push(Decoration.inline(shown, to, { class: "ai-unseen" }));
        // Whole blocks not reached yet: their bullets, frames and tables too.
        editor.state.doc.forEach((node, offset) => {
          if (offset > shown && offset < to) list.push(Decoration.node(offset, offset + node.nodeSize, { class: "ai-unseen-block" }));
        });
      }
      decorate(list);
    };
    const finish = () => {
      if (!jobs.length) return;
      jobs = [];
      timers.forEach(clearTimeout);
      timers = [setTimeout(() => { if (!jobs.length) setCaret(null); }, 700)];
      cancelAnimationFrame(frame);
      for (const name of ["keydown", "beforeinput", "pointerdown"]) editor.view.dom.removeEventListener(name, finish);
      decorate([]);
      showWriting(null);
    };
    const play = () => {
      const job = jobs[0];
      if (!job) return;
      const { doc } = editor.state;
      const removedText = job.removed.trim();
      const short = removedText && !removedText.includes("\n") && job.removed.length <= 400;
      const old = short && job.from < doc.content.size ? [Decoration.widget(job.from, removed(removedText, "ai-selected"), { side: -1, key: `${job.id}-old` })] : [];
      hide(old);
      const box = root.current?.getBoundingClientRect();
      const dom = editor.view.domAtPos(Math.min(job.from + 1, doc.content.size)).node;
      const element = dom instanceof Element ? dom : dom.parentElement;
      const at = element?.getBoundingClientRect();
      if (element && at && !editor.view.hasFocus() && (at.top < 80 || at.bottom > innerHeight - 80)) element.scrollIntoView({ block: "center" });
      if (box) setCaret((now) => now ?? { left: 0, top: Math.max(0, 80 - box.top), height: 20, travel: true });
      showWriting({ id: job.id, finish });
      timers.push(setTimeout(() => place(job.from, true), 30));
      timers.push(setTimeout(() => {
        hide();
        // Several changes share the longest time, so none waits long for its turn.
        const time = Math.min(LONGEST / jobs.length, Math.max(400, (job.to - job.from) * PACE));
        const began = performance.now();
        const step = (now: number) => {
          if (jobs[0] !== job) return;
          // Never past the end, and always onward, one frame at a time.
          const next = Math.min(job.to, job.from + Math.ceil(((now - began) / time) * (job.to - job.from)));
          if (next > job.shown) { job.shown = next; hide(); place(next); }
          if (job.shown < job.to) { frame = requestAnimationFrame(step); return; }
          if (jobs.length === 1) { finish(); return; }
          jobs.shift();
          play();
        };
        frame = requestAnimationFrame(step);
      }, old.length ? 850 : 420));
    };
    const saved = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      const note = latest.current.base();
      const taken = note ? takeWriting(note.path, note.bytes) : [];
      if (!taken.length) {
        // Another change than the AI's: the text is there, the show is over. What the note does in the same moment is its own.
        if (settled) finish();
        return;
      }
      const playing = jobs[0];
      jobs = jobs.flatMap((job) => {
        let span: { start: number; end: number } | null = job;
        for (const { edit } of taken) span = span && movedBy(span, edit);
        const range = span && latest.current.rangeOf(span.start, span.end);
        if (!span || !range) return [];
        // The same job goes on: its running frames hold on to it.
        return [Object.assign(job, span, range, { shown: Math.min(range.to, range.from + job.shown - job.from) })];
      });
      if (!stillMotion()) {
        for (const { id, edit, start, end } of taken) {
          if (!edit.added.trim()) continue;
          const lead = size(edit.added.slice(0, edit.added.length - edit.added.trimStart().length));
          const tail = size(edit.added) - size(edit.added.trimEnd());
          const range = latest.current.rangeOf(start + lead, end - tail);
          if (range) jobs.push({ id, start: start + lead, end: end - tail, ...range, shown: range.from, removed: edit.removed });
        }
      }
      settled = false;
      queueMicrotask(() => { settled = true; });
      if (playing && jobs[0] === playing) { hide(); return; }
      timers.forEach(clearTimeout);
      cancelAnimationFrame(frame);
      if (!jobs.length) { decorate([]); setCaret(null); showWriting(null); return; }
      // Typing or a click always wins: the text is already there.
      for (const name of ["keydown", "beforeinput", "pointerdown"]) editor.view.dom.addEventListener(name, finish);
      play();
    };
    editor.on("transaction", saved);
    return () => { editor.off("transaction", saved); finish(); timers.forEach(clearTimeout); setCaret(null); };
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
      <button type="button" className="secondary" disabled={undoing} onClick={() => { setUndoing(true); void undoChange(done.entry.id, onChanged).finally(() => setUndoing(false)); }}>{t("ai.change.undo", "Undo")}</button>
      <button type="button" className="icobtn" aria-label={t("common.dismiss", "Dismiss")}
        onClick={() => setDismissed(new Set([...dismissed, ...here.map(({ entry }) => entry.id)]))}><Icon name="x" /></button></>
    : null;
  return <>
    {caret && <span className={`smooth-caret ai-caret${caret.travel ? " travel" : ""}`} aria-hidden="true"
      style={{ transform: `translate(${caret.left}px, ${caret.top}px)`, height: caret.height }}><b>{t("ai.title", "AI")}</b></span>}
    {bar && <div className="ai-note-bar" contentEditable={false}>{bar}</div>}
  </>;
}
