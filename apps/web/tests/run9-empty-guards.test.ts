// RUN9-EMPTY data-path guards. Every case here is a failing contract against
// the code on origin/main: a second tab must not register a duplicate vault
// name, an import must not write into a store that already holds notes, and a
// fallback to an empty store must say where the notes still are. Synthetic
// storage only; no OPFS, IndexedDB or user data is touched.
import assert from "node:assert/strict";
import test from "node:test";
import * as noteOpen from "../src/note-open.ts";
import { webImportHost, type ImportCall, type PickResult } from "../src/import-host.ts";
import { LIST_KEY, VaultList, type BrowserVault, type ListStorage } from "../src/vaults.ts";

const profile = { preset: "folders" as const, nesting: 1, structure: 2 };
const encoder = new TextEncoder();

function memoryStorage(): ListStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

function pack(json: unknown) {
  const text = encoder.encode(JSON.stringify(json));
  const out = new Uint8Array(4 + text.length);
  new DataView(out.buffer).setUint32(0, text.length, true);
  out.set(text, 4);
  return out;
}

test("two tabs cannot both register a vault named Notes: the second create is refused", () => {
  const store = memoryStorage();
  const first = new VaultList(store, () => 1);
  const second = new VaultList(store, () => 2);
  let reads = 0;
  const original = store.getItem;
  store.getItem = (key) => {
    if (key === LIST_KEY && ++reads === 2) {
      // Tab A commits its registry entry between tab B's name check and
      // tab B's write. B must re-check at write time, not overwrite A.
      first.create("Notes", "opfs", profile);
      return null;
    }
    return original(key);
  };

  assert.throws(() => second.create("Notes", "opfs", profile), /already has a vault named Notes/);
  const registered = new VaultList(store).list();
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, "Notes");
});

test("pre-existing duplicate names do not block touch() or a new create()", () => {
  const store = memoryStorage();
  const ids = ["1".repeat(32), "2".repeat(32)];
  const first: BrowserVault = {
    id: ids[0], name: "Notes", kind: "app", writable: true, last_opened: 1,
    location: `notes-${ids[0]}`, store: "opfs", profile,
  };
  const second: BrowserVault = { ...first, id: ids[1], location: `notes-${ids[1]}`, last_opened: 2 };
  store.map.set(LIST_KEY, JSON.stringify([first, second]));
  const list = new VaultList(store, () => 3);

  // A user who already has two same-named vaults (for example after an
  // earlier import) must still be able to open either and make a new one.
  assert.equal(list.touch(ids[0])?.id, ids[0], "opening an existing vault must succeed");
  assert.equal(list.create("Journal", "indexeddb", profile).name, "Journal", "a new name must succeed");
  assert.deepEqual(
    new VaultList(store).list().map((vault) => vault.name).sort(),
    ["Journal", "Notes", "Notes"],
  );
});

test("import never writes into, or deletes, a store that already holds notes", async () => {
  const store = memoryStorage();
  const vaults = new VaultList(store);
  const writes: string[] = [];
  const deleted: string[] = [];
  const plan = {
    source: "Source", destination: "Imported notes", kind: "plain_markdown",
    counts: { notes: 1, attachments: 0, folders: 0, frontmatter: 0, links_resolved: 0, links_broken: 0, skipped: 0 },
    skipped: [], limits: [], broken_links: [], report_path: "_Import report.md",
    files: [{ source: "Note.md", destination: "Note.md", kind: "note", bytes_offset: null, bytes_len: null }],
  };
  const call: ImportCall = async (name) => {
    if (name === "pkm_import_preview") {
      return [0, pack({ probe: { source: "Source", kind: "plain_markdown", counts: plan.counts, skipped: [], limits: [] }, plan })];
    }
    if (name === "pkm_import_prepare") {
      return [0, pack({ plan, files: plan.files })];
    }
    return [0, pack({
      destination: plan.destination, notes_written: 1, attachments_written: 0, skipped: [],
      report_path: plan.report_path, report_text: "# Import report\n",
    })];
  };
  const picked: PickResult = {
    label: "Source", zip: false,
    files: [{ name: "Note.md", path: "Source/Note.md", size: 5, arrayBuffer: async () => encoder.encode("# Note").buffer }],
  };
  const host = webImportHost(
    { presets: async () => ({ presets: [], max: 2 }) } as never,
    vaults,
    () => {},
    {
      call,
      pick: async () => picked,
      openStore: async () => ({
        store: {
          async list() { return ["Old.md"]; },
          async writeIf(path: string) { writes.push(path); },
        },
      }),
      deleteStore: async (kind, location) => { deleted.push(`${kind}:${location}`); },
      newId: () => "a".repeat(32),
      initializeHearth: () => {},
      opfsUnavailable: () => null,
    },
  );

  const source = await host.pickSource?.("");
  await host.preview(source!, "Imported notes");
  await assert.rejects(() => host.run(source!, "Imported notes"), /not empty/);
  assert.deepEqual(writes, [], "no file was written into the occupied store");
  assert.deepEqual(deleted, [], "the occupied store was not removed");
  assert.deepEqual(vaults.list(), [], "no vault was registered over it");
});

test("an empty opened store with notes still in the vault's own store shows a recovery notice", () => {
  const notice = noteOpen.emptyStoreRecoveryMessage("opfs", "indexeddb", 2);
  assert.equal(notice?.key, "vault.storageRecovery");
  assert.match(notice?.defaultText ?? "", /not deleted/);
  assert.equal(noteOpen.emptyStoreRecoveryMessage("opfs", "opfs", 2), null, "same store: no notice");
  assert.equal(noteOpen.emptyStoreRecoveryMessage("opfs", "indexeddb", 0), null, "nothing stored: no notice");
});
test("OPFS recovery probe counts existing entries without ever creating the directory", async () => {
  const calls: unknown[][] = [];
  const directory = {
    async *entries() {
      yield ["Note.md", { kind: "file" }];
      yield ["Docs", { kind: "directory" }];
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, "storage");
  Object.defineProperty(globalThis.navigator, "storage", {
    configurable: true,
    value: {
      getDirectory: async () => ({
        getDirectoryHandle: async (name: string, options?: unknown) => {
          calls.push([name, options]);
          return directory;
        },
      }),
    },
  });
  try {
    assert.equal(await noteOpen.opfsFileCount("notes-abc"), 2);
    assert.deepEqual(calls, [["notes-abc", undefined]], "the probe must not pass create: true");
  } finally {
    if (original) Object.defineProperty(globalThis.navigator, "storage", original);
    else delete (globalThis.navigator as { storage?: unknown }).storage;
  }
});
