import { useImperativeHandle, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { movedTokens, readTokens, type SourceToken } from "./markdown-source-highlight";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { applyPatch, lineEnding, sessionPatch, visible } from "./units";
import { DraftQueue, nextDraftStamp } from "./draft-store";
import { t } from "./i18n";
import { hasLoneSurrogate, rebaseSourceEdit } from "./source-edit-model";
import { hunksOf, movedBy } from "./text-hunks";
import { flushSync } from "react-dom";
import { savesOnLeave } from "./leave-safely";

// The Source view (lazy chunk). User decision, December 20, 2026: Source is
// directly editable, as easy as the normal view (the separate Replacement
// panel is gone). It looks like the editor: the same font, column and caret,
// with coloured Markdown drawn in a layer under a transparent field.
//
// Writes: the edited text is diffed against the note's visible text and
// mapped back onto the raw bytes with `sessionPatch`, so CRLF line endings,
// the BOM and every byte outside the changed range stay as they were. A save
// runs shortly after the first unsaved change, and on blur, view switch and close, at the
// note's revision; a change made elsewhere meanwhile is a conflict, shown with
// both versions by the caller. Unsaved text is kept in the host draft store
// under the note's own key, so the normal open-time restore finds it.

const SAVE_AFTER_MS = 800;
/** How long the typing rests before the text is read for its colours. */
const READ_AFTER_MS = 150;
/** A longer note shows its words first and its colours after: reading it would hold them back. */
const SHORT = 20_000;
/** How often what is typed is merged anew because more was typed during the merge. */
const MOST_MERGES = 8;

// The BOM is not shown in the field (an invisible character a Backspace at
// the very start would silently delete); every save writes it back.
const bomOf = (raw: string) => raw.startsWith("\uFEFF") ? "\uFEFF" : "";
const shown = (raw: string) => visible(raw).slice(bomOf(raw).length);
const patchFor = (raw: string, value: string) => sessionPatch(0, raw, bomOf(raw) + value, lineEnding(raw));

/** The coloured layer: the same text, in the same grid cell as the field. */
export function SourceHighlight({ host, source }: { host: NoteHost; source: string }) {
  const read = useRef<{ source: string; tokens: SourceToken[] }>({ source: "", tokens: [] });
  const [, again] = useState(0);
  // The letters show at once; what they are is read when the typing pauses.
  const tokens = useMemo(() => movedTokens(read.current.tokens, read.current.source, source), [source, read.current]);
  useLayoutEffect(() => {
    if (read.current.source === source) return;
    let live = true;
    const first = !read.current.source, short = source.length <= SHORT;
    const colour = () => void readTokens(host, source).then((next) => {
      if (!live) return;
      read.current = { source, tokens: next };
      // Drawn in the same task, so the first look at a note is not one without colours.
      if (first && short) flushSync(() => again((count) => count + 1));
      else again((count) => count + 1);
    }, () => {});
    const timer = first && short ? undefined : window.setTimeout(colour, first ? 0 : READ_AFTER_MS);
    if (first && short) colour();
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, source]);
  return <pre className="source-layer" aria-hidden="true">
    {tokens.map((token, index) => token.kind === "text"
      ? token.text
      : <span key={index} className={`sx-${token.kind}`}>{token.text}</span>)}
    {/* A trailing newline needs a character after it to keep its line. */}
    {"\u200b"}
  </pre>;
}

export default function SourceEditor({ host, note, canWrite, onSaved, onConflict, onStatus, onRecovery, templateSave }: {
  templateSave?: import("./preview").TemplateSave;
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  onSaved: (note: Snapshot) => void;
  /** The save met a change made elsewhere: both full texts (raw). */
  onConflict: (mine: string, theirs: string, base: string) => void;
  onStatus: (text: string) => void;
  onRecovery: (id: string) => void;
}) {
  const [text, setText] = useState(() => shown(note.source));
  const current = useRef(text);
  const base = useRef(note);
  const dirty = useRef(false);
  const conflicted = useRef(false);
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const drafts = useRef(new DraftQueue()).current;
  // For probes and assistive status: clean, dirty, saving or error.
  const [phase, setPhase] = useState<"clean" | "dirty" | "saving" | "error">("clean");

  // Follow the note (a save here, or a change from elsewhere) unless the
  // user has typed something not yet saved.
  // The save base moves only while nothing is unsaved: unsaved text is
  // relative to the old base, and its save must meet the revision check
  // (and rebase) rather than silently undo the change made elsewhere.
  useEffect(() => {
    if (dirty.current) return;
    base.current = note;
    const next = shown(note.source);
    show(next);
  }, [note.path, note.revision, note.source]);

  // A field given another text puts its caret at the end: it goes back to its own words.
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<{ before: string; start: number; end: number; way: "forward" | "backward" | "none" } | null>(null);
  function show(next: string) {
    const at = field.current;
    if (at && current.current !== next) {
      caret.current ??= { before: current.current, start: at.selectionStart, end: at.selectionEnd, way: at.selectionDirection };
    }
    current.current = next;
    // Drawn before the next key can come: typed into the older text, it would take the change made elsewhere back.
    queueMicrotask(() => flushSync(() => setText(current.current)));
  }
  useLayoutEffect(() => {
    const kept = caret.current;
    caret.current = null;
    if (!kept || !field.current) return;
    const encoder = new TextEncoder();
    const hunks = hunksOf(encoder.encode(kept.before), encoder.encode(text));
    const [start, end] = [kept.start, kept.end].map((offset) =>
      new TextDecoder().decode(encoder.encode(text).subarray(0, movedBy(hunks, encoder.encode(kept.before.slice(0, offset)).length))).length);
    field.current.setSelectionRange(start, end, kept.way);
  }, [text]);

  /** What is typed, on top of `latest`: by lines, else by words as the core merges. Null when the same words changed. */
  async function merge(from: Snapshot, typed: string, latest: Snapshot): Promise<string | null> {
    const byLines = rebaseSourceEdit(shown(from.source), typed, shown(latest.source));
    const patch = patchFor(from.source, typed);
    if (byLines !== null || !patch || !host.mergeNotes) return byLines;
    const merged = await host.mergeNotes(from.source, applyPatch(from.source, 0, patch), latest.source);
    return merged.clean ? shown(merged.text) : null;
  }

  async function flush(): Promise<void> {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    // One save at a time: several may wait here, and two at once would be in conflict with each other.
    while (running.current) await running.current;
    if (!dirty.current || !canWrite) return;
    const from = base.current;
    const value = current.current;
    if (hasLoneSurrogate(value)) {
      setPhase("error");
      onStatus(t("editor.brokenCharacter", "The text holds a broken character (half of a surrogate pair). Fix it before saving."));
      return;
    }
    const patch = patchFor(from.source, value);
    if (!patch) {
      dirty.current = false;
      setPhase("clean");
      if (host.clearDraft) drafts.enqueueClear((at: number) => host.clearDraft!(from.path, at));
      return;
    }
    const run = (async () => {
      setPhase("saving");
      const done = (saved: Snapshot, wrote: string) => {
        base.current = saved;
        if (current.current === wrote) {
          dirty.current = false;
          setPhase("clean");
          if (host.clearDraft) drafts.enqueueClear((at: number) => host.clearDraft!(saved.path, at));
        } else {
          setPhase("dirty");
        }
        if (saved.recovery_id) onRecovery(saved.recovery_id);
        onSaved(saved);
        onStatus(t("editor.saved", "Saved."));
      };
      try {
        done(await host.editNote({ path: from.path, revision: from.revision, patches: [patch], typing: true }), value);
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "conflict") {
          try {
            const latest = await host.readNote(from.path);
            // A change elsewhere that does not touch this edit merges: the
            // edit is replayed on the latest bytes, at the latest revision.
            // Text typed while the save ran rebases with it.
            let typed = current.current;
            let merged = await merge(from, typed, latest);
            for (let attempt = 0; current.current !== typed; attempt += 1) {
              if (attempt === MOST_MERGES) { setPhase("dirty"); schedule(); return; }
              typed = current.current;
              merged = await merge(from, typed, latest);
            }
            const again = merged === null ? null : patchFor(latest.source, merged);
            if (merged !== null) {
              show(merged);
              // From here on the open edit is one on the latest text, whether this write lands or not.
              base.current = latest;
              if (!again) {
                dirty.current = false;
                base.current = latest;
                setPhase("clean");
                onSaved(latest);
                return;
              }
              done(await host.editNote({ path: latest.path, revision: latest.revision, patches: [again], typing: true }), merged);
              return;
            }
            const minePatch = patchFor(from.source, typed);
            const mine = minePatch ? applyPatch(from.source, 0, minePatch) : from.source;
            dirty.current = false;
            base.current = latest;
            show(shown(latest.source));
            setPhase("clean");
            onSaved(latest);
            conflicted.current = true;
            onConflict(mine, latest.source, from.source);
          } catch (problem) {
            setPhase("error");
            // Changed elsewhere once more in between: the next save takes it in.
            if ((problem as { kind?: string } | null)?.kind === "conflict") schedule();
            onStatus(errorMessage(problem));
          }
        } else if (result?.kind === "recovery_required" && result.recovery_id) {
          setPhase("error");
          onRecovery(result.recovery_id);
          onStatus(t("editor.recovery", "Review the saved recovery versions before editing again."));
        } else {
          setPhase("error");
          onStatus(errorMessage(error));
        }
      }
    })();
    running.current = run;
    await run;
    running.current = null;
    if (dirty.current && current.current !== value) schedule();
  }

  /** Saves this long after the first change not saved yet, also while typing goes on. */
  function schedule() {
    timer.current ??= window.setTimeout(() => void flushRef.current(), SAVE_AFTER_MS);
  }

  function change(value: string) {
    current.current = value;
    dirty.current = true;
    setPhase("dirty");
    setText(value);
    const from = base.current;
    const patch = patchFor(from.source, value);
    if (host.putDraft && patch) {
      drafts.enqueuePut({
        path: from.path, baseRevision: from.revision, baseText: from.source,
        text: applyPatch(from.source, 0, patch), time: nextDraftStamp(),
      }, (draft) => host.putDraft!(draft));
    }
    schedule();
  }

  useImperativeHandle(templateSave, () => async () => {
    conflicted.current = false;
    await flush();
    return canWrite && !dirty.current && !conflicted.current;
  });
  // Save on close, reload, switching notes or leaving Source view.
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const writes = useRef(canWrite);
  writes.current = canWrite;
  useEffect(() => {
    const save = () => { void flushRef.current(); };
    const hidden = () => { if (document.visibilityState === "hidden") save(); };
    const leaving = savesOnLeave(async () => {
      await flushRef.current();
      if (writes.current && dirty.current) throw new Error("the note is not saved");
    });
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      leaving();
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hidden);
      save();
    };
  }, []);

  return <label className="source-field">
    <span className="sr-only">Markdown</span>
    <SourceHighlight host={host} source={text} />
    <textarea ref={field} value={text} className="source-input" readOnly={!canWrite} spellCheck={false} data-state={phase} data-markdown-source=""
      onChange={(event) => change(event.currentTarget.value)}
      onBlur={() => void flush()}
      onKeyDown={(event) => {
        // Tab indents in the source too; it never leaves the field while typing.
        if (event.key !== "Tab" || !canWrite || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        const field = event.currentTarget;
        const { selectionStart: start, selectionEnd: end, value } = field;
        if (event.shiftKey) {
          const lineStart = value.lastIndexOf("\n", start - 1) + 1;
          const cut = value.startsWith("\t", lineStart) ? 1 : Math.min(/^ */.exec(value.slice(lineStart))?.[0].length ?? 0, 4);
          if (!cut) return;
          const next = value.slice(0, lineStart) + value.slice(lineStart + cut);
          change(next);
          requestAnimationFrame(() => field.setSelectionRange(Math.max(lineStart, start - cut), Math.max(lineStart, end - cut)));
          return;
        }
        const next = value.slice(0, start) + "\t" + value.slice(end);
        change(next);
        requestAnimationFrame(() => field.setSelectionRange(start + 1, start + 1));
      }} />
  </label>;
}
