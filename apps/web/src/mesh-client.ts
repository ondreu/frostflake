import type { MeshEvent, MeshRequest } from "./mesh-types.ts";

/** Calls the mesh worker and hears its events. */
export class MeshClient {
  private readonly worker = new Worker(new URL("./mesh-worker.ts", import.meta.url), { type: "module" });
  private next = 0;
  private waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();

  constructor(onEvent: (event: Exclude<MeshEvent, { id: number }>) => void) {
    this.worker.onmessage = ({ data }: MessageEvent<MeshEvent>) => {
      if (!("id" in data)) return onEvent(data);
      const call = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ("error" in data) call?.reject(new Error(data.error));
      else call?.resolve(data.value as never);
    };
    // The script did not load, say.
    this.worker.onerror = () => onEvent({ failed: "crashed" });
  }

  call<T = void>(request: MeshRequest): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve: resolve as (value: never) => void, reject });
      this.worker.postMessage({ id, request });
    });
  }

  /** Ends the worker at once. What it saved is whole. */
  terminate() {
    this.worker.terminate();
    for (const call of this.waiting.values()) call.reject(new Error("Sync stopped. Try again in a moment."));
    this.waiting.clear();
  }
}
