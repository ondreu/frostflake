import type { NoteHost } from "./host";
import type { InboxNote } from "./inbox-model.ts";
import type { Undo } from "./inbox-finish.ts";

// What is going on in the Inbox of one vault: the list, the panel beside it
// and the windows over it work on the same captures, so there is one message
// and one Undo, and both are still there after a look at another view.

export type InboxSaid = { text: string; problem?: boolean; undo?: Undo; undoes?: string; open?: string };
export type InboxAsk = { kind: "make" | "append"; note: InboxNote };
export type InboxState = {
  /** The capture being worked on, or "undo". */
  pending: string | null;
  said: InboxSaid | null;
  ask: InboxAsk | null;
  /** Counts the changes, so the lists load again. */
  version: number;
};

export type InboxActions = {
  read: () => InboxState;
  subscribe: (listener: () => void) => () => void;
  say: (said: InboxSaid | null) => void;
  ask: (ask: InboxAsk | null) => void;
  /** One at a time. Throws what `work` throws, after saying it, only with `rethrow`. */
  run: (path: string, work: (before: InboxSaid | null) => Promise<InboxSaid>, rethrow?: boolean) => Promise<void>;
  undo: (done: string) => Promise<void>;
};

export function createInboxActions(words: (problem: unknown) => string): InboxActions {
  let state: InboxState = { pending: null, said: null, ask: null, version: 0 };
  const listeners = new Set<() => void>();
  const set = (next: Partial<InboxState>) => { state = { ...state, ...next }; for (const listener of listeners) listener(); };
  return {
    read: () => state,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    say: (said) => set({ said }),
    ask: (ask) => set({ ask }),
    async run(path, work, rethrow = false) {
      if (state.pending !== null) return;
      const before = state.said;
      set({ pending: path, said: null });
      try {
        const said = await work(before);
        set({ pending: null, said, version: state.version + 1 });
      } catch (error) {
        // A window says it itself; the last Undo is still good.
        set({ pending: null, said: rethrow ? before : { text: words(error), problem: true, undo: before?.undo, undoes: before?.undoes }, version: state.version + 1 });
        if (rethrow) throw error;
      }
    },
    async undo(done) {
      const undo = state.said?.undo;
      if (!undo || state.pending !== null) return;
      set({ pending: "undo" });
      try {
        await undo();
        set({ pending: null, said: { text: done }, version: state.version + 1 });
      } catch (error) {
        set({ pending: null, said: { text: words(error), problem: true }, version: state.version + 1 });
      }
    },
  };
}

const all = new WeakMap<NoteHost, InboxActions>();

/** The one Inbox of a vault. */
export function inboxActions(host: NoteHost, words: (problem: unknown) => string): InboxActions {
  let actions = all.get(host);
  if (!actions) all.set(host, actions = createInboxActions(words));
  return actions;
}
