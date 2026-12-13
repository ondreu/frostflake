// Sync for the web app: the Rust sync engine (pkm-sync-web, WebAssembly)
// over the vault in OPFS, a sync state folder in OPFS outside the vault,
// and fetch. This file only schedules rounds; the engine decides what to
// pull, push, merge, and keep as conflict copies, as on native devices.

import init, { RotationPolicy, rotateKeys, syncOnce, waitForChanges, listPending, resolvePending, listNoteVersions, readNoteVersion, confirmRestoreOnce, type SyncHost } from "./generated/pkm_sync_web.js";
import { IndexedDbStore, type NoteStore, sha256 } from "./storage.ts";
import { sealSecret, useSecret } from "./server-keys.ts";
import { nextBackoffMs, parseRetryAfter, planRotation, retryDelayMs } from "./rotation-plan.ts";

/** One device's settings. The token and the vault key stay in this browser's storage. */
export type SyncSettings = {
  server: string;
  vault_id: string;
  device: string;
  token: string;
  /** The vault key, 64 hex digits. */
  key: string;
  /** The persistent device X25519 wrapping secret, when setup created one. */
  wrapping?: string;
  /** The device Ed25519 signing secret (docs 4.9), when setup created one. */
  signing?: string;
  /** This device's server device id, when known. */
  device_id?: string;
  /** The pinned key-chain trust as JSON, when chained. */
  trust?: string;
};

/** Mirrors `pkm_sync_native::SyncStatus`, so the sync panels can share one shape. */
export type SyncStatus = {
  state: "starting" | "syncing" | "idle" | "retrying" | "stopped";
  device: string;
  server_sequence: number;
  pending: boolean;
  last_success_seconds_ago: number | null;
  last_error: string | null;
  removed?: boolean;
  retry_in_seconds: number | null;
  rewound: boolean;
  /** A signed older server history awaiting the user's confirmation. */
  restore_notice?: RestoreNotice | null;
  rounds: number;
  pulled: number;
  pushed: number;
  recent_conflicts: { note: string; kind: string; seconds_ago: number }[];
  too_large: string[];
  /** Web only: another tab of this browser syncs the vault; this one waits. */
  other_tab: boolean;
  /** Web only: files the last round read to learn their revision. */
  files_read: number;
  /** A key rotation is owed: a saved checkpoint is unfinished, or an attempt failed. */
  key_rotation_pending: boolean;
  /** The last rotation attempt, or null before the first one. */
  key_rotation: {
    epoch: string | null;
    rotated: number;
    skipped: number;
    done: boolean;
    attempts: number;
    last_error: string | null;
    retry_in_seconds: number | null;
  } | null;
};

/** One rotation attempt's answer from `rotateKeys` (no key material). */
type RotationOutcome =
  | { ok: { epoch: string; rotated: number; skipped: number; done: boolean } }
  | { error: { kind: string; message: string; retry_after: number | null } };

type Round = {
  pulled: number;
  pushed: number;
  merged: string[];
  conflicts: { note: string; kind: string }[];
  renamed: [string, string][];
  converged: boolean;
  rewound: boolean;
  skipped: string[];
  server_sequence: number;
  pending: boolean;
  /** The server says an ended device still holds the current key. */
  rotation_due: boolean;
  /** A rotation checkpoint is saved and not finished. */
  rotation_pending: boolean;
};
/** A typed restore decision from the core; only codes and sequence numbers. */
export type RestoreNotice = { code: string; old_sequence: number; new_sequence: number };
type Outcome = { ok: Round } | { error: { kind: string; message: string; notice?: RestoreNotice } };

export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
/** The spacing between fresh rotations and their daily cap, shared with native devices. */
export const ROTATION_SPACING_MS = 5 * 60_000;
export const ROTATION_PER_DAY = 5;

let loaded: Promise<unknown> | null = null;
/** Loads the sync module once. */
export function loadSyncModule() {
  loaded ??= init();
  return loaded;
}

