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

/** Starts source code in a dedicated worker and QuickJS, with a small virtual DOM. */
export function startArtifactVm(source: string, options: ArtifactVmOptions): ArtifactVmHandle {
  if (new TextEncoder().encode(source).byteLength > ARTIFACT_VM_SOURCE_MAX_BYTES) {
    options.onError("too-large", "Artifact source exceeds the 2 MB limit.");
    return { dispatch() {}, respond() {}, terminate() {} };
  }
  const worker = new Worker(new URL("./artifact-vm.worker.ts", import.meta.url), { type: "module" });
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

  armWatchdog();
  worker.onmessage = (event: MessageEvent) => {
      if (closed) return;
      const message = event.data as Record<string, unknown>;
      if (message.type === "ready") {
        clearWatchdog();
        started = true;
        armWatchdog();
        worker.postMessage({
          type: "start",
          source,
          profileSource: options.profileSource ?? "",
          initialDom: options.initialDom,
        });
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
