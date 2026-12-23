// The model behind search by meaning, as this browser has it: downloaded once,
// after the user asked for it, checked against its pinned SHA-256, kept in a
// cache of its own, and removed on request. The download is the only thing
// that uses the network; it says nothing about the vault or the user.

import type { SearchModel, SearchModelStatus } from "../../../packages/ui/src/host.ts";
import { searchRequest } from "../../../packages/ui/src/search-request.ts";
import type { Desk } from "./note-search.ts";
import type { ModelReply } from "./model-worker.ts";

export const MODEL_CACHE = "frostflake-search-model-v1";

/** The files of `SNOWFLAKE_ARCTIC_EMBED_XS` in crates/pkm-embed/src/lib.rs, which a test compares. */
const REPOSITORY = "https://huggingface.co/Snowflake/snowflake-arctic-embed-xs/resolve/d8c86521100d3556476a063fc2342036d45c106f/";
export const MODEL_FILES = [
  { url: `${REPOSITORY}onnx/model_quantized.onnx`, bytes: 22_972_992, sha256: "e6aa5e656466a73d7c3111e9a3378bd13e5b93af30eaac2b3f13fd56692589a1" },
  { url: `${REPOSITORY}tokenizer.json`, bytes: 711_649, sha256: "91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854" },
] as const;

type Failure = NonNullable<SearchModelStatus["error"]>;
class Stopped extends Error {}
class Refused extends Error {
  readonly why: Failure;
  constructor(why: Failure) { super(why); this.why = why; }
}

/** Reads one file whole, counting its bytes; a pinned one must have its size and SHA-256. */
export async function fetchChecked(file: { url: string; bytes?: number; sha256?: string }, signal: AbortSignal,
  progress: (received: number) => void, get: typeof fetch = fetch): Promise<Blob> {
  let response: Response;
  try {
    response = await get(file.url, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
  } catch {
    if (signal.aborted) throw new Stopped();
    throw new Refused("network");
  }
  if (!response.ok || !response.body) throw new Refused("network");
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    let piece: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
    try {
      piece = await reader.read();
    } catch {
      if (signal.aborted) throw new Stopped();
      throw new Refused("network");
    }
    if (piece.done) break;
    pieces.push(piece.value);
    received += piece.value.length;
    progress(received);
    if (file.bytes !== undefined && received > file.bytes) {
      void reader.cancel().catch(() => undefined);
      throw new Refused("wrong_file");
    }
  }
  const blob = new Blob(pieces, { type: file.sha256 === undefined ? "application/wasm" : "application/octet-stream" });
  if (file.sha256 !== undefined) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
    if (Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") !== file.sha256) throw new Refused("wrong_file");
  }
  return blob;
}

export type ModelParts = {
  /** The module that runs the model: its address in this version of the app, and its size. */
  runtime: { url: string; bytes: number };
  start: () => Worker;
  forget: () => Promise<void>;
  workers: number;
  /** The model's files; a test brings its own. */
  files?: readonly { url: string; bytes: number; sha256: string }[];
  get?: typeof fetch;
};

const IDLE = 5 * 60_000;

