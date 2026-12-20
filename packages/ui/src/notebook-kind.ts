// Which kind of notebook is open: an object notebook (everything is an
// object, no file explorer) or a folder notebook (the user's own folders).
// The host answers from `.frostflake/notebook.json`; a host that cannot say
// is treated as a folder notebook, so nothing changes for it.

import { createContext, useContext, useEffect, useState } from "react";
import type { NoteHost, NotebookKind } from "./host";

/** The open notebook's kind; null until the host has answered. */
export const NotebookKindContext = createContext<NotebookKind | null>(null);

export function useNotebook(): NotebookKind | null {
  return useContext(NotebookKindContext);
}

/** Asks the host once per host (and again when files change, since a notebook can be created in place). */
export function useNotebookKind(host: NoteHost, refresh: number): NotebookKind | null {
  const [kind, setKind] = useState<{ host: NoteHost; kind: NotebookKind } | null>(null);
  useEffect(() => {
    let live = true;
    if (!host.notebookKind) { setKind({ host, kind: "folders" }); return; }
    host.notebookKind().then((next) => { if (live) setKind({ host, kind: next }); },
      () => { if (live) setKind({ host, kind: "folders" }); });
    return () => { live = false; };
  }, [host, refresh]);
  return kind?.host === host ? kind.kind : null;
}
