import { useMemo } from "react";
import { CardMarkdown } from "./canvas-card";
import type { NoteHost } from "./host";
import { OpenTag } from "./open-tag";

const nothing = () => {};

/** How a note begins, drawn as it reads. It is a picture of the note: nothing in it is clicked. */
export function NoteBeginning({ host, path, text }: { host: NoteHost; path: string; text: string }) {
  const ctx = useMemo(() => ({ host, notePath: path, settings: { relativeDates: false, loadRemote: false }, canWrite: false, follow: nothing, openPath: nothing }), [host, path]);
  return <OpenTag.Provider value={null}><div className="bv-words" inert><CardMarkdown text={text} ctx={ctx} /></div></OpenTag.Provider>;
}
