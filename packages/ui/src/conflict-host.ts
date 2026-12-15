// Shared host glue for the conflict resolver: a private working-copy record
// (never a vault file) and an ExitHost adapter over the existing note APIs.
// No WASM changes: merges and byte-preserving writes use exported primitives.

import {
  applyExit, planExit,
  type ConflictCause, type ConflictExit, type ExitHost,
} from "./conflict-exits";
import { wholeNotePatches } from "./units";
import type { NoteHost, PendingConflict } from "./host";

type Working = { source: string; revision: string };
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const fallback = new Map<string, string>();
const fallbackStorage: StorageLike = {
  get length() { return fallback.size; },
  key(index) { return [...fallback.keys()][index] ?? null; },
  getItem(key) { return fallback.get(key) ?? null; },
  setItem(key, value) { fallback.set(key, value); },
  removeItem(key) { fallback.delete(key); },
};

function storage(): StorageLike {
  try {
    return globalThis.localStorage ?? fallbackStorage;
  } catch {
    return fallbackStorage;
  }
}

/** A working revision is app data keyed by vault and path, not a vault file. */
export function workingStore(vaultKey: string) {
  const key = (path: string) => `frostflake.conflict.working.${vaultKey}.${path}`;
  return {
    get(path: string): Working | null {
      const raw = storage().getItem(key(path));
      if (!raw) return null;
      try {
        const value = JSON.parse(raw) as Working;
        return typeof value.source === "string" && typeof value.revision === "string" ? value : null;
      } catch {
        return null;
      }
    },
    set(path: string, value: Working) { storage().setItem(key(path), JSON.stringify(value)); },
    clear(path: string) { storage().removeItem(key(path)); },
  };
}

function snapshotStorage() {
  const key = (token: string) => `frostflake.conflict.snapshot.${token}`;
  return {
    put(token: string, value: { path: string; source: string | null; revision: string }) {
      storage().setItem(key(token), JSON.stringify(value));
    },
    get(token: string): { path: string; source: string | null; revision: string } | null {
      const raw = storage().getItem(key(token));
      if (!raw) return null;
      try { return JSON.parse(raw) as { path: string; source: string | null; revision: string }; }
      catch { return null; }
    },
    tokens(): string[] {
      const store = storage();
      const out: string[] = [];
      for (let index = 0; index < store.length; index += 1) {
        const name = store.key(index);
        if (name?.startsWith("frostflake.conflict.snapshot.")) out.push(name.slice("frostflake.conflict.snapshot.".length));
      }
      return out;
    },
  };
}

/** The record's three texts plus any revision typed while the banner was up. */
export function exitCause(record: PendingConflict, working: Working | null): ConflictCause {
  return {
    path: record.path,
    base: record.base ?? null,
    mine: record.shown ?? null,
    theirs: record.other ?? null,
    working: working?.source ?? record.shown ?? null,
    binary: record.binary,
  };
}

/** Adapts the normal note host to the tiny ExitHost surface. */
export function exitHost(host: NoteHost): ExitHost {
  const snapshots = snapshotStorage();
  return {
    async read(path) {
      const note = await host.readNote(path);
      return { source: note.source, revision: note.revision };
    },
    async has(path) {
      try { await host.readNote(path); return true; } catch { return false; }
    },
    async snapshot(path) {
      const note = await host.readNote(path);
      const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      // Keep the exact bytes where they fit; large notes are restored from
      // history via their revision instead.
      snapshots.put(token, {
        path, revision: note.revision,
        source: note.source.length <= 500_000 ? note.source : null,
      });
      return token;
    },
    async snapshots() {
      return snapshots.tokens().flatMap((token) => {
        const row = snapshots.get(token);
        return row ? [{ token, path: row.path, source: row.source ?? "", revision: row.revision }] : [];
      });
    },
    async write(path, source, expectedRevision) {
      const current = await host.readNote(path);
      return host.editNote({ path, revision: expectedRevision, patches: wholeNotePatches(current.source, source) });
    },
    async create(path, source) {
      const slash = path.lastIndexOf("/");
      const folder = slash < 0 ? "" : path.slice(0, slash);
      const name = slash < 0 ? path : path.slice(slash + 1);
      const title = name.replace(/\.md$/i, "");
      await host.createNote!({ title, folder, body: source });
    },
    async restore(path, source, revision) {
      if (source) {
        const current = await host.readNote(path);
        const patches = wholeNotePatches(current.source, source);
        if (patches.length) await host.editNote({ path, revision: current.revision, patches });
      } else if (host.restoreNoteVersion) {
        await host.restoreNoteVersion(path, revision);
      }
    },
  };
}

/**
 * Applies one exit: at most one revision-checked note write, a private
 * snapshot of the replaced bytes, then the sync record is cleared unless the
 * exit was Later. A stale revision throws before any write.
 */
export async function runConflictExit(
  host: NoteHost,
  record: PendingConflict,
  exit: ConflictExit,
  merged: string | null,
  vaultKey: string,
  taken: string[],
): Promise<{ ok: boolean; cleared: boolean; snapshotToken: string; siblingPath: string | null }> {
  const working = workingStore(vaultKey);
  const cause = exitCause(record, working.get(record.path));
  const current = await host.readNote(record.path);
  const plan = planExit(cause, exit, merged, current.revision, taken);
  const receipt = await applyExit(exitHost(host), plan);
  if (receipt.cleared) {
    working.clear(record.path);
    if (host.resolvePendingConflict) await host.resolvePendingConflict(record.path, "keep_shown");
  }
  return {
    ok: true, cleared: receipt.cleared, snapshotToken: receipt.snapshotToken,
    siblingPath: plan.siblingPath,
  };
}
