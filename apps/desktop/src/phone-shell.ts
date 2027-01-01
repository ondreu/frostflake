import { onBackButtonPress } from "@tauri-apps/api/app";
import { setLiftFeedback } from "../../../packages/ui/src/block-lift";
import { phoneBack } from "../../../packages/ui/src/phone-back";
import { revealCaret } from "../../../packages/ui/src/caret-view";
import { t } from "../../../packages/ui/src/i18n";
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

/** Waiting for the notebook's folder, and to hear whether the app may work in the phone's folders. */
let opening: ((answer: { path?: string; problem?: string }) => void) | null = null;
const allowing: ((allowed: boolean) => void)[] = [];

const ask = (what: "folder" | "vault" | "files" | "reminders" | "allow-reminders" | "exact" | "allow-exact" | "background-sync" | "try-reminder" | "import-folder" | "import-zip" | "stop-import" | "import-over" | "watch" | "tick" | "leave" | "network" | "awake" | "asleep") => native?.postMessage(JSON.stringify({ do: what }));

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
/** Has the phone follow what was chosen for sync with the app closed. */
export const phoneBackgroundSync = (): void => ask("background-sync");
export const phoneReminderSample = (): void => ask("try-reminder");

/** Notes copied into the app for an import; `unread` could not be read. */
export type PhoneImport = { path: string; name: string; unread: string[] };
let importing: { files: (count: number) => void; done: (answer: Partial<PhoneImport> & { problem?: string }) => void } | null = null;

/** The system's dialog for a folder or ZIP of notes, which are then copied into the app; null when none was chosen or it was stopped. */
export async function choosePhoneImport(kind: "folder" | "zip", files: (count: number) => void): Promise<PhoneImport | null> {
  if (!native) throw new Error(t("import.phoneOld", "This phone's WebView is too old for this. Update Android System WebView in the Play Store."));
  importing?.done({});
  keepAwake(true);
  try {
    const { path, name, unread, problem } = await new Promise<Parameters<NonNullable<typeof importing>["done"]>[0]>((done) => {
      importing = { files, done };
      ask(kind === "zip" ? "import-zip" : "import-folder");
    });
    if (problem) throw new Error(problem === "full"
      ? t("import.phoneFull", "There is not enough free space on this phone to copy these notes.")
      : t("import.phoneUnreadable", "These notes could not be read. Try again, or copy them to the phone first."));
    return path && name ? { path, name, unread: unread ?? [] } : null;
  } finally {
    keepAwake(false);
  }
}
export const stopPhoneImport = (): void => ask("stop-import");
/** The copy is not needed any more. */
export const endPhoneImport = (): void => ask("import-over");

/** The system's dialog for a folder outside the app, which this app may write to from then on; null when none was chosen. */
export function choosePhoneFolder(): Promise<string | null> {
  choosing?.(null);
  return new Promise((resolve) => { choosing = resolve; ask("folder"); });
}
/** Whether the app may already work in the folders the phone's apps share. */
export function phoneFilesAllowed(): Promise<boolean> {
  if (!native) return Promise.resolve(false);
  return new Promise((resolve) => { allowing.push(resolve); ask("files"); });
}
/** The system's dialog for a folder to open as a notebook where it is, after its question whether the app may; null when none was chosen. */
export async function choosePhoneVault(): Promise<string | null> {
  if (!native) throw new Error(t("import.phoneOld", "This phone's WebView is too old for this. Update Android System WebView in the Play Store."));
  opening?.({});
  const { path, problem } = await new Promise<{ path?: string; problem?: string }>((resolve) => { opening = resolve; ask("vault"); });
  if (problem) throw new Error(problem === "refused"
    ? t("welcome.filesRefused", "Android did not let the app into the phone's folders, so nothing was opened.")
    : t("welcome.folderElsewhere", "That folder is not on this phone itself. Choose one in its own storage or on its card."));
  return path ?? null;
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
    const message = JSON.parse(event.data) as PhoneInsets | { network: boolean } | { folder: string } | { vault: { path?: string; problem?: string } } | { files: boolean } | { reminders: boolean } | { exact: boolean } | { importing: number } | { imported: Partial<PhoneImport> };
    if ("network" in message) asked.splice(0).forEach((done) => done());
    else if ("reminders" in message) telling.splice(0).forEach((done) => done(message.reminders));
    else if ("exact" in message) timing.splice(0).forEach((done) => done(message.exact));
    else if ("importing" in message) importing?.files(message.importing);
    else if ("imported" in message) { const waits = importing; importing = null; waits?.done(message.imported); }
    else if ("vault" in message) { opening?.(message.vault); opening = null; }
    else if ("files" in message) allowing.splice(0).forEach((done) => done(message.files));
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
