import type {
  KitView, PairingStatus, ServerDevice, ServerPairingStatus, SetupState, SyncSetupHost,
} from "../../../packages/ui/src/sync-setup.tsx";
import { loadSyncPublicConfig, saveSyncPublicConfig } from "./server-config.ts";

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
export function webSetupHost(stateKey: string, onStarted: () => void): SyncSetupHost {
  const worker = new SetupWorker();
  const save = async (server: string, vaultId: string, device: string) => {
    saveSyncPublicConfig(stateKey, { server, vault_id: vaultId, device });
  };
  const unsupported = async (): Promise<never> => {
    throw new Error("Direct device sync is not available in the browser yet.");
  };
  return {
    async state(): Promise<SetupState> {
      const saved = loadSyncPublicConfig(stateKey);
      return {
        mode: saved ? "server" : "off",
        can_set_up: true,
        reason: null,
        suggested_name: "Browser",
        problem: null,
      };
    },
    newKit: unsupported,
    saveKit: unsupported,
    discardKit: unsupported,
    createGroup: unsupported,
    addDevice: unsupported,
    pairing: async (): Promise<PairingStatus | null> => null,
    answerPairing: unsupported,
    cancelPairing: unsupported,
    findDevices: async () => [],
    join: unsupported,
    async serverNeedsKit() {
      return false;
    },
    async serverNewKit(): Promise<KitView> {
      throw new Error("A recovery kit for the browser is not implemented yet.");
    },
    async serverSetup(address: string, setupCode: string, name: string, _answers: string[] | null) {
      const result = await worker.call<{ server: string; vault_id: string; device: string }>({
        op: "claim", stateKey, server: address, code: setupCode, name,
      });
      await save(result.server, result.vault_id, result.device);
      onStarted();
    },
    async serverJoin(address: string, code: string, name: string) {
      const result = await worker.call<{ server: string; vault_id: string; device: string }>({
        op: "join", stateKey, address, code, name,
      });
      await save(result.server, result.vault_id, result.device);
      onStarted();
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
