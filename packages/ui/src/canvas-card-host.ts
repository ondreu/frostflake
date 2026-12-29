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

/**
 * A card is one virtual note inside a .canvas file. Everything that writes,
 * creates, moves, deletes or stores outside that note is withheld: the editor
 * may parse, plan and resolve links through the real host, but it must never
 * make a file (a base, a drawing, a note), change another note's properties,
 * or leave a draft behind. Listed explicitly so a new write-capable host
 * method is not silently delegated by the catch-all.
 */
const WITHHELD = new Set<string | symbol>([
  "writeArtifactState", "hearthWrite", "hearthCardWrite", "hearthArtifactWrite",
  "putDraft", "getDraft", "clearDraft", "draftTombstone", "readNoteVersion",
  "listComments", "planCommentAdd", "planCommentEdit", "planCommentRemove",
  "moveNote", "renameNote", "deleteNote", "restoreFromTrash", "deleteForever",
  "captureNote", "processInboxNote", "saveVaultRules", "saveTaskFilter", "addTaskNote",
  "createObject", "createNote", "createCompanion", "insertTemplate", "importAttachment", "importPaths", "replaceAttachment",
  "importFolder", "createObjectType", "updateObjectType", "renameObjectType",
  "removeObjectType", "adoptObjectCandidate", "setPropertyType", "saveObjectTypes",
  "ensureObjectBase", "pin", "unpin", "movePinned", "applyTagRename",
  "applySchemaChange", "undoSchemaChange", "applyTypeChange", "undoTypeChange", "applyBulkChange", "undoBulkChange",
  "moveFolder", "renameFolder", "deleteFolder", "undoFolder", "createBaseFile",
  "createDrawing", "addTask", "convertTask", "aiFiles", "localAgents", "fetchPage",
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
      if (key === "cardOnly") return true;
      if (WITHHELD.has(key)) return undefined;
      if (key === "readNote") {
        return async (asked: string) => asked === path ? current : target.readNote(asked);
      }
      if (key === "editNote") {
        return async (request: EditRequest) => {
          // A template, a Base property or a link edit can reach this proxy
          // with another note's path. Refuse before the real host sees it.
          if (request.path !== path) {
            throw { kind: "failed", code: "read_only", message: "A canvas card can only edit its own text." };
          }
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

/** What writes a file; a card that does shows the others what changed. */
const WRITES = new Set<string | symbol>(["editNote", "createNote", "createObject", "renameNote", "moveNote", "deleteNote"]);

/** The host for what stands in the cards: the same one, that tells of every write that went through. */
export function watchedHost(real: NoteHost, onWrite: () => void): NoteHost {
  // Each method stays one function, as on the host itself: effects depend on them.
  const methods = new Map<string | symbol, unknown>();
  return new Proxy(real, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!methods.has(key)) {
        methods.set(key, !WRITES.has(key) ? value.bind(target)
          : async (...args: unknown[]) => { const done = await value.apply(target, args); onWrite(); return done; });
      }
      return methods.get(key);
    },
  });
}
