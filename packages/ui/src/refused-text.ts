// Text the editor would not write (save-guard.ts), kept until the user has
// copied or dismissed it. It has a place of its own in the host's draft store,
// under the note it was typed in: no draft, no save and no reopening of the
// note takes it for something to write. The synchronous copy is there before
// anything is awaited, and goes once the store has the text.
import { clearCloseDraft, nextDraftStamp, putCloseDraft, readCloseDraft, type NoteDraft } from "./draft-store.ts";

/** What one refusal left; the same id again is the same refusal with more typed. */
export type RefusedPart = { id: string; text: string };

type Store = {
  putDraft?(draft: NoteDraft): Promise<void>;
  getDraft?(path: string): Promise<NoteDraft | null>;
  clearDraft?(path: string, clearedAt?: number): Promise<void>;
};

/** Key of the refused text of a note in the draft store; NUL cannot occur in a path. */
export const refusedTextKey = (notePath: string): string => `${notePath}\u0000refused`;

const NONE: readonly RefusedPart[] = [];

function partsOf(draft: NoteDraft | null | undefined): RefusedPart[] {
  if (!draft) return [];
  try {
    const parts = JSON.parse(draft.text) as RefusedPart[];
    if (Array.isArray(parts) && parts.every((part) => typeof part?.id === "string" && typeof part.text === "string")) return parts;
  } catch { /* Shown as it is. */ }
  return [{ id: "unread", text: draft.text }];
}

const withPart = (parts: readonly RefusedPart[], part: RefusedPart): RefusedPart[] =>
  parts.some(({ id }) => id === part.id) ? parts.map((each) => each.id === part.id ? part : each) : [...parts, part];

export class RefusedTexts {
  private shown = new Map<string, readonly RefusedPart[]>();
  /** Parts that no persistent place has as they are now. */
  private unstored = new Map<string, string>();
  /** Copied or dismissed: a write or read still on its way does not bring them back. */
  private answered = new Set<string>();
  private listeners = new Set<() => void>();
  private chain: Promise<unknown> = Promise.resolve();
  private count = 0;
  private readonly store: Store;
  private readonly vaultKey: string | undefined;

  constructor(store: Store, vaultKey?: string) {
    this.store = store;
    this.vaultKey = vaultKey;
  }

  of(path: string): readonly RefusedPart[] { return this.shown.get(path) ?? NONE; }

  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  newId(): string { return `${Date.now().toString(36)}-${(this.count += 1)}-${Math.random().toString(36).slice(2, 8)}`; }

  /** Whether the user has answered for a part: what is typed after that needs one of its own. */
  isAnswered(id: string): boolean { return this.answered.has(id); }

  /** Whether leaving the page would lose some of it. */
  hasUnstored(): boolean { return this.unstored.size > 0; }

  /** Resolves when every write so far has settled. */
  settled(): Promise<unknown> { return this.chain; }

  /** Keeps a part; the synchronous copy is written before this returns. */
  keep(path: string, part: RefusedPart): void {
    if (this.answered.has(part.id)) return;
    if (this.of(path).some(({ id, text }) => id === part.id && text === part.text)) return;
    this.show(path, withPart(this.of(path), part));
    if (this.putCopy(path, withPart(this.copy(path), part))) this.unstored.delete(part.id);
    else this.unstored.set(part.id, path);
    this.later(() => this.putParts(path, [part]));
  }

  /** The user has it, or does not want it: the stores let go. A copied one stays in sight until it is dismissed. */
  answer(path: string, ids: readonly string[], stay = false): void {
    const left = (parts: readonly RefusedPart[]) => parts.filter(({ id }) => !ids.includes(id));
    for (const id of ids) { this.answered.add(id); this.unstored.delete(id); }
    if (!stay) this.show(path, left(this.of(path)));
    this.putCopy(path, left(this.copy(path)));
    this.later(async () => {
      const key = refusedTextKey(path);
      const held = partsOf(await this.store.getDraft?.(key));
      const rest = left(held);
      if (rest.length === held.length) return;
      if (rest.length) await this.store.putDraft?.(this.record(path, rest));
      else await this.store.clearDraft?.(key);
    });
  }

