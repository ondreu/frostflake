// A property renamed in the notes a base lists, over the web app's own host and
// the real core: in the browser's own storage, and in a folder the user picked,
// which has no journal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";
import { applyRename, changedSince } from "../../../../packages/ui/src/base-rename.ts";

const FILES = {
  "Books/A.md": "---\r\nrating: 5 # good\r\n---\r\nrating\r\n",
  "Books/B.md": "---\nrating: 2\n---\n",
  "Books/C.md": "no properties\n",
  "Elsewhere.md": "---\nrating: 1\n---\n",
  "Books.base": "# mine\nfilters: file.inFolder(\"Books\")\nformulas:\n  twice: rating * 2\nviews:\n  - type: table\n    name: All\n    order: [file.name, rating]\n",
};
const change = { action: "rename_property" as const, key: "rating", to: "stars", only: { base: "Books.base", notes: ["Books/A.md", "Books/B.md", "Books/C.md"] } };
const all = async (vault: Awaited<ReturnType<typeof realVault>>) => Object.fromEntries(await Promise.all((await vault.paths()).map(async (path) => [path, await vault.text(path)])));

for (const folders of [true, false]) {
  const where = folders ? "the browser's storage" : "a picked folder";

  test(`${where}: the listed notes and the base change, no other note, and one undo gives every byte back`, async () => {
    const vault = await realVault(FILES, { folders });
    const plan = await vault.host.previewBulkChange!(change);
    assert.deepEqual([...plan.objects].sort(), ["Books/A.md", "Books/B.md"], "the count that is said");
    assert.deepEqual(await all(vault), FILES, "asking writes nothing");
    const { id } = await applyRename(vault.host, change, plan);
    const after = await all(vault);
    assert.equal(after["Books/A.md"], "---\r\nstars: 5 # good\r\n---\r\nrating\r\n");
    assert.equal(after["Elsewhere.md"], FILES["Elsewhere.md"]);
    assert.match(after["Books.base"], /^# mine\n[\s\S]*twice: stars \* 2[\s\S]*\[file\.name, stars\]/);
    await vault.host.undoBulkChange!(id, true);
    assert.deepEqual(await all(vault), FILES);
  });

  test(`${where}: a note changed meanwhile is left with its new text and named; undo keeps what changed later`, async () => {
    const vault = await realVault(FILES, { folders });
    const agreed = await vault.host.previewBulkChange!(change);
    const typed = "---\nrating: 3\n---\nTyped meanwhile.\n";
    await vault.store.put("Books/B.md", new TextEncoder().encode(typed));
    const { plan, id } = await applyRename(vault.host, change, agreed);
    assert.deepEqual(changedSince(agreed, plan), []);
    assert.deepEqual(plan.objects, ["Books/A.md"]);
    assert.equal(await vault.text("Books/B.md"), typed);
    const later = "---\nstars: 4\n---\n";
    await vault.store.put("Books/A.md", new TextEncoder().encode(later));
    const receipt = await vault.host.undoBulkChange!(id, true);
    assert.deepEqual(receipt.kept, ["Books/A.md"]);
    assert.equal(await vault.text("Books/A.md"), later);
    assert.equal(await vault.text("Books.base"), FILES["Books.base"]);
  });
}

test("a picked folder: when one file cannot be written, those before it are put back", async () => {
  const vault = await realVault(FILES);
  const plan = await vault.host.previewBulkChange!(change);
  const write = vault.store.writeIf.bind(vault.store);
  let writes = 0;
  vault.store.writeIf = async (path, bytes, expected) => {
    if (path !== "Books/A.md" && ++writes === 2) throw new Error("The disk is full.");
    return write(path, bytes, expected);
  };
  await assert.rejects(vault.host.applyBulkChange!(change, plan.id), (error: { message?: string }) => /disk is full/.test(error.message ?? ""));
  assert.deepEqual(await all(vault), FILES);
});
