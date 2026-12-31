import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { NoteHost } from "./host";
import { useSettings } from "./settings";
import { FollowLink } from "./follow-link.ts";
import { InlineView, type PartsContext } from "./preview-parts";
import type { Inline } from "./units";
import { markdownCells, markdownTable } from "./cell-markdown-model";

/** Inline Markdown of the cells of a CSV table, read by the core as a Markdown table's are. Until it is read, and where there is none, the text shows as it is. */
export function useCellMarkdown(host: Pick<NoteHost, "blocks">, rows: string[][] | null): (text: string) => Inline[] | undefined {
  const known = useRef(new Map<string, Inline[]>());
  const [read, setRead] = useState(0);
  useEffect(() => {
    const wanted = markdownCells(rows ?? []).filter((text) => !known.current.has(text));
    if (!wanted.length) return;
    let live = true;
    host.blocks(markdownTable(wanted)).then((units) => {
      const cells = units.length === 1 && units[0].kind === "table" ? units[0].cells.slice(1) : [];
      // Anything else than one row for each text is not a reading of these cells.
      if (cells.length !== wanted.length) return;
      wanted.forEach((text, index) => known.current.set(text, cells[index][0]?.inline ?? []));
      if (live) setRead((count) => count + 1);
    }, () => undefined);
    return () => { live = false; };
  }, [host, rows]);
  // A new function when more was read, so that rows drawn before draw again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (text: string) => known.current.get(text), [read]);
}

/** What a CSV cell shows: a formula's value as text, everything else with its inline Markdown. */
export function CsvCell({ raw, value, inline, ctx }: { raw: string; value: string | null | undefined; inline: (text: string) => Inline[] | undefined; ctx: PartsContext }) {
  if (value !== null && value !== undefined) return value;
  const nodes = inline(raw);
  return nodes ? <InlineView nodes={nodes} ctx={ctx} /> : raw;
}

/** What links, pictures and dates in a cell need. */
export function useCellParts(host: NoteHost, notePath: string, openPath: PartsContext["openPath"]): PartsContext {
  const { settings } = useSettings();
  const { relativeDates, loadRemote } = settings;
  const follow = useContext(FollowLink);
  const go = useRef(openPath);
  go.current = openPath;
  return useMemo(() => ({ host, notePath, settings: { relativeDates, loadRemote },
    openPath: (path, anchor) => go.current(path, anchor),
    follow: (target) => {
      follow?.(target, notePath, (path, anchor) => go.current(path, anchor));
    } }), [host, notePath, relativeDates, loadRemote, follow]);
}
