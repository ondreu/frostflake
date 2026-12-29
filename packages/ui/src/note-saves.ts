// The saves of notes on their way to the vault, for who must read what they
// leave: a slow disk or a busy browser may take longer than any fixed wait.

const running = new Map<string, Set<Promise<unknown>>>();

/** Counts `save` as one on its way for the note at `path`, until it is through or refused. */
export function saving<T>(path: string, save: Promise<T>): Promise<T> {
  const all = running.get(path) ?? new Set();
  running.set(path, all.add(save));
  const done = () => {
    all.delete(save);
    if (all.size === 0 && running.get(path) === all) running.delete(path);
  };
  save.then(done, done);
  return save;
}

/** Waits until no save of the note at `path` is on its way. */
export async function saved(path: string): Promise<void> {
  for (let all = running.get(path); all?.size; all = running.get(path)) await Promise.allSettled([...all]);
}
