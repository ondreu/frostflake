// What the device mesh keeps in this browser, apart from the vault: the
// device's log, what the vault last agreed with, and when other devices were
// met. The device's key and the relay's link are sealed by server-keys.ts.
//
// One tab at a time runs a vault's device (mesh.ts holds a lock). The lock
// alone is not trusted with the user's notes: whoever opens the state becomes
// its owner, and every write by a former owner fails. Two copies of one
// device that both kept writing would fork its log.

import { clearServerSecrets, sealSecret, useSecret } from "./server-keys.ts";

const DATABASE = "rust-pkm-mesh";

/** The Web Lock of the tab that runs a vault's device. */
export const meshLock = (vault: string) => `rust-pkm-mesh:${vault}`;

/**
 * Takes the lock from the tab that has it, which stops at once, and keeps the
 * others waiting until `run` is over.
 */
export function withoutMesh<T>(vault: string, run: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return run();
  return navigator.locks.request(meshLock(vault), { steal: true }, run) as unknown as Promise<T>;
}

/** One small record for each vault: who may write, and which vault it is. */
const DEVICES = "devices";
/** `[vault, name]`: the rest of a device's records apart from its log. */
const PARTS = "parts";
/** `[vault, offset]`: a piece of the log, by where it begins. */
const LOG = "log";
/** How many proofs of a pairing code were sent. */
const TRIES = "tries";
/** Pieces of a log that are joined into one when it is opened. */
const MANY_PIECES = 500;
const MAX_TRIES = 5;
const TRIES_KEPT_MS = 24 * 60 * 60 * 1000;

type DeviceRecord = { owner: string; generation: string };

export type SavedMesh = {
  /** The storage of the vault that `applied` is about. */
  generation: string;
  /** What the vault's files last agreed with; null when that is not known. */
  applied: Uint8Array | null;
  unsettled: string;
  contacts: string;
  /** The user's own server, or "". */
  mailbox: string;
  /** The private sessions that were let in. */
  guests: Uint8Array | null;
  log: Uint8Array;
};

/** Another tab took the device over, or it was removed from this browser. */
export class NotOwner extends Error {
  constructor() {
    super("Another tab of this browser syncs this vault now.");
    this.name = "NotOwner";
  }
}

/** The device's log has a hole. Nothing repairs that: the device joins again. */
export class Damaged extends Error {}

function requested<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("the browser's storage failed"));
  });
}

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      for (const name of [DEVICES, PARTS, LOG, TRIES]) request.result.createObjectStore(name);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("the browser's storage failed"));
  });
}

/** Runs one durable transaction: all of `run`, or nothing when it rejects. */
async function change<T>(db: IDBDatabase, stores: string[], run: (transaction: IDBTransaction) => Promise<T>): Promise<T> {
  const transaction = db.transaction(stores, "readwrite", { durability: "strict" });
  const finished = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("the browser's storage failed"));
  });
  finished.catch(() => undefined);
  let value: T;
  try {
    value = await run(transaction);
  } catch (error) {
    try { transaction.abort(); } catch { /* it ended already */ }
    throw error;
  }
  await finished;
  return value;
}

const everything = (vault: string) => IDBKeyRange.bound([vault], [vault, []]);
const from = (vault: string, offset: number) => IDBKeyRange.bound([vault, offset], [vault, []]);

/** The secrets of a vault's device, apart from those of a sync server. */
const secrets = (vault: string) => `mesh:${vault}`;

export async function saveRelay(vault: string, link: string): Promise<void> {
  await sealSecret(secrets(vault), "relay", new TextEncoder().encode(link));
}

export async function readRelay(vault: string): Promise<string> {
  return await useSecret(secrets(vault), "relay", (value) => new TextDecoder().decode(value)) ?? "";
}

/** The device's key, a copy the caller clears; null when it is gone. */
export function readKey(vault: string): Promise<Uint8Array | null> {
  return useSecret(secrets(vault), "device", (value) => value.slice());
}

async function meshDatabase(): Promise<IDBDatabase | null> {
  // Most people sync with a server or not at all: no database for them.
  const known = await indexedDB.databases?.();
  if (known && !known.some((database) => database.name === DATABASE)) return null;
  return connect();
}

