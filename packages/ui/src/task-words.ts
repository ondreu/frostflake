import { noteLinkTarget } from "./attachment-paths.ts";
import { inlineOf, partsOf, said, type Reader } from "./note-parts.ts";
import type { Inline } from "./units.ts";

/** A few words of a task, and the note they lead to as the task names it. */
export type Words = { text: string; target?: string };

/** The words of a task or a checkbox as a reader sees them, its links apart. `path` is the note it is in. */
export async function taskPieces(host: Reader, path: string, text: string): Promise<Words[]> {
  const pieces: Words[] = [];
  const put = (words: string, target?: string) => {
    const last = pieces.at(-1);
    if (!words) return;
    if (last && last.target === target) last.text += words; else pieces.push(target ? { text: words, target } : { text: words });
  };
  const walk = (nodes: Inline[]) => {
    for (const node of nodes) {
      const target = node.t === "wikilink" || node.t === "embed" ? node.target.trim() : node.t === "link" ? noteLinkTarget(path, node.href) : null;
      // A heading of the same note is words here: the card names its note below.
      if (target && !target.startsWith("#")) put(said(node, true), target);
      else if ("children" in node) walk(node.children);
      else put(said(node, true));
    }
  };
  // As the line it is, so that a name such as "1. Pack" is no list.
  for (const { unit } of await partsOf(host, `- [ ] ${text}`)) walk(inlineOf(unit));
  return pieces.map((piece) => ({ ...piece, text: piece.text.replace(/\s+/g, " ") }));
}
