// The welcome screen's host on the web: vaults live in this browser's
// private storage (OPFS, or IndexedDB where OPFS is missing), listed by
// `VaultList`. Opening a vault loads the page at `?vault=<id>`.

import type { KnownVault, VaultHost } from "../../../packages/ui/src/welcome.tsx";
import { initializeHearthOnDevice } from "../../../packages/ui/src/hearth-history.ts";
import { dropKeptDrawings } from "../../../packages/ui/src/drawing-model.ts";
import type { Core } from "./core.ts";
import { deleteStore, opfsUnavailableReason, openStore } from "./storage.ts";
import { forgetVectors } from "./search-vectors.ts";
import { VaultList, type BrowserVault } from "./vaults.ts";
import { requestPersistence } from "./persistence.ts";
import { lazyJoinHost } from "./mesh-lazy.ts";
import { forgetWay } from "./sync-way.ts";
import { forgetMesh, stopForDeletion, withoutMesh } from "./mesh-state.ts";
import { WELCOME_URL } from "./boot-choice.ts";
import {
  confirmDirectoryEditing, directoryById, directoryPickerSupported, directoryUnavailableMessage, folderAnswer, keepFolderAnswer, pickDirectory,
} from "./directory-fs.ts";

/** The page that opens `vault`. */
export function vaultUrl(vault: BrowserVault): string {
  return `?vault=${vault.id}`;
}

export function webVaultHost(
  list: VaultList,
  go: (url: string) => void = (url) => location.assign(url),
  core?: Core,
  currentVault?: BrowserVault,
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
    async createVault(_folder, name, options) {
      // Asked first, while the click still counts as a user gesture (Firefox
      // may prompt). Not awaited: a refusal or an open prompt never blocks
      // creating the notebook, and opening it asks again.
      void requestPersistence();
      const vault = list.create(name, opfsUnavailableReason() ? "indexeddb" : "opfs");
      // Seed a new vault from the shared core plan; the host only writes
      // bytes through the store. A store that was already used is refused
      // by the empty check, as on desktop, and the vault is not listed.
      // An empty notebook for the notes of a sync server.
      const setup = options && options.intent !== "create" ? options.intent : null;
      if (core && !setup) {
        const { store } = await openStore(core, vault.store, vault.location);
        if ((await store.list()).length > 0) {
          list.forget(vault.id);
          throw new Error("This vault's storage is not empty. Choose another name.");
        }
        // "My own way" starts empty: no types, folders, templates or marker.
        const folders = options?.style === "folders";
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const encoder = new TextEncoder();
        for (const file of folders ? [] : await core.seedPlan(today, true, options?.guide === true)) {
          await store.writeIf(file.path, encoder.encode(file.source), null);
        }
      }
      if (!setup) initializeHearthOnDevice(vault.id, Boolean(core && options?.style !== "folders"));
      go(`${vaultUrl(vault)}${setup ? `&setup=${setup}` : ""}`);
    },
    ...(core && currentVault ? {
      async copyHearthArtifact(cardId: string, targetId: string, fileName: string) {
        const source = list.list().find((entry) => entry.id === currentVault.id && entry.kind === "app");
        const target = list.list().find((entry) => entry.id === targetId && entry.kind === "app" && entry.writable);
        if (!source || !target || source.id === target.id) throw new Error("Choose another writable Frostflake vault.");
        if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,80}\.artifact\.html$/u.test(fileName)) throw new Error("Invalid artifact file name.");
        const sourceStore = (await openStore(core, source.store, source.location)).store;
        const bytes = await sourceStore.readBytes(await core.hearthCardPath(cardId));
        if (!bytes || bytes.length > 2 * 1024 * 1024) throw new Error("The source artifact is unavailable or too large.");
        const html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        core.artifactSnapshot(html, { kind: "file" });
        const targetStore = (await openStore(core, target.store, target.location)).store;
        await targetStore.writeIf(fileName, bytes, null);
      },
    } : {}),
    async openFolder(location, options) {
      const directory = directoryById(location);
      if (directory) {
        // The browser asks once more itself; a no there opens the folder to read.
        const edit = options?.edit && await confirmDirectoryEditing(directory.handle);
        if (options?.edit !== undefined) await keepFolderAnswer(directory.handle, options.edit);
        go(`?dir=${encodeURIComponent(location)}${edit ? "&write=1" : ""}`);
        return;
      }
      const vault = byLocation(location);
      list.touch(vault.id);
      go(vaultUrl(vault));
    },
    showWelcome: () => go(WELCOME_URL),
    async forgetVault(location) {
      const vault = byLocation(location);
      // A tab that syncs it would take the files for deleted, or make the
      // vault again. If it stays after all, that tab goes on afterwards.
      await withoutMesh(vault.id, async () => {
        await stopForDeletion(vault.id);
        await deleteStore(vault.store, vault.location);
        list.forget(vault.id);
        await forgetMesh(vault.id).catch(() => undefined);
        forgetWay(`${vault.id}-`);
      });
      dropKeptDrawings(vault.id);
      await forgetVectors(vault.id).catch(() => undefined);
      await import("./recordings.ts").then(({ forgetRecordings }) => forgetRecordings(vault.id)).catch(() => undefined);
    },
    forgetDeletes: () => true,
    async renameVault(location, name) {
      list.rename(byLocation(location).id, name);
      return location;
    },
    ...(directoryPickerSupported() ? {
      folderAnswer: async (location: string) => {
        const directory = directoryById(location);
        return directory && folderAnswer(directory.handle);
      },
      folderName: (location: string) => directoryById(location)?.name ?? location,
      openExternalFolder: async () => (await pickDirectory())?.id ?? null,
    } : {
      folderUnavailableReason: directoryUnavailableMessage,
    }),
    joining: lazyJoinHost(() => import("./mesh-join.ts").then(({ webJoinHost }) => webJoinHost(list, (location) => {
      go(vaultUrl(byLocation(location)));
    }))),
    join: (_parent, name) => name,
  };
}
