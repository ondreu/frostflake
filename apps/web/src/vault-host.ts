// The welcome screen's host on the web: vaults live in this browser's
// private storage (OPFS, or IndexedDB where OPFS is missing), listed by
// `VaultList`. Opening a vault loads the page at `?vault=<id>`.

import type { KnownVault, PresetChoice, ProfileChoice, VaultHost } from "../../../packages/ui/src/welcome.tsx";
import type { Core } from "./core.ts";
import { deleteStore, opfsUnavailableReason, openStore } from "./storage.ts";
import { VaultList, type BrowserVault } from "./vaults.ts";
import {
  directoryById, directoryPickerSupported, directoryUnavailableMessage, pickDirectory,
} from "./directory-fs.ts";

/** The page that opens `vault`. */
export function vaultUrl(vault: BrowserVault): string {
  return `?vault=${vault.id}`;
}

export function webVaultHost(
  list: VaultList,
  presets: () => { presets: PresetChoice[]; max: number },
  go: (url: string) => void = (url) => location.assign(url),
  core?: Core,
): VaultHost {
  function byLocation(location: string): BrowserVault {
    const vault = list.list().find((item) => item.location === location);
    if (!vault) throw new Error("That vault is no longer in this browser.");
    return vault;
  }
  return {
    async listVaults(): Promise<KnownVault[]> {
      return list.list();
    },
    async presets() {
      return presets();
    },
    async createVault(_folder, name, profile: ProfileChoice, options) {
      const vault = list.create(name, opfsUnavailableReason() ? "indexeddb" : "opfs", profile);
      // Seed a new vault from the shared core plan; the host only writes
      // bytes through the store. A store that was already used is refused
      // by the empty check, as on desktop, and the vault is not listed.
      if (core && options?.intent !== "join" && options?.starterContent !== false) {
        const { store } = await openStore(core, vault.store, vault.location);
        if ((await store.list()).length > 0) {
          list.forget(vault.id);
          throw new Error("This vault's storage is not empty. Choose another name.");
        }
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const encoder = new TextEncoder();
        for (const file of await core.seedPlan(today)) {
          await store.writeIf(file.path, encoder.encode(file.source), null);
        }
      }
      go(`${vaultUrl(vault)}${options?.intent === "join" ? "&setup=join" : ""}`);
    },
    async openFolder(location) {
      if (directoryById(location)) {
        go(`?dir=${encodeURIComponent(location)}`);
        return;
      }
      const vault = byLocation(location);
      list.touch(vault.id);
      go(vaultUrl(vault));
    },
    async forgetVault(location) {
      const vault = byLocation(location);
      await deleteStore(vault.store, vault.location);
      list.forget(vault.id);
    },
    forgetDeletes: true,
    ...(directoryPickerSupported() ? {
      openExternalFolder: async () => (await pickDirectory())?.id ?? null,
    } : {
      folderUnavailableReason: directoryUnavailableMessage,
    }),
    join: (_parent, name) => name,
  };
}
