// Full-text search of a large vault, off the page's thread. The worker opens the
// same store as the page, reads the notes that changed since the last question
// and keeps their index in memory only. Note text is never logged.

import type { SearchCriteria, SearchPage } from "../../../packages/ui/src/host.ts";
import { loadCore } from "./core.ts";
import { noteChanges } from "./note-texts.ts";
import { answerSearches } from "./note-search.ts";
import { OpfsStore } from "./storage.ts";

export type NoteSearchRequest = { id: number; vault: string; query: string; criteria: SearchCriteria | null; cursor: string | null; limit: number };
export type NoteSearchReply = { id: number; page: SearchPage } | { id: number; refused: { code: string } } | { id: number; failed: string };

let answer: Promise<(request: NoteSearchRequest) => Promise<NoteSearchReply>> | null = null;

self.onmessage = async ({ data }: MessageEvent<NoteSearchRequest>) => {
  try {
    answer ??= loadCore().then(async (core) => answerSearches(core, noteChanges(await OpfsStore.open(core, data.vault))));
    self.postMessage(await (await answer)(data));
  } catch (error) {
    self.postMessage({ id: data.id, failed: error instanceof Error ? error.name : "failed" } satisfies NoteSearchReply);
  }
};
