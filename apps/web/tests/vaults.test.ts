import { test } from "node:test";
import assert from "node:assert/strict";
import { LIST_KEY, VaultList, newId, type BrowserVault, type ListStorage } from "../src/vaults.ts";

/** In-memory stand-in for `localStorage` with the two methods the list uses. */
function memoryStorage(): ListStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

/** A clock the test controls: `clock.time` is what `now()` returns. */
function fakeClock(start: number) {
  const clock = { time: start };
  return { clock, now: () => clock.time };
}

const profile = { preset: "folders" as const, nesting: 1, structure: 2 };

test("an empty or damaged list reads as none", () => {
  const storage = memoryStorage();
  assert.deepEqual(new VaultList(storage).list(), []);

  for (const damaged of ["{", "42", `{"a":1}`]) {
    storage.map.set(LIST_KEY, damaged);
    assert.deepEqual(new VaultList(storage).list(), [], `damaged value ${damaged}`);
  }
});

test("create() returns a new app vault with its own storage name and adds it to the list", () => {
  const storage = memoryStorage();
  const { clock, now } = fakeClock(1_000);
  const list = new VaultList(storage, now);

  const vault = list.create("  Garden notes  ", "opfs", profile);

  assert.match(vault.id, /^[0-9a-f]{32}$/);
  assert.equal(vault.name, "Garden notes");
  assert.equal(vault.kind, "app");
  assert.equal(vault.writable, true);
  assert.equal(vault.last_opened, clock.time);
  assert.equal(vault.location, `notes-${vault.id}`);
  assert.equal(vault.store, "opfs");
  assert.deepEqual(vault.profile, profile);
  assert.deepEqual(list.list(), [vault]);
});

test("create() refuses an empty name and a duplicate name, adding nothing", () => {
  const storage = memoryStorage();
  const { now } = fakeClock(1_000);
  const list = new VaultList(storage, now);
  list.create("Journal", "indexeddb", profile);
  const before = storage.map.get(LIST_KEY);

  assert.throws(() => list.create("", "opfs", profile), Error);
  assert.throws(() => list.create("   \t ", "opfs", profile), Error);
  assert.throws(
    () => list.create("  Journal  ", "opfs", profile),
    (error: unknown) => error instanceof Error && error.message.includes("Journal"),
  );
  assert.equal(storage.map.get(LIST_KEY), before);
  assert.equal(list.list().length, 1);
});

test("list() puts the most recently opened vault first, and touch() moves a vault up", () => {
  const storage = memoryStorage();
  const { clock, now } = fakeClock(1);
  const list = new VaultList(storage, now);

  const a = list.create("A", "opfs", profile);
  clock.time = 2;
  const b = list.create("B", "opfs", profile);
  assert.deepEqual(list.list().map((vault) => vault.id), [b.id, a.id]);

  clock.time = 3;
  const touched = list.touch(a.id);
  assert.equal(touched?.id, a.id);
  assert.equal(touched?.last_opened, 3);
  assert.deepEqual(list.list().map((vault) => vault.id), [a.id, b.id]);

  const before = storage.map.get(LIST_KEY);
  assert.equal(list.touch("0".repeat(32)), null);
  assert.equal(storage.map.get(LIST_KEY), before);
});

test("get() returns the vault with that id, or null", () => {
  const storage = memoryStorage();
  const list = new VaultList(storage, () => 5);
  const vault = list.create("Work", "opfs", profile);

  assert.deepEqual(list.get(vault.id), vault);
  assert.equal(list.get("f".repeat(32)), null);
});

test("forget() removes only the given vault from the list", () => {
  const storage = memoryStorage();
  const { clock, now } = fakeClock(1);
  const list = new VaultList(storage, now);
  const a = list.create("A", "opfs", profile);
  clock.time = 2;
  const b = list.create("B", "indexeddb", profile);

  list.forget(a.id);

  assert.deepEqual(list.list().map((vault) => vault.id), [b.id]);
  assert.equal(list.get(a.id), null);
  assert.deepEqual(list.get(b.id), b);
});

