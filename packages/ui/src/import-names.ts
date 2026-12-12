// Import naming for dropped/pasted files: one plain name, never overwriting.
// Self-contained (no imports) so `node --test` runs it directly, like units.ts.
//
// browser-host.ts used to retry a taken name by string-replacing the first
// chosen path inside the embed text. That mislinks whenever the path text
// does not appear verbatim in the embed (a name with a regex-significant or
// repeated substring), leaving the note linking a file that was never
// written while the real import sits unlinked. The embed is therefore built
// from the path that actually landed, here, every time.

/** The unique name for `name` among `taken` file names: `name`, then `name 1.ext`, `name 2.ext`, … (case- and form-insensitive, as the core). */
export function uniqueImportName(name: string, taken: string[]): string {
  const key = (candidate: string) => candidate.normalize("NFC").toLowerCase();
  const keys = new Set(taken.map(key));
  let candidate = name;
  let n = 0;
  while (keys.has(key(candidate))) {
    n += 1;
    const dot = name.lastIndexOf(".");
    candidate = dot > 0 && dot < name.length - 1 ? `${name.slice(0, dot)} ${n}${name.slice(dot)}` : `${name} ${n}`;
  }
  return candidate;
}

/** The wikilink/embed for an imported file at `path`: images, PDFs and media keep the `!` form. */
export function importEmbed(path: string, kind: string): string {
  return kind === "image" || kind === "pdf" || kind === "media" ? `![[${path}]]` : `[[${path}]]`;
}
