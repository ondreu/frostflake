// One owner for "start sync from the saved settings". The page used to start
// sync from an IIFE in start() and again from a Settings effect, neither with
// a catch: a rejected settings load left the app with no sync engine and no
// message (December 8). This starter shares one attempt between callers,
// retries a failed load once, and reports the problem instead of swallowing it.

export type StarterDeps<Settings, Sync> = {
  /** Reads the saved settings, or null when there are none. */
  load: () => Promise<Settings | null>;
  /** The engine already running, if any. */
  current: () => Sync | null;
  /** Builds an engine from the settings; must not start it yet. */
  create: (settings: Settings) => Sync;
  /** Publishes the engine so every caller sees it. */
  set: (sync: Sync) => void;
  /** Starts the engine. */
  start: (sync: Sync) => void;
  /** Shows or clears the problem in Settings. */
  report: (problem: string | null) => void;
  /** Load attempts before reporting a failure. */
  attempts?: number;
  retryDelayMs?: number;
};

export type SyncStarter<Sync> = {
  /** Starts once; concurrent and later calls share the same attempt. */
  start: () => Promise<Sync | null>;
  /** The last reported problem, or null. */
  problem: () => string | null;
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function createStarter<Settings, Sync>(deps: StarterDeps<Settings, Sync>): SyncStarter<Sync> {
  let pending: Promise<Sync | null> | null = null;
  let problem: string | null = null;
  const report = (next: string | null) => {
    problem = next;
    deps.report(next);
  };
  const attempt = async (): Promise<Sync | null> => {
    const existing = deps.current();
    if (existing) return existing;
    const attempts = Math.max(1, deps.attempts ?? 2);
    let failure: string | null = null;
    for (let index = 0; index < attempts; index += 1) {
      try {
        const saved = await deps.load();
        if (!saved) {
          report(null);
          return null;
        }
        const again = deps.current();
        if (again) return again;
        const sync = deps.create(saved);
        deps.set(sync);
        deps.start(sync);
        report(null);
        return sync;
      } catch (error) {
        failure = `Sync could not start: ${error instanceof Error ? error.message : String(error)}`;
        if (index + 1 < attempts) await sleep(deps.retryDelayMs ?? 250);
      }
    }
    report(failure);
    return null;
  };
  return {
    problem: () => problem,
    start() {
      const existing = deps.current();
      if (existing) return Promise.resolve(existing);
      pending ??= attempt().finally(() => { pending = null; });
      return pending;
    },
  };
}
