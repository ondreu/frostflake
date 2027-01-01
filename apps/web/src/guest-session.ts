// A private session as its page sees it (docs/private-session.md): the worker
// that asks the other devices, the vault in memory, and how it all stands.

import type { Core } from "./core.ts";
import { GuestStore, MAX_FILE_BYTES, type GuestLink, type GuestNews, type GuestNotice, type GuestReply, type SaveState } from "./guest-store.ts";
import type { GuestEvent, GuestRequest, GuestStatus } from "./guest-types.ts";

export type GuestView =
  | Exclude<GuestStatus, { state: "open" | "over" }>
  /** Let in; the list of files is on its way. */
  | { state: "opening"; notebook: string; alone: boolean; link: boolean }
  | {
    state: "ready"; notebook: string; /** When it ends, in milliseconds. */ until: number; readOnly: boolean;
    device: string | null; alone: boolean; offline: boolean; save: SaveState; pending: number; leftOut: number;
    link: boolean; /** It changes only the text of some notes. */ notes: boolean;
  }
  /** `sent`: every device that was reached knows it. */
  | { state: "over"; why: "ended" | "expired" | "unknown" | "crashed"; here: boolean; pending: string[] };

export class GuestSession {
  readonly store: GuestStore;
  private worker: Worker | null;
  private next = 0;
  private waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  private status: GuestStatus = { state: "preparing", relays: [] };
  private view: GuestView = { state: "preparing", relays: [] };
  private listeners = new Set<() => void>();
  private noticeListeners = new Set<(notice: GuestNotice) => void>();
  private urls = new Map<string, string>();
  private until = 0;
  private readOnly = true;
  private textOnly = true;
  private ending = false;
  private closed = false;
  private over: Extract<GuestView, { state: "over" }> | null = null;

  constructor(core: Core, private readonly name: string, /** Has the open editors hand over what is typed. */ private readonly collect: () => Promise<unknown>, notesBytes?: number,
    /** What stands behind the `#` of a link's address. It is a secret: in this tab's memory alone. */ private readonly address?: string) {
    if (address !== undefined) { this.status = { state: "looking", alone: false, relay: "connecting" }; this.view = this.status; }
    this.worker = new Worker(new URL("./guest-worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }: MessageEvent<GuestEvent>) => this.hear(data);
    this.worker.onerror = () => this.hear({ crashed: true });
    const link: GuestLink = {
      read: (path) => this.call(["read", path]),
      load: (paths) => this.call(["load", paths]),
      change: (change, bytes) => this.call<GuestReply>(["change", JSON.stringify(change), bytes]),
    };
    this.store = new GuestStore(link, {
      core, name, notesBytes,
      readOnly: () => this.readOnly,
      textOnly: () => this.textOnly,
      link: address !== undefined,
      onState: () => this.changed(),
      onNotice: (notice) => { for (const listener of this.noticeListeners) listener(notice); },
    });
  }

  start() {
    const { address } = this;
    void this.call(address === undefined ? ["show", this.name] : ["follow", this.name, address]).catch((error: Error) => {
      if (error.message === "no_link") this.hear({ status: { state: "failed", problem: "broken" } });
      else this.hear({ crashed: true });
    });
  }

  /** A try at the link's password. It goes to one of the devices and is not kept. */
  password(text: string) { void this.call(["password", text]).catch(() => undefined); }

  current = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  onNotice(listener: (notice: GuestNotice) => void) {
    this.noticeListeners.add(listener);
    return () => { this.noticeListeners.delete(listener); };
  }

  /** For the checks. */
  ask = (request: GuestRequest) => this.call<unknown>(request);

  private call<T = void>(request: GuestRequest): Promise<T> {
    const { worker } = this;
    if (!worker) return Promise.reject(new Error("over"));
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve: resolve as (value: never) => void, reject });
      worker.postMessage({ id, request });
    });
  }

  private hear(event: GuestEvent) {
    if ("id" in event) {
      const call = this.waiting.get(event.id);
      this.waiting.delete(event.id);
      if ("error" in event) call?.reject(new Error(event.error));
      else call?.resolve(event.value as never);
    } else if ("news" in event) {
      this.store.hear(event.news as GuestNews);
      this.changed();
    } else if ("crashed" in event) void this.close("crashed");
    else {
      const before = this.status;
      this.status = event.status;
      if (event.status.state === "open") {
        this.readOnly = event.status.read_only;
        this.textOnly = event.status.notes;
        // Seconds are coarse: the end moves only when it really did.
        const until = Date.now() + event.status.left * 1000;
        if (Math.abs(until - this.until) > 2500) this.until = until;
        if (event.status.device && (before.state !== "open" || before.device !== event.status.device)) this.store.retry();
      }
      if (event.status.state === "over") void this.close(event.status.why);
      else this.changed();
    }
  }

  private changed() {
    const next = this.over ?? this.look();
    if (JSON.stringify(next) === JSON.stringify(this.view)) return;
    this.view = next;
    for (const listener of this.listeners) listener();
  }

  private look(): GuestView {
    const { status, store } = this;
    // The editors stay on the screen until they have handed over their last words.
    if (status.state === "over") return this.view;
    if (status.state !== "open") return status;
    if (!store.ready) return { state: "opening", notebook: status.notebook, alone: status.alone, link: status.link };
    return {
      state: "ready", notebook: status.notebook, until: this.until, readOnly: status.read_only,
      device: status.device, alone: status.alone, offline: status.relay !== "connected",
      save: store.saveState(), pending: store.pending().length, leftOut: store.leftOut,
      link: status.link, notes: status.notes,
    };
  }

  /** The browser has a network again, or the page is on the screen again. */
  online() {
    void this.call(["online"]).catch(() => undefined);
    this.store.retry();
  }

  /** Something is on no other device. */
  hasUnsent = () => this.store.pending().length > 0;

  /** Ends it here and on the devices. What is unsent has to be asked about before. */
  async end() {
    this.ending = true;
    await this.call(["end"]).catch(() => undefined);
    await this.close("ended");
    this.discard();
  }

  /** Nothing more comes or goes. What is unsent stays until the person decides. */
  private async close(why: Extract<GuestView, { state: "over" }>["why"]) {
    if (this.closed) return;
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const call of this.waiting.values()) call.reject(new Error("over"));
    this.waiting.clear();
    this.store.halt();
    // The last words are still in the editor; they are shown as unsent, not lost.
    if (!this.ending) await Promise.race([this.collect().catch(() => undefined), new Promise((next) => setTimeout(next, 5000))]);
    this.store.stop();
    this.over = { state: "over", why, here: this.ending, pending: this.store.pending() };
    if (!this.over.pending.length) this.wipe();
    this.changed();
  }

  /** Gives up what is unsent, and the last of the vault with it. */
  discard() {
    this.wipe();
    if (this.over) this.over = { ...this.over, pending: [] };
    this.changed();
  }

  private wipe() {
    for (const url of this.urls.keys()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.store.wipe();
  }

  /** The page goes away: nothing of the vault may come back with it. */
  leave() {
    this.worker?.terminate();
    this.worker = null;
    this.wipe();
  }

  async objectUrl(path: string, type = "application/octet-stream"): Promise<string | null> {
    const bytes = await this.store.readBytes(path);
    if (!bytes || bytes.length > MAX_FILE_BYTES) return null;
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    this.urls.set(url, path);
    return url;
  }

  releaseUrl(url: string) {
    if (this.urls.delete(url)) URL.revokeObjectURL(url);
  }
}
