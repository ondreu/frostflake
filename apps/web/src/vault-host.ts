// The welcome screen's host on the web: vaults live in this browser's
// private storage (OPFS, or IndexedDB where OPFS is missing), listed by
// `VaultList`. Opening a vault loads the page at `?vault=<id>`.

import type { KnownVault, PresetChoice, ProfileChoice, VaultHost } from "../../../packages/ui/src/welcome.tsx";
import { deleteStore, opfsUnavailableReason } from "./storage.ts";
import { VaultList, type BrowserVault } from "./vaults.ts";

/** The page that opens `vault`. */
export function vaultUrl(vault: BrowserVault): string {
  return `?vault=${vault.id}`;
}

export function webVaultHost(
  list: VaultList,
  presets: () => { presets: PresetChoice[]; max: number },
  go: (url: string) => void = (url) => location.assign(url),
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
    async createVault(_folder, name, profile: ProfileChoice) {
      const vault = list.create(name, opfsUnavailableReason() ? "indexeddb" : "opfs", profile);
      go(vaultUrl(vault));
    },
    async openFolder(location) {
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
    join: (_parent, name) => name,
  };
}
