import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { setUpdateHost, type UpdateView } from "../../../packages/ui/src/app-update";
import { watchUpdateNotice } from "../../../packages/ui/src/update-notice";

// The app's half of updates that runs in the page: the work is in
// src-tauri/src/updates.rs, which tells every change of its state.

export async function startUpdates(): Promise<void> {
  const watching = new Set<() => void>();
  let view: UpdateView;
  const hear = (next: UpdateView) => { view = next; for (const changed of [...watching]) changed(); };
  // First listen, then ask: nothing said in between is missed.
  await listen<UpdateView>("pkm-update", ({ payload }) => hear(payload));
  hear(await invoke<UpdateView>("update_state"));
  setUpdateHost({
    view: () => view,
    watch: (changed) => { watching.add(changed); return () => { watching.delete(changed); }; },
    look: () => invoke("update_look"),
    choose: ({ channel, automatic }) => invoke("update_choose", { channel, automatic }),
    async restart() {
      const opened = await invoke<boolean>("update_restart");
      // The phone's installer is in front. Whoever comes back without the new version goes on as before.
      if (opened) document.addEventListener("visibilitychange", function back() {
        if (document.visibilityState !== "visible") return;
        document.removeEventListener("visibilitychange", back);
        void invoke("update_resume");
      });
    },
  });
  watchUpdateNotice();
}
