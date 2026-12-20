// The vaults this browser keeps, listed in `localStorage` (the same shape
// as the desktop's `vaults.json`): each vault's notes live in the browser's
// private storage under a name of their own (`notes-<id>`), so vaults never
// see each other's files. A vault made here is the app's and writable.
// Self-contained (type imports only) so `node --test` runs it directly.

import type { KnownVault } from "../../../packages/ui/src/welcome.tsx";

export const LIST_KEY = "rust-pkm.vaults";
/** Ids removed in any tab, so a stale list from another tab cannot revive them. */
const FORGOTTEN_KEY = "rust-pkm.vaults-forgotten";

/** The part of `navigator.storage` the persistence request needs. */
export type StoragePersistence = {
  persist?: () => Promise<boolean>;
  persisted?: () => Promise<boolean>;
};

/**
 * Ask the browser to keep this origin's storage across eviction. Firefox shows
 * a permission prompt, so the request is deliberately bounded: boot and the
 * create flow never wait on a prompt the user has not answered yet. A later
 * `persisted()` read reports the answer once it is granted.
 */
export async function requestStoragePersistence(
  storage?: StoragePersistence, timeoutMs = 2500,
): Promise<boolean> {
  if (!storage?.persist) return false;
  let granted = false;
  try {
    granted = await Promise.race([
      storage.persist(),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]) === true;
  } catch {
    return false;
  }
  if (granted) return true;
  try { return (await storage.persisted?.()) === true; } catch { return false; }
}

export function requestPersistenceOnFirstGesture(storage?: StoragePersistence): void {
  if (!storage?.persist || typeof window === "undefined") return;
  const run = () => {
    for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, run, true);
    void requestStoragePersistence(storage);
  };
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, run, true);
}

/** Where a vault's notes are: OPFS, or IndexedDB where OPFS is missing. */
export type StoreKind = "opfs" | "indexeddb";

/** A vault in this browser: the desktop's entry, plus its storage and profile. */
type FolderProfile = {
  preset: "kepano" | "folders" | "para" | "johnny_decimal";
  nesting: number;
  structure: number;
};
export type BrowserVault = KnownVault & { store: StoreKind; profile?: FolderProfile };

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

function parsedList(storage: ListStorage): BrowserVault[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(storage.getItem(LIST_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(valid);
}

function forgottenIds(storage: ListStorage): Set<string> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(FORGOTTEN_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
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
    return parsedList(this.storage).sort((a, b) => b.last_opened - a.last_opened);
  }

  get(id: string): BrowserVault | null {
    return this.list().find((vault) => vault.id === id) ?? null;
  }

  /** Adds a new vault named `name` (trimmed, not empty), stored in `store`. */
  create(name: string, store: StoreKind, profile?: FolderProfile, id = newId()): BrowserVault {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Name the vault.");
    if (this.list().some((vault) => vault.name === trimmed)) {
      throw new Error(`This browser already has a vault named ${trimmed}. Choose another name.`);
    }
    const vault: BrowserVault = {
      id, name: trimmed, kind: "app", writable: true, last_opened: this.now(), location: `notes-${id}`, store,
      ...(profile === undefined ? {} : { profile }),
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
    this.save([], [id]);
  }

  /**
   * Merges this tab's change into the list as it exists at write time.
   * localStorage has no compare-and-swap and the API is synchronous, so a
   * plain read-modify-write from two tabs loses whichever vault was added
   * between them. Forgotten ids are kept as tombstones so a stale list
   * cannot revive a vault removed in the other tab.
   */
  private save(vaults: BrowserVault[], removed: string[] = []) {
    const gone = forgottenIds(this.storage);
    for (const id of removed) gone.add(id);
    const merged = new Map<string, BrowserVault>();
    for (const vault of vaults) if (!gone.has(vault.id)) merged.set(vault.id, vault);
    const stored = parsedList(this.storage);
    for (const vault of stored) {
      if (!gone.has(vault.id) && !merged.has(vault.id)) merged.set(vault.id, vault);
    }
    // The name check in create() reads a snapshot; two tabs can both pass it.
    // Re-check at write time against the list as it exists now: a late create
    // with a taken name must be refused instead of registering a second
    // "Notes" that opens as an empty-looking notebook. Only a vault that is
    // NEW to this write is checked: touch()/save() pass vaults that are
    // already registered (possibly with a name that was duplicated earlier),
    // and those must stay openable and must not block a new, different name.
    const storedIds = new Set(stored.map((vault) => vault.id));
    for (const vault of vaults) {
      if (storedIds.has(vault.id) || gone.has(vault.id)) continue;
      if (stored.some((other) => other.id !== vault.id && other.name === vault.name && !gone.has(other.id))) {
        throw new Error(`This browser already has a vault named ${vault.name}. Choose another name.`);
      }
    }
    this.storage.setItem(FORGOTTEN_KEY, JSON.stringify([...gone]));
    this.storage.setItem(LIST_KEY, JSON.stringify([...merged.values()]));
  }
}
