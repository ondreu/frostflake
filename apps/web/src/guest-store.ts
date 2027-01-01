// The vault of a private session (docs/private-session.md), in this tab's
// memory and nowhere else. The other device's list of files comes first, and
// a file's bytes when it is needed. What is written here is sent in the order
// it was made, and counts as unsent until the other device has it on its disk.

import type { Core, EditResult } from "./core.ts";
import { checkPath, type ChangeEvent } from "./memory-store.ts";
import type { EditRequest, NoteStore, StoredNote } from "./storage.ts";

/** `first`: the note the link is about. */
export type GuestFile = { path: string; revision: string; size: number | null; first?: boolean };
/** What changed there. `host` is the device that says so. */
export type GuestNews = { host: string; whole: boolean; files: GuestFile[]; gone: string[] };
/** `Change` in crates/pkm-mesh/src/guest.rs. */
export type GuestChange =
  | { change: "write"; path: string; expected: string | null }
  | { change: "rename"; from: string; to: string; expected: string }
  | { change: "remove"; path: string; expected: string };
export type GuestReply =
  | { reply: "done"; revision: string | null }
  | { reply: "conflict"; current: string | null }
  | { reply: "refused"; why: "read_only" | "not_for_guests" | "too_large" | "failed" };

/** The other devices. A call that fails says `unreachable`, `over` or `too_large`. */
export interface GuestLink {
  read(path: string): Promise<{ revision: string; bytes: Uint8Array } | null>;
  /** How many of `paths` this answers, and those that are there. */
  load(paths: string[]): Promise<{ asked: number; files: { path: string; revision: string; bytes: Uint8Array }[] }>;
  change(change: GuestChange, bytes: Uint8Array): Promise<GuestReply>;
}

/** Whether what was written here is on another device. */
export type SaveState = "saved" | "saving" | "not_saved";
/** What the person should know of: a change of theirs did not go through as it was made. */
export type GuestNotice = {
  path: string;
  /** `differs` and `gone`: what was written here is on no device and waits in the tab to be copied. */
  what: "copy" | "kept" | "not_moved" | "differs" | "gone"; copy?: string;
};

const MIB = 1024 * 1024;
/** As in guest.rs. */
export const MAX_FILE_BYTES = 64 * MIB;
/** Notes read ahead for the search, the links and the tags, together. */
export const NOTES_BYTES = 256 * MIB;
/** Bytes held of files that were opened; the ones used longest ago go first. */
const KEPT_BYTES = 256 * MIB;
/** Paths in one question. */
const AT_A_TIME = 400;
/** The pause before a device that could not save something is asked again. */
const AGAIN_MS = 3_000;
/** Without an answer for this long, "Saving…" would be a promise nobody can keep. */
const SLOW_MS = 6_000;
/** A change that one device had this lately is made again on another that does not know of it. */
const REMEMBER_MS = 5 * 60_000;

type Entry = { revision: string; size: number; modified: number; bytes: Uint8Array | null };
type Op = {
  kind: "write" | "rename" | "remove";
  path: string;
  /** A rename's destination. */
  to?: string;
  /** What the other device should have before; null: nothing. */
  expected: string | null;
  /** After a write. */
  revision: string | null;
  bytes: Uint8Array | null;
  /** The bytes of `expected`, where they were read: what an edit elsewhere is merged with. */
  base: Uint8Array | null;
  /** It may have reached the other device, so it does not change any more. */
  sent: boolean;
};

const EMPTY = new Uint8Array();
const isNote = (path: string) => /\.md$/i.test(path);

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A failure in the form the app shows it. */
export function guestFailure(code: string, message: string) {
  return Object.assign(new Error(message), { kind: "failed" as const, code });
}

function notFound(path: string): Error {
  const error = new Error(`${path} does not exist`);
  error.name = "NotFoundError";
  return error;
}

const failureOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the settings of the devices are: not for a guest to change (`may_write` in guest.rs). */
export function guestMayWrite(path: string): boolean {
  const [first, ...rest] = path.split("/");
  if (/^\.frostflake\/(sync\.json|connections|agents|switches|devices)(\/|$)/i.test(path)) return false;
  return !first.startsWith(".") || !rest.length || /^\.(trash|frostflake)$/i.test(first);
}

