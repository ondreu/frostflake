import { createContext, useContext } from "react";
import type { EmbedActions, BarButton } from "./embed-frame";
import { isEditedName } from "./annotate-model";
import type { NoteHost, Snapshot } from "./host";
import { t } from "./i18n";
import type { NotePicture, OpenFile, Spot } from "./open-files";
import type { AnnotationRef } from "./pdf-annotations";
import type { PopItem } from "./pop-menu";

// The way from a note to the page of a picture or a PDF: a tab of its own in
// the middle panel, where it is read and where marks are made on it.

export type FileRequest = {
  /** A path in the vault, or the address of a picture on the internet. */
  path: string;
  /** With its tools. */
  annotate?: boolean;
  /** The page of a PDF, from 1. */
  page?: number;
  /** An annotation to show there. */
  annotation?: AnnotationRef;
  /** Where a note shows this picture, and that note's pictures. */
  spot?: Spot | null;
  pictures?: NotePicture[];
};
/** Opens a file's own tab; null where there are no tabs. */
export const FileOpening = createContext<((request: FileRequest) => void) | null>(null);
export const useFileOpening = () => useContext(FileOpening) ?? (() => {});

/** What the page of a file asks of the app. The same object for as long as the vault is open. */
export type FileTools = {
  host: NoteHost;
  /** The page fills a phone, whose Back leaves it. */
  phone: boolean;
  /** Another file takes this one's place in its tab. */
  instead(file: OpenFile, request: FileRequest): void;
  /** Its marks went into a file of another name: the tab goes on with that one. */
  goOn(file: OpenFile, path: string): void;
  /** A note was written. */
  noteSaved(note: Snapshot): void;
  /** Something to know once the page is not looked at any more. */
  say(message: string): void;
  /** Files came or changed. */
  filesChanged(): void;
  /** Leaves the page as Back does, after the question about unsaved marks. */
  leave(file: OpenFile): void;
};

/** Whether this host can save marks; whether the vault may be written is the caller's to know. */
export const canAnnotate = (host: NoteHost) => Boolean(host.importAttachment && host.readAttachment && host.replaceAttachment);
/** A drawing made of lines (SVG) has no pixels to mark. */
export const canMark = (mime: string) => mime.startsWith("image/") && mime !== "image/svg+xml";
/** The files whose page this is. */
export const hasFilePage = (path: string) => /\.(pdf|png|jpe?g|gif|webp|bmp|tiff?|svg|avif|heic|heif|ico)$/i.test(path);

export const annotateLabel = () => t("annotate.open", "Annotate");

/** The bar's button and the menu's entry for the marks on a file in a note. */
export function markEntries(run: () => void): { button: BarButton; item: PopItem } {
  return { button: { label: annotateLabel(), icon: "marks", run }, item: { id: "annotate", label: annotateLabel(), icon: "marks", run } };
}

/** The same for a picture, with the way back to the original of an edited one. */
export function pictureEntries({ host, path, mime, actions, link, annotate, attempt }: {
  host: NoteHost; path: string; mime: string; actions: EmbedActions | null;
  /** The note, and how its embed names the picture. */
  link: { from: string; target: string; wiki: boolean };
  annotate: () => void;
  attempt: (action: () => Promise<unknown>) => () => void;
}): { buttons: BarButton[]; items: PopItem[] } {
  if (!actions || !canAnnotate(host) || !canMark(mime)) return { buttons: [], items: [] };
  const { button, item } = markEntries(annotate);
  const items: PopItem[] = [item];
  if (isEditedName(path.slice(path.lastIndexOf("/") + 1))) items.push({ id: "original-picture", icon: "history", label: t("annotate.back", "Back to the original"), run: attempt(async () => {
    const { originalOf, targetFor } = await import("./picture-work");
    const original = await originalOf(host, path);
    if (!original) throw new Error(t("annotate.noOriginal", "The original of this picture was not found beside it."));
    await actions.retarget(await targetFor(host, link, original));
  }) });
  return { buttons: [button], items: [...items, "-"] };
}

// ---- The pictures of a note ----

/** What the frame of a drawn picture says of it, for `picturesAround`. */
export const pictureData = (from: string, path: string) => ({ "data-picture": path, "data-picture-from": from });

/** The place of the picture drawn in `frame` in its note, and the note's pictures in reading order. */
export function picturesAround(frame: HTMLElement): { spot: Spot | null; pictures: NotePicture[] } {
  const note = frame.closest(".preview") ?? frame.parentElement!;
  const frames = Array.from(note.querySelectorAll<HTMLElement>("[data-picture]"));
  const spotOf = (one: HTMLElement): Spot | null => {
    const { picture: path = "", pictureFrom = "" } = one.dataset;
    // A text card is a note only on the screen: its words are in the canvas, in an order of their own.
    const card = /^(.*\.canvas)#card-/.exec(pictureFrom);
    if (card || /\.canvas$/i.test(pictureFrom)) return { from: card?.[1] ?? pictureFrom, path, nth: null, of: 1 };
    const same = frames.filter(({ dataset }) => dataset.picture === path && dataset.pictureFrom === pictureFrom);
    return { from: pictureFrom, path, nth: same.indexOf(one), of: same.length };
  };
  return {
    spot: frame.dataset.pictureFrom ? spotOf(frame) : null,
    pictures: frames.filter((one) => one === frame || (one.querySelector("img")?.naturalWidth ?? 0) > 0).map((one): NotePicture => {
      const { picture: path = "", pictureName: name } = one.dataset;
      return one.dataset.pictureFrom ? { path, name: name ?? path.slice(path.lastIndexOf("/") + 1), spot: spotOf(one) } : { path: null, url: path, name: name ?? path };
    }),
  };
}
