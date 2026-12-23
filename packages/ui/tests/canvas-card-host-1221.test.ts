import assert from "node:assert/strict";
import { test } from "node:test";
import { cardHost } from "../src/canvas-card-host.ts";

const real = {
  async readNote(path: string) { return { path, source: `real ${path}`, revision: "r" }; },
  async editNote() { throw new Error("the real vault must not be written"); },
  async resolveLink(from: string, link: string) { return { path: `${from}->${link}` }; },
  async blocks(source: string) { return [{ source }]; },
  async putDraft() { throw new Error("no drafts for a card"); },
  async listComments() { return []; },
  async importAttachment() { throw new Error("no files from a card"); },
};

test("a card's text is an in-memory note: edits stay in the card and reach onText", async () => {
  const seen: string[] = [];
  const card = cardHost(real as never, "Board.canvas#card-a.md", "Board.canvas", "Hello **wörld**", (text) => seen.push(text));
  const host = card.host as unknown as Record<string, (...args: unknown[]) => Promise<any>>;
  assert.equal((await host.readNote("Board.canvas#card-a.md")).source, "Hello **wörld**");
  // Byte offsets, as the editor sends them: "ö" is two bytes.
  const bytes = new TextEncoder().encode("Hello **wörld**").length;
  const saved = await host.editNote({ path: "Board.canvas#card-a.md", revision: card.snapshot.revision,
    patches: [{ startByte: bytes, endByte: bytes, replacement: "!" }, { startByte: 0, endByte: 5, replacement: "Hi" }] });
  assert.equal(saved.source, "Hi **wörld**!");
  assert.deepEqual(seen, ["Hi **wörld**!"]);
  assert.equal((await host.readNote("Board.canvas#card-a.md")).source, "Hi **wörld**!");
  // A stale revision is a conflict and changes nothing.
  await assert.rejects(host.editNote({ path: "Board.canvas#card-a.md", revision: card.snapshot.revision, patches: [] }),
    (error: { kind?: string }) => error.kind === "conflict");
  assert.deepEqual(seen, ["Hi **wörld**!"]);
});

test("a card never stores drafts, comments or files, and resolves links from its canvas", async () => {
  const card = cardHost(real as never, "Board.canvas#card-a.md", "Board.canvas", "x", () => {});
  const host = card.host as unknown as Record<string, unknown>;
  assert.equal(host.putDraft, undefined);
  assert.equal(host.listComments, undefined);
  assert.equal(host.importAttachment, undefined);
  assert.deepEqual(await (host.resolveLink as Function)("Board.canvas#card-a.md", "Note"), { path: "Board.canvas->Note" });
  // Everything else is the real host's.
  assert.deepEqual(await (host.blocks as Function)("# A"), [{ source: "# A" }]);
  assert.equal((await (host.readNote as Function)("Other.md")).source, "real Other.md");
});

// Reviewer NO-GO 1: a card editor must not be able to write another file.
// Every method here writes, creates, moves, deletes or stores something;
// the real methods below throw so a delegation is a failing test, not a
// silent write.
const WRITERS = [
  "writeArtifactState", "hearthWrite", "hearthCardWrite", "hearthArtifactWrite",
  "putDraft", "clearDraft", "draftTombstone",
  "moveNote", "renameNote", "deleteNote", "restoreFromTrash", "deleteForever",
  "captureNote", "processInboxNote", "saveVaultRules", "saveTaskFilter", "addTaskNote",
  "createObject", "createNote", "insertTemplate", "importAttachment", "importPaths", "replaceAttachment",
  "importFolder", "createObjectType", "updateObjectType", "renameObjectType",
  "removeObjectType", "adoptObjectCandidate", "setPropertyType", "saveObjectTypes",
  "ensureObjectBase", "pin", "unpin", "movePinned", "applyTagRename",
  "applySchemaChange", "undoSchemaChange", "applyTypeChange", "undoTypeChange", "applyBulkChange", "undoBulkChange",
  "moveFolder", "renameFolder", "deleteFolder", "undoFolder", "createBaseFile",
  "addTask", "aiFiles", "localAgents", "fetchPage", "planCommentAdd", "planCommentEdit", "planCommentRemove", "listComments",
];

function writeHost() {
  const called: string[] = [];
  const target: Record<string, unknown> = {
    readNote: async (path: string) => ({ path, source: "real", revision: "r" }),
    readNoteVersion: async () => "r",
    listPaths: async () => ["Notes/Other.md"],
    blocks: async (source: string) => [{ source }],
    resolveLink: async (from: string, link: string) => ({ path: `${from}->${link}` }),
  };
  for (const name of WRITERS) {
    target[name] = async () => { called.push(name); throw new Error(`${name} must not be called`); };
  }
  const realEditCalls: unknown[] = [];
  target.editNote = async (request: unknown) => { realEditCalls.push(request); throw new Error("foreign edit must not be called"); };
  return { target, called, realEditCalls };
}

test("a card withholds every host method that writes, creates, moves or stores outside it", () => {
  const { target } = writeHost();
  const host = cardHost(target as never, "Board.canvas#card-a.md", "Board.canvas", "Hello", () => {})
    .host as unknown as Record<string, unknown>;
  assert.equal(host.cardOnly, true, "the editor can see the card-only flag");
  for (const name of WRITERS) {
    assert.equal(host[name], undefined, `${name} must be withheld from a card`);
  }
});

test("a card refuses editNote for another note's path and never delegates it", async () => {
  const { target, realEditCalls } = writeHost();
  const host = cardHost(target as never, "Board.canvas#card-a.md", "Board.canvas", "Hello", () => {})
    .host as unknown as Record<string, (...args: any[]) => Promise<any>>;
  await assert.rejects(host.editNote({ path: "Notes/Other.md", revision: "r",
    patches: [{ startByte: 0, endByte: 0, replacement: "bad" }] }),
    (error: { kind?: string; code?: string }) => error.kind === "failed" && error.code === "read_only");
  assert.deepEqual(realEditCalls, [], "the real host's editNote was not called");
  assert.equal((await host.readNote("Board.canvas#card-a.md")).source, "Hello", "the card itself still reads");
});
