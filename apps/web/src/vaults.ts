// The vaults this browser keeps, listed in `localStorage` (the same shape
// as the desktop's `vaults.json`): each vault's notes live in the browser's
// private storage under a name of their own (`notes-<id>`), so vaults never
// see each other's files. A vault made here is the app's and writable.
// Self-contained (type imports only) so `node --test` runs it directly.

import type { KnownVault, ProfileChoice } from "../../../packages/ui/src/welcome.tsx";

export const LIST_KEY = "rust-pkm.vaults";

/** Where a vault's notes are: OPFS, or IndexedDB where OPFS is missing. */
export type StoreKind = "opfs" | "indexeddb";

/** A vault in this browser: the desktop's entry, plus its storage and profile. */
export type BrowserVault = KnownVault & { store: StoreKind; profile: ProfileChoice };

/** The part of `Storage` the list needs. */
export type ListStorage = Pick<Storage, "getItem" | "setItem">;

function valid(entry: unknown): entry is BrowserVault {
  const vault = entry as BrowserVault;
  return typeof vault?.id === "string" && /^[0-9a-f]{32}$/.test(vault.id)
    && typeof vault.name === "string" && vault.name.length > 0
    && vault.location === `notes-${vault.id}`
    && (vault.store === "opfs" || vault.store === "indexeddb")
    && typeof vault.last_opened === "number";
}

/** 16 random bytes in hex, as the desktop makes vault IDs. */
export function newId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
  return [...random(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class VaultList {
  private storage: ListStorage;
  private now: () => number;

  constructor(storage: ListStorage, now: () => number = () => Math.floor(Date.now() / 1000)) {
    this.storage = storage;
    this.now = now;
  }

  /**
   * The vaults, the most recently opened first (the list is kept in that
   * order, so vaults opened in the same second stay in the order they were
   * opened). A missing or damaged list
   * reads as none, and damaged entries are skipped; the notes are untouched.
   */
  list(): BrowserVault[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.storage.getItem(LIST_KEY) ?? "[]");
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(valid).sort((a, b) => b.last_opened - a.last_opened);
  }

  get(id: string): BrowserVault | null {
    return this.list().find((vault) => vault.id === id) ?? null;
  }

  /** Adds a new vault named `name` (trimmed, not empty), stored in `store`. */
  create(name: string, store: StoreKind, profile: ProfileChoice, id = newId()): BrowserVault {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Name the vault.");
    if (this.list().some((vault) => vault.name === trimmed)) {
      throw new Error(`This browser already has a vault named ${trimmed}. Choose another name.`);
    }
    const vault: BrowserVault = {
      id, name: trimmed, kind: "app", writable: true, last_opened: this.now(), location: `notes-${id}`, store, profile,
    };
    this.save([vault, ...this.list()]);
    return vault;
  }

  /** Records that the vault was opened now. */
  touch(id: string): BrowserVault | null {
    const vaults = this.list();
    const vault = vaults.find((item) => item.id === id);
    if (!vault) return null;
    vault.last_opened = this.now();
    this.save([vault, ...vaults.filter((item) => item !== vault)]);
    return vault;
  }

  /** Removes the vault from the list (its notes are deleted separately). */
  forget(id: string): void {
    this.save(this.list().filter((vault) => vault.id !== id));
  }

  private save(vaults: BrowserVault[]) {
    this.storage.setItem(LIST_KEY, JSON.stringify(vaults));
  }
}
