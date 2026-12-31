// A link typed into a text property: "@" or "[[" and a part of a name. No
// React: node --test covers it.

/** What is being typed as a link before the caret: where it starts, and the name so far. */
export function typedLink(text: string, caret: number): { from: number; query: string } | null {
  const before = text.slice(0, caret);
  const open = /\[\[([^[\]\n]*)$/.exec(before);
  if (open) return { from: open.index, query: open[1] };
  // An address (me@example.com) has no space before its "@".
  const at = /(^|[\s(,;])@([^@[\]\n]{0,60})$/.exec(before);
  return at ? { from: at.index + at[1].length, query: at[2] } : null;
}

/** The text with the link in the place of what was typed, and where the caret goes. */
export function withLink(text: string, caret: number, link: string): { text: string; caret: number } {
  const typed = typedLink(text, caret);
  const start = text.slice(0, typed?.from ?? caret) + link;
  return { text: start + text.slice(caret).replace(/^\]\]?/, ""), caret: start.length };
}
