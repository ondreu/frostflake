// Finds the captures of the Inbox. The count beside "Inbox" is brought up to
// date whenever files change, so it must not read a large vault note by note:
// the host lists the captures in one question, and only those are read.

import type { NoteHost } from "./host";
import type { InboxCandidate } from "./inbox-model.ts";

type Reader = Pick<NoteHost, "listPaths" | "readNote" | "properties" | "listInbox">;

/** The notes that may be captures; without the host's own list, every note. */
async function inboxPaths(host: Reader): Promise<string[]> {
  if (host.listInbox) {
    try {
      return (await host.listInbox()).flatMap((group) => group.notes.map((note) => note.path));
    } catch { /* Then each note is looked at. */ }
  }
  return (await host.listPaths()).filter((path) => /\.md$/i.test(path));
}

/** Reads pages of 16 notes at a time so a large vault does not flood the host. */
export async function gatherInbox(host: Reader): Promise<InboxCandidate[]> {
  const paths = await inboxPaths(host);
  const candidates: (InboxCandidate | null)[] = new Array(paths.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const index = next++;
      const path = paths[index];
      try {
        const note = await host.readNote(path);
        const properties = await host.properties(note.source);
        candidates[index] = {
          path,
          properties: properties.properties ?? [],
          source: note.source,
        };
      } catch {
        // Deleted since it was listed, or unreadable: not a capture to show.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, paths.length) }, () => worker()));
  return candidates.filter((candidate): candidate is InboxCandidate => candidate !== null);
}
