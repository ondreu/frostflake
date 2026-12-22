import { invoke } from "@tauri-apps/api/core";
import type { RelayHost, RelayView } from "../../../packages/ui/src/relay-setup";
import type {
  KitView, PairingStatus, ServerDevice, ServerPairingStatus, SetupState, SyncSetupHost,
} from "../../../packages/ui/src/sync-setup";

/** Sync setup on the desktop: settings and device state in app config, the system's save dialog. */
export const tauriSyncSetup: SyncSetupHost = {
  state: () => invoke<SetupState>("sync_setup_state"),
  newKit: (passphrase = "") => invoke<KitView>("mesh_new_kit", { passphrase }),
  saveKit: () => invoke<boolean>("mesh_save_kit"),
  discardKit: () => invoke("mesh_discard_kit"),
  createGroup: (name, answers) => invoke("mesh_create_group", { name, answers }),
  addDevice: () => invoke<PairingStatus>("mesh_add_device"),
  pairing: () => invoke<PairingStatus | null>("mesh_pairing"),
  answerPairing: (approve) => invoke("mesh_pairing_answer", { approve }),
  cancelPairing: () => invoke("mesh_pairing_cancel"),
  findDevices: () => invoke<string[]>("mesh_find_devices"),
  join: (address, code, name) => invoke("mesh_join", { address, code, name }),
  removeDevices: (fingerprints) => invoke("mesh_remove_devices", { fingerprints }),
  serverNeedsKit: () => invoke<boolean>("server_needs_kit"),
  serverNewKit: (passphrase = "") => invoke<KitView>("server_new_kit", { passphrase }),
  serverSetup: (address, setupCode, name, answers, restore) => invoke("server_setup", { server: address, setupCode, name, answers, restore }),
  serverJoin: (address, code, name) => invoke("server_join", { address, code, name }),
  serverConfigured: () => invoke<boolean>("server_is_configured"),
  serverAddDevice: () => invoke<ServerPairingStatus>("server_add_device"),
  serverPairing: () => invoke<ServerPairingStatus | null>("server_pairing"),
  serverAnswer: (approve) => invoke("server_pairing_answer", { approve }),
  serverCancelPairing: () => invoke("server_pairing_cancel"),
  serverDevices: () => invoke<ServerDevice[]>("server_devices"),
  serverRemoveDevice: (device) => invoke("server_remove_device", { device }),
};

/** The path beyond the local network. The link holds the relay's token: it goes in, never out. */
export const tauriRelay: RelayHost = {
  relay: () => invoke<RelayView | null>("mesh_relay"),
  setRelay: (link) => invoke("mesh_set_relay", { link }),
};
