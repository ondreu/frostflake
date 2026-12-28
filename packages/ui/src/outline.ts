/**
 * The open note's headings for the side panel's Outline (docs/design/side-panel.md).
 * ATX headings only (`#` to `######`), outside the frontmatter and fenced code.
 */

export type OutlineItem = {
  level: number;
  /** The heading as read: inline markup and links reduced to their text. */
  text: string;
  /** Where the heading's line starts: UTF-8 bytes (the rich editor's anchors) and UTF-16 units (the Source view). */
  byte: number;
  offset: number;
};

const encoder = new TextEncoder();

/** Heading text without Markdown markup: links keep their label, emphasis and code marks go. */
export function plainHeading(raw: string): string {
  return raw
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, (_, target: string) => target.replace(/#.*$/, "") || target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|~~|==|`)(?=\S)(.*?\S)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** The note's headings in order. */
export function outlineOf(source: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const lines = source.split("\n");
  let byte = 0;
  let offset = 0;
  let fence: { char: string; length: number } | null = null;
  let frontmatter = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    const start = { byte, offset };
    byte += encoder.encode(line).length + 1;
    offset += line.length + 1;
    const bare = index === 0 ? text.replace(/^\uFEFF/, "") : text;
    if (index === 0 && bare === "---") { frontmatter = true; continue; }
    if (frontmatter) {
      if (bare === "---" || bare === "...") frontmatter = false;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(bare);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(bare)) fence = null;
      continue;
    }
    if (marker) { fence = { char: marker[1][0], length: marker[1].length }; continue; }
    const heading = /^(?: {0,3}|[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(?:\[[ !#-\/:-Za-z{-~]\][ \t]{1,4})?)(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(bare);
    if (!heading) continue;
    const content = plainHeading((heading[2] ?? "").replace(/(^|[ \t]+)#+$/, ""));
    if (!content) continue;
    items.push({ level: heading[1].length, text: content, ...start });
  }
  return items;
}

/** The index of the heading a reading position (UTF-16 offset) is under, or -1 above the first. */
export function currentHeading(items: readonly OutlineItem[], offset: number): number {
  let current = -1;
  for (let index = 0; index < items.length; index++) {
    if (items[index].offset <= offset) current = index;
    else break;
  }
  return current;
}
