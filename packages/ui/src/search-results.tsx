import { FileIcon } from "./file-icon";
import type { ReactNode } from "react";
import type { Reading, SearchHit } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { folderOf, markedParts, markParts, noteLabel, typedWords, type HitGroup, type TextPart } from "./search-view.ts";
import { useNoteWords } from "./task-parts";

export const kindIcon = (path: string) => /\.(base|csv)$/i.test(path) ? "table" as const : "file" as const;

const marked = (parts: TextPart[]) => parts.map((part, at) => part.hit ? <mark key={at}>{part.text}</mark> : part.text);

/** One note a search found, the same on every surface: its name, where it is, and the passage that matched. */
export function FoundNote({ hit, query, where }: { hit: SearchHit; query: string; where?: ReactNode }) {
  const clean = useNoteWords();
  const place = where ?? folderOf(hit.path);
  return <span className="found-note" data-by={hit.by} data-place={hit.place}>
    <span className="found-head">
      <FileIcon path={hit.path} name={kindIcon(hit.path)} />
      <span className="found-name">{marked(markParts(noteLabel(hit.path), typedWords(query)))}</span>
      {place && <small className="found-where" title={typeof place === "string" ? place : undefined}>{place}</small>}
    </span>
    {hit.excerpt && <span className="found-text">
      {hit.place === "text" && hit.headings.length > 0 && <small className="found-under">{hit.headings.at(-1)}</small>}
      {marked(markedParts(hit.excerpt, hit.marks, clean))}
      {hit.more > 0 && <i>{hit.more === 1 ? t("search.onceMore", " and 1 more place") : t("search.moreTimes", " and {count} more places", { count: hit.more })}</i>}
    </span>}
  </span>;
}

export function groupLabel(by: HitGroup["by"]): string {
  return by === "words" ? t("search.byWords", "Found by words")
    : by === "meaning" ? t("search.byMeaning", "Found by meaning")
      : t("search.bySome", "Has some of the words");
}

/** Whether the groups must be named: one group of plain word matches explains itself. */
export const named = (groups: HitGroup[]) => groups.length > 1 || (groups.length === 1 && groups[0].by !== "words");

/** Said while notes are still being read: what is not listed yet may follow. */
export const readingText = ({ done, total }: Reading) => t("search.reading", "Still reading your notes: {done} of {total}. More may follow.",
  { done: done.toLocaleString("en-US"), total: total.toLocaleString("en-US") });
