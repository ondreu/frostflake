import { onBackButtonPress } from "@tauri-apps/api/app";
import { setLiftFeedback } from "../../../packages/ui/src/block-lift";
import { phoneBack } from "../../../packages/ui/src/phone-back";
import { revealCaret } from "../../../packages/ui/src/caret-view";
import { onKeyboard, setPhoneInsets, type PhoneInsets } from "../../../packages/ui/src/phone-insets";

// The Android window as the page sees it (src-tauri/android/kotlin/ShellBridge.kt):
// how much of it the system covers, the Back button, the touch feedback, the
// permission for the local network, and keeping the screen on.

type Bridge = { postMessage: (message: string) => void; onmessage: ((event: { data: string }) => void) | null };

let native: Bridge | undefined;
/** Waiting for the answer to the system's question about the local network. */
const asked: (() => void)[] = [];

/** Waiting to hear whether notifications are allowed. */
const telling: ((allowed: boolean) => void)[] = [];

/** Waiting to hear whether alarms may be exact. */
const timing: ((exact: boolean) => void)[] = [];

/** Waiting for the folder chosen in the system's dialog. */
let choosing: ((folder: string | null) => void) | null = null;

const ask = (what: "folder" | "reminders" | "allow-reminders" | "exact" | "allow-exact" | "try-reminder" | "watch" | "tick" | "leave" | "network" | "awake" | "asleep") => native?.postMessage(JSON.stringify({ do: what }));

/** Since Android 17 an app needs the user's word to reach devices on the local
 *  network. Settles once it is answered, either way; at once everywhere else. */
export function allowNetwork(): Promise<void> {
  if (!native) return Promise.resolve();
  return new Promise((resolve) => { asked.push(resolve); ask("network"); });
}

/** Sets the phone's alarm by the choices as they are now, and says whether notifications are allowed; `allow` asks for them first. */
export function phoneReminders(allow: boolean): Promise<boolean> {
  if (!native) return Promise.resolve(false);
  return new Promise((resolve) => { telling.push(resolve); ask(allow ? "allow-reminders" : "reminders"); });
}
/** Whether the phone lets the app wake it to the minute; `allow` opens the system's settings for that. */
export function phoneExact(allow: boolean): Promise<boolean> {
  if (!native) return Promise.resolve(true);
  return new Promise((resolve) => { timing.push(resolve); ask(allow ? "allow-exact" : "exact"); });
}
export const phoneReminderSample = (): void => ask("try-reminder");

/** The system's dialog for a folder outside the app, which this app may write to from then on; null when none was chosen. */
export function choosePhoneFolder(): Promise<string | null> {
  choosing?.(null);
  return new Promise((resolve) => { choosing = resolve; ask("folder"); });
}
/** Whether this is a phone whose window can be talked to. */
export const hasPhoneShell = (): boolean => native !== undefined;

/** Keeps the screen on, and with it the network, while devices find each other. */
export const keepAwake = (on: boolean): void => ask(on ? "awake" : "asleep");

export function startPhoneShell(): void {
  native = (window as { FrostflakeShell?: Bridge }).FrostflakeShell;
  // An old WebView: the window itself then keeps clear of the system's bars and the keyboard.
  if (!native) return;
  native.onmessage = (event) => {
    const message = JSON.parse(event.data) as PhoneInsets | { network: boolean } | { folder: string } | { reminders: boolean } | { exact: boolean };
    if ("network" in message) asked.splice(0).forEach((done) => done());
    else if ("reminders" in message) telling.splice(0).forEach((done) => done(message.reminders));
    else if ("exact" in message) timing.splice(0).forEach((done) => done(message.exact));
    else if ("folder" in message) { choosing?.(message.folder || null); choosing = null; }
    else setPhoneInsets(message);
  };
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
