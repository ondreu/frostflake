// The open note's headings for the side panel's Outline (docs/design/side-panel.md), as the core found them.
import { headingWords } from "./note-parts.ts";
import { headingLevel, sliceBytes, visible, type Unit } from "./units.ts";

export type OutlineItem = {
  level: number;
  /** The heading as read: inline markup and links reduced to their text. */
  text: string;
  /** Where the heading's line starts: UTF-8 bytes (the rich editor's anchors) and UTF-16 units (the Source view). */
  byte: number;
  offset: number;
};

/** The note's headings in order; the ones in quotes are the quote's. */
export function outlineOf(units: Unit[], source: string): OutlineItem[] {
  // The Source view shows the text without its BOM, and every line ending as one character.
  const bom = source.startsWith("\uFEFF") ? 3 : 0;
  let byte = bom, offset = 0;
  return units.flatMap((unit) => {
    const level = headingLevel(unit), text = level ? headingWords(unit) : "";
    if (!level || !text) return [];
    offset += visible(sliceBytes(source, byte, unit.start)).length;
    byte = unit.start;
    return [{ level, text, byte: unit.start, offset }];
  });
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
