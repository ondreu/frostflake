// Web server mode as the page sees it: one session controller with typed
// states for the host UI. The vault, the keys, and the sync engine live in
// server-worker.ts; the full-text index lives in search-worker.ts. This file
// holds no secret: it sees notes, sync status, and the session's public
// facts (device id, expiry, read-only).

import type { Core, EditResult } from "./core.ts";
import type { EditRequest, NoteStore, StoredNote } from "./storage.ts";
import { WebSync, type SyncRunner, type SyncStatus, type Timing, TIMING } from "./sync.ts";
import { searchRequest } from "../../../packages/ui/src/search-request.ts";
import { SearchWorker } from "./search-index.ts";
import { readIndexFiles } from "./index-batch.ts";
import type { SessionGrant, ServerWorkerMessage, ServerWorkerRequest } from "./server-worker.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import type { Reading, SearchChoices, SearchCriteria, SearchPage } from "../../../packages/ui/src/host.ts";
import {
  COPY, canExtend, classifyError, estimatePeak, memoryBudget, startProblem, type SaveState, type ServerState, type VaultEstimate,
} from "./server-rules.ts";

export { COPY, classifyError, estimatePeak, memoryBudget };
export type { SaveState, ServerState, VaultEstimate };

/** Messages the server worker; one reply per request. */
class WorkerClient {
  private next = 0;
  private terminated = false;
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  onChange: (path: string, kind: "write" | "remove") => void = () => {};

  constructor(private worker: Worker) {
    worker.onmessage = (event: MessageEvent<ServerWorkerMessage>) => {
      const message = event.data;
      if ("event" in message) {
        this.onChange(message.path, message.kind);
        return;
      }
      const call = this.waiting.get(message.id);
      if (!call) return;
      this.waiting.delete(message.id);
      if ("error" in message) call.reject(new Error(message.error));
      else call.resolve(message.value);
    };
  }