/** The sync state of one vault: `state.json`, `bases/`, `outgoing/`. */
export interface SyncState {
  read(folder: string | null, name: string): Promise<Uint8Array | null>;
  write(folder: string | null, name: string, bytes: Uint8Array): Promise<void>;
  clear(folder: string): Promise<void>;
  reset(): Promise<void>;
}

/** The sync state of one vault in OPFS. */
export class OpfsSyncState implements SyncState {
  private constructor(private root: FileSystemDirectoryHandle) {}

  static async open(name: string): Promise<OpfsSyncState> {
    const origin = await navigator.storage.getDirectory();
    const all = await origin.getDirectoryHandle("rust-pkm-sync", { create: true });
    return new OpfsSyncState(await all.getDirectoryHandle(name, { create: true }));
  }

  private async folder(name: string | null) {
    return name === null ? this.root : this.root.getDirectoryHandle(name, { create: true });
  }

  async read(folder: string | null, name: string): Promise<Uint8Array | null> {
    try {
      const file = await (await (await this.folder(folder)).getFileHandle(name)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return null;
      throw error;
    }
  }

  /** Replaces the file as a whole: the writable stream swaps it in on close. */
  async write(folder: string | null, name: string, bytes: Uint8Array) {
    const handle = await (await this.folder(folder)).getFileHandle(name, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
      await writable.write(bytes as Uint8Array<ArrayBuffer>);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  async clear(folder: string) {
    await this.root.removeEntry(folder, { recursive: true }).catch((error) => {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    });
  }

  /** Removes everything, for a device that leaves the vault. */
  async reset() {
    for await (const name of this.root.keys()) await this.root.removeEntry(name, { recursive: true });
  }
}

/** The same sync state in IndexedDB, for browsers without OPFS. */
export class IndexedDbSyncState implements SyncState {
  private constructor(private db: IDBDatabase, readonly name: string) {}

  static open(name: string): Promise<IndexedDbSyncState> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(`rust-pkm-sync:${name}`, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("state");
      request.onsuccess = () => resolve(new IndexedDbSyncState(request.result, name));
      request.onerror = () => reject(request.error);
    });
  }

  private key(folder: string | null, name: string) {
    return folder === null ? name : `${folder}/${name}`;
  }

  private transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, done: (value: T) => void) => void) {
    return new Promise<T>((resolve, reject) => {
      const transaction = this.db.transaction("state", mode, { durability: "strict" });
      let value: T;
      run(transaction.objectStore("state"), (result) => (value = result));
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  read(folder: string | null, name: string) {
    return this.transaction<Uint8Array | null>("readonly", (store, done) => {
      const request = store.get(this.key(folder, name));
      request.onsuccess = () => done(request.result instanceof ArrayBuffer ? new Uint8Array(request.result) : null);
    });
  }

  write(folder: string | null, name: string, bytes: Uint8Array) {
    return this.transaction<void>("readwrite", (store, done) => {
      store.put(bytes.slice().buffer, this.key(folder, name)).onsuccess = () => done();
    });
  }

  clear(folder: string) {
    return this.transaction<void>("readwrite", (store, done) => {
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result as string[]) if (key.startsWith(`${folder}/`)) store.delete(key);
        done();
      };
    });
  }

  reset() {
    return this.transaction<void>("readwrite", (store, done) => {
      store.clear().onsuccess = () => done();
    });
  }
}

function checkName(name: string) {
  if (!/^[0-9a-f]{64}$/.test(name)) throw new Error("That revision or blob name is not valid.");
  return name;
}

