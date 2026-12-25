// Sync status ticks on every round, but only the applied-write counters move
// when notes were actually written. Feed those counters here: one debounced
// file-list reload per burst of changes, none for an idle round. Kept apart
// from React so the rule is testable on its own.

export type FileRefreshTracker = {
  /** Call with the current applied-change marker whenever status changes. */
  report(marker: number | undefined): void;
  /** Cancel a pending reload, for example when the editor unmounts. */
  dispose(): void;
};

export type FileRefreshOptions = {
  delayMs?: number;
  /** The least time between two reloads: a note being written elsewhere changes every second. */
  everyMs?: number;
  now?: () => number;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
};

export function createSyncFileRefresh(refresh: () => void, options: FileRefreshOptions = {}): FileRefreshTracker {
  const delayMs = options.delayMs ?? 150;
  const everyMs = options.everyMs ?? 2000;
  const now = options.now ?? (() => Date.now());
  let last = -Infinity;
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  // Zero is the baseline: a first status that already reports applied writes
  // (a sync round can finish before the UI subscribes) must still refresh.
  let seen = 0;
  let pending: unknown = null;

  function clear() {
    if (pending !== null) cancel(pending);
    pending = null;
  }

  return {
    report(marker) {
      if (marker === undefined || marker === seen) return;
      seen = marker;
      if (pending !== null) return;
      pending = schedule(() => {
        pending = null;
        last = now();
        refresh();
      }, Math.max(delayMs, last + everyMs - now()));
    },
    dispose() {
      clear();
    },
  };
}
