import { createContext, useContext, type ReactNode } from "react";
import { t } from "./i18n";
import { plainTag } from "./tag-bases.ts";

/** Opens the list of every note with a tag; null where nothing opens (a picture of a note, a preview). */
export const OpenTag = createContext<((tag: string) => void) | null>(null);

/** Whether a property holds tags, whatever its declared kind: `tags` is the format's own. */
export const isTagsKey = (id: string): boolean => /^(note\.|file\.)?tags?$/i.test(id);

/** A tag as it stands anywhere: a click lists the notes that have it. */
export function TagLink({ tag, className, children }: { tag: string; className: string; children?: ReactNode }) {
  const open = useContext(OpenTag);
  const name = plainTag(tag);
  if (!open || !name) return <span className={className}>{children ?? `#${name}`}</span>;
  return <button type="button" className={`${className} tag-open`} data-open-tag={name} title={t("tags.open", "Notes with #{tag}", { tag: name })}
    // It often stands in something that opens or edits on a click of its own.
    onClick={(event) => { event.stopPropagation(); open(name); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}>{children ?? `#${name}`}</button>;
}
