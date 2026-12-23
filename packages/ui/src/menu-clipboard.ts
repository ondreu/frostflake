import { appMenu } from "./menu-targets";
import { phoneNative } from "./phone-native.ts";
import { t } from "./i18n";

/** The app's own paste, where the page may not read the clipboard (the desktop). */
export const nativePaste: { current: (() => Promise<boolean>) | null } = { current: null };
/** Android refuses a page the clipboard; there the keyboard and the system's own bar paste. */
export const canPaste = (): boolean => !!nativePaste.current || (!phoneNative() && typeof navigator.clipboard?.readText === "function");

type Field = HTMLInputElement | HTMLTextAreaElement;
const isField = (element: HTMLElement): element is Field => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;

/**
 * Paste from the menu, the way the keyboard does it: the same event with the
 * same content, so a picture is imported and Undo knows about it.
 */
export async function pasteInto(place: HTMLElement): Promise<void> {
  if (!place.contains(document.activeElement)) place.focus();
  if (await nativePaste.current?.().catch(() => false)) return;
  const clip = new DataTransfer();
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) for (const type of item.types) {
      const blob = await item.getType(type);
      if (type.startsWith("text/")) clip.setData(type, await blob.text());
      else if (type.startsWith("image/")) clip.items.add(new File([blob], `${t("menu.pastedImage", "Pasted image")}.${type.slice(6).replace(/\+.*/, "")}`, { type }));
    }
  } catch {
    try { clip.setData("text/plain", await navigator.clipboard.readText()); }
    catch { appMenu.current?.say(t("menu.pasteRefused", "The clipboard could not be read. Press Ctrl+V to paste.")); return; }
  }
  const at = document.activeElement instanceof HTMLElement && place.contains(document.activeElement) ? document.activeElement : place;
  if (!at.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true })) || !isField(at)) return;
  const text = clip.getData("text/plain");
  if (text) document.execCommand("insertText", false, at instanceof HTMLInputElement ? text.replace(/\r?\n/g, " ") : text);
}

/** A picture of the vault, as PNG: the one kind every app takes. */
export async function copyPicture(picture: HTMLImageElement): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.width = picture.naturalWidth || picture.width;
  canvas.height = picture.naturalHeight || picture.height;
  canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const png = new Promise<Blob>((done, failed) => canvas.toBlob((blob) => blob ? done(blob) : failed(new Error("no picture")), "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
/** A picture of another site cannot be read back. */
copyPicture.can = (picture: HTMLImageElement): boolean => typeof ClipboardItem === "function" && !!navigator.clipboard?.write
  && picture.complete && picture.naturalWidth > 0 && /^(blob|data):/.test(picture.currentSrc || picture.src);
