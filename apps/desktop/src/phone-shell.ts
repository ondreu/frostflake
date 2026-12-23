import { onBackButtonPress } from "@tauri-apps/api/app";
import { setLiftFeedback } from "../../../packages/ui/src/block-lift";
import { phoneBack } from "../../../packages/ui/src/phone-back";
import { revealCaret } from "../../../packages/ui/src/caret-view";
import { onKeyboard, setPhoneInsets, type PhoneInsets } from "../../../packages/ui/src/phone-insets";

// The Android window as the page sees it (src-tauri/android/kotlin/ShellBridge.kt):
// how much of it the system covers, the Back button, and the touch feedback.

type Bridge = { postMessage: (message: string) => void; onmessage: ((event: { data: string }) => void) | null };

export function startPhoneShell(): void {
  const native = (window as { FrostflakeShell?: Bridge }).FrostflakeShell;
  // An old WebView: the window itself then keeps clear of the system's bars and the keyboard.
  if (!native) return;
  const ask = (what: "watch" | "tick" | "leave") => native.postMessage(JSON.stringify({ do: what }));
  native.onmessage = (event) => setPhoneInsets(JSON.parse(event.data) as PhoneInsets);
  // The note's toolbar keeps its caret in sight; every other field comes above the keyboard here.
  onKeyboard((height, before) => {
    if (height > before && !document.querySelector(".phone-tools")) requestAnimationFrame(() => revealCaret(height));
  });
  ask("watch");
  setLiftFeedback(() => ask("tick"));
  // Android's own way back skips every screen that was not left by a tap, and
  // so closed the app in the middle. The page knows the way.
  void onBackButtonPress(() => { if (!phoneBack()) ask("leave"); }).catch(() => undefined);
}
