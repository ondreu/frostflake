// Sync for the web app: the Rust sync engine (pkm-sync-web, WebAssembly)
// over the vault in OPFS, a sync state folder in OPFS outside the vault,
// and fetch. This file only schedules rounds; the engine decides what to
// pull, push, merge, and keep as conflict copies, as on native devices.

import init, { syncOnce, waitForChanges, type SyncHost } from "./generated/pkm_sync_web.js";
import { OpfsStore, sha256 } from "./storage.ts";

/** One device's settings. The token and the vault key stay in this browser's storage. */
export type SyncSettings = {
  server: string;
  vault_id: string;
  device: string;
  token: string;
  /** The vault key, 64 hex digits. */
  key: string;
};

/** Mirrors `pkm_sync_native::SyncStatus`, so the sync panels can share one shape. */
export type SyncStatus = {
  state: "starting" | "syncing" | "idle" | "retrying" | "stopped";
  device: string;
  server_sequence: number;
  pending: boolean;
  last_success_seconds_ago: number | null;
  last_error: string | null;
  retry_in_seconds: number | null;
  rewound: boolean;
  rounds: number;
  pulled: number;
  pushed: number;
  recent_conflicts: { copy: string; note: string; seconds_ago: number }[];
  too_large: string[];
  /** Web only: another tab of this browser syncs the vault; this one waits. */
  other_tab: boolean;
};

type Round = {
  pulled: number;
  pushed: number;
  merged: string[];
  conflicts: { copy: string; note: string }[];
  renamed: [string, string][];
  converged: boolean;
  rewound: boolean;
  skipped: string[];
  server_sequence: number;
  pending: boolean;
};
type Outcome = { ok: Round } | { error: { kind: string; message: string } };

export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;

let loaded: Promise<unknown> | null = null;
/** Loads the sync module once. */
export function loadSyncModule() {
  loaded ??= init();
  return loaded;
}

/** The sync state of one vault in OPFS: `state.json`, `bases/`, `outgoing/`. */
export class OpfsSyncState {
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

function checkName(name: string) {
  if (!/^[0-9a-f]{64}$/.test(name)) throw new Error("invalid revision or blob id");
  return name;
}

/** The engine's view of this browser: the vault, the state folder, and fetch. */
export function syncHost(vault: OpfsStore, state: OpfsSyncState, maxFileBytes: number | null): SyncHost {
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
        if (cached && cached.size === file.size && cached.modified === file.modified) {
          pairs.push([file.path, cached.revision]);
          continue;
        }
        const bytes = await vault.readBytes(file.path);
        // Deleted between the listing and the read: the next round sees it.
        if (bytes === null) continue;
        const revision = await sha256(bytes);
        // Cache only bytes that match the listing, not a write in between.
        if (bytes.length === file.size && file.modified < listed - 5) known.set(file.path, { size: file.size, modified: file.modified, revision });
        pairs.push([file.path, revision]);
      }
      for (const path of known.keys()) if (!seen.has(path)) known.delete(path);
      return pairs;
    },
    async oversized() {
      return oversized;
    },
    async read(path) {
      const bytes = await vault.readBytes(path);
      if (bytes === null) throw new Error(`${path} does not exist`);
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
      return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
    },
  };
}

export type Timing = { debounceMs: number; intervalMs: number; minBackoffMs: number; maxBackoffMs: number; pollSeconds: number };
export const TIMING: Timing = { debounceMs: 500, intervalMs: 30_000, minBackoffMs: 1000, maxBackoffMs: 60_000, pollSeconds: 25 };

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
  private conflicts: { copy: string; note: string; at: number }[] = [];
  private listeners = new Set<() => void>();
  private settingsJson: string;

  constructor(private settings: SyncSettings, private host: SyncHost, private timing: Timing = TIMING) {
    this.settingsJson = JSON.stringify(settings);
    this.backoff = timing.minBackoffMs;
    this.status = {
      state: "starting", device: settings.device, server_sequence: 0, pending: false,
      last_success_seconds_ago: null, last_error: null, retry_in_seconds: null, rewound: false,
      rounds: 0, pulled: 0, pushed: 0, recent_conflicts: [], too_large: [], other_tab: false,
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

  current(): SyncStatus {
    const now = Date.now();
    return {
      ...this.status,
      pending: this.writes > this.syncedWrites || this.unfinishedPush,
      last_success_seconds_ago: this.lastSuccess === null ? null : Math.floor((now - this.lastSuccess) / 1000),
      recent_conflicts: this.conflicts.map(({ copy, note, at }) => ({ copy, note, seconds_ago: Math.floor((now - at) / 1000) })),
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
      await loadSyncModule();
      const outcome = JSON.parse(await syncOnce(this.settingsJson, this.host, Date.now())) as Outcome;
      if ("ok" in outcome) {
        const round = outcome.ok;
        this.syncedWrites = writesBefore;
        this.unfinishedPush = round.pending;
        this.lastSuccess = Date.now();
        this.backoff = this.timing.minBackoffMs;
        Object.assign(this.status, {
          state: "idle", last_error: null, retry_in_seconds: null,
          server_sequence: round.server_sequence, too_large: round.skipped,
          rewound: this.status.rewound || round.rewound,
          pulled: this.status.pulled + round.pulled, pushed: this.status.pushed + round.pushed,
        });
        const at = Date.now();
        this.conflicts = [...this.conflicts, ...round.conflicts.map((conflict) => ({ ...conflict, at }))].slice(-20);
        if (!round.converged) next = 0;
      } else if (outcome.error.kind === "transport" || outcome.error.kind === "replica") {
        this.status.state = "retrying";
        this.status.last_error = outcome.error.message;
        next = this.backoff;
        this.status.retry_in_seconds = Math.ceil(next / 1000);
        this.backoff = Math.min(this.backoff * 2, this.timing.maxBackoffMs);
      } else {
        this.status.state = "stopped";
        this.status.last_error = outcome.error.message;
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

  /** Long polls the server and starts a round when it has news. */
  private async poll() {
    let backoff = this.timing.minBackoffMs;
    while (!this.stopped) {
      try {
        await loadSyncModule();
        const news = await waitForChanges(this.settingsJson, this.host, this.status.server_sequence, this.timing.pollSeconds);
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
