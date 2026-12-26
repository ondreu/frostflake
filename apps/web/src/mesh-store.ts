import { useSyncExternalStore } from "react";
import type { WebMesh } from "./mesh.ts";
import type { MeshVault } from "./mesh-types.ts";

/** The open vault's device group, shared by the top-bar pill and Settings → Sync. */
export const meshStore = (() => {
  let mesh: WebMesh | null = null;
  let starting: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  return {
    get: () => mesh?.current() ?? null,
    mesh: () => mesh,
    broken: () => mesh?.broken() ?? false,
    /** Syncs when this browser is one of the vault's devices. */
    start(vault: MeshVault): Promise<void> {
      if (mesh) return Promise.resolve();
      starting ??= import("./mesh.ts").then(async ({ hasMesh, WebMesh }) => {
        if (mesh || !await hasMesh(vault.id)) return;
        const running = new WebMesh(vault, () => { if (mesh === running) { mesh = null; emit(); } });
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
})();

export const useMesh = () => useSyncExternalStore(meshStore.subscribe, meshStore.get);
export const useMeshBroken = () => useSyncExternalStore(meshStore.subscribe, meshStore.broken);
/** Whether this browser is a device of the group, also before it said how it is doing. */
export const useHasMesh = () => useSyncExternalStore(meshStore.subscribe, () => meshStore.mesh() !== null);
