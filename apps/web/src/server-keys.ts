// Web server pairing secrets: the bearer token and the server content key.
//
// Neither value is written to localStorage, app settings, or a log. Each
// value is encrypted with AES-GCM under its own non-extractable WebCrypto
// key, and both the wrapping key and the ciphertext live in IndexedDB.
//
// Threat model: non-extractable keys stop JavaScript from exporting the
// wrapping material. They do not stop script running in this origin from
// asking this module to use it. The strict CSP and the renderer's
// no-HTML-injection rule remain the XSS boundary. Copying the browser
// profile copies the wrapped values and the wrapping keys, exactly like a
// copied signed-in profile; a new origin or a cleared profile requires
// joining again. This module never falls back to plaintext storage.

const DATABASE = "rust-pkm-server-secrets";
const STORE = "secrets";
const VERSION = 1;

type StoredSecret = {
  id: string;
  vault: string;
  name: string;
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: Uint8Array<ArrayBuffer>;
};

function id(vault: string, name: string): string {
  return `${vault}:${name}`;
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("vault", "vault", { unique: false });
      }
    };
    // A version change held open by another tab would keep this request
    // pending forever; reject so the caller can report and retry instead of
    // waiting with no sync and no message (December 8).
    request.onblocked = () => {
      blocked = true;
      reject(new Error("the secret store is blocked by another connection"));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error("the secret store could not be opened"));
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("the secret store request failed"));
  });
}

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("the secret store transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("the secret store transaction was aborted"));
  });
}

/** Stores `value` encrypted under a fresh non-extractable AES-GCM key. */
export async function sealSecret(vault: string, name: string, value: Uint8Array<ArrayBuffer>): Promise<void> {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, value,
  ));
  const db = await database();
  try {
    const transaction = db.transaction(STORE, "readwrite");
    await result(transaction.objectStore(STORE).put({
      id: id(vault, name), vault, name, key, iv, ciphertext,
    } satisfies StoredSecret));
    await completed(transaction);
  } finally {
    db.close();
  }
}

/**
 * Uses the secret only inside `use`; the plaintext buffer is zeroed in a
 * `finally`, so it does not stay reachable after the operation.
 */
export async function useSecret<T>(
  vault: string, name: string, use: (value: Uint8Array) => T | Promise<T>,
): Promise<T | null> {
  const db = await database();
  let stored: StoredSecret | undefined;
  try {
    stored = await result(db.transaction(STORE, "readonly").objectStore(STORE).get(id(vault, name)));
  } finally {
    db.close();
  }
  if (!stored) return null;
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: stored.iv }, stored.key, stored.ciphertext,
  ));
  try {
    return await use(plaintext);
  } finally {
    plaintext.fill(0);
  }
}

/** Whether a wrapped token or key exists for this vault and name. */
export async function hasSecret(vault: string, name: string): Promise<boolean> {
  const db = await database();
  try {
    const count = await result(db.transaction(STORE, "readonly").objectStore(STORE).count(id(vault, name)));
    return count > 0;
  } finally {
    db.close();
  }
}

/** Removes every wrapped secret for a vault, including the wrapping keys. */
export async function clearServerSecrets(vault: string): Promise<void> {
  const db = await database();
  try {
    const transaction = db.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    await new Promise<void>((resolve, reject) => {
      const request = store.index("vault").openCursor(IDBKeyRange.only(vault));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve();
          return;
        }
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
      request.onerror = () => reject(request.error ?? new Error("the secret store request failed"));
    });
    await completed(transaction);
  } finally {
    db.close();
  }
}
