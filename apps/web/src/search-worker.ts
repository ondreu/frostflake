// The search index, off the page's thread: the notes' text and words, in
// memory only, and the vectors a model gave for them. It reads the browser's
// own store by itself and is handed the files of any other. Nothing here uses
// the network, and note text is never logged.

import type { Reading } from "../../../packages/ui/src/host.ts";
import type { SearchRequest } from "../../../packages/ui/src/search-request.ts";
import { loadCore, type Core, type IndexFile } from "./core.ts";
import { follow } from "./note-search.ts";
import type { SearchReply } from "./search-index.ts";
import { Meaning, modelPool } from "./search-meaning.ts";
import { openVectors } from "./search-vectors.ts";
import { OpfsStore } from "./storage.ts";

type Message = { id: number } & (
  | { op: "open"; store: string }
  | { op: "update"; files: IndexFile[]; gone: string[] }
  | { op: "stale" }
  | { op: "find"; request: SearchRequest; reading?: Reading | null }
  | { op: "choices" }
  | { op: "meaning"; request: SearchRequest; alone: boolean }
  | { op: "near"; perNote?: number; maxPairs?: number }
  | { op: "similar"; path: string; limit: number; reading?: Reading | null }
  | { op: "model"; ports: MessagePort[]; vault: string }
  | { op: "no-model" }
);

const post = (reply: SearchReply) => self.postMessage(reply);
let core: Core;
let own: Promise<ReturnType<typeof follow>> | null = null;
let meaning: Meaning | null = null;
/** Set while the kept vectors are read: a question that comes meanwhile waits for the model. */
let opening: Promise<Meaning> | null = null;
/** The notes in the index: what a model that comes later has to read. */
const notes = new Set<string>();

function update(files: IndexFile[], gone: string[]) {
  core.findUpdate(files, gone);
  const changed: string[] = [];
  for (const path of gone) notes.delete(path);
  for (const { path, source } of files) {
    if (source === null) notes.delete(path);
    else { notes.add(path); changed.push(path); }
  }
  meaning?.changed(changed, [...gone, ...files.filter(({ source }) => source === null).map(({ path }) => path)]);
}

async function handle(message: Message): Promise<unknown> {
  switch (message.op) {
    case "open":
      own = OpfsStore.open(core, message.store).then((store) => follow(store, update));
      await own;
      return null;
    case "update":
      update(message.files, message.gone);
      return null;
    case "stale":
      (await own)?.stale();
      return null;
    case "find": {
      const reading = own ? await (await own).ready(undefined, message.request.recent) : message.reading ?? null;
      return { ...core.find(message.request), reading };
    }
    case "choices":
      if (own) await (await own).ready();
      return core.findChoices();
    case "meaning":
      // What was written since the last look is read for the next question.
      void (await own)?.ready(0);
      await opening;
      return meaning ? meaning.find(message.request, message.alone) : null;
    case "near":
      if (own) await (await own).ready();
      await opening;
      return meaning?.pairs(message.perNote, message.maxPairs) ?? null;
    case "similar": {
      const reading = own ? await (await own).ready() : message.reading ?? null;
      if (reading) return { hits: [], reading };
      await opening;
      const { path, limit } = message;
      const pairs = meaning?.pairs(Math.max(limit, 5), 10_000);
      const hits = pairs ? pairs.filter(({ a, b }) => a === path || b === path).slice(0, limit).map(({ a, b, score }) => ({ path: a === path ? b : a, score }))
        : core.findSimilar(path, limit);
      return { hits, reading };
    }
    case "model":
      meaning?.end();
      meaning = null;
      opening = openVectors(message.vault).then((vectors) => new Meaning(core, modelPool(message.ports), vectors, (read) => post({ read })));
      meaning = await opening;
      meaning.changed([...notes], []);
      // The model reads the vault without waiting for a first search.
      void (await own)?.ready(0);
      return null;
    case "no-model":
      await opening;
      meaning?.end();
      meaning = null;
      return null;
  }
}

const ready = loadCore().then((loaded) => { core = loaded; });

self.onmessage = async ({ data }: MessageEvent<Message>) => {
  const { id } = data;
  try {
    await ready;
    post({ id, value: await handle(data) });
  } catch (error) {
    // Errors from the core carry a code, never note text.
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string") post({ id, refused: { code } });
    else post({ id, failed: error instanceof Error ? error.name : "failed" });
  }
};