export type GuestStoreOptions = {
  core: Core | null;
  /** The name of this browser, for a copy that is kept beside a note. */
  name: string;
  readOnly: () => boolean;
  /** A guest of some notes: only the text of files that are there can change. */
  textOnly?: () => boolean;
  /** The devices are somebody else's. */
  link?: boolean;
  /** Something about what is unsent changed. */
  onState?: () => void;
  onNotice?: (notice: GuestNotice) => void;
  now?: () => number;
  /** For checks: a lower limit for notes read ahead. */
  notesBytes?: number;
  /** For checks. */
  slowMs?: number;
};

export class GuestStore implements NoteStore {
  readonly kind = "memory" as const;
  readonly name = "private-session";
  /** The list came. */
  private listed = false;
  private entries = new Map<string, Entry>();
  /** The files as the other device has them, by its last word. */
  private theirs = new Map<string, GuestFile>();
  private host = "";
  private queue: Op[] = [];
  /** What was written here and can go nowhere: shown to the person, and kept until they have it. */
  private aside: { path: string; bytes: Uint8Array }[] = [];
  /** What the devices took, for another one that has not heard of it. */
  private taken: { op: Op; host: string; at: number }[] = [];
  private pumping = false;
  private wake = () => {};
  private trouble = false;
  private stopped = false;
  private halted = false;
  private clock = 0;
  private loading = new Map<string, Promise<void>>();
  private listeners = new Set<(event: ChangeEvent) => void>();
  private readonly now: () => number;
  private readonly link: GuestLink;
  private readonly options: GuestStoreOptions;