  /** Brings in what an earlier session, or another tab, left for the note. */
  load(path: string): Promise<void> {
    return this.later(async () => {
      const held = partsOf(await this.store.getDraft?.(refusedTextKey(path)).catch(() => null));
      const found = this.copy(path).reduce(withPart, held).filter(({ id }) => !this.answered.has(id));
      const missing = found.filter(({ id }) => !this.of(path).some((part) => part.id === id));
      if (missing.length) this.show(path, [...missing, ...this.of(path)]);
    });
  }

  /** The note has another path: its text goes along. */
  move(from: string, to: string): void {
    if (from === to) return;
    const here = this.of(from);
    if (here.length) {
      this.show(to, here.reduce(withPart, [...this.of(to)]));
      this.show(from, []);
    }
    for (const [id, path] of this.unstored) if (path === from) this.unstored.set(id, to);
    const copy = this.copy(from);
    if (copy.length && this.putCopy(to, copy.reduce(withPart, this.copy(to)))) this.putCopy(from, []);
    this.later(async () => {
      const key = refusedTextKey(from);
      const held = partsOf(await this.store.getDraft?.(key)).filter(({ id }) => !this.answered.has(id));
      if (!held.length) return;
      await this.putParts(to, held);
      await this.store.clearDraft?.(key);
    });
  }

  private show(path: string, parts: readonly RefusedPart[]): void {
    if (parts.length) this.shown.set(path, parts); else this.shown.delete(path);
    for (const listener of [...this.listeners]) listener();
  }

  private record(path: string, parts: readonly RefusedPart[]): NoteDraft {
    return { path: refusedTextKey(path), baseRevision: "", baseText: "", text: JSON.stringify(parts), time: nextDraftStamp() };
  }

  private copy(path: string): RefusedPart[] { return partsOf(readCloseDraft(refusedTextKey(path), this.vaultKey)); }

  private putCopy(path: string, parts: readonly RefusedPart[]): boolean {
    if (parts.length) return putCloseDraft(this.record(path, parts), this.vaultKey);
    clearCloseDraft(refusedTextKey(path), this.vaultKey);
    return true;
  }

  /** Adds parts to what the store holds. A store that cannot be read is not written over. */
  private async putParts(path: string, parts: readonly RefusedPart[]): Promise<void> {
    const { store } = this;
    if (!store.putDraft || !store.getDraft) return;
    const now = parts.filter(({ id }) => !this.answered.has(id));
    if (!now.length) return;
    const held = partsOf(await store.getDraft(refusedTextKey(path)));
    await store.putDraft(this.record(path, now.reduce(withPart, held)));
    const same = ({ id, text }: RefusedPart) => now.some((part) => part.id === id && part.text === text);
    for (const part of this.of(path)) if (same(part)) this.unstored.delete(part.id);
    const copy = this.copy(path);
    if (copy.some(same)) this.putCopy(path, copy.filter((part) => !same(part)));
  }

  private later(job: () => Promise<void>): Promise<void> {
    const run = this.chain.then(job).catch(() => {
      // The synchronous copy stays; without one, hasUnstored() makes the page ask before it goes.
    });
    this.chain = run;
    return run;
  }
}

const opened = new WeakMap<object, Map<string, RefusedTexts>>();

/** The one keeper of a vault's refused texts: every editor of the page sees the same. */
export function refusedTexts(host: Store, vaultKey?: string): RefusedTexts {
  const vaults = opened.get(host) ?? new Map<string, RefusedTexts>();
  opened.set(host, vaults);
  const found = vaults.get(vaultKey ?? "") ?? new RefusedTexts(host, vaultKey);
  vaults.set(vaultKey ?? "", found);
  return found;
}
