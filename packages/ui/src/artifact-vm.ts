import type { ArtifactDomNode } from "./artifact-vm-types";
import type { ArtifactRuntimeEvent, ArtifactVmRequest } from "./artifact-vm-types";

export const ARTIFACT_VM_SOURCE_MAX_BYTES = 2 * 1024 * 1024;
export const ARTIFACT_VM_WATCHDOG_MS = 5_000;
/** For loading the sandbox itself, before any code of the artifact runs: a busy device is not a fault of the page. */
export const ARTIFACT_VM_LOAD_MS = 30_000;

export type ArtifactVmError = "too-large" | "timeout" | "runtime" | "worker";
export type ArtifactLog = { level: "log" | "warn" | "error"; text: string };
export type ArtifactVmCallbacks = {
  onSnapshot(tree: ArtifactDomNode): void;
  onRequest(request: ArtifactVmRequest): void;
  onError(reason: ArtifactVmError, message?: string): void;
  /** What the code wrote to its console, and errors that did not stop it. */
  onLog?(entry: ArtifactLog): void;
};

export type ArtifactVmOptions = ArtifactVmCallbacks & {
  initialDom: ArtifactDomNode;
  profileSource?: string;
  timeoutMs?: number;
};

export type ArtifactVmHandle = {
  dispatch(event: ArtifactRuntimeEvent): void;
  respond(id: number, result?: unknown, error?: { code: string; records?: unknown; revision?: string }): void;
  terminate(): void;
};

type Sandbox = { worker: Worker; ready: boolean };

/**
 * The interpreter's program, compiled once. Every sandbox makes its own
 * instance of it, with its own memory: only the program is the same, and
 * nothing can write to that.
 */
let engine: Promise<WebAssembly.Module> | undefined;
function loadEngine(): Promise<WebAssembly.Module> {
  const url = new URL("./artifact-vendor/emscripten-module.wasm", import.meta.url);
  engine ??= WebAssembly.compileStreaming(fetch(url))
    // An app that serves its own files may not name their kind.
    .catch(async () => WebAssembly.compile(await (await fetch(url)).arrayBuffer()));
  return engine;
}

function newWorker(): Worker {
  const worker = new Worker(new URL("./artifact-vm.worker.ts", import.meta.url), { type: "module" });
  loadEngine().then((module) => worker.postMessage({ type: "engine", module }), () => {
    // The next page tries again.
    engine = undefined;
    worker.onerror?.(new Event("error") as ErrorEvent);
  });
  return worker;
}

/**
 * Sandboxes started before a page needs one. Loading the interpreter takes
 * longer than anything else a card does, and it needs nothing of the card, so
 * it runs while the card's file is still being read. A sandbox is given to
 * one page and is never used again: pages share nothing.
 */
const spare: Sandbox[] = [];
let spareTimer: ReturnType<typeof setTimeout> | undefined;
/** How long a sandbox nobody asked for is kept, and the most there are. */
export const ARTIFACT_VM_SPARE_MS = 10_000;
export const ARTIFACT_VM_SPARES = 6;

/** Has `count` sandboxes load now, for pages that are about to start. */
export function warmArtifactVm(count: number) {
  if (typeof Worker === "undefined") return;
  while (spare.length < Math.min(count, ARTIFACT_VM_SPARES)) {
    const sandbox: Sandbox = { worker: newWorker(), ready: false };
    const drop = () => {
      const at = spare.indexOf(sandbox);
      if (at >= 0) spare.splice(at, 1);
      sandbox.worker.terminate();
    };
    sandbox.worker.onmessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown }).type === "ready") sandbox.ready = true;
      else drop();
    };
    // The page that needs it then starts its own, and says what is wrong.
    sandbox.worker.onerror = drop;
    spare.push(sandbox);
  }
  clearTimeout(spareTimer);
  spareTimer = setTimeout(() => { for (const { worker } of spare.splice(0)) worker.terminate(); }, ARTIFACT_VM_SPARE_MS);
}

/** Starts source code in a dedicated worker and QuickJS, with a small virtual DOM. */
export function startArtifactVm(source: string, options: ArtifactVmOptions): ArtifactVmHandle {
  if (new TextEncoder().encode(source).byteLength > ARTIFACT_VM_SOURCE_MAX_BYTES) {
    options.onError("too-large", "Artifact source exceeds the 2 MB limit.");
    return { dispatch() {}, respond() {}, terminate() {} };
  }
  const warm = spare.shift();
  const worker = warm?.worker ?? newWorker();
  let closed = false;
  let started = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let pendingWork = 1;
  const maxDuration = options.timeoutMs ?? ARTIFACT_VM_WATCHDOG_MS;

  const clearWatchdog = () => {
    if (watchdog !== undefined) clearTimeout(watchdog);
    watchdog = undefined;
  };
  const armWatchdog = () => {
    if (closed || watchdog !== undefined) return;
    const loading = !started;
    watchdog = setTimeout(() => {
      if (closed) return;
      closed = true;
      worker.terminate();
      if (loading) options.onError("worker", "The sandbox did not load.");
      else options.onError("timeout", "Artifact exceeded its 5 second execution limit.");
    }, loading ? ARTIFACT_VM_LOAD_MS : maxDuration);
  };
  const terminate = () => {
    if (closed) return;
    closed = true;
    clearWatchdog();
    worker.terminate();
  };

  const start = () => {
    clearWatchdog();
    started = true;
    armWatchdog();
    worker.postMessage({
      type: "start",
      source,
      profileSource: options.profileSource ?? "",
      initialDom: options.initialDom,
    });
  };

  armWatchdog();
  worker.onmessage = (event: MessageEvent) => {
      if (closed) return;
      const message = event.data as Record<string, unknown>;
      if (message.type === "ready") {
        if (!started) start();
      } else if (message.type === "snapshot") {
        if (!message.quiet) pendingWork = Math.max(0, pendingWork - 1);
        if (pendingWork === 0) clearWatchdog();
        options.onSnapshot(message.tree as ArtifactDomNode);
      } else if (message.type === "log") {
        const level = message.level === "error" || message.level === "warn" ? message.level : "log";
        options.onLog?.({ level, text: String(message.text ?? "").slice(0, 1000) });
      } else if (message.type === "request") {
        options.onRequest(message.request as ArtifactVmRequest);
      } else if (message.type === "error") {
        closed = true;
        clearWatchdog();
        worker.terminate();
        options.onError(message.code === "timeout" ? "timeout" : message.code === "worker" ? "worker" : "runtime", String(message.message ?? "Artifact failed."));
      }
  };
  worker.onerror = () => {
    if (closed) return;
    closed = true;
    clearWatchdog();
    worker.terminate();
    options.onError("worker", "Artifact worker failed.");
  };
  if (warm?.ready) start();

  return {
    dispatch(event) {
      if (closed || !started) return;
      pendingWork++;
      armWatchdog();
      worker.postMessage({ type: "dispatch", event });
    },
    respond(id, result, error) {
      if (!closed) {
        pendingWork++;
        armWatchdog();
        worker.postMessage({ type: "respond", id, result, error });
      }
    },
    terminate,
  };
}
