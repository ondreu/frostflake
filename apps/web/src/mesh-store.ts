import { useSyncExternalStore } from "react";
import type { WebMesh } from "./mesh.ts";
import type { MeshVault } from "./mesh-types.ts";

/** The open vault's device group, shared by the top-bar pill and Settings → Sync. */
export const meshStore = (() => {
  let mesh: WebMesh | null = null;
  let starting: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  /** For another tab that makes this browser a device of the open vault. */
  let elsewhere: BroadcastChannel | null = null;
  const emit = () => listeners.forEach((listener) => listener());
  const listen = (vault: MeshVault) => {
    elsewhere?.close();
    elsewhere = new BroadcastChannel(`rust-pkm-mesh:${vault.id}`);
    elsewhere.onmessage = ({ data }) => { if (data?.status) void store.start(vault); };
  };
  const store = {
    get: () => mesh?.current() ?? null,
    mesh: () => mesh,
    broken: () => mesh?.broken() ?? false,
    /** Syncs when this browser is one of the vault's devices. */
    start(vault: MeshVault): Promise<void> {
      if (mesh) return Promise.resolve();
      starting ??= import("./mesh.ts").then(async ({ hasMesh, WebMesh }) => {
        if (mesh) return;
        if (!await hasMesh(vault.id)) {
          listen(vault);
          return;
        }
        elsewhere?.close();
        elsewhere = null;
        const running = new WebMesh(vault, () => {
          if (mesh !== running) return;
          mesh = null;
          listen(vault);
          emit();
        });
        mesh = running;
        running.subscribe(emit);
        running.start();
        emit();
      }).finally(() => { starting = null; });
      return starting;
    },
    /** Leaves the group in this browser; the notes stay. */
    async leave(vault: MeshVault) {
      const { forgetMesh } = await import("./mesh.ts");
      await forgetMesh(vault.id);
      mesh?.left();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return store;
})();

export const useMesh = () => useSyncExternalStore(meshStore.subscribe, meshStore.get);
export const useMeshBroken = () => useSyncExternalStore(meshStore.subscribe, meshStore.broken);
/** Whether this browser is a device of the group, also before it said how it is doing. */
export const useHasMesh = () => useSyncExternalStore(meshStore.subscribe, () => meshStore.mesh() !== null);
