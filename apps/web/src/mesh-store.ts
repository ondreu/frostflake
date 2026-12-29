import { useSyncExternalStore } from "react";
import { t } from "../../../packages/ui/src/i18n.ts";
import type { WayStore } from "./sync-way.ts";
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
  const listen = (vault: MeshVault, chosen: WayStore) => {
    elsewhere?.close();
    elsewhere = new BroadcastChannel(`rust-pkm-mesh:${vault.id}`);
    elsewhere.onmessage = ({ data }) => { if (data?.status) void store.start(vault, chosen); };
  };
  const store = {
    get: () => mesh?.current() ?? null,
    mesh: () => mesh,
    broken: () => mesh?.broken() ?? false,
    /** Syncs when this browser is one of the vault's devices. */
    start(vault: MeshVault, chosen: WayStore): Promise<void> {
      if (mesh || chosen.get() !== "mesh") return Promise.resolve();
      starting ??= import("./mesh.ts").then(async ({ hasMesh, WebMesh }) => {
        const here = await hasMesh(vault.id);
        if (mesh || chosen.get() !== "mesh") return;
        if (!here) {
          listen(vault, chosen);
          return;
        }
        elsewhere?.close();
        elsewhere = null;
        const running = new WebMesh(vault, (signal) => chosen.hold("mesh", signal), () => {
          if (mesh !== running) return;
          mesh = null;
          listen(vault, chosen);
          emit();
        });
        mesh = running;
        running.subscribe(emit);
        running.start();
        emit();
      }).finally(() => { starting = null; });
      return starting;
    },
    /** Stops here and keeps the device, for a vault that goes another way now. */
    pause: () => mesh?.stop(),
    /** The running device, a moment after it was made or turned on. */
    async ready(): Promise<WebMesh> {
      for (let left = 100; left > 0; left--) {
        if (mesh?.current()) return mesh;
        await new Promise((next) => setTimeout(next, 200));
      }
      throw new Error(t("sync.mesh.restarting", "Sync is starting again. Try again in a moment."));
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
