import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../packages/ui/src/i18n";
import { setPhoneNative, type TakenPhoto } from "../../../packages/ui/src/phone-native";

// The Android app's half of quick capture that runs in the page. The capture
// screen itself is native (src-tauri/android) and needs none of this: it
// writes to disk and the Rust core moves that into the Inbox. The page asks
// the core to do so when it starts and when it comes back to the front, and
// refreshes when something landed.

type Collected = { saved: string[]; waiting: number; onScreen: number; problem: string | null };
type Bridge = { postMessage: (message: string) => void; onmessage: ((event: { data: string }) => void) | null };
type Answer = { type: "photo"; id: string | null } | { type: "capture" } | { type: "widget"; asked: boolean };

const bridge = () => (window as { FrostflakeCapture?: Bridge }).FrostflakeCapture;

/** Settings → Files → attachment folder, which a save without the page needs too. */
function attachmentFolder(): string | null {
  try {
    const folder = JSON.parse(localStorage.getItem("pkm-settings") ?? "null")?.attachmentFolder;
    return typeof folder === "string" && folder.trim() ? folder.trim() : null;
  } catch { return null; }
}

export const collectCaptures = () => invoke<Collected>("collect_captures", { settings: { attachmentFolder: attachmentFolder() } });

/** Offers the native controls to the shared UI. Without the bridge (an old WebView) they are not shown. */
export function startPhoneNative() {
  const native = bridge();
  if (!native) return;
  const waiting = new Map<Answer["type"], (answer: never) => void>();
  native.onmessage = (event) => {
    const answer = JSON.parse(event.data) as Answer;
    const resolve = waiting.get(answer.type);
    waiting.delete(answer.type);
    resolve?.(answer as never);
  };
  const ask = <T extends Answer["type"]>(type: T, message: object) =>
    new Promise<Extract<Answer, { type: T }>>((resolve) => {
      waiting.set(type, resolve);
      native.postMessage(JSON.stringify({ do: type, ...message }));
    });
  setPhoneNative({
    capture: async (text, photo) => { await ask("capture", { text, photo }); },
    addWidget: async () => (await ask("widget", {})).asked,
    async takePhoto(notePath): Promise<TakenPhoto | null> {
      const { id } = await ask("photo", {});
      if (!id) return null;
      const toInbox = async () => { await invoke("photo_to_inbox", { id }); };
      try {
        const embed = await invoke<string>("import_photo", { id, notePath });
        return { embed, kept: () => invoke("release_photo", { id }), toInbox };
      } catch (error) {
        await toInbox().catch(() => undefined);
        throw error;
      }
    },
  });
}

/** Tells `changed` when captures landed, or why one cannot, each time the page is in front again. */
export function watchCaptures(changed: (problem: string | null) => void): () => void {
  let live = true;
  let timer = 0;
  let said = "";
  async function look(again = 5) {
    window.clearTimeout(timer);
    if (!live || document.visibilityState !== "visible") return;
    try {
      const result = await collectCaptures();
      if (!live) return;
      const problem = result.waiting ? t("capture.waiting", "{count} captures are still on this phone and will be moved to the Inbox later.", { count: result.waiting }) : "";
      if (result.saved.length || problem !== said) changed(problem || null);
      said = problem;
      // The capture screen has just closed and is still handing over.
      if (result.onScreen && again) timer = window.setTimeout(() => void look(again - 1), 1000);
    } catch { /* they stay on the phone; the next look tries again */ }
  }
  const front = () => void look();
  document.addEventListener("visibilitychange", front);
  window.addEventListener("focus", front);
  void look();
  return () => {
    live = false;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", front);
    window.removeEventListener("focus", front);
  };
}
