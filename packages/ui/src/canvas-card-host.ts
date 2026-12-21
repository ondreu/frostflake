// A canvas text card edited with the note editor: the card's text is shown
// to the editor as a small in-memory note. Reads and writes of that one
// virtual path stay here; every other call (block parsing, planning, link
// resolution) goes to the real host. The editor never learns the card is
// not a file, and the card's text is never written anywhere but back into
// the canvas through `onText`.
//
// Self-contained apart from type imports and history.ts, so
// `node --experimental-strip-types --test` runs it directly.

import { applyPatches } from "./history.ts";
import type { EditRequest, NoteHost, Snapshot } from "./host";

/** Host calls a card must not make: they would store drafts, comments or files for a path that is not a file. */
const WITHHELD = new Set<string | symbol>([
  "putDraft", "getDraft", "clearDraft", "draftTombstone",
  "listComments", "planCommentAdd", "planCommentEdit", "planCommentRemove",
  "importAttachment", "importPaths", "createDrawing", "moveNote", "readNoteVersion",
]);

export type CardHost = {
  host: NoteHost;
  /** The snapshot the editor opens with. */
  snapshot: Snapshot;
};

/**
 * A host whose note `path` holds `text`. `onText` receives every saved
 * text, in order; `canvasPath` stands in for the card when the editor
 * resolves a link, so `[[Note]]` resolves as it would in the canvas.
 */
export function cardHost(real: NoteHost, path: string, canvasPath: string, text: string,
  onText: (text: string) => void): CardHost {
  let current: Snapshot = { path, source: text, revision: "card-0" };
  let counter = 0;
  const host = new Proxy(real, {
    get(target, key, receiver) {
      if (WITHHELD.has(key)) return undefined;
      if (key === "readNote") {
        return async (asked: string) => asked === path ? current : target.readNote(asked);
      }
      if (key === "editNote") {
        return async (request: EditRequest) => {
          if (request.path !== path) return target.editNote(request);
          if (request.revision !== current.revision) {
            throw { kind: "conflict", current_revision: current.revision };
          }
          const sorted = [...request.patches].sort((a, b) => a.startByte - b.startByte);
          let source: string;
          try { source = applyPatches(current.source, sorted); } catch {
            throw { kind: "failed", code: "invalid_patch", message: "The card edit did not apply." };
          }
          counter += 1;
          current = { path, source, revision: `card-${counter}` };
          onText(source);
          return current;
        };
      }
      if (key === "resolveLink") {
        return (from: string, link: string) => target.resolveLink(from === path ? canvasPath : from, link);
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { host, snapshot: current };
}
