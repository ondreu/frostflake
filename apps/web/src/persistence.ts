// Persistent storage for the browser's notebooks. Without it the browser may
// evict this origin's OPFS and IndexedDB under storage pressure. Requested
// when a notebook is created or opened; the answer is shown in Settings →
// Safety. Self-contained so `node --test` runs it directly.
// Persistence does not stop a `Clear-Site-Data` header or the user clearing
// site data; only eviction.

export type PersistenceState = "persisted" | "best-effort" | "unsupported";

/** The part of `StorageManager` this needs. */
export type PersistenceApi = { persisted?: () => Promise<boolean>; persist?: () => Promise<boolean> };

function api(): PersistenceApi | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.storage;
}

/** Whether the browser keeps this origin's storage persistently. Never throws. */
export async function persistenceState(storage: PersistenceApi | undefined = api()): Promise<PersistenceState> {
  if (typeof storage?.persisted !== "function") return "unsupported";
  try {
    return (await storage.persisted()) ? "persisted" : "best-effort";
  } catch {
    return "best-effort";
  }
}

/**
 * Asks the browser to keep this origin's storage, unless it already does.
 * Firefox may show a prompt; Chromium decides by itself. Never throws: a
 * refusal leaves the notebook working as before.
 */
export async function requestPersistence(storage: PersistenceApi | undefined = api()): Promise<PersistenceState> {
  const current = await persistenceState(storage);
  if (current !== "best-effort" || typeof storage?.persist !== "function") return current;
  try {
    return (await storage.persist()) ? "persisted" : "best-effort";
  } catch {
    return "best-effort";
  }
}
