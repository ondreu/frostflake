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
  const heading = firstTitleHeading(source);
  if (!name || heading === null) return false;
  // "Plan: draft" is saved as "Plan draft": the same title, not a second one.
  return titleKey(heading) === name || titleKey(titleAsFileName(heading)) === name;
}

/**
 * Whether the file is only named for the title its first H1 already shows, so
 * that saying the name too would be the title twice: the name is the title,
 * the title with a day or a number around it, or was made by `pattern`, which
 * an object's type gives (`{{date}} {{title}}` for a meeting).
 */
export function namedForTitle(source: string, fileName: string, pattern = "{{title}}"): boolean {
  if (firstBlockIsTitleHeading(source, fileName)) return true;
  const heading = firstTitleHeading(source);
  if (heading === null) return false;
  if (addsToTitle(pattern)) return true;
  const bare = titleKey(fileName).replace(/^\d{4}[-. ]?\d{2}[-. ]?\d{2}(?:[t _-]+\d{2}[-.:]?\d{2})?[\s_-]+/, "").replace(/ \d+$/, "");
  return bare === titleKey(heading) || bare === titleKey(titleAsFileName(heading));
}

/** The text of the level-1 heading at line `i`, or null when it is not one. */
function headingAt(lines: string[], i: number): string | null {
  if (i >= lines.length) return null;
  // An ATX heading: up to three leading spaces, one `#`, then the text and
  // an optional closing run of hashes.
  const atx = /^ {0,3}#(?:[ \t]+(.*?))?\s*$/.exec(lines[i]);
  if (atx) return (atx[1] ?? "").replace(/(?:^|\s+)#+\s*$/, "");
  // A setext heading: a text line underlined with `===` is an H1 too.
  if (/^ {0,3}=+\s*$/.test(lines[i + 1] ?? "") && !/^\s*$/.test(lines[i])) return lines[i].trim();
  return null;
}

/** The first body block's H1 text (after BOM, blank lines and frontmatter), or null. */
export function firstTitleHeading(source: string): string | null {
  const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const blank = (line: string) => /^\s*$/.test(line);
  let i = 0;
  while (i < lines.length && blank(lines[i])) i += 1;
  // Frontmatter is properties, not body: the heading after it is still first.
  if (lines[i]?.trim() === "---") {
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== "---" && lines[j].trim() !== "...") j += 1;
    if (j >= lines.length) return null;
    i = j + 1;
    while (i < lines.length && blank(lines[i])) i += 1;
  }
  return headingAt(lines, i);
}

/** A heading's words as a file name: inline markup and characters no file system takes removed. */
export function titleAsFileName(heading: string): string {
  return heading.normalize("NFC")
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/[*_`~=#[\]]/g, "")
    .replace(/[\\/:?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ").trim().replace(/^\.+/, "").replace(/[. ]+$/, "");
}

/**
 * The name of a file its type names by a pattern, once its title changed:
 * "2026-12-28 Untitled meeting" becomes "2026-12-28 Budget". Null when the
 * name does not hold the old title exactly once, for then it is somebody's own.
 */
export function retitledFile(fileName: string, before: string, after: string): string | null {
  const [old, next] = [titleAsFileName(before), titleAsFileName(after)];
  if (!old || !next || old === next || fileName.split(old).length !== 2) return null;
  return fileName.replace(old, () => next);
}

/** "2026-12-28 Budget" for a note titled "Budget": such a name follows its title and keeps the day. */
export const datedForTitle = (fileName: string, title: string): boolean =>
  /^\d{4}-\d{2}-\d{2} /.test(fileName) && fileName.slice(11) === titleAsFileName(title);

/** Whether a pattern puts the title among other things. */
export const addsToTitle = (pattern = "{{title}}"): boolean => /\{\{\s*title\s*\}\}/.test(pattern) && pattern.trim() !== "{{title}}";

/**
 * The note title the user typed into the body's title heading, or null when
 * no rename is due. `tracked` says the heading was already the title (it
 * matched the file name, or a rename is pending): only then does editing it
 * rename the file, so an ordinary first H1 never renames anything.
 */
export function titleRenameTarget(previous: string, next: string, fileName: string, tracked: boolean): string | null {
  if (!tracked && !firstBlockIsTitleHeading(previous, fileName)) return null;
  const heading = firstTitleHeading(next);
  if (heading === null) return null;
  const title = titleAsFileName(heading);
  if (!title || titleKey(title) === titleKey(fileName)) return null;
  return title;
}
