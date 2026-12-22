// What the Android app can do natively and a browser cannot: its capture
// screen, the camera and the home screen widget. The app registers it at
// start (apps/desktop/src/capture.ts); everywhere else there is none, and the
// controls that need it are not shown.

/** A photo already in the notebook, waiting for the note to take it. */
export type TakenPhoto = {
  /** The text that shows it in a note. */
  embed: string;
  /** The note with the embed is saved. Until then the phone keeps the photo for the Inbox. */
  kept: () => Promise<void>;
  /** The note cannot take it: it becomes a capture in the Inbox now. */
  toInbox: () => Promise<void>;
};

export type PhoneNative = {
  /** Opens the capture screen with this text in it, and the camera on top when asked. */
  capture: (text: string, photo: boolean) => Promise<void>;
  /** Opens the camera; null when no photo was taken. */
  takePhoto: (notePath: string) => Promise<TakenPhoto | null>;
  /** Asks Android to put quick capture on the home screen; false when this launcher cannot be asked. */
  addWidget: () => Promise<boolean>;
};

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