  call<T>(request: DistributiveOmit<ServerWorkerRequest, "id">): Promise<T> {
    // After the wipe nothing answers: fail at once instead of never.
    if (this.terminated) return Promise.reject(new Error("The session ended."));
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.worker.postMessage({ ...request, id });
    });
  }

  terminate() {
    this.terminated = true;
    this.worker.terminate();
    for (const call of this.waiting.values()) call.reject(new Error("The session ended."));
    this.waiting.clear();
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The vault in the worker, behind the page's NoteStore interface. */
class RemoteStore implements NoteStore {
  readonly kind = "memory" as const;
  readonly name = "server-session";

  constructor(private client: WorkerClient, private core: Core | null, private wrote: (path: string) => void,
    private readOnly: () => boolean) {}

  private writable() {
    if (this.readOnly()) throw new Error(t("server.readOnly", "This session can only read."));
  }

  async list() {
    const [local, lazy] = await Promise.all([
      this.client.call<string[]>({ op: "list" }),
      this.client.call<string[]>({ op: "lazyPaths" }),
    ]);
    return [...new Set([...local, ...lazy])].sort();
  }
  async files() {
    const [local, lazy] = await Promise.all([
      this.client.call<{ path: string; size: number; modified: number | null }[]>({ op: "files" }),
      this.client.call<string[]>({ op: "lazyPaths" }),
    ]);
    const known = new Set(local.map((file) => file.path));
    return [...local, ...lazy.filter((path) => !known.has(path)).map((path) => ({ path, size: 0, modified: null }))];
  }
  read(path: string) { return this.client.call<StoredNote>({ op: "read", path }); }
  readBytes(path: string) { return this.client.call<Uint8Array | null>({ op: "readBytes", path }); }

  async put(path: string, bytes: Uint8Array) {
    this.writable();
    await this.client.call({ op: "put", path, bytes });
    this.wrote(path);
  }

  async remove(path: string) {
    this.writable();
    if (await this.isLazy(path)) await this.client.call({ op: "deleteLazy", path });
    else await this.client.call({ op: "remove", path });
    this.wrote(path);
  }

  /** A path the session knows from its head but has not materialized. */
  private async isLazy(path: string) {
    return (await this.client.call<string[]>({ op: "lazyPaths" })).includes(path);
  }

  async writeIf(path: string, bytes: Uint8Array, expected: string | null) {
    this.writable();
    await this.client.call({ op: "writeIf", path, bytes, expected });
    this.wrote(path);
  }

  async renameIf(from: string, to: string, expected: string) {
    this.writable();
    if (await this.isLazy(from)) await this.client.call({ op: "renameLazy", from, to });
    else await this.client.call({ op: "renameIf", from, to, expected });
    this.wrote(from);
    this.wrote(to);
  }

  async removeIf(path: string, expected: string) {
    this.writable();
    if (await this.isLazy(path)) await this.client.call({ op: "deleteLazy", path });
    else await this.client.call({ op: "removeIf", path, expected });
    this.wrote(path);
  }

  async edit(request: EditRequest): Promise<EditResult> {
    this.writable();
    if (!this.core) throw new Error("This store has no core to apply edits.");
    const current = await this.read(request.path);
    const result = this.core.applyPatches(
      current.bytes, request.expectedRevision, request.patches,
    );
    if (result.ok) await this.writeIf(request.path, result.bytes, current.revision);
    return result;
  }
}

/** A typed refusal the host shows as a plain attachment error. */
export class AttachmentTooLargeError extends Error {
  readonly kind = "failed";
  readonly code = "too_large";

  constructor() {
    super(t("server.fileTooLarge", "This file is too large to open in this session."));
    this.name = "AttachmentTooLargeError";
  }
}

export type ServerSessionOptions = {
  core?: Core | null;
  timing?: Timing;
  /** A lower memory budget in bytes (test hook; it can only lower the default). */
  budget?: number | null;
  /** Milliseconds clock, replaceable in tests. */
  now?: () => number;
  /** Creates the server worker; tests may pass their own. */
  worker?: () => Worker;
  searchWorker?: () => SearchWorker;
};

/**
 * One web session in this tab. The host subscribes, renders `state`, and
 * calls the actions; `store` and `search` serve the editor once ready.
 */
export class ServerSession {
  state: ServerState = { kind: "login", problem: null };
  grant: SessionGrant | null = null;
  readonly store: NoteStore;
  private client: WorkerClient;
  private index: SearchWorker;
  /** Set once every note of the bootstrap is in the index. */
  private indexReady = false;
  private indexed = 0;
  private sync: WebSync | null = null;
  private listeners = new Set<(state: ServerState) => void>();
  private unsent = new Set<string>();
  private booted = false;
  private timer: number | undefined;
  private expected = 0;
  private received = 0;
  private indexQueue = new Map<string, "write" | "remove">();
  private indexing: Promise<void> | null = null;
  private urls = new Set<string>();
  private now: () => number;
  private ended = false;
  private budget: number | null = null;
  private basePeak = 0;
  private openedBytes = 0;
  private opened = new Map<string, number>();
  /**
   * Set when an extension starts with unsent edits: the new sync has not
   * pushed them yet, so its "nothing pending" does not clear them until it has
   * run a round (the value is the round count to pass).
   */
  private carried: number | null = null;

  constructor(private options: ServerSessionOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.client = new WorkerClient(options.worker?.() ??
      new Worker(new URL("./server-worker.ts", import.meta.url), { type: "module" }));
    this.client.onChange = (path, kind) => this.changed(path, kind);
    this.index = options.searchWorker?.() ?? new SearchWorker();
    this.store = new RemoteStore(this.client, options.core ?? null, (path) => this.wrote(path),
      () => this.grant?.read_only ?? true);
  }

  subscribe(listener: (state: ServerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: ServerState) {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  /** Shows a problem on the login screen (wrong code, unsupported browser). */
  problem(text: string | null) {
    this.set({ kind: "login", problem: text });
  }

  /** Pairs with the code from the phone, checks the size, and bootstraps. */
  async start(address: string, code: string, name = "Web session"): Promise<void> {
    if (this.ended) throw new Error("This session has ended; reload the page to start again.");
    this.set({ kind: "pairing" });
    try {
      this.grant = await this.client.call<SessionGrant>({ op: "pair", address, code, name });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`pairing failed: ${message.startsWith("wrong_code") ? message : "other"}`);
      this.problem(startProblem(message));
      return;
    }
    this.set({ kind: "estimating" });
    const result = await this.client.call<{ ok?: VaultEstimate; error?: { kind: string; message: string } }>({ op: "estimate" });
    if (!result.ok) {
      const kind = classifyError(result.error?.message ?? "failed");
      await this.end(kind === "removed" ? "removed" : kind === "expired" ? "expired" : null, result.error?.message ?? null);
      return;
    }
    const peak = estimatePeak(result.ok);
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const budget = memoryBudget(memory, this.options.budget ?? null);
    this.budget = budget;
    this.basePeak = peak;
    this.openedBytes = 0;
    this.opened.clear();
    if (peak > budget) {
      // Refused before any note body is downloaded; end the session too.
      await this.client.call({ op: "logout" });
      await this.wipe();
      this.set({ kind: "too_large", estimate: result.ok, peak, budget });
      return;
    }
    this.expected = result.ok.files;
    this.set({ kind: "bootstrapping", received: 0, expected: this.expected });
    this.startSync(this.grant);
    this.timer = window.setInterval(() => this.tick(), 1000);
  }

  /** Starts the sync engine's loop for a grant. The settings stay in the worker. */
  private startSync(grant: SessionGrant) {
    const client = this.client;
    const runner: SyncRunner = {
      round: (_settings, nowMs) => client.call({ op: "round", nowMs }),
      wait: (_settings, after, seconds) => client.call({ op: "wait", after, seconds }),
    };
    // WebSync needs only the public part; the worker holds the token and key.
    this.sync = new WebSync(
      { server: grant.server, vault_id: grant.vault_id, device: "Web session", token: "", key: "" },
      runner, this.options.timing ?? TIMING,
    );
    this.sync.subscribe(() => this.syncChanged());
    this.sync.start();
  }

  /**
   * Replaces this session's device with a new one approved from the phone, keeping
   * the vault and unsent edits. Allowed from ready, and from expired while unsent
   * edits are held. The old device stops syncing before the first await and is
   * then revoked; a failed approval leaves the session as it was.
   */
  async extend(address: string, code: string, name = "Web session"): Promise<{ ok: true } | { ok: false; problem: string }> {
    const from = this.state;
    if (!canExtend(from, !this.wiped())) {
      return { ok: false, problem: COPY.failed };
    }
    const pending = this.pending();
    this.sync?.stop();
    this.sync = null;
    window.clearInterval(this.timer);
    this.set({ kind: "extending", pending });
    try {
      const result = await this.client.call<{ grant: SessionGrant; revokedOld: boolean }>({
        op: "extend", address, code, name,
      });
      this.grant = result.grant;
      this.ended = false;
      this.carried = pending.length > 0 ? 0 : null;
      this.booted = true;
      this.startSync(result.grant);
      this.timer = window.setInterval(() => this.tick(), 1000);
      this.render(true);
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`extend failed: ${message.startsWith("wrong_code") ? message : "other"}`);
      if (this.wiped()) return { ok: false, problem: COPY.privateProblem };
      if (from.kind === "ready") {
        // The old device was not revoked: resume it.
        this.startSync(this.grant!);
        this.timer = window.setInterval(() => this.tick(), 1000);
        this.render(true);
      } else {
        this.set(from);
      }
      return { ok: false, problem: startProblem(message) };
    }
  }

  /** True once the tab wiped its vault (the worker is gone). */
  private wiped(): boolean {
    return this.grant === null;
  }

  private changed(path: string, kind: "write" | "remove") {
    if (kind === "write") this.received += 1;
    if (/\.(md|base|csv|canvas|excalidraw|artifact\.html)$/i.test(path) && !path.split("/").some((part) => part.startsWith("."))) {
      this.indexQueue.set(path, kind);
      this.indexing ??= this.feedIndex();
    }
    if (this.state.kind === "bootstrapping" && (this.received === this.expected || this.received % 25 === 0)) {
      this.set({ kind: "bootstrapping", received: this.received, expected: this.expected });
    }
  }

  /** Feeds changed notes to the search worker in batches, off the editor's path. */
  private async feedIndex() {
    try {
      while (this.indexQueue.size > 0 && !this.ended) {
        const batch = [...this.indexQueue.entries()].slice(0, 200);
        for (const [path] of batch) this.indexQueue.delete(path);
        const gone = batch.filter(([, kind]) => kind === "remove").map(([path]) => path);
        const files = await readIndexFiles(this.store, batch);
        await this.index.ask("update", { files, gone });
        this.indexed += files.length;
      }
    } catch {
      // The index worker ended with the session.
    } finally {
      this.indexing = null;
      if (this.state.kind === "ready" && !this.ended) {
        this.indexReady = true;
        this.render();
      }
    }
  }

  private wrote(path: string) {
    this.unsent.add(path);
    this.sync?.notifyWrite();
    this.render();
  }

  private status(): SyncStatus | null {
    return this.sync?.current() ?? null;
  }

  private syncChanged() {
    const status = this.status();
    if (!status || this.ended || this.state.kind === "extending") return;
    if (!status.pending && (this.carried === null || status.rounds > this.carried)) {
      this.unsent.clear();
      this.carried = null;
    }
    const kind = classifyError(status.state === "retrying" || status.state === "stopped" ? status.last_error : null);
    if (kind === "expired" || kind === "removed") {
      void this.end(kind, status.last_error);
      return;
    }
    if (this.state.kind === "bootstrapping" && status.last_error) {
      this.set({ kind: "bootstrapping", received: this.received, expected: this.expected, error: status.last_error });
    }
    if (this.state.kind === "bootstrapping" && status.state === "idle" && (this.received >= this.expected || status.rounds > 1)) {
      this.booted = true;
      this.indexReady = this.indexing === null;
      this.render();
      return;
    }
    this.render();
  }

  private tick() {
    if (!this.grant || this.ended || this.state.kind === "extending") return;
    if (this.secondsLeft() <= 0) {
      void this.end("expired", null);
      return;
    }
    this.render();
  }

  private secondsLeft(): number {
    return this.grant ? Math.max(0, Math.floor(this.grant.expires_at - this.now() / 1000)) : 0;
  }

  /** The save state: Saved only once the server accepted every edit. */
  saveState(): SaveState {
    const status = this.status();
    if (this.unsent.size === 0 && !status?.pending) return "saved";
    if (!status || status.state === "retrying" || status.state === "stopped") return "not_saved";
    return "saving";
  }

  /** Renders the ready state. `force` is for the end of an extension, the only time `extending` renders. */
  private render(force = false) {
    if (!this.grant || this.ended) return;
    if (this.state.kind === "extending" && !force) return;
    if (this.state.kind !== "ready" && this.state.kind !== "bootstrapping" && this.state.kind !== "extending") return;
    if (!this.booted) return;
    const status = this.status();
    const secondsLeft = this.secondsLeft();
    const disconnected = status?.state === "retrying" && classifyError(status.last_error) === "disconnected";
    this.set({
      kind: "ready", expiresAt: this.grant.expires_at, secondsLeft,
      warning: secondsLeft <= 300 ? 5 : secondsLeft <= 900 ? 15 : null,
      save: this.saveState(), connection: disconnected ? "disconnected" : "online",
      readOnly: this.grant.read_only, searchReady: this.indexReady, lastError: status?.last_error ?? null,
    });
  }

  /** Paths with edits the server has not accepted. */
  pending(): string[] {
    return [...this.unsent].sort();
  }

  /** The unsent edits as text, for "Copy changes" (it leaves the browser). */
  async changesText(): Promise<string> {
    const parts: string[] = [];
    for (const path of this.pending()) {
      const bytes = await this.store.readBytes(path).catch(() => null);
      parts.push(`--- ${path} ---\n${bytes ? new TextDecoder().decode(bytes) : "(deleted)"}`);
    }
    return parts.join("\n\n");
  }

  /** "Retry now" on the disconnected banner. */
  retryNow() {
    this.sync?.retryNow();
  }

  async search(query: string, criteria: SearchCriteria | null = null, cursor: string | null = null, recent: string[] = []): Promise<SearchPage> {
    const reading: Reading | null = this.indexReady && !this.indexing ? null
      : { done: Math.min(this.indexed, this.expected), total: this.expected };
    return this.index.ask("find", { request: searchRequest(query, criteria, cursor, recent), reading });
  }

  searchChoices(): Promise<SearchChoices> {
    return this.index.ask("choices", {});
  }

  /** A blob URL for an attachment, revoked when the session ends. */
  async objectUrl(path: string, type = "application/octet-stream"): Promise<string | null> {
    const alreadyOpen = this.opened.get(path);
    let size = alreadyOpen;
    if (size === undefined) {
      const lazySize = await this.client.call<number | null>({ op: "lazySize", path });
      if (lazySize !== null) {
        if (this.budget !== null && this.basePeak + this.openedBytes + lazySize > this.budget) {
          throw new AttachmentTooLargeError();
        }
        size = lazySize;
      }
    }
    const materialized = await this.client.call<{ ok: boolean; code?: string }>({ op: "materialize", path });
    if (!materialized.ok) return null;
    const bytes = await this.store.readBytes(path);
    if (!bytes) return null;
    if (alreadyOpen === undefined) {
      this.opened.set(path, size ?? bytes.length);
      this.openedBytes += size ?? bytes.length;
    }
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    this.urls.add(url);
    return url;
  }

  /** Revokes one URL from `objectUrl` now, rather than when the session ends. */
  releaseUrl(url: string) {
    if (this.urls.delete(url)) URL.revokeObjectURL(url);
  }

  /**
   * Ends the session from this tab. With unsent edits it refuses unless
   * `force` is set, so the host can ask first (design section 5).
   */
  async logout(force = false): Promise<{ ended: boolean; pending: string[] }> {
    const pending = this.pending();
    // An extension is in progress: the device it would revoke is changing.
    if (this.state.kind === "extending") return { ended: false, pending };
    if (pending.length > 0 && !force) return { ended: false, pending };
    this.sync?.stop();
    let revoked = false;
    try {
      revoked = (await this.client.call<{ revoked: boolean }>({ op: "logout" })).revoked;
    } catch {
      // The worker is gone; wipe anyway.
    }
    await this.wipe();
    this.set({ kind: "logged_out", revoked });
    return { ended: true, pending: [] };
  }

  /** "Discard and end" after an expiry or a remote removal with unsent edits. */
  async discard() {
    const kind = this.state.kind === "removed" ? "removed" : "expired";
    await this.wipe();
    this.set({ kind, pending: [] });
  }

  /**
   * The session is over (expired, removed, or the server refused it). Unsent
   * edits stay in memory until the user decides; otherwise wipe now.
   */
  private async end(kind: "expired" | "removed" | null, message: string | null) {
    if (this.ended) return;
    this.sync?.stop();
    window.clearInterval(this.timer);
    const pending = this.pending();
    if (kind === null) {
      await this.wipe();
      this.problem(startProblem(message ?? ""));
      return;
    }
    if (pending.length === 0) await this.wipe();
    else this.ended = true;
    this.set({ kind, pending });
  }

  /** Erases the vault, the keys, the index, and every blob URL. */
  async wipe() {
    this.ended = true;
    this.sync?.stop();
    this.sync = null;
    window.clearInterval(this.timer);
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.clear();
    try {
      await this.client.call({ op: "wipe" });
    } catch {
      // Already gone.
    }
    this.client.terminate();
    this.index.terminate();
    this.unsent.clear();
    this.indexQueue.clear();
    this.grant = null;
  }

  /** True while leaving the page would lose edits (for `beforeunload`). */
  hasUnsent(): boolean {
    return this.pending().length > 0 || this.saveState() !== "saved";
  }
}