/** Whether this browser is a device of the vault's group. */
export async function hasMesh(vault: string): Promise<boolean> {
  const db = await meshDatabase();
  if (!db) return false;
  try {
    return await requested(db.transaction(DEVICES).objectStore(DEVICES).count(vault)) > 0;
  } finally {
    db.close();
  }
}

/**
 * Before the vault's files are deleted: whoever syncs it now can save nothing
 * more, so it sends nothing either, and if the vault stays after all, files
 * that are missing come back instead of being deleted on other devices.
 */
export async function stopForDeletion(vault: string): Promise<void> {
  const db = await meshDatabase();
  if (!db) return;
  try {
    await change(db, [DEVICES, PARTS], async (transaction) => {
      const devices = transaction.objectStore(DEVICES);
      const record = await requested(devices.get(vault)) as DeviceRecord | undefined;
      if (!record) return;
      await requested(devices.put({ ...record, owner: "" }, vault));
      await requested(transaction.objectStore(PARTS).delete([vault, "applied"]));
    });
  } finally {
    db.close();
  }
}

/** Forgets this browser's device. The vault's files stay as they are. */
export async function forgetMesh(vault: string): Promise<void> {
  const db = await meshDatabase();
  if (!db) return;
  try {
    await change(db, [DEVICES, PARTS, LOG], async (transaction) => {
      await requested(transaction.objectStore(DEVICES).delete(vault));
      await requested(transaction.objectStore(PARTS).delete(everything(vault)));
      await requested(transaction.objectStore(LOG).delete(everything(vault)));
    });
  } finally {
    db.close();
  }
  await clearServerSecrets(secrets(vault));
}

/** One vault's device, for the tab that owns it. */
export class MeshState {
  private readonly db: IDBDatabase;
  readonly vault: string;
  private readonly owner = crypto.randomUUID();

  private constructor(db: IDBDatabase, vault: string) {
    this.db = db;
    this.vault = vault;
  }

  static async connect(vault: string): Promise<MeshState> {
    return new MeshState(await connect(), vault);
  }

  close() {
    this.db.close();
  }

  /** Takes the device over from whoever had it; null when there is none.
   *  Only for a tab that holds the vault's lock (mesh.ts). */
  async open(): Promise<SavedMesh | null> {
    return change(this.db, [DEVICES, PARTS, LOG], async (transaction) => {
      const devices = transaction.objectStore(DEVICES);
      const record = await requested(devices.get(this.vault)) as DeviceRecord | undefined;
      if (!record) return null;
      await requested(devices.put({ ...record, owner: this.owner }, this.vault));
      const parts = transaction.objectStore(PARTS);
      const part = async (name: string) => await requested(parts.get([this.vault, name])) as unknown;
      const pieces = transaction.objectStore(LOG);
      const keys = await requested(pieces.getAllKeys(everything(this.vault))) as [string, number][];
      const values = await requested(pieces.getAll(everything(this.vault))) as Uint8Array[];
      const log = new Uint8Array(values.reduce((size, piece) => size + piece.length, 0));
      let at = 0;
      for (const [index, piece] of values.entries()) {
        if (keys[index][1] !== at) throw new Damaged("The sync records of this browser are damaged.");
        log.set(piece, at);
        at += piece.length;
      }
      if (values.length > MANY_PIECES) {
        await requested(pieces.delete(everything(this.vault)));
        await requested(pieces.put(log, [this.vault, 0]));
      }
      const applied = await part("applied");
      const guests = await part("guests");
      return {
        generation: record.generation,
        applied: applied instanceof Uint8Array ? applied : null,
        unsettled: String(await part("unsettled") ?? ""),
        contacts: String(await part("contacts") ?? ""),
        mailbox: String(await part("mailbox") ?? ""),
        guests: guests instanceof Uint8Array ? guests : null,
        log,
      };
    });
  }

