// The annotations in a PDF: what a list of them says, and the link that leads
// to one. All of it is read from the file; nothing here is kept anywhere else.
// Pure, so `node --test` runs it.

/**
 * Which annotation of a PDF is meant. `id` is its object in the file, as in
 * Obsidian's links; `mark` tells what lies where it lay. Another program may
 * number the objects anew, and a restored file may give a number again: the
 * mark finds the annotation then, and never lets another one pass for it.
 */
export type AnnotationRef = { id: string; mark?: string };
export type AnnotationPlace = { page: number; annotation?: AnnotationRef };

export type PdfAnnotation = {
  id: string; mark: string; page: number;
  /** The standard's own name: Highlight, Text, Ink… */
  kind: string;
  /** What its author wrote. */
  comment: string;
  /** The words of the page it marks. */
  words: string;
  /** Its places on the page, in the PDF's own space: four corners each, or two of one box. */
  places: number[][];
  popup?: string;
  /** A note without a picture of its own. */
  bare: boolean;
};

type Raw = {
  id?: string; subtype?: string; rect?: ArrayLike<number>; quadPoints?: ArrayLike<number> | null; popupRef?: string | null;
  contentsObj?: { str?: string }; overlaidText?: string; hasAppearance?: boolean;
};
type PdfPage = { getAnnotations(): Promise<unknown[]> };
export type PdfDocument = { numPages: number; getPage(page: number): Promise<PdfPage> };

const LISTED = /^(Highlight|Underline|StrikeOut|Squiggly|Text|Ink|FreeText|Square|Circle|Line|PolyLine|Polygon|Stamp|Caret)$/;

/** FNV-1a over the kind and the places, to a tenth of a point. */
function markOf(kind: string, places: number[][]): string {
  let hash = 0x811C9DC5;
  for (const sign of `${kind} ${places.flat().map((value) => (Math.round(value * 10) / 10 || 0).toFixed(1)).join(" ")}`) {
    hash = Math.imul(hash ^ sign.charCodeAt(0), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** The marked words as running text; a word cut at the end of a line stays whole. */
const running = (text: string) => text.replace(/(\p{L})[-\u00AD\u2010]\s*\n\s*/gu, "$1").replace(/\s+/g, " ").trim();

/** The annotations among what the PDF library found on a page: no links, form fields or pop-ups. */
export function annotationsOf(found: unknown[], page: number): PdfAnnotation[] {
  return (found as Raw[]).filter(({ id, subtype, rect }) => id && rect && LISTED.test(subtype ?? "")).map((one) => {
    const quads = one.quadPoints?.length ? Array.from(one.quadPoints) : [];
    const places = quads.length ? Array.from({ length: Math.floor(quads.length / 8) }, (_, at) => quads.slice(at * 8, at * 8 + 8)) : [Array.from(one.rect!)];
    return { id: one.id!, mark: markOf(one.subtype!, places), page, kind: one.subtype!, comment: (one.contentsObj?.str ?? "").trim(), words: running(one.overlaidText ?? ""),
      places, popup: one.popupRef ?? undefined, bare: one.subtype === "Text" && !one.hasAppearance };
  });
}

const readPage = async (document: PdfDocument, page: number) => annotationsOf(await (await document.getPage(page)).getAnnotations(), page);

/** Every annotation, page by page and from the top down. Stops early when `wanted` says no. */
export async function readAnnotations(document: PdfDocument, wanted: () => boolean = () => true): Promise<PdfAnnotation[]> {
  const all: PdfAnnotation[] = [];
  const top = ({ places: [place] }: PdfAnnotation) => Math.max(...place.filter((_, at) => at % 2 === 1));
  for (let page = 1; page <= document.numPages && wanted(); page += 1) {
    // One page that cannot be read hides only its own.
    all.push(...(await readPage(document, page).catch(() => [])).sort((a, b) => top(b) - top(a)));
  }
  return all;
}

const fits = (ref: AnnotationRef) => (one: PdfAnnotation) => ref.mark ? one.mark === ref.mark : one.id === ref.id;
/** The annotation a link names, on its page first, then on any other: pages may have come before it. Null when it is gone. */
export async function findAnnotation(document: PdfDocument, { page, annotation }: Required<AnnotationPlace>): Promise<PdfAnnotation | null> {
  const pages = [page, ...Array.from({ length: document.numPages }, (_, at) => at + 1).filter((one) => one !== page)];
  for (const one of pages) {
    if (one > document.numPages) continue;
    const all = (await readPage(document, one).catch(() => [])).filter(fits(annotation));
    const found = all.find(({ id }) => id === annotation.id) ?? all[0];
    if (found) return found;
  }
  return null;
}

/** `page=3&annotation=12R&mark=1a2b3c4d`, what follows the `#` of a link. */
export const placeText = ({ page, id, mark }: Pick<PdfAnnotation, "page" | "id" | "mark">) => `page=${page}&annotation=${id}&mark=${mark}`;

/** The place in a PDF that a link's part after `#` names; undefined when it names none. */
export function placeIn(text: string | undefined): AnnotationPlace | undefined {
  if (!text || !/^(?:page|annotation)=/i.test(text)) return undefined;
  const parts = new URLSearchParams(text);
  const page = Number(parts.get("page"));
  const id = parts.get("annotation");
  return { page: Number.isSafeInteger(page) && page > 0 ? page : 1, ...(id ? { annotation: { id, mark: parts.get("mark") ?? undefined } } : {}) };
}

/** What a list or a link calls an annotation: the words it marks, else what its author wrote. */
export const wordsOf = ({ words, comment }: Pick<PdfAnnotation, "words" | "comment">) => words || comment;

/** A link to an annotation for any note. `named` is "manual, page 3", in the app's language. */
export function annotationLink(path: string, one: PdfAnnotation, named: string): string {
  const plain = (text: string) => text.replace(/[[\]|\\`*_~<>#^$\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const all = plain(wordsOf(one));
  const short = all.length > 48 ? `${all.slice(0, 48).replace(/\s+\S*$/, "")}…` : all;
  return `[[${path}#${placeText(one)}|${plain(named)}${short ? `: ${short}` : ""}]]`;
}
