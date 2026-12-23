/**
 * Runs `work` once at a time. Who asks while it runs shares the run after it,
 * so an answer never leaves out what was there when it was asked for.
 */
export function sharedNext<T>(work: () => Promise<T[]>): () => Promise<T[]> {
  let running: Promise<T[]> | null = null;
  let next: Promise<T[]> | null = null;
  const ask = (): Promise<T[]> => {
    if (!running) {
      running = work().finally(() => { running = null; });
      return running;
    }
    next ??= running.catch(() => []).then(() => { next = null; return ask(); });
    return next;
  };
  // A list of its own for each: one caller may sort or cut it.
  return async () => [...await ask()];
}
