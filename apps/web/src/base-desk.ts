// Bases as the page asks for them. The rows of a large vault are in a worker,
// so the window goes on while they are read and sorted; a small one is
// answered sooner where it is. Either way they stay packed in the core, and an
// answer has only what is on the screen.

import type { BaseAsk, BasePage, BasePageAsk, BaseResult } from "../../../packages/ui/src/host.ts";
import { baseCall, baseFeed, type BaseLook } from "./base-feed.ts";
import type { BaseOrder, BaseReply } from "./base-worker.ts";
import { loadWorkflows } from "./core.ts";
import type { Source } from "./note-texts.ts";
import { LARGE_VAULT } from "./vault-questions.ts";

/** The worker goes when nobody asked for this long; reading a large vault again takes a while. */
const IDLE = 30 * 60_000;

type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & {
  onmessage: ((event: MessageEvent<BaseReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};
type Name = "pkm_base_ask" | "pkm_base_page" | "pkm_base_source";
/** One place that has the rows: `look` brings them up to date. */
type Place = { look(look: BaseLook): Promise<boolean>; ask(name: Name, request: unknown): Promise<string>; end(): void; where: "page" | "worker" };
export type BaseQuestion = { base: string | null; path?: string; ask: BaseAsk; now_ms: number };

/** Whose rows the page's core has: it is one for all vaults of this page. */
let owner: object | null = null;

function onPage(store: Source): Place {
  const me = {};
  const load = async () => baseCall((await loadWorkflows()).call);
  const fresh = () => baseFeed(store, async (change) => { (await load())("pkm_base_update", change); });
  let feed = fresh();
  return {
    where: "page",
    async look(look) {
      if (owner !== me) { owner = me; feed = fresh(); }
      return feed(look);
    },
    async ask(name, request) {
      if (owner !== me) return "null";
      return (await load())(name, request);
    },
    end() {
      if (owner !== me) return;
      owner = null;
      void load().then((ask) => { if (owner === null) ask("pkm_base_update", { clear: true }); }).catch(() => undefined);
    },
  };
}

type Unsent = BaseOrder extends infer Order ? Order extends { id: number } ? Omit<Order, "id"> : never : never;

function inWorker(store: Source & { name: string; sharedByName?: boolean }, start: () => WorkerLike): Place {
  const worker = start();
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
  let next = 0;
  const fail = () => {
    const lost = [...waiting.values()];
    waiting.clear();
    for (const { reject } of lost) reject(new Error("the base worker failed"));
  };
  worker.onmessage = ({ data }) => {
    const asked = waiting.get(data.id);
    waiting.delete(data.id);
    if ("refused" in data) asked?.reject({ message: data.refused });
    else if ("failed" in data) asked?.reject(new Error(data.failed));
    else asked?.resolve(data.value);
  };
  worker.onerror = fail;
  const send = <T>(order: Unsent) => new Promise<T>((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    worker.postMessage({ ...order, id } as BaseOrder);
  });
  const opened = store.sharedByName ? send<null>({ op: "open", store: store.name }) : null;
  opened?.catch(() => undefined);
  const feed = opened ? null : baseFeed(store, (change) => send<void>({ op: "pkm_base_update", request: change }));
  return {
    where: "worker",
    async look(look) { await opened; return feed ? feed(look) : send<boolean>({ op: "look", look }); },
    ask: (op, request) => send<string>({ op, request }),
    end() { worker.terminate(); fail(); },
  };
}

const stopped = () => ({ kind: "failed", code: "stopped", message: "Another question took the place of this one." });

export function baseDesk(store: Source & { name: string; sharedByName?: boolean }, templates: () => Promise<string | null>,
  start: () => WorkerLike = () => new Worker(new URL("./base-worker.ts", import.meta.url), { type: "module" }) as WorkerLike, idle = IDLE) {
  let place: Place | null = null;
  /** Another number when the rows are somewhere else: answers from before are gone. */
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** No worker could be started here. */
  let onlyPage = false;
  let last: Promise<unknown> = Promise.resolve();

  function end() {
    clearTimeout(timer);
    place?.end();
    place = null;
    turn += 1;
  }
  async function find(): Promise<{ at: Place; large: boolean }> {
    if (place?.where === "worker") return { at: place, large: true };
    const large = (store.list ? await store.list() : await store.files()).length > LARGE_VAULT;
    if (large && !onlyPage) {
      end();
      try { place = inWorker(store, start); } catch { onlyPage = true; }
    }
    place ??= onPage(store);
    return { at: place, large };
  }
  async function run(name: "pkm_base_ask" | "pkm_base_source", request: unknown, changed: readonly string[] | null, signal?: AbortSignal): Promise<{ text: string; old: boolean }> {
    clearTimeout(timer);
    try {
      const look = { templates: await templates(), changed };
      const { at, large } = await find();
      if (signal?.aborted) throw stopped();
      const old = await at.look({ ...look, large });
      // What it read stays; only the answer is of no use any more.
      if (signal?.aborted) throw stopped();
      return { text: await at.ask(name, request), old };
    } catch (error) {
      // A worker that did not start or died is not an answer that says no.
      if (!(error instanceof Error) || place?.where !== "worker") throw error;
      end();
      onlyPage = true;
      return await run(name, request, null, signal);
    } finally {
      clearTimeout(timer);
      if (place?.where === "worker") timer = setTimeout(end, idle);
    }
  }
  /** One at a time, in order. One that was withdrawn before its turn is never asked. */
  function queue<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const turn = last.then(() => { if (signal?.aborted) throw stopped(); return work(); });
    last = turn.catch(() => undefined);
    if (!signal) return turn;
    return new Promise<T>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(stopped()), { once: true });
      turn.then(resolve, reject);
    });
  }

  return {
    /** Asks a view; `changed` names the files written since the last question, or is null. */
    ask: (question: BaseQuestion, changed: readonly string[] | null, signal?: AbortSignal): Promise<BaseResult> => queue(async () => {
      const { text, old } = await run("pkm_base_ask", question, changed, signal);
      const answer = JSON.parse(text) as BaseResult;
      return { ...answer, id: answer.id === null ? null : `${turn}:${answer.id}`, old };
    }, signal),
    /** More of an answer; null when it is not kept any more. It waits for no other question. */
    async page(id: string, ask: BasePageAsk): Promise<BasePage | null> {
      const [of, own] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
      if (!place || of !== String(turn)) return null;
      return JSON.parse(await place.ask("pkm_base_page", { id: own, ask }).catch((error) => { if (error instanceof Error) return "null"; throw error; })) as BasePage | null;
    },
    /** The text of one view of the automatic base. */
    source: (view: number): Promise<string> => queue(async () => (JSON.parse((await run("pkm_base_source", { view }, null)).text) as { source: string }).source),
    end,
  };
}
