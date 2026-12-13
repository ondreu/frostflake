import assert from "node:assert/strict";
import test from "node:test";
import { directoryById, directoryFileNames, directoryPickerSupported, directoryUnavailableMessage, pickDirectory, readOnlyStore } from "../src/directory-fs.ts";

function fileHandle(name: string, text: string) {
  return { kind: "file", name, getFile: async () => new File([text], name) };
}
function dirHandle(name: string, entries: [string, unknown][]) {
  return { kind: "directory", name, entries: async function* () { yield* entries; } };
}

test("a picked directory handle is read through the browser and refused elsewhere", async () => {
  const previous = globalThis.showDirectoryPicker;
  const handle = dirHandle("My vault", [["2026-03-07.md", fileHandle("2026-03-07.md", "hi")]]);
  globalThis.showDirectoryPicker = async () => handle;
  try {
    assert.equal(directoryPickerSupported(), true);
    const picked = await pickDirectory();
    assert.equal(picked?.name, "My vault");
    assert.equal(directoryById(picked!.id), picked);
    assert.deepEqual(await directoryFileNames(handle), ["2026-03-07.md"]);
  } finally {
    globalThis.showDirectoryPicker = previous;
  }
  delete globalThis.showDirectoryPicker;
  assert.equal(directoryPickerSupported(), false);
  assert.equal(await pickDirectory(), null);
  assert.match(directoryUnavailableMessage(), /Chrome or Edge/);
});

test("an external folder is read-only until the user confirms editing", async () => {
  let writes = 0;
  const store = {
    kind: "opfs", name: "vault",
    list: async () => ["a.md"], read: async () => ({ path: "a.md", bytes: new Uint8Array(), revision: "r" }),
    put: async () => { writes++; }, remove: async () => { writes++; }, renameIf: async () => { writes++; },
    writeIf: async () => { writes++; }, removeIf: async () => { writes++; }, edit: async () => { writes++; },
    files: async () => [], readBytes: async () => null,
  };
  const view = readOnlyStore(store);
  assert.deepEqual(await view.list(), ["a.md"]);
  await assert.rejects(() => view.put("a.md", new Uint8Array()), { code: "read_only" });
  assert.equal(writes, 0);
});
