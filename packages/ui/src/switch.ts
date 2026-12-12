// Quick switcher ranking. Self-contained so `node --test` runs it.

/** Lowercase, without accents, so "cafe" finds "Café" in either Unicode form. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** The file name without its folders. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Whether every character of `query` appears in `text` in order. */
function subsequence(query: string, text: string): boolean {
  let at = 0;
  for (const char of query) {
    at = text.indexOf(char, at);
    if (at < 0) return false;
    at += char.length;
  }
  return true;
}

/**
 * The paths that match what the user typed, best first, at most `limit`.
 * With nothing typed: recent files first, then the rest by path. Otherwise,
 * in order: the exact path, a name that starts with the words typed, a
 * name that contains them, a path that contains them, and a path with
 * the typed letters in order; ties go to recent files, then shorter paths.
 */
export function rankPaths(paths: string[], query: string, recent: string[] = [], limit = 50): string[] {
  const order = new Map(recent.map((path, index) => [path, index]));
  const recency = (path: string) => order.get(path) ?? recent.length;
  const wanted = fold(query.trim());
  if (!wanted) {
    return [...paths]
      .sort((a, b) => recency(a) - recency(b) || a.localeCompare(b))
      .slice(0, limit);
  }
  const words = wanted.split(/\s+/);
  const scored: { path: string; score: number }[] = [];
  for (const path of paths) {
    const full = fold(path);
    const name = fold(fileName(path)).replace(/\.(md|base|csv|canvas)$/, "");
    let score: number;
    if (full === wanted || full.replace(/\.(md|base|csv|canvas)$/, "") === wanted) score = 0;
    else if (name.startsWith(words[0]) && words.every((word) => name.includes(word))) score = 1;
    else if (words.every((word) => name.includes(word))) score = 2;
    else if (words.every((word) => full.includes(word))) score = 3;
    else if (subsequence(wanted.replace(/\s+/g, ""), full)) score = 4;
    else continue;
    scored.push({ path, score });
  }
  scored.sort((a, b) => a.score - b.score || recency(a.path) - recency(b.path)
    || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((entry) => entry.path);
}

/** One body search hit as the switcher shows it: the note and its matching line. */
export type BodyHit = { path: string; title: string; excerpt: string };

/**
 * Merge filename matches with full-text body hits: filename matches first
 * (in their ranked order), then body hits whose path is not already listed,
 * best first. WEB-05: Ctrl+K on desktop-size web returned filename matches
 * only; body matches now follow them, each with its snippet, like the phone
 * shell does. Pure, so node --test can pin the ordering.
 */
export function mergeBodyHits(filePaths: string[], hits: BodyHit[], limit = 50): { path: string; excerpt?: string }[] {
  const seen = new Set(filePaths);
  const merged: { path: string; excerpt?: string }[] = filePaths.map((path) => ({ path }));
  for (const hit of hits) {
    if (seen.has(hit.path)) continue;
    seen.add(hit.path);
    merged.push({ path: hit.path, excerpt: hit.excerpt });
  }
  return merged.slice(0, limit);
}
