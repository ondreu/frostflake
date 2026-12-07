import { invoke } from "@tauri-apps/api/core";
import type { KitView, PairingStatus, SetupState, SyncSetupHost } from "../../../packages/ui/src/sync-setup";

/** Sync setup on the desktop: settings and device state in app config, the system's save dialog. */
export const tauriSyncSetup: SyncSetupHost = {
  state: () => invoke<SetupState>("sync_setup_state"),
  newKit: () => invoke<KitView>("mesh_new_kit"),
  saveKit: () => invoke<boolean>("mesh_save_kit"),
  discardKit: () => invoke("mesh_discard_kit"),
  createGroup: (name, answers) => invoke("mesh_create_group", { name, answers }),
  addDevice: () => invoke<PairingStatus>("mesh_add_device"),
  pairing: () => invoke<PairingStatus | null>("mesh_pairing"),
  answerPairing: (approve) => invoke("mesh_pairing_answer", { approve }),
  cancelPairing: () => invoke("mesh_pairing_cancel"),
  findDevices: () => invoke<string[]>("mesh_find_devices"),
  join: (address, code, name) => invoke("mesh_join", { address, code, name }),
};
