import type {
  KitRestore, KitView, ServerDevice, ServerPairingStatus, SetupState, SyncSetupHost,
} from "../../../packages/ui/src/sync-setup.tsx";
import type { JoinHost } from "../../../packages/ui/src/pairing.tsx";
import type { NewGroup } from "./mesh-group.ts";
import { hasMesh } from "./mesh-state.ts";
import { meshStore } from "./mesh-store.ts";
import type { MeshVault } from "./mesh-types.ts";
import { saveFile } from "./save-file.ts";
import { loadSyncConfig, loadSyncPublicConfig, saveSyncPublicConfig } from "./server-config.ts";
import type { WayStore } from "./sync-way.ts";

/** Calls the dedicated setup worker; secrets stay there. */
class SetupWorker {
  private worker = new Worker(new URL("./setup-worker.ts", import.meta.url), { type: "module" });
  private next = 0;
  private waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();

  constructor() {
    this.worker.onmessage = (event: MessageEvent<{ id: number; value?: unknown; error?: string }>) => {
      const call = this.waiting.get(event.data.id);
      if (!call) return;
      this.waiting.delete(event.data.id);
      if (event.data.error === undefined) call.resolve(event.data.value as never);
      else call.reject(new Error(event.data.error));
    };
    this.worker.onerror = (event) => {
      for (const call of this.waiting.values()) call.reject(new Error(`the setup worker failed: ${event.message}`));
      this.waiting.clear();
    };
  }

  call<T>(message: object): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve: resolve as (value: never) => void, reject });
      this.worker.postMessage({ id, ...message });
    });
  }
}

/**
 * The browser's SyncSetupHost. The page passes only public settings and
 * user-entered words/codes; the worker owns the token and content key.
 */
export function webSetupHost(stateKey: string, way: WayStore, /** The vault, when it can be a device, and what it is called. */
  mesh?: { vault: MeshVault; name: string; joining: JoinHost }): SyncSetupHost {
  const worker = new SetupWorker();
  let kit: KitView | null = null;
  const save = async (server: string, vaultId: string, device: string) => {
    saveSyncPublicConfig(stateKey, { server, vault_id: vaultId, device });
  };
  /** The new group's kit, while it is on the screen. */
  let group: NewGroup | null = null;
  const vault = () => {
    if (!mesh) throw new Error("This vault cannot sync between devices in the browser. Use the app on your computer or phone.");
    return mesh;
  };
  const draft = () => {
    if (!group) throw new Error("Start again: there is no recovery kit to save.");
    return group;
  };
  return {
    async state(): Promise<SetupState> {
      // The settings without their keys set nothing up.
      const server = await loadSyncConfig(stateKey).then((saved) => saved !== null, () => false);
      const device = mesh !== undefined && await hasMesh(mesh.vault.id).catch(() => false);
      const chosen = way.get();
      return {
        mode: chosen === "server" && server ? "server" : chosen === "mesh" && device ? "mesh" : "off",
        can_set_up: true,
        reason: null,
        suggested_name: "Browser",
        problem: null,
        set_up: [...(device ? ["mesh" as const] : []), ...(server ? ["server" as const] : [])],
      };
    },
    browser: true,
    use: async (next) => way.choose(next ?? "off"),
    ...(mesh ? { joining: mesh.joining, readCode: mesh.joining.readCode } : {}),
    async newKit() {
      vault();
      group?.end();
      const { NewGroup } = await import("./mesh-group.ts");
      group = new NewGroup();
      return group.kit();
    },
    async createGroup(name, answers) {
      const { vault: files, name: notebook } = vault();
      await draft().create(files, name, notebook, answers);
      group = null;
      way.choose("mesh");
    },
    addDevice: async () => {
      const { name } = vault();
      const running = await meshStore.ready();
      await running.addDevice(name);
      return await running.pairing() ?? { state: "ended" };
    },
    async findDevice(code) {
      const { name } = vault();
      await (await meshStore.ready()).callDevice(name, code);
    },
    pairing: async () => await meshStore.mesh()?.pairing() ?? null,
    answerPairing: async (approve, terms) => meshStore.mesh()?.answerPairing(approve, terms),
    cancelPairing: async () => meshStore.mesh()?.cancelPairing(),
    removeDevices: async (fingerprints) => (await meshStore.ready()).removeDevices(fingerprints),
    async serverNeedsKit() {
      return worker.call<boolean>({ op: "kitNeeds", stateKey });
    },
    async serverNewKit(passphrase = ""): Promise<KitView> {
      group?.end();
      group = null;
      kit = await worker.call<KitView>({ op: "kitNew", passphrase });
      return kit;
    },
    async saveKit() {
      if (group) {
        await group.saveKit();
        return true;
      }
      if (!kit) throw new Error("Start again: there is no recovery kit to save.");
      const text = `Frostflake device group recovery kit. Keep this file private and safe; it can restore access if devices are lost.\n${kit.words.join(" ")}\n`;
      saveFile("Frostflake recovery kit.txt", new TextEncoder().encode(text));
      return true;
    },
    async discardKit() {
      group?.end();
      group = null;
      if (!kit) return;
      kit = null;
      await worker.call({ op: "kitDiscard" });
    },
    async serverSetup(address: string, setupCode: string, name: string, answers: string[] | null, restore?: KitRestore) {
      const result = await worker.call<{ server: string; vault_id: string; device: string }>(restore
        ? { op: "restore", stateKey, server: address, name, words: restore.words, passphrase: restore.passphrase ?? "" }
        : { op: "claim", stateKey, server: address, code: setupCode, name, answers });
      kit = null;
      await save(result.server, result.vault_id, result.device);
      way.choose("server");
    },
    async serverJoin(address: string, code: string, name: string) {
      const result = await worker.call<{ server: string; vault_id: string; device: string }>({
        op: "join", stateKey, address, code, name,
      });
      await save(result.server, result.vault_id, result.device);
      way.choose("server");
    },
    async serverConfigured() {
      return loadSyncPublicConfig(stateKey) !== null;
    },
    async serverAddDevice() {
      const saved = loadSyncPublicConfig(stateKey);
      if (!saved) throw new Error("Set up the sync server first.");
      const value = await worker.call<{ status: ServerPairingStatus | null }>({
        op: "pairing", stateKey, server: saved.server, vault_id: saved.vault_id,
      });
      if (!value.status) throw new Error("The server did not create a pairing window.");
      return value.status;
    },
    async serverPairing() {
      const value = await worker.call<{ status: ServerPairingStatus | null } | null>({ op: "status" });
      return value?.status ?? null;
    },
    async serverAnswer(approve: boolean) {
      await worker.call({ op: "answer", approve });
    },
    async serverCancelPairing() {
      await worker.call({ op: "cancel" });
    },
    async serverDevices(): Promise<ServerDevice[]> {
      const saved = loadSyncPublicConfig(stateKey);
      if (!saved) throw new Error("Set up the sync server first.");
      return worker.call<ServerDevice[]>({ op: "devices", stateKey, server: saved.server, vault_id: saved.vault_id });
    },
    async serverRemoveDevice(device: string) {
      const saved = loadSyncPublicConfig(stateKey);
      if (!saved) throw new Error("Set up the sync server first.");
      await worker.call({ op: "remove", stateKey, server: saved.server, vault_id: saved.vault_id, device });
    },
  };
}