/** The engine's view of this browser: the vault, the state folder, and fetch. */
export function syncHost(
  vault: NoteStore, state: SyncState, maxFileBytes: number | null, secrets: string | null = null,
): SyncHost & { takeReads(): number } {
  let reads = 0;
  let oversized: string[] = [];
  // Revisions by path, reused while a file's size and modification time
  // stay the same, so a round reads only files that changed. Every write
  // replaces the file, which updates its modification time (milliseconds);
  // a file modified in the last few milliseconds before the listing is not
  // cached, since a second write in the same millisecond could keep both.
  const known = new Map<string, { size: number; modified: number; revision: string }>();
  const text = new TextDecoder();
  return {
    async list() {
      const listed = Date.now();
      const files = await vault.files();
      const allowed = files.filter((file) => maxFileBytes === null || file.size <= maxFileBytes);
      oversized = files.filter((file) => !allowed.includes(file)).map((file) => file.path);
      const pairs: [string, string][] = [];
      const seen = new Set<string>();
      for (const file of allowed) {
        seen.add(file.path);
        const cached = known.get(file.path);
        if (file.modified !== null && cached && cached.size === file.size && cached.modified === file.modified) {
          pairs.push([file.path, cached.revision]);
          continue;
        }
        const bytes = await vault.readBytes(file.path);
        reads += 1;
        // Deleted between the listing and the read: the next round sees it.
        if (bytes === null) continue;
        const revision = await sha256(bytes);
        // Cache only bytes that match the listing, not a write in between.
        if (bytes.length === file.size && file.modified !== null && file.modified < listed - 5) {
          known.set(file.path, { size: file.size, modified: file.modified, revision });
        }
        pairs.push([file.path, revision]);
      }
      for (const path of known.keys()) if (!seen.has(path)) known.delete(path);
      return pairs;
    },
    async oversized() {
      return oversized;
    },
    /** Files read for their revision since the last call. */
    takeReads() {
      const count = reads;
      reads = 0;
      return count;
    },
    async read(path) {
      const bytes = await vault.readBytes(path);
      if (bytes === null) throw new Error("The note was not found in this vault.");
      return bytes;
    },
    write: (path, bytes, expected) => vault.writeIf(path, bytes, expected),
    rename: (from, to, expected) => vault.renameIf(from, to, expected),
    remove: (path, expected) => vault.removeIf(path, expected),
    async loadState() {
      const bytes = await state.read(null, "state.json");
      return bytes === null ? null : text.decode(bytes);
    },
    saveState: (json) => state.write(null, "state.json", new TextEncoder().encode(json)),
    // The rotation checkpoint holds an epoch key, so it is sealed like the
    // token and the content key (server-keys.ts), never stored in plain text.
    // A host without a secrets scope (a web session) keeps no checkpoint.
    loadRotation: async () => secrets === null ? null : useSecret(secrets, "rotation", (value) => value.slice()),
    async saveRotation(bytes) {
      if (secrets === null) throw new Error("This device keeps no rotation checkpoint.");
      await sealSecret(secrets, "rotation", bytes.slice());
    },
    saveBase: (revision, bytes) => state.write("bases", checkName(revision), bytes),
    loadBase: (revision) => state.read("bases", checkName(revision)),
    saveOutgoing: (blob, bytes) => state.write("outgoing", checkName(blob), bytes),
    async loadOutgoing(blob) {
      const bytes = await state.read("outgoing", checkName(blob));
      if (bytes === null) throw new Error("an outgoing blob is missing");
      return bytes;
    },
    clearOutgoing: () => state.clear("outgoing"),
    async request(method, url, headers, body) {
      const response = await fetch(url, {
        method,
        headers,
        body: body as Uint8Array<ArrayBuffer> | null,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
      });
      return {
        status: response.status,
        body: new Uint8Array(await response.arrayBuffer()),
        retryAfter: parseRetryAfter(response.headers.get("Retry-After")),
      };
    },
  };
}

/** Runs the engine's steps, on this thread or in a worker. */
export type PendingConflict = {
  path: string; kind: string; base_revision: string | null;
  shown_revision: string; other_revision: string;
  ranges: [number, number, number][]; binary: boolean;
};

/** One retained version in a history listing (T17), newest first. */
export type NoteVersion = {
  revision: string; time: string; device: string; size: number;
};

