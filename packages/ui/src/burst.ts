// Dozens of changes can come in a row: an agent editing notes, a sync round. What
// follows a change (reading the lists, the tasks and the open note again) is then
// done for all of them together. The last change is never left out.

type Clock = { now: () => number; schedule: (run: () => void, ms: number) => unknown; cancel: (handle: unknown) => void };
const CLOCK: Clock = { now: () => performance.now(), schedule: (run, ms) => setTimeout(run, ms), cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

export type Together = {
  /** Something changed: the work runs once, `soonMs` from now or `everyMs` after the last time. */
  (): void;
  cancel(): void;
};

/** `work` for a burst of calls: soon after the first, at most once per `everyMs`, and always once after the last. */
export function together(work: () => void, { soonMs = 60, everyMs = 1000, clock = CLOCK }: { soonMs?: number; everyMs?: number; clock?: Clock } = {}): Together {
  let pending: unknown = null;
  let last = -Infinity;
  const call = () => {
    if (pending !== null) return;
    pending = clock.schedule(() => {
      pending = null;
      last = clock.now();
      work();
    }, Math.max(soonMs, last + everyMs - clock.now()));
  };
  return Object.assign(call, { cancel() { if (pending !== null) clock.cancel(pending); pending = null; } });
}

/**
 * `read` for one thing at a time by its name: a call while it is being read
 * asks for one more read `pauseMs` after it, however many calls there were. So
 * the last read always began after the last change.
 */
export function oneAtATime(read: (name: string) => Promise<void>, pauseMs = 0): (name: string) => void {
  const again = new Map<string, boolean>();
  const run = async (name: string) => {
    for (;;) {
      again.set(name, false);
      await read(name).catch(() => {});
      if (!again.get(name)) break;
      if (pauseMs) await new Promise((done) => setTimeout(done, pauseMs));
    }
    again.delete(name);
  };
  return (name) => { if (again.has(name)) again.set(name, true); else void run(name); };
}
