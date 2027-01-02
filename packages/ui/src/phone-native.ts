// What the Android app can do natively and a browser cannot: its capture
// screen, the camera and the home screen widget. The app registers it at
// start (apps/desktop/src/capture.ts); everywhere else there is none, and the
// controls that need it are not shown.

import { t } from "./i18n.ts";

/** A photo already in the notebook, waiting for the note to take it. */
export type TakenPhoto = {
  /** The text that shows it in a note. */
  embed: string;
  /** The note with the embed is saved. Until then the phone keeps the photo for the Inbox. */
  kept: () => Promise<void>;
  /** The note cannot take it: it becomes a capture in the Inbox now. Rejects, saying why, when it still waits on the phone. */
  toInbox: () => Promise<void>;
};

export type PhoneWidget = "capture" | "tasks" | "daily" | "note" | "notes";

export type PhoneNative = {
  /** Opens the capture screen with this text in it, and the camera on top when asked. */
  capture: (text: string, photo: boolean) => Promise<void>;
  /** Opens the camera; null when no photo was taken. */
  takePhoto: (notePath: string) => Promise<TakenPhoto | null>;
  /** Keeps the screen on, or no longer. */
  awake?: (on: boolean) => void;
  /** Asks Android to put a widget on the home screen: each is then set up on a screen of its own. False when this launcher cannot be asked. */
  addWidget: (kind: PhoneWidget) => Promise<boolean>;
};

/** One pass of the app over the captures on this phone. */
export type Collected = { saved: string[]; waiting: number; onScreen: number; problem: string | null; refused: { name: string }[]; noDay?: boolean };

/** What is still only on this phone, in words, or went elsewhere than it was sent; empty when everything is where it belongs. */
export function stillOnPhone({ waiting, problem, refused, noDay }: Collected): string {
  if (problem?.startsWith("vault_")) return t("capture.away", "{count} captures wait on this phone until their notebook can be written again.", { count: waiting });
  if (waiting) return t("capture.waiting", "{count} captures are still on this phone and will be moved to the Inbox later.", { count: waiting });
  const file = refused[0];
  if (!file) return noDay ? t("capture.noDay", "The day’s note could not be made, so a capture for it is in the Inbox. Open Daily notes once to choose where they are kept.") : "";
  return t("capture.refused", "{name} is only on this phone, not in your notebook. Open Quick capture to try again or discard it.", { name: file.name });
}

let native: PhoneNative | null = null;
export const setPhoneNative = (next: PhoneNative | null) => { native = next; };
export const phoneNative = () => native;

/**
 * Takes a photo and gives it to the note through `insert`, which answers
 * whether the note now holds it, saved. If not, the photo goes to the Inbox:
 * "inbox". Null when there was no photo.
 */
export async function photoIntoNote(phone: PhoneNative, notePath: string, insert: (embed: string) => Promise<boolean>): Promise<"note" | "inbox" | null> {
  const photo = await phone.takePhoto(notePath);
  if (!photo) return null;
  let saved = false;
  try { saved = await insert(photo.embed); } catch { /* the Inbox takes it */ }
  await (saved ? photo.kept() : photo.toInbox());
  return saved ? "note" : "inbox";
}
