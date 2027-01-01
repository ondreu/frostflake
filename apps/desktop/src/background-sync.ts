import { invoke } from "@tauri-apps/api/core";
import type { BackgroundSyncChoice, BackgroundSyncHost } from "../../../packages/ui/src/background-sync";
import { allowNetwork, phoneBackgroundSync, phoneReminders } from "./phone-shell";

/** Sync while the app is closed (src-tauri/src/background_sync.rs, SyncService.kt). */
export const phoneBackground: BackgroundSyncHost = {
  load: () => invoke<BackgroundSyncChoice | null>("background_sync"),
  save: async ({ paused, ...settings }) => {
    await invoke("background_sync_set", { settings, paused });
    // The service cannot ask for it itself.
    if (settings.on) await allowNetwork();
    phoneBackgroundSync();
  },
  // One permission for every notification of the app.
  noticed: phoneReminders,
};
