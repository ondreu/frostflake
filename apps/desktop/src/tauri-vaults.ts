import { invoke } from "@tauri-apps/api/core";
import type { KnownVault, PresetChoice, VaultHost } from "../../../packages/ui/src/welcome";

/** The open vault, as the desktop reports it; null on the welcome screen. */
export type VaultInfo = { id: string | null; name: string; path: string; kind: "app" | "external"; writable: boolean };

export const currentVault = () => invoke<VaultInfo | null>("current_vault");

/** Closes the open vault (stopping its sync) for the welcome screen. */
export const closeVault = () => invoke<void>("close_vault");

/** Vaults on the desktop: folders, the system's picker, `vaults.json` in app config. */
export const tauriVaults: VaultHost = {
  listVaults: () => invoke<KnownVault[]>("known_vaults"),
  async presets() {
    const [presets, max] = await invoke<[PresetChoice[], number]>("profile_presets");
    return { presets, max };
  },
  pickFolder: (title) => invoke<string | null>("pick_folder", { title }),
  async createVault(folder, name, profile) {
    await invoke("create_vault", { folder, name, ...profile });
  },
  async openFolder(location) {
    await invoke("open_vault", { folder: location });
  },
  forgetVault: (location) => invoke("forget_vault", { folder: location }),
  join(parent, name) {
    const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
    return parent.endsWith(separator) ? `${parent}${name}` : `${parent}${separator}${name}`;
  },
};