export interface SyncRunner {
  /** One round; `reads` counts files read for their revision. */
  round(settingsJson: string, nowMs: number): Promise<{ outcome: string; reads: number }>;
  /** Records the user's confirmation of a restored server. */
  confirmRestore?(settingsJson: string, notice: RestoreNotice): Promise<boolean>;
  wait(settingsJson: string, after: number, seconds: number): Promise<boolean>;
  /** Pending-conflict records held by this device (no copy files). */
  listPending?(settingsJson: string): Promise<PendingConflict[]>;
  /** Answers one pending conflict: keep_shown | keep_other | keep_both. */
  resolvePending?(settingsJson: string, path: string, choice: string): Promise<boolean>;
  /** A note's retained versions on the server, newest first (T17). */
  listVersions?(settingsJson: string, path: string): Promise<NoteVersion[]>;
  /** One retained version's source text by its revision (T17). */
  readVersion?(settingsJson: string, path: string, revision: string): Promise<{ path: string; revision: string; source: string }>;
  /**
   * One key rotation attempt (`fresh` starts a new epoch; otherwise the saved
   * checkpoint resumes). Only runners for durable devices have it.
   */
  rotate?(settingsJson: string, fresh: boolean): Promise<string>;
}

/** Runs the engine on this thread, over `host`. */
export function localRunner(host: SyncHost & { takeReads(): number }): SyncRunner {
  return {
    async round(settingsJson, nowMs) {
      await loadSyncModule();
      host.takeReads();
      const outcome = await syncOnce(settingsJson, host, nowMs);
      return { outcome, reads: host.takeReads() };
    },
    async wait(settingsJson, after, seconds) {
      await loadSyncModule();
      return waitForChanges(settingsJson, host, after, seconds);
    },
    async confirmRestore(settingsJson, notice) {
      await loadSyncModule();
      const outcome = JSON.parse(await confirmRestoreOnce(settingsJson, host, JSON.stringify(notice))) as
        | { ok: unknown } | { error: { message: string } };
      if ("error" in outcome) throw new Error(outcome.error.message);
      return true;
    },
    async rotate(settingsJson, fresh) {
      await loadSyncModule();
      return rotateKeys(settingsJson, host, fresh);
    },
    async listPending(settingsJson) {
      await loadSyncModule();
      const outcome = JSON.parse(await listPending(settingsJson, host)) as
        | { ok: PendingConflict[] } | { error: { message: string } };
      if ("error" in outcome) throw new Error(outcome.error.message);
      return outcome.ok;
    },
    async resolvePending(settingsJson, path, choice) {
      await loadSyncModule();
      const outcome = JSON.parse(await resolvePending(settingsJson, host, path, choice)) as
        | { ok: boolean } | { error: { message: string } };
      if ("error" in outcome) throw new Error(outcome.error.message);
      return outcome.ok;
    },
    async listVersions(settingsJson, path) {
      await loadSyncModule();
      const outcome = JSON.parse(await listNoteVersions(settingsJson, host, path)) as
        | { ok: NoteVersion[] } | { error: { message: string } };
      if ("error" in outcome) throw new Error(outcome.error.message);
      return outcome.ok;
    },
    async readVersion(settingsJson, path, revision) {
      await loadSyncModule();
      const outcome = JSON.parse(await readNoteVersion(settingsJson, host, path, revision)) as
        | { ok: { path: string; revision: string; source: string } } | { error: { message: string } };
      if ("error" in outcome) throw new Error(outcome.error.message);
      return outcome.ok;
    },
  };
}

/** Where the vault and its sync state live in OPFS. */
export type SyncLocation = {
  kind: "opfs" | "indexeddb"; vault: string; state: string; maxFileBytes: number | null;
  /** The scope of this device's sealed secrets (server-keys.ts); the rotation checkpoint is sealed there. */
  secrets: string | null;
};

/**
 * Runs the engine in a dedicated worker (`sync-worker.ts`), so hashing,
 * encryption, and merging never block the page. The worker opens the
 * same OPFS folders; Web Locks keep its writes and editor saves apart.
 */
