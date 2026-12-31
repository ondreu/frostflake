// Earlier versions, the Trash, and taking the last change back: the same
// snapshots, sync history and Trash the app's own views use.
import { companionOwner } from "./companion.ts";
import { changeId, needs, record, rewriteChange, str, type ProposedChange } from "./ai-change.ts";
import { allFiles, changedLines, namesOf, localTime, noteNamed, oneFile, type AreaContext, type AreaModule } from "./ai-tool-kit.ts";
import { mergeDeleted } from "./deleted-model.ts";
import { keepUpdated } from "./history.ts";
import type { DeletedEntry, NoteHost, Snapshot } from "./host.ts";
import { historyRows } from "./note-history-model.ts";
import { propertiesOf } from "./note-parts.ts";

const READ_LIMIT = 20_000;

/** What a host throws when the vault keeps no history of that sort. */
const none = (error: unknown) => { if (record(error).code === "no_history") return []; throw error; };

async function versionsOf(host: NoteHost, path: string) {
  const local = await host.listLocalVersions?.(path).catch(none) ?? [];
  const sync = await host.listNoteVersions?.(path).catch(none) ?? [];
  return historyRows(local, sync).filter((row) => !("deleted" in row && row.deleted));
}

async function versionOf(host: NoteHost, path: string, id: string): Promise<{ saved: string; snapshot: Snapshot }> {
  const row = (await versionsOf(host, path)).find((item) => item.revision === id.trim());
  needs(row, `${path} has no saved version “${id}”. Use list_versions for the ids.`);
  const snapshot = row.source === "local" ? await host.readLocalVersion!(path, row.revision) : await host.readNoteVersion!(path, row.revision);
  return { saved: localTime(row.time), snapshot };
}

/** The Trash and the deleted files a version is kept of, newest first. */
async function deletedFiles(host: NoteHost): Promise<DeletedEntry[]> {
  const trash = await host.listTrash?.() ?? [];
  const kept = await host.listRecentlyDeleted?.() ?? [];
  const present = new Set(await allFiles(host, { names: kept.map((row) => row.path) }));
  return mergeDeleted(kept, trash).filter((row) => row.source === "trash" || !present.has(row.path));
}

async function deletedNamed(host: NoteHost, named: unknown): Promise<DeletedEntry> {
  const rows = await deletedFiles(host);
  const wanted = str(named).trim();
  const byId = rows.find((row) => row.id === wanted);
  if (byId) return byId;
  const path = oneFile([...new Set(rows.map((row) => row.path))], wanted, "deleted file");
  return rows.find((row) => row.path === path)!;
}

/** A file's revision, whether it is text or not. */
async function revisionOf(host: NoteHost, path: string): Promise<string> {
  try { return (await host.readNote(path)).revision; } catch (error) {
    if (!host.readAttachment) throw error;
    return (await host.readAttachment(path)).revision;
  }
}

const undoable = (host: NoteHost, path: string, revision: string) => host.deleteNote ? async () => {
  needs(await revisionOf(host, path) === revision, `${path} changed since; delete it yourself if you no longer want it.`);
  await host.deleteNote!({ path, expectedRevision: revision });
} : null;

export const read: AreaModule["read"] = async (call, { host, report, whole }: AreaContext) => {
  switch (call.name) {
    case "list_versions": {
      const path = await noteNamed(host, call.args.path);
      const now = (await host.readNote(path)).revision;
      const rows = await versionsOf(host, path);
      report?.({ kind: "read", label: "Listed the saved versions of", paths: [path] });
      if (!rows.length) return `No earlier version of ${path} is kept yet.`;
      return JSON.stringify({ path, now: localTime(Date.now()), versions: (whole ? rows : rows.slice(0, 60)).map((row) => ({
        id: row.revision, saved: localTime(row.time), by: row.device, bytes: row.size, ...(row.revision === now ? { same_as_now: true } : {}),
      })) });
    }
    case "read_version": {
      const path = await noteNamed(host, call.args.path);
      const { saved, snapshot } = await versionOf(host, path, str(call.args.version));
      report?.({ kind: "read", label: "Read a saved version of", paths: [path] });
      const { source } = snapshot;
      return `${path} as saved ${saved}\n\n${!whole && source.length > READ_LIMIT ? `${source.slice(0, READ_LIMIT)}\n\n[…cut: it is longer]` : source}`;
    }
    case "list_trash": {
      const rows = await deletedFiles(host);
      report?.({ kind: "read", label: "Looked in the Trash", paths: [] });
      return rows.length ? JSON.stringify((whole ? rows : rows.slice(0, 100)).map((row) => ({ id: row.id, path: row.path, deleted: localTime(row.time), in: row.source === "trash" ? "Trash" : "saved versions" })))
        : "The Trash is empty.";
    }
  }
  return null;
};

