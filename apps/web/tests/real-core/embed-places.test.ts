import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { embedsIn, showAt } = await import("../../../../packages/ui/src/embed-places.ts");
const { host: core } = await realVault({});

function vault(source: string, paths: Record<string, string> = {}) {
  const note = { path: "Note.md", source, revision: "1" };
  let meanwhile: string | null = null;
  return {
    note, writes: 0, blocks: core.blocks.bind(core),
    change(next: string) { meanwhile = next; },
    async resolveLink(_from: string, link: string) { const path = paths[link] ?? link; return { path }; },
    async readNote() { return { ...note }; },
    async editNote({ revision, patches: [{ startByte, endByte, replacement }] }: { revision: string; patches: { startByte: number; endByte: number; replacement: string }[] }) {
      if (meanwhile !== null) { note.source = meanwhile; note.revision += "+"; meanwhile = null; }
      if (revision !== note.revision) throw { kind: "conflict", current_revision: note.revision };
      const bytes = Buffer.from(note.source);
      note.source = Buffer.concat([bytes.subarray(0, startByte), Buffer.from(replacement), bytes.subarray(endByte)]).toString();
      this.writes += 1;
      return { ...note };
    },
  };
}
type Host = Parameters<typeof showAt>[0];
const show = (host: ReturnType<typeof vault>, nth: number | null, of: number, path = "a.png") =>
  showAt(host as unknown as Host, { from: "Note.md", path, nth, of }, "a (edited).png");

test("embeds are found where they show a picture, not in code", async () => {
  const source = "![[a.png|300]] `![[no.png]]` ![x](b%20c.png \"t\")\n```\n![[no.png]]\n```\n\\![[no.png]] ![[d.png]]\n";
  assert.deepEqual((await embedsIn(core, source)).map(({ target }) => target), ["a.png", "b%20c.png", "d.png"]);
});

test("only the name changes, bytes before it with letters of any size", async () => {
  const host = vault("Žluťoučký 🚰 ![[a.png|300]] end\r\n");
  assert.ok(await show(host, 0, 1));
  assert.equal(host.note.source, "Žluťoučký 🚰 ![[a (edited).png|300]] end\r\n");
});

test("a note changed at the very moment is read again, and what was written there stays", async () => {
  const host = vault("![[a.png]]\n");
  host.change("New line.\n\n![[a.png]]\n");
  assert.ok(await show(host, 0, 1));
  assert.equal(host.note.source, "New line.\n\n![[a (edited).png]]\n");
});

test("of several places only the one that was opened, and none when their number changed", async () => {
  const host = vault("![[a.png]] ![[a.png]]\n");
  assert.ok(await show(host, 1, 2));
  assert.equal(host.note.source, "![[a.png]] ![[a (edited).png]]\n");
  assert.equal(await show(host, 1, 2), null);
  const unknown = vault("![[a.png]] ![[a.png]]\n");
  assert.equal(await show(unknown, null, 2), null);
  assert.equal(unknown.writes, 0);
});

test("a picture of the same name in another folder is another picture", async () => {
  const host = vault("![[a.png]]\n", { "a.png": "Other/a.png" });
  assert.equal(await show(host, 0, 1, "Files/a.png"), null);
  assert.equal(host.writes, 0);
});

test("a deleted picture's own place follows its marks, one that leads or points elsewhere does not", async () => {
  // Nothing but the new file is there: the old name leads nowhere.
  const gone = (source: string, found: string | null = null) => Object.assign(vault(source), {
    resolveLink: async (_from: string, link: string) => link.includes("(edited)") ? { path: link } : found && { path: found },
  });
  for (const written of ["a.png", "Files/a.png"]) {
    const host = gone(`![[${written}|200]]\n`);
    assert.ok(await showAt(host as unknown as Host, { from: "Note.md", path: "Files/a.png", nth: 0, of: 1 }, "Files/a (edited).png"));
    assert.match(host.note.source, /^!\[\[(Files\/)?a \(edited\)\.png\|200\]\]\n$/);
  }
  for (const host of [gone("![[Other/a.png]]\n"), gone("![[a.png]]\n", "Other/a.png")]) {
    assert.equal(await showAt(host as unknown as Host, { from: "Note.md", path: "Files/a.png", nth: 0, of: 1 }, "Files/a (edited).png"), null);
    assert.equal(host.writes, 0);
  }
});
