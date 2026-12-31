// A ```base block of a note: the name of a `.base` file, or a base itself.

/** The file a block names. Null when it is a base written in the note. */
export function namedBase(code: string): string | null {
  const text = code.trim();
  return /[\r\n]/.test(text) || (/[:{[\]}]/.test(text) && !/\.base(#.*)?$/i.test(text)) ? null : text;
}

/** The text of every ```base block of a note. */
export function baseBlocks(source: string): string[] {
  const found: string[] = [];
  let open: { mark: string; body: string[] | null } | null = null;
  for (const line of source.split(/\r?\n/)) {
    const fence = /^ {0,3}(`{3,}|~{3,})\s*(.*?)\s*$/.exec(line);
    if (!open) { if (fence) open = { mark: fence[1], body: fence[2] === "base" ? [] : null }; continue; }
    if (fence && !fence[2] && fence[1].startsWith(open.mark)) {
      if (open.body) found.push(open.body.join("\n"));
      open = null;
    } else open.body?.push(line);
  }
  return found;
}