  /** Keeps a new device in place of any before it. */
  async create(key: Uint8Array, relay: string, generation: string, log: Uint8Array): Promise<void> {
    // In this order a cut leaves a key without records, which is no device
    // yet, and never one device's records with another's key.
    await forgetMesh(this.vault);
    await sealSecret(secrets(this.vault), "device", key as Uint8Array<ArrayBuffer>);
    await saveRelay(this.vault, relay);
    await change(this.db, [DEVICES, LOG], async (transaction) => {
      await requested(transaction.objectStore(LOG).put(log, [this.vault, 0]));
      await requested(transaction.objectStore(DEVICES)
        .put({ owner: this.owner, generation } satisfies DeviceRecord, this.vault));
    });
  }

  private own<T>(stores: string[], run: (transaction: IDBTransaction) => Promise<T>): Promise<T> {
    return change(this.db, [DEVICES, ...stores], async (transaction) => {
      const record = await requested(transaction.objectStore(DEVICES).get(this.vault)) as DeviceRecord | undefined;
      if (record?.owner !== this.owner) throw new NotOwner();
      return run(transaction);
    });
  }

  /** The vault is another one than before: nothing is known about its files. */
  adopt(generation: string): Promise<void> {
    return this.own([PARTS], async (transaction) => {
      await requested(transaction.objectStore(PARTS).delete([this.vault, "applied"]));
      await requested(transaction.objectStore(DEVICES)
        .put({ owner: this.owner, generation } satisfies DeviceRecord, this.vault));
    });
  }

  append(offset: number, bytes: Uint8Array): Promise<void> {
    return this.own([LOG], async (transaction) => {
      const pieces = transaction.objectStore(LOG);
      await requested(pieces.delete(from(this.vault, offset)));
      const last = await requested(pieces.openCursor(everything(this.vault), "prev"));
      const end = last ? (last.key as [string, number])[1] + (last.value as Uint8Array).length : 0;
      if (end !== offset) throw new Error("The sync records of this browser do not continue where they ended.");
      await requested(pieces.put(bytes, [this.vault, offset]));
    });
  }

  rewrite(bytes: Uint8Array): Promise<void> {
    return this.own([LOG], async (transaction) => {
      const pieces = transaction.objectStore(LOG);
      await requested(pieces.delete(everything(this.vault)));
      await requested(pieces.put(bytes, [this.vault, 0]));
    });
  }

  saveApplied(applied: Uint8Array, unsettled: string): Promise<void> {
    return this.own([PARTS], async (transaction) => {
      const parts = transaction.objectStore(PARTS);
      await requested(parts.put(applied, [this.vault, "applied"]));
      await requested(parts.put(unsettled, [this.vault, "unsettled"]));
    });
  }

  saveContacts(text: string): Promise<void> {
    return this.own([PARTS], async (transaction) => {
      await requested(transaction.objectStore(PARTS).put(text, [this.vault, "contacts"]));
    });
  }

  saveGuests(bytes: Uint8Array): Promise<void> {
    return this.own([PARTS], async (transaction) => {
      await requested(transaction.objectStore(PARTS).put(bytes, [this.vault, "guests"]));
    });
  }

  /** The user's own server: its address and how far the devices were. Holds no code and no key. */
  saveMailbox(text: string): Promise<void> {
    return this.own([PARTS], async (transaction) => {
      await requested(transaction.objectStore(PARTS).put(text, [this.vault, "mailbox"]));
    });
  }

  /**
   * Counts proofs of a pairing code sent to someone who did not show that
   * they have it too: whoever takes the other device's place can test one
   * guess with each. `code` is its meeting tag, not the code. False when
   * none is left; `step` 0 only asks.
   */
  countTry(code: string, step: number): Promise<boolean> {
    return change(this.db, [TRIES], async (transaction) => {
      const tries = transaction.objectStore(TRIES);
      const now = Date.now();
      const keys = await requested(tries.getAllKeys());
      const values = await requested(tries.getAll()) as { count: number; at: number }[];
      let count = 0;
      for (const [index, key] of keys.entries()) {
        if (values[index].at + TRIES_KEPT_MS < now) await requested(tries.delete(key));
        else if (key === code) count = values[index].count;
      }
      if (step >= 0 && count >= MAX_TRIES) return false;
      const next = Math.max(0, count + step);
      if (step !== 0) await requested(tries.put({ count: next, at: now }, code));
      return true;
    });
  }
}
