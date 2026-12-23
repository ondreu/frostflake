import assert from "node:assert/strict";
import { test } from "node:test";
import { bootChoice, lastFolder, rememberFolder } from "../src/boot-choice.ts";
import { VaultList } from "../src/vaults.ts";

function setup() {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  let clock = 100;
  return { storage, vaults: new VaultList(storage, () => clock), tick: () => { clock += 10; return clock; } };
}
const at = (query: string) => new URLSearchParams(query);

test("the app opens the vault used last, and the welcome screen when there is none", () => {
  const { vaults, storage, tick } = setup();
  assert.deepEqual(bootChoice(at(""), vaults, null), { open: "welcome" });
  const first = vaults.create("First", "opfs");
  tick();
  const second = vaults.create("Second", "opfs");
  assert.deepEqual(bootChoice(at(""), vaults, null), { open: "vault", id: second.id });
  tick();
  vaults.touch(first.id);
  assert.deepEqual(bootChoice(at(""), vaults, lastFolder(storage)), { open: "vault", id: first.id });
});

test("the welcome screen has an address of its own, and an unknown vault is never swapped for another", () => {
  const { vaults } = setup();
  const vault = vaults.create("Notes", "opfs");
  assert.deepEqual(bootChoice(at("welcome=1"), vaults, null), { open: "welcome" });
  assert.deepEqual(bootChoice(at(`vault=${"0".repeat(32)}`), vaults, null), { open: "welcome" });
  for (const query of [`vault=${vault.id}`, "dir=dir-1", "store=opfs"]) assert.deepEqual(bootChoice(at(query), vaults, null), { open: "address" });
});

test("a folder opened after every vault is the last one", () => {
  const { vaults, storage, tick } = setup();
  const vault = vaults.create("Notes", "opfs");
  rememberFolder(storage, { id: "dir-1", name: "Papers" }, tick());
  assert.deepEqual(bootChoice(at(""), vaults, lastFolder(storage)), { open: "folder", folder: { id: "dir-1", name: "Papers", opened: 110 } });
  tick();
  vaults.touch(vault.id);
  assert.deepEqual(bootChoice(at(""), vaults, lastFolder(storage)), { open: "vault", id: vault.id });
  storage.setItem("rust-pkm.last-folder", "{broken");
  assert.equal(lastFolder(storage), null);
});
