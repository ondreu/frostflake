// Whether a note's first body block is an H1 that repeats the file name:
// then the body's heading is the title and a separate page heading would
// show the same words twice (Obsidian shows no separate heading there).
// The heading itself is the core's (`titleHeading` in note-parts.ts): here is
// only what its words mean for the name. No imports: `node --test` runs it.

/** Heading text compared as Obsidian does: case, spacing, and markup ignored. */
function titleKey(text: string): string {
  return text.normalize("NFC").replace(/[*_`~=[\]#]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Whether the heading that opens a note (null: none does) says the same as its file's name. */
export function isTitleHeading(heading: string | null, fileName: string): boolean {
  const name = titleKey(fileName);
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
export function namedForTitle(heading: string | null, fileName: string, pattern = "{{title}}"): boolean {
  if (isTitleHeading(heading, fileName)) return true;
  if (heading === null) return false;
  if (addsToTitle(pattern)) return true;
  const bare = titleKey(fileName).replace(/^\d{4}[-. ]?\d{2}[-. ]?\d{2}(?:[t _-]+\d{2}[-.:]?\d{2})?[\s_-]+/, "").replace(/ \d+$/, "");
  return bare === titleKey(heading) || bare === titleKey(titleAsFileName(heading));
}

/** A heading's words as a file name: characters no file system takes, and those that mark up a name, removed. */
export function titleAsFileName(heading: string): string {
  return heading.normalize("NFC")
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
export function titleRenameTarget(previous: string | null, heading: string | null, fileName: string, tracked: boolean): string | null {
  if (!tracked && !isTitleHeading(previous, fileName)) return null;
  if (heading === null) return null;
  const title = titleAsFileName(heading);
  if (!title || titleKey(title) === titleKey(fileName)) return null;
  return title;
}
