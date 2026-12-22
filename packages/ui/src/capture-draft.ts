// The unsaved text of the Inbox's box. It belongs to the notebook, not to the
// box on the screen: leaving the Inbox and coming back while a save runs must
// neither lose the text nor offer to save it a second time.

export type CaptureDraft = {
  read: () => { text: string; saving: boolean };
  change: (text: string) => void;
  /** Saves once at a time; the text goes only when it was saved and is still the same. */
  save: (write: (text: string) => Promise<boolean>) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
};

export function createCaptureDraft(): CaptureDraft {
  let state = { text: "", saving: false };
  const listeners = new Set<() => void>();
  const set = (next: Partial<typeof state>) => { state = { ...state, ...next }; for (const listener of listeners) listener(); };
  return {
    read: () => state,
    change: (text) => set({ text }),
    async save(write) {
      const sent = state.text;
      if (state.saving || !sent.trim()) return;
      set({ saving: true });
      let saved = false;
      try {
        saved = await write(sent.trim());
      } finally {
        set(saved && state.text === sent ? { text: "", saving: false } : { saving: false });
      }
    },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

const drafts = new WeakMap<object, CaptureDraft>();

/** The one draft of a notebook. */
export function captureDraft(host: object): CaptureDraft {
  let draft = drafts.get(host);
  if (!draft) drafts.set(host, draft = createCaptureDraft());
  return draft;
}
