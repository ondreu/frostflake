import { fold } from "./switch.ts";

export type PhoneHit = { path: string; excerpt?: string; more: number };

/**
 * One row per note, best first: notes whose name holds every word typed, then
 * the text matches in the search's own order, then notes only their folder
 * matches. A note found several times shows its first excerpt and how many
 * other places match.
 */
export function phoneHits(paths: readonly string[], hits: readonly { path: string; excerpt: string }[], query: string,
  recent: readonly string[] = [], limit = 50): PhoneHit[] {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const body = new Map<string, PhoneHit>();
  for (const hit of hits) {
    const seen = body.get(hit.path);
    if (seen) seen.more += 1;
    else body.set(hit.path, { path: hit.path, excerpt: hit.excerpt, more: 0 });
  }
  const last = (path: string) => { const at = recent.indexOf(path); return at < 0 ? recent.length : at; };
  const name = (path: string) => fold(path.slice(path.lastIndexOf("/") + 1));
  const named = paths.filter((path) => words.every((word) => name(path).includes(word)))
    .sort((a, b) => Number(name(b).startsWith(words[0])) - Number(name(a).startsWith(words[0])) || last(a) - last(b) || a.length - b.length || a.localeCompare(b));
  const taken = new Set([...named, ...body.keys()]);
  const inFolder = paths.filter((path) => !taken.has(path) && words.every((word) => fold(path).includes(word)));
  return [
    ...named.map((path) => body.get(path) ?? { path, more: 0 }),
    ...[...body.values()].filter(({ path }) => !named.includes(path)),
    ...inFolder.map((path) => ({ path, more: 0 })),
  ].slice(0, limit);
}

/** The text cut into parts, the ones that match a typed word marked; accents and case do not matter. */
export function markParts(text: string, query: string): { text: string; hit: boolean }[] {
  const words = [...new Set(fold(query.trim()).split(/\s+/).filter(Boolean))];
  const chars = [...text];
  // Where each folded character came from: folding can drop or add characters.
  let folded = "";
  const from: number[] = [];
  chars.forEach((char, index) => { for (const unit of fold(char)) for (let i = 0; i < unit.length; i += 1) { folded += unit[i]; from.push(index); } });
  const marked = new Array<boolean>(chars.length).fill(false);
  for (const word of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      for (let i = at; i < at + word.length; i += 1) marked[from[i]] = true;
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((char, index) => {
    // A combining accent belongs to the letter before it.
    const hit = /\p{M}/u.test(char) && index > 0 ? marked[index - 1] : marked[index];
    marked[index] = hit;
    const part = parts[parts.length - 1];
    if (part && part.hit === hit) part.text += char;
    else parts.push({ text: char, hit });
  });
  return parts;
}
