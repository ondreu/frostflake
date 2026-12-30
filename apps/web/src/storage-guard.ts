// Defense in depth for web server mode, which writes nothing to browser
// storage. The engine never calls these APIs; the guard makes sure no other
// code in the page does either (the shared UI keeps its layout, folds, and
// settings in localStorage). localStorage and sessionStorage become
// in-memory `Storage` objects for this tab, so that UI keeps working and
// forgets everything when the tab closes. IndexedDB, OPFS, the Cache API,
// persistent-storage requests, and service-worker registration throw, and
// each attempt is recorded so a test can fail on it.

const DISABLED = "Storage is disabled in server mode";

/** A `Storage` that lives only in this object. */
export class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.has(String(key)) ? this.items.get(String(key))! : null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(String(key));
  }
  setItem(key: string, value: string) {
    this.items.set(String(key), String(value));
  }
  [name: string]: unknown;
}

export type StorageGuard = {
  /** Every blocked API that something tried to use, in order. */
  violations: string[];
};

type GuardTarget = {
  name?: string;
  navigator?: unknown;
  [key: string]: unknown;
};

const installed = new WeakMap<object, StorageGuard>();

function define(target: object, key: string, value: unknown) {
  try {
    Object.defineProperty(target, key, { value, configurable: true, writable: false });
  } catch {
    // A browser that does not allow it keeps the original; the no-trace
    // check scans real storage, so a leak would still be found.
  }
}

/** Replaces the browser's storage APIs for this tab; idempotent. */
export function installStorageGuard(win: GuardTarget = globalThis as unknown as GuardTarget): StorageGuard {
  const existing = installed.get(win);
  if (existing) return existing;
  const guard: StorageGuard = { violations: [] };
  const blocked = (api: string) => () => {
    guard.violations.push(api);
    throw new Error(`${DISABLED}: ${api}`);
  };
  define(win, "localStorage", new MemoryStorage());
  define(win, "sessionStorage", new MemoryStorage());
  define(win, "indexedDB", {
    open: blocked("indexedDB.open"),
    deleteDatabase: blocked("indexedDB.deleteDatabase"),
    databases: blocked("indexedDB.databases"),
    cmp: blocked("indexedDB.cmp"),
  });
  define(win, "caches", {
    open: blocked("caches.open"),
    has: blocked("caches.has"),
    keys: blocked("caches.keys"),
    match: blocked("caches.match"),
    delete: blocked("caches.delete"),
  });
  const nav = win.navigator as Record<string, unknown> | undefined;
  if (nav) {
    const storage = nav.storage as Record<string, unknown> | undefined;
    if (storage) {
      define(storage, "getDirectory", blocked("navigator.storage.getDirectory"));
      define(storage, "persist", blocked("navigator.storage.persist"));
    }
    const workers = nav.serviceWorker as Record<string, unknown> | undefined;
    if (workers) define(workers, "register", blocked("navigator.serviceWorker.register"));
  }
  // The design forbids secrets in window.name; clear whatever an earlier
  // page left there.
  try {
    win.name = "";
  } catch {
    // Not a window.
  }
  installed.set(win, guard);
  return guard;
}

/** The login error for a browser that cannot open a private session. */
export const PRIVATE_SESSION_PROBLEM =
  "This browser cannot open a private session. Close other tabs of this app and try again.";

type ServiceWorkers = {
  controller?: unknown;
  getRegistrations?: () => Promise<{ unregister(): Promise<boolean> }[]>;
};

/**
 * Refuses a session while a service worker controls this page, and removes
 * any registration for the origin: a normal-mode service worker must never
 * serve the session origin. Returns the login error, or null.
 *
 * With `shared` the page is on the app's own address, where a notebook and its
 * offline copy may belong to somebody: they are left alone. The app's worker
 * caches files of the app and nothing from another address.
 */
export async function storageProblem(
  nav: { serviceWorker?: ServiceWorkers } = navigator as unknown as { serviceWorker?: ServiceWorkers },
  shared = false,
): Promise<string | null> {
  if (shared) return null;
  const workers = nav.serviceWorker;
  if (!workers) return null;
  let problem = workers.controller ? PRIVATE_SESSION_PROBLEM : null;
  const registrations = (await workers.getRegistrations?.().catch(() => [])) ?? [];
  for (const registration of registrations) {
    await registration.unregister().catch(() => false);
    problem = PRIVATE_SESSION_PROBLEM;
  }
  return problem;
}