  constructor(link: GuestLink, options: GuestStoreOptions) {
    this.link = link;
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  onChange(listener: (event: ChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(path: string, kind: ChangeEvent["kind"]) {
    for (const listener of this.listeners) listener({ path, kind });
  }

  // --- what the other devices say -----------------------------------------

  get ready() { return this.listed; }

  /** The note a link is about; null for the whole notebook, and when it is gone. */
  first(): string | null {
    return this.main !== null && this.entries.has(this.main) ? this.main : null;
  }
  private main: string | null = null;

  hear(news: GuestNews) {
    const moved = this.host !== "" && news.host !== this.host;
    this.host = news.host;
    const touched = new Set<string>(news.gone);
    if (news.whole) {
      for (const path of this.theirs.keys()) touched.add(path);
      for (const path of this.entries.keys()) touched.add(path);
      this.theirs = new Map();
    }
    for (const path of news.gone) this.theirs.delete(path);
    for (const file of news.files) {
      this.theirs.set(file.path, file);
      if (file.first) this.main = file.path;
      touched.add(file.path);
    }
    if (moved && news.whole) this.tellAgain();
    for (const path of touched) this.follow(path);
    this.listed = true;
    this.wake();
  }

  /** The device that took a change went away before it told this one of it. */
  private tellAgain() {
    const recent = this.taken.filter(({ at, host }) => host !== this.host && this.now() - at < REMEMBER_MS);
    this.taken = this.taken.filter((one) => !recent.includes(one));
    // Each one stands on the one before it, so they are gone through as if made there.
    const there = new Map<string, string | null>();
    const now = (path: string) => (there.has(path) ? there.get(path)! : this.theirs.get(path)?.revision ?? null);
    const again: Op[] = [];
    for (const { op } of recent) {
      if (now(op.path) !== op.expected || (op.to && now(op.to) !== null)) continue;
      again.push(op);
      there.set(op.path, op.kind === "write" ? op.revision : null);
      if (op.to) there.set(op.to, op.revision);
    }
    // In their order, and before what was made since.
    this.queue.unshift(...again.map((op) => ({ ...op, sent: true })));
    if (again.length) void this.pump();
  }

  private waits(path: string) {
    return this.queue.some((op) => op.path === path || op.to === path);
  }

  /** Shows a file as the other device has it, unless a change made here waits. */
  private follow(path: string) {
    if (this.waits(path)) return;
    const file = this.theirs.get(path);
    const shown = this.entries.get(path);
    if (!file) {
      if (this.entries.delete(path)) this.emit(path, "remove");
    } else if (shown?.revision !== file.revision) {
      this.entries.set(path, { revision: file.revision, size: file.size ?? 0, modified: ++this.clock, bytes: null });
      this.emit(path, "write");
    }
  }

  /** Bytes that came for a file; not when it changed here meanwhile. */
  private arrived(path: string, revision: string, bytes: Uint8Array) {
    const entry = this.entries.get(path);
    if (!entry || entry.bytes || (this.waits(path) && entry.revision !== revision)) return;
    // It changed there since the list was made.
    if (entry.revision !== revision) { entry.revision = revision; entry.modified = ++this.clock; }
    entry.bytes = bytes;
    entry.size = bytes.length;
    this.shed();
  }

  /** Lets go of bytes that the other device has too, the oldest first. */
  private shed() {
    let held = 0;
    for (const { bytes } of this.entries.values()) held += bytes?.length ?? 0;
    if (held <= KEPT_BYTES) return;
    for (const [path, entry] of this.entries) {
      if (held <= KEPT_BYTES) return;
      if (!entry.bytes || this.waits(path)) continue;
      held -= entry.bytes.length;
      entry.bytes = null;
    }
  }

  // --- reading --------------------------------------------------------------

  async list() {
    return [...this.entries.keys()].sort();
  }

  async files() {
    return [...this.entries].map(([path, { size, modified }]) => ({ path, size, modified })).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async readBytes(path: string): Promise<Uint8Array | null> {
    const note = await this.held(checkPath(path));
    return note?.bytes.slice() ?? null;
  }

  async read(path: string): Promise<StoredNote> {
    const note = await this.held(checkPath(path));
    if (!note) throw notFound(path);
    return { path, bytes: note.bytes.slice(), revision: note.revision };
  }

  private async held(path: string): Promise<{ revision: string; bytes: Uint8Array } | null> {
    const entry = this.entries.get(path);
    if (!entry) return null;
    if (entry.bytes) return { revision: entry.revision, bytes: entry.bytes };
    if (entry.size > MAX_FILE_BYTES) throw tooLarge();
    // Moved here, and there not yet.
    const before = this.queue.find((op) => op.to === path)?.path;
    const ask = async () => await this.link.read(path) ?? (before ? await this.link.read(before) : null);
    const file = await ask().catch((error) => { throw this.shaped(error); });
    if (file) this.arrived(path, file.revision, file.bytes);
    // What was written here meanwhile is newer than what came.
    const now = this.entries.get(path);
    return now?.bytes ? { revision: now.revision, bytes: now.bytes } : file;
  }

  private shaped(error: unknown) {
    switch (failureOf(error)) {
      case "too_large": return tooLarge();
      case "over": return guestFailure("session_over", "The private session has ended.");
      case "unreachable": return guestFailure("unreachable", this.options.link
        ? "The owner cannot be reached right now. Try again in a while." : "None of your devices can be reached right now. Open Frostflake on one of them.");
      default: return error;
    }
  }

  /** Notes that are too many to read ahead: the search knows only their names. */
  leftOut = 0;
  private get limit() { return this.options.notesBytes ?? NOTES_BYTES; }

  /** Those of the notes that are read ahead, in the order of the list. */
  private within(): Set<string> {
    let bytes = 0;
    let out = 0;
    const within = new Set<string>();
    for (const [path, { size }] of this.entries) {
      if (!isNote(path)) continue;
      if (bytes + size > this.limit) { out += 1; continue; }
      bytes += size;
      within.add(path);
    }
    if (out !== this.leftOut) { this.leftOut = out; this.options.onState?.(); }
    return within;
  }

  /** Reads many notes with few questions. Null for one that is gone, or past the limit. */
  async readMany(paths: string[]): Promise<(StoredNote | null)[]> {
    const within = this.within();
    const wanted = paths.filter((path) => {
      const entry = this.entries.get(path);
      return entry && !entry.bytes && (within.has(path) || !isNote(path)) && entry.size <= MAX_FILE_BYTES;
    });
    await this.fetch(wanted);
    return paths.map((path) => {
      const entry = this.entries.get(path);
      return entry?.bytes ? { path, bytes: entry.bytes.slice(), revision: entry.revision } : null;
    });
  }

  private async fetch(paths: string[]) {
    const mine = paths.filter((path) => !this.loading.has(path));
    if (mine.length) {
      const run = this.fetchAll(mine).finally(() => { for (const path of mine) this.loading.delete(path); });
      // Every one who waits hears of a failure; here it is nobody's.
      run.catch(() => undefined);
      for (const path of mine) this.loading.set(path, run);
    }
    await Promise.all(new Set(paths.map((path) => this.loading.get(path))));
  }

  private async fetchAll(paths: string[]) {
    for (let at = 0; at < paths.length;) {
      const { asked, files } = await this.link.load(paths.slice(at, at + AT_A_TIME)).catch((error) => { throw this.shaped(error); });
      for (const { path, revision, bytes } of files) this.arrived(path, revision, bytes);
      at += Math.max(1, asked);
    }
  }

  // --- writing --------------------------------------------------------------

  private writable(...paths: string[]) {
    if (this.stopped) throw guestFailure("session_over", "The private session has ended.");
    if (this.options.readOnly()) throw guestFailure("read_only", "This private session only reads.");
    for (const path of paths) {
      if (!guestMayWrite(checkPath(path))) throw guestFailure("read_only", "A private session cannot change this setting.");
    }
  }

  /** The devices would refuse it too; here the person hears of it at once. */
  private notForGuests(path?: string) {
    if (!this.options.textOnly?.() || (path !== undefined && this.entries.has(path))) return;
    throw guestFailure("not_for_guests", "With this link you can only change the text of what is shared.");
  }

  private check(path: string, expected: string | null) {
    if ((this.entries.get(path)?.revision ?? null) !== expected) {
      throw new Error("The note changed since it was read; nothing was written.");
    }
  }

  async put(path: string, bytes: Uint8Array) {
    await this.write(path, bytes, undefined);
  }

  async writeIf(path: string, bytes: Uint8Array, expected: string | null) {
    await this.write(path, bytes, expected);
  }

  private async write(path: string, given: Uint8Array, expected: string | null | undefined) {
    this.writable(path);
    if (given.length > MAX_FILE_BYTES) throw tooLarge();
    const bytes = given.slice();
    const revision = await sha256(bytes);
    // From here on nothing waits, so the check and the write are one step.
    this.writable(path);
    this.notForGuests(path);
    const before = this.entries.get(path);
    if (expected !== undefined) this.check(path, expected);
    if (before?.revision === revision) return;
    this.entries.delete(path);
    this.entries.set(path, { revision, size: bytes.length, modified: ++this.clock, bytes });
    const last = this.queue.filter((op) => op.path === path || op.to === path).at(-1);
    if (last?.kind === "write" && last.path === path && !last.sent) Object.assign(last, { bytes, revision });
    else this.queue.push({ kind: "write", path, expected: before?.revision ?? null, revision, bytes, base: before?.bytes ?? null, sent: false });
    this.emit(path, "write");
    void this.pump();
  }

  async remove(path: string) {
    const entry = this.entries.get(checkPath(path));
    if (!entry) throw notFound(path);
    await this.removeIf(path, entry.revision);
  }

  async removeIf(path: string, expected: string) {
    this.writable(path);
    this.notForGuests();
    this.check(path, expected);
    const { bytes } = this.entries.get(path)!;
    this.entries.delete(path);
    this.queue.push({ kind: "remove", path, expected, revision: null, bytes: null, base: bytes, sent: false });
    this.emit(path, "remove");
    void this.pump();
  }

  async renameIf(from: string, to: string, expected: string) {
    this.writable(from, to);
    this.notForGuests();
    this.check(from, expected);
    this.check(to, null);
    // Links in notes that were not read would go on naming the old place.
    this.within();
    if (this.leftOut && isNote(from) && ![from, to].some((path) => path.startsWith("."))) {
      throw guestFailure("too_large", "This notebook is too large to move notes in a private session: links to them could break. Move it on one of your devices.");
    }
    const entry = this.entries.get(from)!;
    this.entries.delete(from);
    this.entries.set(to, { ...entry, modified: ++this.clock });
    this.queue.push({ kind: "rename", path: from, to, expected, revision: expected, bytes: null, base: entry.bytes, sent: false });
    this.emit(from, "remove");
    this.emit(to, "write");
    void this.pump();
  }

  async edit(request: EditRequest): Promise<EditResult> {
    if (!this.options.core) throw new Error("This store has no core to apply edits.");
    const current = await this.read(request.path);
    const result = this.options.core.applyPatches(current.bytes, request.expectedRevision, request.patches);
    if (result.ok) await this.writeIf(request.path, result.bytes, current.revision);
    return result;
  }

  // --- sending --------------------------------------------------------------

  /** Files with a change that no other device has. */
  pending(): string[] {
    return [...new Set([...this.queue.map((op) => op.to ?? op.path), ...this.aside.map(({ path }) => path)])].sort();
  }

  saveState(): SaveState {
    if (this.aside.length) return "not_saved";
    return !this.queue.length ? "saved" : this.trouble || this.halted ? "not_saved" : "saving";
  }

  /** What is unsent, as text for the clipboard. */
  changesText(): string {
    const words = (bytes: Uint8Array) => { try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return "(not text)"; } };
    const waiting = [...new Set(this.queue.map((op) => op.to ?? op.path))].sort();
    return [...this.aside.map(({ path, bytes }) => `--- ${path} ---\n${words(bytes)}`), ...waiting.map((path) => {
      const bytes = this.entries.get(path)?.bytes;
      const moved = this.queue.find((op) => op.to === path);
      const head = moved ? `--- ${moved.path} → ${path} ---` : `--- ${path} ---`;
      if (!this.entries.has(path)) return `${head}\n(deleted)`;
      if (!bytes) return head;
      return `${head}\n${words(bytes)}`;
    })].join("\n\n");
  }

  /** The person has the text of `changesText`: what could go nowhere need not wait any more. */
  copied() {
    for (const { bytes } of this.aside) bytes.fill(0);
    this.aside = [];
    this.options.onState?.();
  }

  /** The way to a device changed: what waits is tried now. */
  retry() { this.wake(); }

  /** Nothing is sent any more. */
  halt() {
    this.halted = true;
    this.wake();
    this.options.onState?.();
  }

  /** Nor written. What is unsent stays until `wipe`. */
  stop() {
    this.halted = this.stopped = true;
    this.wake();
    this.options.onState?.();
  }

  wipe() {
    this.halted = this.stopped = true;
    for (const { bytes } of this.entries.values()) bytes?.fill(0);
    for (const { bytes, base } of [...this.queue, ...this.taken.map(({ op }) => op)]) { bytes?.fill(0); base?.fill(0); }
    this.entries.clear();
    this.theirs.clear();
    this.copied();
    this.queue = [];
    this.taken = [];
    this.listeners.clear();
    this.wake();
  }

  private pause(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => { clearTimeout(timer); resolve(); };
    });
  }

  private setTrouble(trouble: boolean) {
    if (trouble === this.trouble) return;
    this.trouble = trouble;
    this.options.onState?.();
  }

  /** Sends one change after the other. */
  private async pump() {
    this.options.onState?.();
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.halted) {
        const op = this.queue[0];
        op.sent = true;
        const host = this.host;
        let done = false;
        const slow = setTimeout(() => this.setTrouble(true), this.options.slowMs ?? SLOW_MS);
        try {
          done = await this.send(op, host);
        } catch (error) {
          if (failureOf(error) === "over") { this.halt(); return; }
        } finally {
          clearTimeout(slow);
        }
        if (this.halted) return;
        this.setTrouble(!done);
        if (!done) await this.pause(AGAIN_MS);
        else this.options.onState?.();
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Whether it is dealt with; else it is asked again. */
  private async send(op: Op, host: string): Promise<boolean> {
    const change: GuestChange = op.kind === "write" ? { change: "write", path: op.path, expected: op.expected }
      : op.kind === "rename" ? { change: "rename", from: op.path, to: op.to!, expected: op.expected! }
      : { change: "remove", path: op.path, expected: op.expected! };
    const reply = await this.link.change(change, op.bytes ?? EMPTY);
    if (reply.reply === "done") {
      this.theirs.delete(op.path);
      if (op.revision) this.theirs.set(op.to ?? op.path, { path: op.to ?? op.path, revision: op.revision, size: op.bytes?.length ?? this.entries.get(op.to ?? op.path)?.size ?? null });
      this.taken = this.taken.filter(({ at }) => this.now() - at < REMEMBER_MS);
      this.taken.push({ op, host, at: this.now() });
      this.dealt(op);
      return true;
    }
    if (reply.reply === "refused" && reply.why === "not_for_guests" && this.options.textOnly?.()) {
      // The file was deleted, or is not shared any more.
      this.theirs.delete(op.path);
      this.putAside(op, "gone");
      return true;
    }
    if (reply.reply !== "conflict") return false;
    await this.differs(op);
    return true;
  }

  /** The words of a change that can go nowhere stay with the person, and the file is shown as it is there. */
  private putAside(op: Op, what: "differs" | "gone") {
    const later = this.queue.filter((other) => other.path === op.path);
    const { bytes } = later.at(-1) ?? op;
    this.queue = this.queue.filter((other) => !later.includes(other));
    if (bytes) this.aside.push({ path: op.path, bytes: bytes.slice() });
    this.follow(op.path);
    this.options.onNotice?.({ path: op.path, what });
  }

  /** The change is off the list, and its files are shown as they are there. */
  private dealt(op: Op) {
    this.queue = this.queue.filter((other) => other !== op);
    this.follow(op.path);
    if (op.to) this.follow(op.to);
  }

  /** The file is not as it was when the change was made here: neither side's words may be lost. */
  private async differs(op: Op) {
    const there = await this.link.read(op.path);
    if (there) this.theirs.set(op.path, { path: op.path, revision: there.revision, size: there.bytes.length });
    else this.theirs.delete(op.path);
    if (op.kind === "remove") {
      // Changed there: the change stays.
      this.dealt(op);
      if (there) this.options.onNotice?.({ path: op.path, what: "kept" });
      return;
    }
    if (op.kind === "rename") {
      if (there && there.revision !== op.expected && !this.theirs.has(op.to!)) {
        Object.assign(op, { expected: there.revision, revision: there.revision });
        const entry = this.entries.get(op.to!);
        // Moved with the words it has there, unless it was written to here since.
        if (entry && !this.queue.some((other) => other !== op && other.path === op.to)) {
          Object.assign(entry, { revision: there.revision, bytes: there.bytes, size: there.bytes.length, modified: ++this.clock });
          this.emit(op.to!, "write");
        }
        return;
      }
      this.dealt(op);
      this.options.onNotice?.({ path: op.path, what: "not_moved" });
      return;
    }
    if (!there && this.options.textOnly?.()) { this.putAside(op, "gone"); return; }
    if (!there) {
      // Deleted or moved there: what was written here is kept.
      Object.assign(op, { expected: null, base: null });
      return;
    }
    const merged = this.merge(op, there.bytes);
    if (merged) {
      const revision = await sha256(merged);
      const newest = !this.queue.some((other) => other !== op && (other.path === op.path || other.to === op.path));
      Object.assign(op, { expected: there.revision, base: there.bytes, bytes: merged, revision });
      if (newest) {
        this.entries.set(op.path, { revision, size: merged.length, modified: ++this.clock, bytes: merged });
        this.emit(op.path, "write");
      }
      return;
    }
    if (this.options.textOnly?.()) { this.putAside(op, "differs"); return; }
    const copy = this.copyName(op.path);
    this.queue.splice(this.queue.indexOf(op), 1, { ...op, path: copy, expected: null, base: null });
    this.entries.set(copy, { revision: op.revision!, size: op.bytes!.length, modified: ++this.clock, bytes: op.bytes });
    this.emit(copy, "write");
    this.follow(op.path);
    this.options.onNotice?.({ path: op.path, what: "copy", copy });
  }

  private merge(op: Op, theirs: Uint8Array): Uint8Array | null {
    if (!op.base || !op.bytes || !this.options.core || !/\.(md|txt)$/i.test(op.path)) return null;
    try {
      const [base, ours, there] = [op.base, op.bytes, theirs].map((bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
      const merged = this.options.core.mergeNotes(base, ours, there);
      return merged.clean ? new TextEncoder().encode(merged.text) : null;
    } catch {
      return null;
    }
  }

  /** The name the app knows as a second version of the note (`conflict_origin`). */
  private copyName(path: string): string {
    const slash = path.lastIndexOf("/") + 1;
    const dot = path.lastIndexOf(".");
    const [stem, extension] = dot > slash ? [path.slice(0, dot), path.slice(dot)] : [path, ""];
    const date = new Date(this.now());
    const two = (value: number) => String(value).padStart(2, "0");
    const when = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}.${two(date.getMinutes())}`;
    const label = this.options.name.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "Private session";
    for (let number = 1; ; number++) {
      const copy = `${stem} (conflict, ${label} ${when}${number > 1 ? ` ${number}` : ""})${extension}`;
      if (!this.entries.has(copy) && !this.theirs.has(copy)) return copy;
    }
  }
}

const tooLarge = () => guestFailure("too_large", "This file is larger than 64 MB, so it cannot be opened in a private session.");
