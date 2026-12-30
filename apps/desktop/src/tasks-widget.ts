import { invoke } from "@tauri-apps/api/core";
import { mayLeave } from "../../../packages/ui/src/open-files";
import type { WidgetNews, WidgetOpening } from "../../../packages/ui/src/tasks-widget";
import type { VaultHost } from "../../../packages/ui/src/welcome";

/** What to open in a notebook the page is starting over for. */
const WAITING = "pkm-widget-opening";

function kept(vault: string): WidgetOpening | null {
  try {
    const opening = JSON.parse(sessionStorage.getItem(WAITING) ?? "null") as WidgetOpening | null;
    sessionStorage.removeItem(WAITING);
    return opening?.vault === vault ? opening : null;
  } catch { return null; }
}

/**
 * Tells `heard` what happened on the tasks widget or in a reminder, each time the page is in
 * front again. The widget can show another notebook than the page: a tap on it
 * opens that one first.
 */
export function watchTasksWidget(vault: string, vaults: VaultHost, heard: (news: WidgetNews) => void): () => void {
  let live = true;
  async function look() {
    if (!live || document.visibilityState !== "visible") return;
    const news = await invoke<WidgetNews>("task_widget_news").catch(() => null);
    if (!news || !live) return;
    if (news.open && news.open.vault && news.open.vault !== vault) {
      const other = (await vaults.listVaults().catch(() => [])).find((entry) => entry.id === news.open!.vault);
      if (other && await mayLeave()) {
        sessionStorage.setItem(WAITING, JSON.stringify(news.open));
        try {
          await vaults.openFolder(other.location);
          location.reload();
          return;
        } catch { sessionStorage.removeItem(WAITING); }
      }
      // It stays in this notebook, where the task is not.
      news.open = null;
    }
    if (news.ticked || news.open) heard(news);
  }
  const front = () => void look();
  document.addEventListener("visibilitychange", front);
  window.addEventListener("focus", front);
  const open = kept(vault);
  if (open) heard({ ticked: false, open });
  void look();
  return () => {
    live = false;
    document.removeEventListener("visibilitychange", front);
    window.removeEventListener("focus", front);
  };
}