export function workerRunner(location: SyncLocation): SyncRunner {
  const worker = new Worker(new URL("./sync-worker.ts", import.meta.url), { type: "module" });
  let next = 0;
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  worker.onmessage = (event: MessageEvent<{ id: number; value?: unknown; error?: string }>) => {
    const call = waiting.get(event.data.id);
    if (!call) return;
    waiting.delete(event.data.id);
    if (event.data.error === undefined) call.resolve(event.data.value as never);
    else call.reject(new Error(event.data.error));
  };
  worker.onerror = (event) => {
    for (const call of waiting.values()) call.reject(new Error(`the sync worker failed: ${event.message}`));
    waiting.clear();
  };
  const call = <T>(message: object) => new Promise<T>((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve: resolve as (value: never) => void, reject });
    worker.postMessage({ id, location, ...message });
  });
  return {
    round: (settingsJson, nowMs) => call({ op: "round", settingsJson, nowMs }),
    wait: (settingsJson, after, seconds) => call({ op: "wait", settingsJson, after, seconds }),
    rotate: (settingsJson, fresh) => call<string>({ op: "rotate", settingsJson, fresh }),
    listPending: (settingsJson) => call<PendingConflict[]>({ op: "listPending", settingsJson }),
    resolvePending: (settingsJson, path, choice) =>
      call<boolean>({ op: "resolvePending", settingsJson, path, choice }),
    listVersions: (settingsJson, path) =>
      call<NoteVersion[]>({ op: "listVersions", settingsJson, path }),
    readVersion: (settingsJson, path, revision) =>
      call<{ path: string; revision: string; source: string }>({ op: "readVersion", settingsJson, path, revision }),
    confirmRestore: (settingsJson, notice) => call<boolean>({ op: "confirmRestore", settingsJson, notice }),
  };
}

export type Timing = {
  debounceMs: number; intervalMs: number; minBackoffMs: number; maxBackoffMs: number; pollSeconds: number;
  /** Spacing between fresh rotations; the default is ROTATION_SPACING_MS. */
  rotationSpacingMs?: number;
  rotationPerDay?: number;
};
export const TIMING: Timing = { debounceMs: 500, intervalMs: 30_000, minBackoffMs: 1000, maxBackoffMs: 60_000, pollSeconds: 25 };

/**
 * Test hook: `?rotationSpacingMs=N` shortens the spacing between fresh
 * rotations, so a browser test can reach the server's 429 answer. Only a
 * value below the default is accepted; anything else keeps the default.
 */
export function rotationTiming(search: string, base: Timing = TIMING): Timing {
  const raw = new URLSearchParams(search).get("rotationSpacingMs");
  if (raw === null || !/^[0-9]+$/.test(raw)) return base;
  const spacing = Number(raw);
  return spacing < ROTATION_SPACING_MS ? { ...base, rotationSpacingMs: spacing } : base;
}

/**
 * Runs sync in the background of the page, like the native `SyncService`:
 * a round at start, shortly after local writes, when the server has
 * changes (long poll), and every 30 s; transport and storage failures retry
 * with backoff, other failures stop sync and keep local changes.
 */
export class WebSync {
  private status: SyncStatus;
  private timer: number | undefined;
  private running = false;
  private again = false;
  private stopped = false;
  private backoff: number;
  private lastSuccess: number | null = null;
  private writes = 0;
  private syncedWrites = 0;
  private unfinishedPush = false;
  private conflicts: { note: string; kind: string; at: number }[] = [];
  private listeners = new Set<() => void>();
  private settingsJson: string;
  // Key rotation, between rounds (see rotation-plan.ts for the decisions).
  private roundDue = false;
  private roundRotationPending = false;
  /** An attempt is owed: a fresh start that did not finish, an unfinished run, or a failure. */
  private rotationOwed = false;
  private rotating = false;
  private rotationRetryAt: number | null = null;
  private rotationBackoff: number;
  private rotationAttempts = 0;
  private rotation: Omit<NonNullable<SyncStatus["key_rotation"]>, "retry_in_seconds"> | null = null;
  private policy: RotationPolicy | null = null;

