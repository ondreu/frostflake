// The Source toolbar's edits as pure text changes: one replaced range and the
// selection after it, so only the touched lines are ever rewritten.

export type TextEdit = { from: number; to: number; text: string; start: number; end: number };

/** Puts Markdown around the selection, or takes it off when it is already there. */
export function wrapEdit(value: string, start: number, end: number, before: string, after: string): TextEdit {
  const picked = value.slice(start, end);
  const around = value.slice(start - before.length, start) === before && value.slice(end, end + after.length) === after
    // "*" inside "**": the outer pair is bold, not italic.
    && !(before === "*" && value[start - 2] === "*" && value[start - 3] !== "*");
  if (around) return { from: start - before.length, to: end + after.length, text: picked, start: start - before.length, end: end - before.length };
  return { from: start, to: end, text: before + picked + after, start: start + before.length, end: end + before.length };
}

const MARKS = { heading: "# ", bullet: "- ", task: "- [ ] ", quote: "> " } as const;
const LEAD = { heading: /^#{1,6}\s+/, bullet: /^[-*+]\s+(?!\[[^\]]\]\s)/, task: /^[-*+]\s+\[[^\]]\]\s+/, quote: /^>\s?/ } as const;
/** What a heading, list item or task starts with; choosing another kind replaces it. */
const OTHER = /^(#{1,6}\s+|[-*+]\s+\[[^\]]\]\s+|[-*+]\s+)/;

/** Turns every selected line into the kind, or back into text when all of them already are; or moves them one level in or out. */
export function listEdit(value: string, start: number, end: number, kind: keyof typeof MARKS | "indent" | "outdent"): TextEdit {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  const last = value.indexOf("\n", end > start && value[end - 1] === "\n" ? end - 1 : end);
  const to = last < 0 ? value.length : last;
  const lines = value.slice(from, to).split("\n");
  const some = lines.length > 1;
  const all = kind !== "indent" && kind !== "outdent" && lines.every((line) => !line.trim() || LEAD[kind].test(line.trimStart()));
  const next = lines.map((line) => {
    if (some && !line.trim()) return line;
    const eol = line.endsWith("\r") ? "\r" : "";
    const body = eol ? line.slice(0, -1) : line;
    if (kind === "indent") return `\t${body}${eol}`;
    if (kind === "outdent") return body.replace(/^(\t| {1,4})/, "") + eol;
    const space = /^\s*/.exec(body)![0];
    const rest = body.slice(space.length);
    if (all && rest) return space + rest.replace(LEAD[kind], "") + eol;
    return space + MARKS[kind] + (kind === "quote" ? rest : rest.replace(OTHER, "")) + eol;
  });
  const text = next.join("\n");
  if (some && end > start) return { from, to, text, start: from, end: from + text.length };
  const caret = Math.max(from, start + next[0].length - lines[0].length);
  return { from, to, text, start: caret, end: Math.max(caret, end + next[0].length - lines[0].length) };
}