/** Null where a browser can keep no model. */
export function searchModel(desk: Desk, vault: string, parts: ModelParts): SearchModel | null {
  if (typeof caches === "undefined" || !crypto.subtle || typeof Worker === "undefined") return null;
  const model = parts.files ?? MODEL_FILES;
  const files = [parts.runtime, ...model];
  const total = files.reduce((sum, { bytes }) => sum + bytes, 0);
  let state: SearchModelStatus["state"] = "missing";
  let error: Failure | null = null;
  let done = 0;
  let stop: AbortController | null = null;
  let running: Worker[] = [];
  let starting: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cached = async () => {
    if (!await caches.has(MODEL_CACHE)) return false;
    const cache = await caches.open(MODEL_CACHE);
    return (await Promise.all(model.map(({ url }) => cache.match(url)))).every(Boolean);
  };
  /** The runtime of this version of the app; an older one still reads the same model when offline. */
  async function runtime(): Promise<string> {
    const cache = await caches.open(MODEL_CACHE);
    const { url } = parts.runtime;
    if (await cache.match(url)) return url;
    const old = (await cache.keys()).map((request) => request.url).filter((at) => !model.some((file) => file.url === at));
    try {
      await cache.put(url, new Response(await fetchChecked({ url }, new AbortController().signal, () => {}, parts.get)));
      for (const at of old) await cache.delete(at);
      return url;
    } catch (problem) {
      if (old.length) return old[0];
      throw problem;
    }
  }
  function sleep() {
    clearTimeout(timer);
    for (const worker of running) worker.terminate();
    running = [];
    desk.setModel(null);
  }
  /** Lets the memory go once all is read and nobody asks. */
  function rest() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const read = desk.read();
      if (read && read.done < read.total) rest();
      else sleep();
    }, IDLE);
  }
  async function wake(): Promise<boolean> {
    if (running.length) { rest(); return true; }
    if (state !== "ready" && state !== "missing") return false;
    if (!await cached()) { state = "missing"; return false; }
    state = "opening";
    const made: Worker[] = [];
    try {
      const url = await runtime();
      for (let at = 0; at < parts.workers; at += 1) {
        const worker = parts.start();
        made.push(worker);
        const reply = await new Promise<ModelReply>((resolve) => {
          worker.onmessage = ({ data }: MessageEvent<ModelReply>) => resolve(data);
          worker.onerror = () => resolve({ failed: "disk" });
          worker.postMessage({ op: "open", runtime: url });
        });
        if ("failed" in reply) throw new Refused(reply.failed);
      }
    } catch (problem) {
      for (const worker of made) worker.terminate();
      state = "missing";
      error = problem instanceof Refused ? problem.why : "disk";
      return false;
    }
    state = "ready";
    error = null;
    running = made;
    desk.setModel((search) => {
      const ports = running.map((worker) => {
        const { port1, port2 } = new MessageChannel();
        worker.postMessage({ op: "port", port: port1 }, [port1]);
        return port2;
      });
      search.post("model", { ports, vault }, ports);
    });
    rest();
    return true;
  }
  const open = () => starting ??= wake().finally(() => { starting = null; });

  async function install() {
    const control = stop = new AbortController();
    state = "downloading";
    error = null;
    done = 0;
    try {
      const blobs: Blob[] = [];
      for (const file of files) {
        const before = done;
        blobs.push(await fetchChecked(file, control.signal, (received) => { done = Math.min(total, before + received); }, parts.get));
      }
      const stopped = () => { if (control.signal.aborted) throw new Stopped(); };
      stopped();
      // Nothing is kept before every file has passed its check.
      try {
        const cache = await caches.open(MODEL_CACHE);
        for (const [at, file] of files.entries()) {
          await cache.put(file.url, new Response(blobs[at]));
          stopped();
        }
      } catch (problem) {
        await caches.delete(MODEL_CACHE);
        throw problem instanceof Stopped ? problem : new Refused("disk");
      }
      state = "missing";
      await open();
      if (control.signal.aborted) {
        // Cancelled while the model was opening. Not "missing" yet: a look at the state would open what is still kept.
        state = "downloading";
        sleep();
        await caches.delete(MODEL_CACHE);
        throw new Stopped();
      }
    } catch (problem) {
      state = "missing";
      error = problem instanceof Stopped ? null : problem instanceof Refused ? problem.why : "disk";
    } finally {
      stop = null;
    }
  }

  return {
    async status() {
      // Removed or downloaded in another tab.
      if (state === "missing" && !error && await cached()) void open();
      return { state, bytes: total, done, from: "huggingface.co", read: desk.read(), error };
    },
    async download() { if (state === "missing" && !stop) void install(); },
    async cancel() { stop?.abort(); },
    async remove() {
      stop?.abort();
      await starting?.catch(() => false);
      sleep();
      await caches.delete(MODEL_CACHE);
      await parts.forget();
      state = "missing";
      error = null;
    },
    async find(query, criteria, alone) {
      if (!await open()) return null;
      return desk.meaning(searchRequest(query, criteria), alone);
    },
  };
}