  constructor(private settings: SyncSettings, private runner: SyncRunner, private timing: Timing = TIMING) {
    this.settingsJson = JSON.stringify(settings);
    this.backoff = timing.minBackoffMs;
    this.rotationBackoff = timing.minBackoffMs;
    this.status = {
      state: "starting", device: settings.device, server_sequence: 0, pending: false,
      last_success_seconds_ago: null, last_error: null, retry_in_seconds: null, rewound: false,
      restore_notice: null,
      rounds: 0, pulled: 0, pushed: 0, recent_conflicts: [], too_large: [], other_tab: false, files_read: 0,
      key_rotation_pending: false, key_rotation: null,
    };
  }

  private channel: BroadcastChannel | null = null;
  private leading = false;
  private release: (() => void) | null = null;

  /**
   * Starts syncing once this tab holds the vault's sync lock: one tab per
   * browser syncs, so tabs do not race the state folder or duplicate long
   * polls. Other tabs send their writes to it and take over when it closes.
   */
  start() {
    if (!("locks" in navigator)) {
      // IndexedDB-only browsers may not have Web Locks; one tab syncs and
      // there is no cross-tab handover.
      this.leading = true;
      this.status.other_tab = false;
      this.changed();
      this.schedule(0);
      void this.poll();
      this.release = () => {};
      return;
    }
    const name = `rust-pkm-sync:${this.settings.vault_id}`;
    this.channel = new BroadcastChannel(name);
    this.channel.onmessage = (event) => {
      if (this.leading && event.data === "write") this.notifyWrite(false);
    };
    void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      if (lock) return this.lead();
      this.status.other_tab = true;
      this.changed();
      return navigator.locks.request(name, () => this.lead());
    });
  }

  private lead(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.leading = true;
    this.status.other_tab = false;
    this.changed();
    this.schedule(0);
    void this.poll();
    return new Promise((resolve) => (this.release = resolve));
  }

  stop() {
    this.stopped = true;
    // A rotation already running finishes (the engine cannot be interrupted); none starts.
    this.rotationRetryAt = null;
    window.clearTimeout(this.timer);
    this.channel?.close();
    this.release?.();
  }

  /** Call after every local write, so it syncs shortly. */
  notifyWrite(broadcast = true) {
    if (!this.leading) {
      if (broadcast) this.channel?.postMessage("write");
      return;
    }
    this.writes += 1;
    this.changed();
    if (this.status.state !== "retrying" && this.status.state !== "stopped") this.schedule(this.timing.debounceMs);
  }

  /** The pending-conflict records this device holds. */
  async pendingConflicts(): Promise<PendingConflict[]> {
    if (!this.runner.listPending) return [];
    return this.runner.listPending(this.settingsJson);
  }

  /** A note's retained versions on the server (T17), newest first. */
  async noteVersions(path: string) {
    if (!this.runner.listVersions) {
      throw { kind: "failed", code: "no_history", message: "This vault keeps no version history." };
    }
    return this.runner.listVersions(this.settingsJson, path);
  }

  /** One retained version's source text (T17). */
  async readNoteVersion(path: string, revision: string) {
    if (!this.runner.readVersion) {
      throw { kind: "failed", code: "no_history", message: "This vault keeps no version history." };
    }
    return this.runner.readVersion(this.settingsJson, path, revision);
  }

  /** Answers a pending conflict and schedules the round that pushes it. */
  async resolvePending(path: string, choice: string): Promise<boolean> {
    if (!this.runner.resolvePending) return false;
    const done = await this.runner.resolvePending(this.settingsJson, path, choice);
    if (done) this.notifyWrite(false);
    return done;
  }

  /** Starts a round now, ending any backoff wait (the "Retry now" action). */
  retryNow() {
    if (this.stopped) return;
    this.backoff = this.timing.minBackoffMs;
    this.schedule(0);
  }

  /** Records the user's explicit confirmation of a server restore. */
  async confirmRestore() {
    const notice = this.status.restore_notice;
    if (!notice || !this.runner.confirmRestore) return false;
    try {
      await this.runner.confirmRestore(this.settingsJson, notice);
      this.stopped = false;
      this.status.restore_notice = null;
      this.status.last_error = null;
      this.status.state = "syncing";
      this.backoff = this.timing.minBackoffMs;
      this.schedule(0);
      this.changed();
      return true;
    } catch (error) {
      this.status.last_error = error instanceof Error ? error.message : String(error);
      this.changed();
      return false;
    }
  }

  current(): SyncStatus {
    const now = Date.now();
    return {
      ...this.status,
      pending: this.writes > this.syncedWrites || this.unfinishedPush,
      last_success_seconds_ago: this.lastSuccess === null ? null : Math.floor((now - this.lastSuccess) / 1000),
      recent_conflicts: this.conflicts.map(({ note, kind, at }) => ({ note, kind, seconds_ago: Math.floor((now - at) / 1000) })),
      key_rotation_pending: this.rotationOwed || this.roundRotationPending,
      key_rotation: this.rotation === null ? null : {
        ...this.rotation,
        retry_in_seconds: this.rotationRetryAt === null ? null : Math.max(0, Math.ceil((this.rotationRetryAt - now) / 1000)),
      },
    };
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.round(), delayMs);
  }

  private async round() {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    const writesBefore = this.writes;
    this.status.state = "syncing";
    this.changed();
    let next = this.timing.intervalMs;
    try {
      const { outcome: json, reads } = await this.runner.round(this.settingsJson, Date.now());
      const outcome = JSON.parse(json) as Outcome;
      this.status.files_read = reads;
      if ("ok" in outcome) {
        const round = outcome.ok;
        this.syncedWrites = writesBefore;
        this.unfinishedPush = round.pending;
        this.lastSuccess = Date.now();
        this.backoff = this.timing.minBackoffMs;
        Object.assign(this.status, {
          state: "idle", last_error: null, retry_in_seconds: null, restore_notice: null,
          server_sequence: round.server_sequence, too_large: round.skipped,
          rewound: this.status.rewound || round.rewound,
          pulled: this.status.pulled + round.pulled, pushed: this.status.pushed + round.pushed,
        });
        const at = Date.now();
        this.conflicts = [...this.conflicts, ...round.conflicts.map((conflict) => ({ ...conflict, at }))].slice(-20);
        // An unfinished push is not a reason to wait for the next 30 s tick:
        // retry now, and keep the error path visible if the server refuses it.
        if (!round.converged || round.pending) next = 0;
        this.roundDue = round.rotation_due;
        this.roundRotationPending = round.rotation_pending;
        // Rotation runs here, between rounds, so it never overlaps a round.
        const retry = await this.rotate();
        if (retry !== null) next = Math.min(next, retry);
      } else if (outcome.error.kind === "transport" || outcome.error.kind === "replica") {
        this.status.state = "retrying";
        this.status.last_error = outcome.error.message;
        next = this.backoff;
        this.status.retry_in_seconds = Math.ceil(next / 1000);
        this.backoff = Math.min(this.backoff * 2, this.timing.maxBackoffMs);
      } else {
        this.status.state = "stopped";
        this.status.last_error = outcome.error.message;
        this.status.restore_notice = outcome.error.notice ?? null;
        this.stopped = true;
      }
    } catch (error) {
      // The settings or the module failed: nothing to retry.
      this.status.state = "stopped";
      this.status.last_error = error instanceof Error ? error.message : String(error);
      this.stopped = true;
    } finally {
      this.status.rounds += 1;
      this.running = false;
      this.changed();
    }
    if (this.again || this.writes > writesBefore) {
      this.again = false;
      next = Math.min(next, this.timing.debounceMs);
    }
    this.schedule(next);
  }

  /**
   * Runs the key rotation the last round calls for, if any. Returns the delay
   * before the next attempt when this one failed or did not finish, else null.
   * Never throws: a failure here must not stop sync.
   */
  private async rotate(): Promise<number | null> {
    const rotateKeysWith = this.runner.rotate;
    const wrapping = Boolean(this.settings.wrapping) && rotateKeysWith !== undefined;
    if (!wrapping || this.stopped) return null;
    let step: ReturnType<typeof planRotation>;
    try {
      await loadSyncModule();
      this.policy ??= new RotationPolicy(
        this.timing.rotationSpacingMs ?? ROTATION_SPACING_MS, this.timing.rotationPerDay ?? ROTATION_PER_DAY,
      );
      const policy = this.policy;
      step = planRotation({
        wrapping, inFlight: this.rotating, due: this.roundDue,
        pending: this.roundRotationPending || this.rotationOwed,
        retryAt: this.rotationRetryAt, now: Date.now(),
      }, () => policy.tryStart(Date.now()));
    } catch (error) {
      return this.rotationFailed(this.redact(error instanceof Error ? error.message : String(error)), null);
    }
    if (!step || !rotateKeysWith) return null;
    this.rotating = true;
    this.rotationOwed = true;
    this.rotationRetryAt = null;
    this.roundDue = false;
    this.changed();
    this.rotationAttempts += 1;
    let outcome: RotationOutcome;
    try {
      outcome = JSON.parse(await rotateKeysWith(this.settingsJson, step.fresh)) as RotationOutcome;
    } catch (error) {
      outcome = { error: { kind: "state", message: error instanceof Error ? error.message : String(error), retry_after: null } };
    }
    this.rotating = false;
    if ("ok" in outcome) {
      const { epoch, rotated, skipped, done } = outcome.ok;
      this.rotation = { epoch, rotated, skipped, done, attempts: this.rotationAttempts, last_error: null };
      if (done) {
        // Finished: the round's flags are stale until the next round reports them again.
        this.rotationOwed = false;
        this.roundRotationPending = false;
        this.rotationBackoff = this.timing.minBackoffMs;
        this.rotationRetryAt = null;
        this.changed();
        return null;
      }
      // Unfinished: the checkpoint resumes after a backoff.
      return this.rotationFailed(null, null);
    }
    return this.rotationFailed(this.redact(outcome.error.message), outcome.error.retry_after);
  }

  /** Records a failed or unfinished attempt and schedules the next one. */
  private rotationFailed(message: string | null, retryAfter: number | null): number {
    const previous = this.rotation;
    this.rotation = {
      epoch: previous?.epoch ?? null,
      rotated: previous?.rotated ?? 0,
      skipped: previous?.skipped ?? 0,
      done: false,
      attempts: this.rotationAttempts,
      last_error: message,
    };
    const delay = retryDelayMs(this.rotationBackoff, message === null ? null : retryAfter);
    this.rotationRetryAt = Date.now() + delay;
    this.rotationBackoff = nextBackoffMs(this.rotationBackoff, this.timing.maxBackoffMs);
    this.changed();
    return delay;
  }

  /** The device's token, vault key, and wrapping key never appear in a message. */
  private redact(message: string): string {
    let text = message;
    for (const secret of [this.settings.token, this.settings.key, this.settings.wrapping, this.settings.signing]) {
      if (secret) text = text.split(secret).join("[redacted]");
    }
    return text;
  }

  /** Long polls the server and starts a round when it has news. */
  private async poll() {
    let backoff = this.timing.minBackoffMs;
    while (!this.stopped) {
      try {
        const news = await this.runner.wait(this.settingsJson, this.status.server_sequence, this.timing.pollSeconds);
        backoff = this.timing.minBackoffMs;
        if (news && !this.stopped) {
          const rounds = this.status.rounds;
          // While retrying, the scheduled retry keeps its backoff.
          if (this.status.state !== "retrying") this.schedule(0);
          // Wait for that round, so the same versions do not wake us twice.
          await new Promise<void>((resolve) => {
            const done = () => {
              if (this.status.rounds > rounds || this.stopped) {
                unsubscribe();
                resolve();
              }
            };
            const unsubscribe = this.subscribe(done);
            window.setTimeout(() => { unsubscribe(); resolve(); }, this.timing.intervalMs);
          });
        }
      } catch {
        await new Promise((resolve) => window.setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, this.timing.maxBackoffMs);
      }
    }
  }
}
