import type {
  KitRestore, KitView, ServerDevice, ServerPairingStatus, SetupState, SyncSetupHost,
} from "../../../packages/ui/src/sync-setup.tsx";
import type { JoinHost } from "../../../packages/ui/src/pairing.tsx";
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
export function webSetupHost(stateKey: string, onStarted: () => void, joining?: JoinHost): SyncSetupHost {
  const worker = new SetupWorker();
  let kit: KitView | null = null;
  const save = async (server: string, vaultId: string, device: string) => {
    saveSyncPublicConfig(stateKey, { server, vault_id: vaultId, device });
  };
  const unsupported = async <T,>(): Promise<T> => {
    throw new Error("A browser cannot do this. Use the app on your computer or phone.");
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
    ...(joining ? { joining, joinsOnly: true } : {}),
    newKit: unsupported,
    createGroup: unsupported,
    addDevice: unsupported,
    pairing: async () => null,
    answerPairing: unsupported,
    cancelPairing: unsupported,
    removeDevices: unsupported,
    async serverNeedsKit() {
      return worker.call<boolean>({ op: "kitNeeds", stateKey });
    },
    async serverNewKit(passphrase = ""): Promise<KitView> {
      kit = await worker.call<KitView>({ op: "kitNew", passphrase });
      return kit;
    },
    async saveKit() {
      if (!kit) throw new Error("Start again: there is no recovery kit to save.");
      const text = `Frostflake device group recovery kit. Keep this file private and safe; it can restore access if devices are lost.\n${kit.words.join(" ")}\n`;
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "Frostflake recovery kit.txt";
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      return true;
    },
    async discardKit() {
      kit = null;
      await worker.call({ op: "kitDiscard" });
    },
    async serverSetup(address: string, setupCode: string, name: string, answers: string[] | null, restore?: KitRestore) {
      const result = await worker.call<{ server: string; vault_id: string; device: string }>(restore
        ? { op: "restore", stateKey, server: address, name, words: restore.words, passphrase: restore.passphrase ?? "" }
        : { op: "claim", stateKey, server: address, code: setupCode, name, answers });
      kit = null;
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
