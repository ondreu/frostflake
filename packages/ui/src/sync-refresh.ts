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
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
};

export function createSyncFileRefresh(refresh: () => void, options: FileRefreshOptions = {}): FileRefreshTracker {
  const delayMs = options.delayMs ?? 150;
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let seen: number | null = null;
  let started = false;
  let pending: unknown = null;

  function clear() {
    if (pending !== null) cancel(pending);
    pending = null;
  }

  return {
    report(marker) {
      if (marker === undefined) {
        // No sync session: forget the old marker so a later one is a baseline.
        started = false;
        clear();
        return;
      }
      if (!started) {
        started = true;
        seen = marker;
        return;
      }
      if (marker === seen) return;
      seen = marker;
      clear();
      pending = schedule(() => {
        pending = null;
        refresh();
      }, delayMs);
    },
    dispose() {
      started = false;
      clear();
    },
  };
}
