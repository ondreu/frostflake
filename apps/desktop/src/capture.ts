import { invoke } from "@tauri-apps/api/core";
import { keepAwake } from "./phone-shell";
import { dailySettings } from "../../../packages/ui/src/daily-model.ts";
import { attachmentFolder, readSettings } from "../../../packages/ui/src/settings-store.ts";
import { setPhoneNative, stillOnPhone, type Collected, type TakenPhoto } from "../../../packages/ui/src/phone-native";

// The Android app's half of quick capture that runs in the page. The capture
// screen itself is native (src-tauri/android) and needs none of this: it
// writes to disk and the Rust core moves that into the Inbox. The page asks
// the core to do so when it starts and when it comes back to the front, and
// refreshes when something landed.

type Bridge = { postMessage: (message: string) => void; onmessage: ((event: { data: string }) => void) | null };
type Answer = { type: "photo"; id: string | null } | { type: "capture" } | { type: "widget"; asked: boolean };

const bridge = () => (window as { FrostflakeCapture?: Bridge }).FrostflakeCapture;

/** A save without the page needs the attachment folder, too, and the widgets where the day's note is. */
const settingsNow = () => ({ attachmentFolder: attachmentFolder(), daily: dailySettings(readSettings()) });
let told = "";

export const collectCaptures = () => {
  const settings = settingsNow();
  told = JSON.stringify(settings);
  return invoke<Collected>("collect_captures", { settings });
};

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
    awake: keepAwake,
    addWidget: async (kind) => (await ask("widget", { kind })).asked,
    async takePhoto(notePath): Promise<TakenPhoto | null> {
      const { id } = await ask("photo", {});
      if (!id) return null;
      const toInbox = async () => {
        const problem = stillOnPhone(await invoke<Collected>("photo_to_inbox", { id }));
        if (problem) throw new Error(problem);
      };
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
      const problem = stillOnPhone(result);
      if (result.saved.length || problem !== said) changed(problem || null);
      said = problem;
      // The capture screen has just closed and is still handing over.
      if (result.onScreen && again) timer = window.setTimeout(() => void look(again - 1), 1000);
    } catch { /* they stay on the phone; the next look tries again */ }
  }
  // Settings changed in the app hold for what is captured while it is away.
  const front = () => {
    if (document.visibilityState === "hidden" && told !== JSON.stringify(settingsNow())) void collectCaptures().catch(() => undefined);
    void look();
  };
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
