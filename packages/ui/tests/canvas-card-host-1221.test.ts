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
