import { invoke } from "@tauri-apps/api/core";
import { setMovementHost } from "../../../packages/ui/src/movement-host.ts";
import { tauriHost } from "./tauri-host";

/** The app's half of the recorder of movements (Settings, About): src-tauri/src/movement_pictures.rs. */
export function offerMovements(): void {
  setMovementHost({
    save: (name, bytes) => tauriHost.saveFile!(name, bytes),
    start: () => invoke("movement_pictures_start"),
    stop: () => invoke("movement_pictures_stop"),
  });
}
