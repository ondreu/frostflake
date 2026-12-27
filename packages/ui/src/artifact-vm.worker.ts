import { loadQuickJS } from "./artifact-vendor/quickjs-sync.mjs";
import { GUEST_DOM } from "./artifact-guest-dom.ts";
import type { ArtifactDomNode, ArtifactRuntimeEvent } from "./artifact-vm-types";

const MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const STACK_LIMIT_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_PENDING_REQUESTS = 16;
const MAX_REQUEST_BYTES = 272 * 1024;
const EXECUTION_LIMIT_MS = 5_000;
/** Timers and animation frames run at most this often. */
const MIN_TIMER_MS = 50;
const MAX_LOGS = 200;

const scope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

type QuickJsHandle = { dispose(): void };
type QuickJsResult<T> = { value?: T; error?: QuickJsHandle };
type QuickJsContext = {
  global: QuickJsHandle;
  undefined: QuickJsHandle;
  newFunction(name: string, callback: (...args: QuickJsHandle[]) => QuickJsHandle): QuickJsHandle;
  newString(value: string): QuickJsHandle;
  setProp(object: QuickJsHandle, key: string, value: QuickJsHandle): void;
  getString(handle: QuickJsHandle): string;
  dump(handle: QuickJsHandle): unknown;
  evalCode(code: string, filename?: string): QuickJsResult<QuickJsHandle>;
  dispose(): void;
};
type QuickJsRuntime = {
  newContext(): QuickJsContext;
  setMemoryLimit(bytes: number): void;
  setMaxStackSize(bytes: number): void;
  setInterruptHandler(callback: () => boolean): void;
  hasPendingJob(): boolean;
  executePendingJobs(maxJobs?: number): { value?: number; error?: QuickJsHandle };
  dispose(): void;
};

let runtime: QuickJsRuntime | undefined;
let context: QuickJsContext | undefined;
let deadline = 0;
let eventId: string | null = null;
let ready = false;
let loading = false;
/** The page was given to this sandbox, which takes one and no other. */
let begun = false;
/** Each open request with the event whose handler made it. */
const pendingRequests = new Map<number, string | null>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
/** Timers stopped by their own turn. */
const cleared = new Set<number>();
let logs = 0;
let lastSnapshot = "";

scope.onmessage = event => {
  const message = event.data as Record<string, unknown>;
  if (message.type === "engine" && !loading) {
    loading = true;
    // Ready once the interpreter and the page's own objects are there, so that the
    // limit of 5 seconds is for the artifact's code alone, and a sandbox started
    // before its page is known (warmArtifactVm) has nothing left to load.
    loadQuickJS(message.module as WebAssembly.Module).then((interpreter) => {
      prepare(interpreter);
      scope.postMessage({ type: "ready" });
    }).catch((error: unknown) => scope.postMessage({ type: "error", code: "worker", message: String(error) }));
  } else if (message.type === "start" && !ready && context && !begun) {
    start(message);
  } else if (message.type === "dispatch" && ready) {
    const input = message.event as ArtifactRuntimeEvent;
    eventId = input.gesture || input.trial ? input.eventId : null;
    try {
      execute(() => evalGuest(input.type === "statechange"
        ? "__ff_stateChanged()"
        : `__ff_dispatch(JSON.parse(${JSON.stringify(JSON.stringify(input))}))`));
    } finally {
      eventId = null;
    }
  } else if (message.type === "respond" && ready) {
    if (typeof message.id !== "number" || !pendingRequests.has(message.id)) return;
    // What follows an await belongs to the handler that awaited. Whether its
    // click still counts is for the host to say.
    eventId = pendingRequests.get(message.id) ?? null;
    pendingRequests.delete(message.id);
    const response = { id: message.id, result: message.result, error: message.error };
    try {
      execute(() => evalGuest(`__ff_resolve(JSON.parse(${JSON.stringify(JSON.stringify(response))}))`));
    } finally {
      eventId = null;
    }
  }
};