/** Taking back the latest change of this chat, as the card's Undo does. */
function undoLast({ lastChange }: AreaContext): ProposedChange {
  const last = lastChange?.();
  needs(last, "There is no change of this chat that can still be undone. Use list_versions or list_trash for older ones.");
  return {
    id: changeId(), title: `Undo “${last.title}”`, reversible: true, undoes: true, noOpen: true, ...(last.removes ? { ask: true } : {}),
    preview: { path: last.preview.path, before: last.preview.after, after: last.preview.before }, also: last.also,
    apply: () => last.takeBack(),
  };
}

export const propose: AreaModule["propose"] = async (call, context) => {
  const { host } = context;
  switch (call.name) {
    case "undo_last_change": return undoLast(context);
    case "restore_version": {
      const path = await noteNamed(host, call.args.path);
      const { saved, snapshot } = await versionOf(host, path, str(call.args.version));
      const current = await host.readNote(path);
      // Putting a version back is an edit of today, so the note's own date stays.
      const next = keepUpdated(snapshot.source, current.source, { version: await propertiesOf(host, snapshot.source), current: await propertiesOf(host, current.source) });
      needs(next !== current.source, `${path} already reads as it did then.`);
      return rewriteChange(host, [{ path, revision: current.revision, before: current.source, after: next }],
        `Restore ${path} as saved ${saved}`, { path, ...changedLines(current.source, next) });
    }
    case "trash_file": {
      const path = oneFile(await allFiles(host, namesOf(call.args.path)), str(call.args.path), "file");
      const revision = await revisionOf(host, path);
      const broken = await host.planDelete?.(path).catch(() => []) ?? [];
      const linking = [...new Set(broken.map((link) => companionOwner(link.path) ?? link.path))];
      return {
        id: changeId(), title: `Move ${path} to the Trash`, ask: true, noOpen: true, reversible: !!host.restoreFromTrash,
        preview: { path, before: path, after: linking.length ? `In the Trash. Links to it will break in: ${linking.slice(0, 10).join(", ")}` : "In the Trash" },
        async apply() {
          needs(await revisionOf(host, path) === revision, `${path} changed since this was proposed; nothing was moved.`);
          const { trashPath } = await host.deleteNote!({ path, expectedRevision: revision });
          return trashPath && host.restoreFromTrash ? async () => { await host.restoreFromTrash!(trashPath); } : null;
        },
      };
    }
    case "restore_from_trash": {
      const row = await deletedNamed(host, call.args.name);
      let at = row.path;
      const preview = { path: row.path, before: "", after: `Back at ${row.path}` };
      return {
        id: changeId(), title: `Bring back ${row.path}`, preview, reversible: !!host.deleteNote, creates: true,
        said: () => `It is at ${at}.`,
        async apply() {
          at = row.source === "trash" ? (await host.restoreFromTrash!(row.id)).path : (await host.restoreDeleted!(row.path, row.id)).path;
          preview.path = at;
          return undoable(host, at, await revisionOf(host, at));
        },
      };
    }
    case "delete_forever": {
      const row = await deletedNamed(host, call.args.name);
      needs(row.source === "trash", `${row.path} is not in the Trash; only its saved versions remain, and those are not deleted from here.`);
      return {
        id: changeId(), title: `Delete ${row.path} for good`, ask: true, noOpen: true, reversible: false,
        preview: { path: row.path, before: `${row.path}, in the Trash since ${localTime(row.time)}`, after: "Deleted for good. This cannot be undone." },
        async apply() {
          await host.deleteForever!(row.id);
          return null;
        },
      };
    }
  }
  return null;
};
