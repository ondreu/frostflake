// The AI workspace's files in a browser vault: the same three folders, names
// and trash as `Vault::*_ai_file*` in `crates/pkm-vault-fs`.
import { isAiFolder, isAiPath } from "../../../packages/ui/src/ai-files.ts";
import type { AiFiles, CommandError } from "../../../packages/ui/src/host.ts";
import { trashMetaPath, trashMetaText, trashPathFor } from "../../../packages/ui/src/trash.ts";
import type { NoteStore } from "./storage.ts";

const refused = (code: string, message: string): CommandError => ({ kind: "failed", code, message });

export function aiFiles({ store, revision, writable, onWrite }: {
  store: NoteStore; revision: (bytes: Uint8Array) => string; writable: () => boolean; onWrite: () => void;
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
    read: (paths) => Promise.all(paths.map(async (path) => {
      check(path);
      const bytes = await store.readBytes(path);
      if (bytes === null) return null;
      try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), revision: revision(bytes) }; }
      catch { return null; }
    })),
    async write(path, text, expected) {
      change(path);
      const bytes = new TextEncoder().encode(text);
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
      const current = await now(path);
      if (current !== expected) throw { kind: "conflict", current_revision: current ?? revision(new Uint8Array()) } satisfies CommandError;
      await store.renameIf(path, target, expected);
      const meta = trashMetaPath(target);
      try { if (meta) await store.put(meta, new TextEncoder().encode(trashMetaText({ original_path: path, deleted_at_ms: Date.now() }))); }
      catch { /* it can still be put back by its name */ }
      onWrite();
      return target;
    },
  };
}
