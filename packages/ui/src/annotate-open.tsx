import type { EmbedActions, BarButton } from "./embed-frame";
import { isEditedName } from "./annotate-model";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import type { PopItem } from "./pop-menu";

// The way into the editors for marks on pictures and PDFs. Each editor is a
// file of its own, loaded when it is first opened.

/** Where a note shows the picture: the edited one takes its place there. */
export type PicturePlace = {
  /** The note, and the embed's own target as written. */
  from: string;
  target: string;
  /** `![[…]]`, not `![…](…)`. */
  wiki: boolean;
  retarget: (target: string) => Promise<boolean>;
};
export type PictureJob = { host: NoteHost; path: string; place: PicturePlace | null; onSaved?: (path: string) => void };
export type PdfJob = { host: NoteHost; path: string; page: number };

/** Whether this host can save marks; whether the vault may be written is the caller's to know. */
export const canAnnotate = (host: NoteHost) => Boolean(host.importAttachment && host.readAttachment && host.replaceAttachment);
/** A drawing made of lines (SVG) has no pixels to mark. */
export const canMark = (mime: string) => mime.startsWith("image/") && mime !== "image/svg+xml";

export const annotatePicture = async (job: PictureJob) => (await import("./annotate-picture")).openPictureEditor(job);
export const annotatePdf = async (job: PdfJob) => (await import("./annotate-pdf")).openPdfEditor(job);

export const annotateLabel = () => t("annotate.open", "Annotate");

/** The bar's button and the menu's entries for the marks on a file in a note. */
export function markEntries(run: () => Promise<unknown>, attempt: (action: () => Promise<unknown>) => () => void): { button: BarButton; item: PopItem } {
  const go = attempt(run);
  return { button: { label: annotateLabel(), icon: "marks", run: go }, item: { id: "annotate", label: annotateLabel(), icon: "marks", run: go } };
}

/** The same for a picture, with the way back to the original of an edited one. */
export function pictureEntries({ host, path, mime, actions, link, attempt }: {
  host: NoteHost; path: string; mime: string; actions: EmbedActions | null;
  link: { from: string; target: string; wiki: boolean };
  attempt: (action: () => Promise<unknown>) => () => void;
}): { buttons: BarButton[]; items: PopItem[] } {
  if (!actions || !canAnnotate(host) || !canMark(mime)) return { buttons: [], items: [] };
  const place = { ...link, retarget: actions.retarget };
  const { button, item } = markEntries(() => annotatePicture({ host, path, place }), attempt);
  const items: PopItem[] = [item];
  if (isEditedName(path.slice(path.lastIndexOf("/") + 1))) items.push({ id: "original-picture", icon: "history", label: t("annotate.back", "Back to the original"), run: attempt(async () => {
    const { originalOf, showInNote } = await import("./annotate-picture");
    const original = await originalOf(host, path);
    if (!original) throw new Error(t("annotate.noOriginal", "The original of this picture was not found beside it."));
    await showInNote(host, place, original);
  }) });
  return { buttons: [button], items: [...items, "-"] };
}
