// Folding text to compare it, and the order of files before anything is typed. Self-contained so `node --test` runs it.

/** Lowercase, without accents, so "cafe" finds "Café" in either Unicode form. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Recent files first, then the rest by path, at most `limit`: what the quick switcher offers before anything is typed. */
export function recentFirst(paths: string[], recent: string[] = [], limit = 50): string[] {
  const order = new Map(recent.map((path, index) => [path, index]));
  const recency = (path: string) => order.get(path) ?? recent.length;
  return [...paths].sort((a, b) => recency(a) - recency(b) || a.localeCompare(b)).slice(0, limit);
}
