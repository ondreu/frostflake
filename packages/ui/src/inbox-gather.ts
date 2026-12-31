// Finds the captures of the Inbox. The count beside "Inbox" is brought up to
// date whenever files change, so it must not read a large vault note by note:
// the host lists the captures in one question, and only those are read.

import type { NoteHost } from "./host";
import { captureExcerpt, toInboxNote, type InboxCandidate } from "./inbox-model.ts";
import { learnTitles } from "./note-names.ts";
import { pathsOf } from "./vault-paths.ts";

type Reader = Pick<NoteHost, "listPaths" | "findPaths" | "pathsThere" | "readNote" | "properties" | "listInbox" | "blocks">;

/** The notes that may be captures; without the host's own list, every note. */
async function inboxPaths(host: Reader): Promise<{ path: string; listed?: InboxCandidate["listed"] }[]> {
  if (host.listInbox) {
    try {
      // The host knows the vault's own rule: what it lists is a capture.
      return (await host.listInbox()).flatMap(({ source, notes }) => notes.map((note) => ({ path: note.path, listed: { source: note.source ?? source, created: note.created ?? "" } })));
    } catch (error) {
      // A rule nobody can read is not the usual one.
      if ((error as { code?: string } | null)?.code === "invalid_rules") throw error;
    }
  }
  return (await pathsOf(host, { endings: [".md"] })).map((path) => ({ path }));
}

/** Reads pages of 16 notes at a time so a large vault does not flood the host. */
export async function gatherInbox(host: Reader): Promise<InboxCandidate[]> {
  const paths = await inboxPaths(host);
  const candidates: (InboxCandidate | null)[] = new Array(paths.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const index = next++;
      const { path, listed } = paths[index];
      try {
        const note = await host.readNote(path);
        const properties = await host.properties(note.source);
        const candidate: InboxCandidate = { path, properties: properties.properties ?? [], listed };
        // Without the host's list every note comes by: only a capture's words are shown.
        const shown = toInboxNote(candidate);
        if (shown) candidate.excerpt = await captureExcerpt(host, note.source, shown.title).catch(() => "");
        candidates[index] = candidate;
      } catch {
        // Deleted since it was listed, or unreadable: not a capture to show.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, paths.length) }, () => worker()));
  const found = candidates.filter((candidate): candidate is InboxCandidate => candidate !== null);
  learnTitles(found);
  return found;
}
