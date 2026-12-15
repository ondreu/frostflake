// Whether a note's first body block is an H1 that repeats the file name:
// then the body's heading is the title and a separate page heading would
// show the same words twice (Obsidian shows no separate heading there).
// Self-contained (no imports) so `node --test` runs it directly.

/** Heading text compared as Obsidian does: case, spacing, and markup ignored. */
function titleKey(text: string): string {
  return text.normalize("NFC").replace(/[*_`~=[\]#]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * True when the first block of the body (after an optional BOM, blank
 * lines, and frontmatter) is a level-1 heading whose text equals `fileName`.
 */
export function firstBlockIsTitleHeading(source: string, fileName: string): boolean {
  const name = titleKey(fileName);
  if (!name) return false;
  const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const blank = (line: string) => /^\s*$/.test(line);
  let i = 0;
  while (i < lines.length && blank(lines[i])) i += 1;
  // Frontmatter is properties, not body: the heading after it is still first.
  if (lines[i]?.trim() === "---") {
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== "---" && lines[j].trim() !== "...") j += 1;
    if (j >= lines.length) return false;
    i = j + 1;
    while (i < lines.length && blank(lines[i])) i += 1;
  }
  if (i >= lines.length) return false;
  // An ATX heading: up to three leading spaces, one `#`, then the text and
  // an optional closing run of hashes.
  const atx = /^ {0,3}#\s+(.*?)\s*$/.exec(lines[i]);
  if (atx) return titleKey(atx[1].replace(/\s+#+\s*$/, "")) === name;
  // A setext heading: a text line underlined with `===` is an H1 too.
  if (/^ {0,3}=+\s*$/.test(lines[i + 1] ?? "")) return titleKey(lines[i]) === name;
  return false;
}