test("damaged entries are skipped and valid entries are kept", () => {
  const storage = memoryStorage();
  const id = "0123456789abcdef0123456789abcdef";
  const good: BrowserVault = {
    id, name: "Good", kind: "app", writable: true, last_opened: 10,
    location: `notes-${id}`, store: "opfs", profile,
  };
  const entries = [
    good,
    { ...good, id: "xyz", location: "notes-xyz" },
    { ...good, id: "fedcba9876543210fedcba9876543210", location: "notes-something-else" },
    { ...good, id: "11111111111111111111111111111111", location: "notes-11111111111111111111111111111111", store: "cloud" },
    { ...good, id: "22222222222222222222222222222222", location: "notes-22222222222222222222222222222222", name: "" },
  ];
  storage.map.set(LIST_KEY, JSON.stringify(entries));

  assert.deepEqual(new VaultList(storage, () => 20).list(), [good]);
});

test("two tabs creating vaults do not overwrite each other", () => {
  const storage = memoryStorage();
  const first = new VaultList(storage, () => 1);
  const second = new VaultList(storage, () => 2);

  // Tab B took its view of the list at the last read before its save; tab A
  // writes after that read and before B's setItem lands.
  let reads = 0;
  const getItem = storage.getItem;
  storage.getItem = (key) => {
    if (key === LIST_KEY && ++reads === 2) {
      first.create("From A", "opfs", profile);
      return null;
    }
    return getItem(key);
  };

  second.create("From B", "opfs", profile);

  assert.deepEqual(
    new VaultList(storage).list().map((vault) => vault.name).sort(),
    ["From A", "From B"],
  );
});

test("newId() fills 16 bytes as hex, and by default gives 32 random hex characters", () => {
  const fromIndex = newId((bytes) => {
    for (let index = 0; index < 16; index += 1) bytes[index] = index;
    return bytes;
  });
  assert.equal(fromIndex, "000102030405060708090a0b0c0d0e0f");

  const first = newId();
  const second = newId();
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.match(second, /^[0-9a-f]{32}$/);
  assert.notEqual(first, second);
});

test("vaults opened in the same second are listed the most recently opened first", () => {
  const storage = memoryStorage();
  const list = new VaultList(storage, () => 5_000);
  const first = list.create("First", "opfs", profile);
  const second = list.create("Second", "opfs", profile);
  assert.deepEqual(list.list().map((vault) => vault.name), ["Second", "First"]);
  list.touch(first.id);
  assert.deepEqual(list.list().map((vault) => vault.name), ["First", "Second"]);
  list.touch(second.id);
  assert.deepEqual(list.list().map((vault) => vault.name), ["Second", "First"]);
});

test("a write never drops a list entry it cannot read; only forget() unlists", () => {
  // December 20: nothing but the user's Delete may unlist a notebook. An
  // entry from another build's shape must survive touch() and create().
  const storage = memoryStorage();
  const id = "0123456789abcdef0123456789abcdef";
  const good: BrowserVault = {
    id, name: "Good", kind: "app", writable: true, last_opened: 10, location: `notes-${id}`, store: "opfs",
  };
  const other = { id: "33333333333333333333333333333333", name: "Future", kind: "app", writable: true,
    last_opened: "2026-12-20", location: "notes-33333333333333333333333333333333", store: "opfs" };
  const junk = "not a vault";
  storage.map.set(LIST_KEY, JSON.stringify([good, other, junk]));
  const list = new VaultList(storage, () => 20);

  list.touch(id);
  list.create("Second", "opfs");
  const stored = JSON.parse(storage.map.get(LIST_KEY)!);
  assert.deepEqual(stored.filter((entry: unknown) => entry === junk || (entry as { id?: string }).id === other.id),
    [other, junk], "unreadable entries are kept as written");
  assert.equal(list.list().length, 2, "the readable vaults are listed");

  list.forget(other.id);
  assert.ok(!JSON.parse(storage.map.get(LIST_KEY)!).some((entry: { id?: string }) => entry?.id === other.id),
    "forget() still removes it");
});

test("a list that is not JSON is copied aside before a write replaces it", () => {
  const storage = memoryStorage();
  storage.map.set(LIST_KEY, "[{\"id\":\"0123");
  new VaultList(storage, () => 20).create("Fresh", "opfs");
  assert.equal(storage.map.get("rust-pkm.vaults-damaged"), "[{\"id\":\"0123");
  assert.equal(new VaultList(storage).list().length, 1);
});
