// The AI workspace's files in a browser vault: the same folders, names
// and trash as `Vault::*_ai_file*` in `crates/pkm-vault-fs`.
import { isAiFolder, isAiPath } from "../../../packages/ui/src/ai-files.ts";
import { RULES_FILE } from "../../../packages/ui/src/ai-rules.ts";
import type { AiFiles, CommandError } from "../../../packages/ui/src/host.ts";
import { trashMetaPath, trashMetaText, trashPathFor } from "../../../packages/ui/src/trash.ts";
import type { NoteStore } from "./storage.ts";

/** Largest AI file read or written, in bytes: `MAX_SETTINGS_BYTES` in `crates/pkm-sync`. */
const MAX_BYTES = 1024 * 1024;

const refused = (code: string, message: string): CommandError => ({ kind: "failed", code, message });

/** What a file says; null when it is too large or not text. */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.length > MAX_BYTES) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

export function aiFiles({ store, revision, hash, writable, onWrite }: {
  store: NoteStore; revision: (bytes: Uint8Array) => string;
  /** The same as `revision`, for bytes that are not text too: the core refuses those. */
  hash: (bytes: Uint8Array) => Promise<string>; writable: () => boolean; onWrite: () => void;
}): AiFiles {
  const check = (path: string) => { if (!isAiPath(path)) throw refused("invalid_path", "That is not one of the AI workspace's files."); };
  const change = (path: string) => {
    check(path);
    if (!writable()) throw refused("read_only", "This vault is read-only.");
  };
  const now = async (path: string) => {
    const bytes = await store.readBytes(path);
    return bytes === null ? null : revision(bytes);
  };
  return {
    async list(folder) {
      if (!isAiFolder(folder)) throw refused("invalid_path", "That is not one of the AI workspace's folders.");
      return (await store.list()).filter((path) => path.startsWith(`${folder}/`) && isAiPath(path)).sort();
    },
    // One file that is damaged, too large or unreadable must not hide the others.
    read: async (paths) => { paths.forEach(check); return Promise.all(paths.map(async (path) => {
      try {
        const bytes = await store.readBytes(path);
        const text = bytes && textOf(bytes);
        return bytes === null || text === null ? null : { text, revision: revision(bytes) };
      } catch { return null; }
    })); },
    async write(path, text, expected) {
      // The rules for every AI are an ordinary note: this only starts them.
      if (path !== RULES_FILE || expected !== null) check(path);
      if (!writable()) throw refused("read_only", "This vault is read-only.");
      const bytes = new TextEncoder().encode(text);
      if (bytes.length > MAX_BYTES) throw refused("too_large", "That is too large to save here. Nothing was changed.");
      try { await store.writeIf(path, bytes, expected); } catch (error) {
        const current = await now(path);
        if (current === expected) throw refused("storage_failed", `The browser could not save it. ${(error as Error)?.message ?? ""}`.trim());
        throw { kind: "conflict", current_revision: current ?? revision(new Uint8Array()) } satisfies CommandError;
      }
      onWrite();
      return revision(bytes);
    },
    async trash(path, expected) {
      change(path);
      const target = trashPathFor(path, await store.list());
      const bytes = await store.readBytes(path);
      const current = bytes === null ? null : await hash(bytes);
      // Without a revision only what nobody could read is removed: a text has to be seen first.
      if (current === null || (expected === null ? textOf(bytes!) !== null : current !== expected)) {
        throw { kind: "conflict", current_revision: current ?? revision(new Uint8Array()) } satisfies CommandError;
      }
      await store.renameIf(path, target, current);
      const meta = trashMetaPath(target);
      try { if (meta) await store.put(meta, new TextEncoder().encode(trashMetaText({ original_path: path, deleted_at_ms: Date.now() }))); }
      catch { /* it can still be put back by its name */ }
      onWrite();
      return target;
    },
  };
}
