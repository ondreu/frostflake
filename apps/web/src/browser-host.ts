import { folderPage, type CommandError, type NoteHost, type Snapshot } from "../../../packages/ui/src/host.ts";
import type { Core } from "./core.ts";
import type { NoteStore } from "./storage.ts";

const messages = {
  invalid_range: "The selection must start and end at character boundaries.",
  invalid_utf8: "The note is not valid UTF-8.",
  invalid_revision: "The revision is malformed.",
};

function failed(code: string, message: string): CommandError {
  return { kind: "failed", code, message };
}

function describe(error: unknown) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function snapshot(path: string, bytes: Uint8Array, revision: string): Snapshot {
  // Keep the BOM in the source so byte offsets match the stored note.
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return { path, source, revision };
}

/** A note host backed by browser storage and the shared core compiled to WebAssembly. */
export function browserHost(core: Core, store: NoteStore, onWrite: () => void = () => {}): NoteHost {
  return {
    async capabilities() {
      return { write: true, batch: false, recover: false, search: false };
    },
    async readNote(path) {
      try {
        const note = await store.read(path);
        return snapshot(path, note.bytes, note.revision);
      } catch (error) {
        throw failed("not_found", `The note could not be read: ${describe(error)}`);
      }
    },
    async editNote({ path, revision, startByte, endByte, replacement }) {
      let result;
      try {
        result = await store.edit({ path, expectedRevision: revision, startByte, endByte, replacement });
      } catch (error) {
        throw failed("storage_failed", `The browser could not save the note. The draft is kept. ${describe(error)}`);
      }
      if (result.ok) {
        onWrite();
        return snapshot(path, result.bytes, result.revision);
      }
      if (result.error === "conflict") throw { kind: "conflict", current_revision: result.current_revision };
      throw failed(result.error, messages[result.error]);
    },
    async blocks(source) {
      return core.blocks(source);
    },
    async listPaths() {
      return (await store.list())
        .filter((path) => /\.(md|base|csv|canvas)$/i.test(path) && !path.split("/").some((part) => part.startsWith(".")))
        .sort();
    },
    async listFolder(folder) {
      return folderPage(await store.list(), folder);
    },
    async properties(source) {
      return core.properties(source);
    },
    async sheet(source) {
      return core.sheet(source);
    },
    async planCellEdit(source, row, column, value) {
      return core.planCellEdit(source, row, column, value);
    },
    async resolveLink(source, target) {
      return core.resolveLink(await this.listPaths(), source, target);
    },
    async listConflicts() {
      return core.conflicts(await store.list());
    },
    async compareConflict(copy) {
      const path = core.conflicts([copy])[0]?.note;
      if (!path) throw failed("not_a_conflict_copy", "This file is not a conflict copy.");
      const copied = await store.read(copy);
      const note = (await store.list()).includes(path) ? await store.read(path) : null;
      const text = (bytes: Uint8Array) => {
        try {
          return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          return null;
        }
      };
      const [noteText, copyText] = [note ? text(note.bytes) : "", text(copied.bytes)];
      const comparable = noteText !== null && copyText !== null;
      return {
        copy_revision: copied.revision,
        note_revision: note?.revision ?? null,
        text: comparable,
        lines: comparable ? core.compare(noteText, copyText) : null,
      };
    },
    async resolveConflict(copy, copyRevision, keep, noteRevision) {
      // Each step is revision checked; the version not kept is written to
      // Conflicts/Resolved/ (visible, synced) before anything is removed.
      const path = core.conflicts([copy])[0]?.note;
      if (!path) throw failed("not_a_conflict_copy", "This file is not a conflict copy.");
      const stale = (current: string) => ({ kind: "conflict", current_revision: current });
      const copied = await store.read(copy);
      if (copied.revision !== copyRevision) throw stale(copied.revision);
      const paths = new Set(await store.list());
      const note = paths.has(path) ? await store.read(path) : null;
      const guard = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (error) {
          throw failed("storage_failed", `The conflict could not be resolved: ${describe(error)}`);
        }
      };
      if (keep === "restore") {
        if (note) throw failed("note_exists", "The note exists; keep it or use the copy instead.");
        await guard(() => store.renameIf(copy, path, copyRevision));
        onWrite();
        return { note_revision: copyRevision };
      }
      if (keep === "copy" && !note) {
        throw failed("not_found", "The note no longer exists; restore the copy as the note instead.");
      }
      if (note && (keep === "copy" || noteRevision !== undefined) && note.revision !== noteRevision) {
        throw stale(note.revision);
      }
      const name = copy.split("/").pop()!;
      const dot = name.lastIndexOf(".");
      const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
      let resolved = `Conflicts/Resolved/${name}`;
      for (let number = 2; paths.has(resolved); number += 1) resolved = `Conflicts/Resolved/${stem} (${number})${extension}`;
      if (keep === "note") {
        await guard(() => store.renameIf(copy, resolved, copyRevision));
        onWrite();
        return { resolved_to: resolved, note_revision: note?.revision ?? "" };
      }
      await guard(() => store.writeIf(resolved, note!.bytes, null));
      await guard(() => store.writeIf(path, copied.bytes, note!.revision));
      await guard(() => store.removeIf(copy, copyRevision));
      onWrite();
      return { resolved_to: resolved, note_revision: copyRevision };
    },
    async planCanvasEdit(source, edit) {
      return core.planCanvasEdit(source, edit);
    },
    async planTableCellEdit(source, unit, row, column, value) {
      return core.planTableCellEdit(source, unit.start, unit.end, row, column, value);
    },
    async planPropertyEdit(source, edit) {
      return core.planPropertyEdit(source, edit);
    },
    async graph(center, depth) {
      // Every note the browser stores outside hidden folders, read as text.
      const notes = [];
      for (const path of await store.list()) {
        if (!/\.md$/i.test(path) || path.split("/").some((part) => part.startsWith("."))) continue;
        try {
          const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode((await store.read(path)).bytes);
          notes.push({ path, text });
        } catch {
          continue; // Removed meanwhile, or not UTF-8: not a note.
        }
      }
      try {
        return core.graph(notes, center, Math.min(3, Math.max(1, depth)));
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
    },
    async queryBase(base, view) {
      // Every file the browser stores outside hidden folders: notes read as
      // text, other files with file facts only; local wall-clock time.
      const offset = -new Date().getTimezoneOffset() * 60_000;
      const paths = (await store.list()).filter((path) =>
        !path.split("/").some((part) => part.startsWith(".")));
      const notes = [];
      for (const path of paths) {
        const { bytes } = await store.read(path);
        if (!/\.md$/i.test(path)) {
          notes.push({ path, size: bytes.length, mtime_ms: null, ctime_ms: null, text: "" });
          continue;
        }
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          continue; // Not UTF-8: not a note, as on the desktop.
        }
        notes.push({ path, size: bytes.length, mtime_ms: null, ctime_ms: null, text });
      }
      let source: string | null = null;
      if (base !== null) {
        try {
          source = new TextDecoder().decode((await store.read(base)).bytes);
        } catch (error) {
          throw failed("note_not_found", `The base ${base} could not be read: ${describe(error)}`);
        }
      }
      try {
        return core.queryBase(source, view, Date.now() + offset, notes);
      } catch (error) {
        throw failed("invalid_base", (error as { message?: string }).message ?? describe(error));
      }
    },
  };
}