/** Everything a page needs around it, before there is a page. */
function prepare(interpreter: { newRuntime(): unknown }) {
  runtime = interpreter.newRuntime() as unknown as QuickJsRuntime;
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(STACK_LIMIT_BYTES);
  deadline = Date.now() + EXECUTION_LIMIT_MS;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const guest = runtime.newContext();
  context = guest;
  const installBridge = guest.newFunction("__ff_send", (idHandle, methodHandle, argsHandle, eventHandle) => {
    const id = guest.dump(idHandle);
    const method = guest.getString(methodHandle);
    const argsText = guest.getString(argsHandle);
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || pendingRequests.has(id)
      || pendingRequests.size >= MAX_PENDING_REQUESTS || method.length > 100
      || new TextEncoder().encode(argsText).byteLength > MAX_REQUEST_BYTES) {
      throw new Error("Artifact request exceeds runtime limits.");
    }
    const args: unknown = JSON.parse(argsText);
    if (!Array.isArray(args)) throw new Error("Invalid artifact request arguments.");
    const gesture = eventId !== null && guest.getString(eventHandle) === eventId;
    pendingRequests.set(id, gesture ? eventId : null);
    scope.postMessage({ type: "request", request: { id, method, args, gesture, eventId: gesture ? eventId : null } });
    return guest.undefined;
  });
  try {
    guest.setProp(guest.global, "__ff_send", installBridge);
  } finally {
    installBridge.dispose();
  }
  const define = (name: string, run: (...args: QuickJsHandle[]) => void) => {
    const handle = guest.newFunction(name, (...args) => { run(...args); return guest.undefined; });
    try { guest.setProp(guest.global, name, handle); } finally { handle.dispose(); }
  };
  define("__ff_log", (level, text) => {
    if (logs++ < MAX_LOGS) scope.postMessage({ type: "log", level: guest.getString(level), text: guest.getString(text) });
  });
  define("__ff_timer", (idHandle, delayHandle, repeatHandle) => {
    const id = Number(guest.dump(idHandle));
    const delay = Math.min(2_147_483_647, Math.max(MIN_TIMER_MS, Number(guest.dump(delayHandle)) || 0));
    const repeat = guest.dump(repeatHandle) === true;
    const next = () => timers.set(id, setTimeout(() => {
      timers.delete(id);
      // Armed again only after this turn, so slow code never piles up.
      execute(() => evalGuest(`__ff_fire(${id})`), true);
      if (repeat && ready && !cleared.delete(id)) next();
    }, delay));
    next();
  });
  define("__ff_untimer", (idHandle) => {
    const id = Number(guest.dump(idHandle));
    const timer = timers.get(id);
    if (timer === undefined) cleared.add(id);
    else { clearTimeout(timer); timers.delete(id); }
  });
  evalGuest(GUEST_DOM);
}

function start(message: Record<string, unknown>) {
  begun = true;
  try {
    deadline = Date.now() + EXECUTION_LIMIT_MS;
    const initialDom = message.initialDom as ArtifactDomNode;
    evalGuest(`__ff_install(JSON.parse(${JSON.stringify(JSON.stringify(initialDom))}))`);
    const profileSource = String(message.profileSource || "");
    if (profileSource) evalGuest(profileSource);
    evalGuest(String(message.source || ""), true);
    flushJobs();
    ready = true;
    emitSnapshot();
  } catch (error) {
    fail(error);
  }
}

/** Runs guest code. Of the artifact's own script the last value is watched, so a failing `load();` at its end is reported. */
function evalGuest(code: string, own = false) {
  const guest = context!;
  const result = own ? guest.evalCode(code, "artifact.js") : guest.evalCode(code);
  if (result.error) throw guestError(result.error);
  if (own) {
    guest.setProp(guest.global, "__ff_last", result.value!);
    result.value!.dispose();
    evalGuest("__ff_watch(__ff_last); delete globalThis.__ff_last;");
  } else result.value?.dispose();
}

/** What went wrong in the guest, in words: the kind, the message and the line of the script. */
function guestError(handle: QuickJsHandle): Error {
  const guest = context!;
  const detail = guest.dump(handle) as { name?: string; message?: string; stack?: string } | string;
  handle.dispose();
  if (!detail || typeof detail !== "object") return new Error(String(detail));
  const line = /artifact\.js:(\d+)/.exec(String(detail.stack ?? ""));
  return new Error(`${detail.name ?? "Error"}: ${detail.message ?? ""}${line ? ` (line ${line[1]} of the script)` : ""}`);
}

function execute(run: () => void, quiet = false) {
  if (!ready || !context || !runtime) return;
  deadline = Date.now() + EXECUTION_LIMIT_MS;
  try {
    run();
    flushJobs();
    emitSnapshot(quiet);
  } catch (error) {
    fail(error);
  }
}

function flushJobs() {
  let jobs = 0;
  while (runtime!.hasPendingJob() && jobs < 10_000) {
    const result = runtime!.executePendingJobs(100);
    if (result.error) {
      throw guestError(result.error);
    }
    jobs += result.value ?? 0;
  }
  if (jobs >= 10_000 || Date.now() > deadline) throw Object.assign(new Error("Artifact exceeded its 5 second execution limit."), { code: "timeout" });
}

/** Sends the drawing. After a timer (`quiet`) only when something changed, and not as the answer to an event. */
function emitSnapshot(quiet = false) {
  const result = context!.evalCode("__ff_snapshot()");
  if (result.error) {
    throw guestError(result.error);
  }
  const json = context!.getString(result.value!);
  result.value!.dispose();
  if (new TextEncoder().encode(json).byteLength > MAX_SNAPSHOT_BYTES) throw new Error("Artifact output exceeded the 512 KB limit.");
  if (quiet && json === lastSnapshot) return;
  lastSnapshot = json;
  const tree = JSON.parse(json) as ArtifactDomNode;
  scope.postMessage({ type: "snapshot", tree, quiet });
}

function fail(error: unknown) {
  const err = error as Error & { code?: string };
  scope.postMessage({ type: "error", code: err.code === "timeout" || Date.now() > deadline ? "timeout" : "runtime", message: err.message || "Artifact failed." });
  ready = false;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  // The host terminates the worker after receiving this terminal error.
}