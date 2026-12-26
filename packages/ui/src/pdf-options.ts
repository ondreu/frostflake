// The choices of the PDF export, and the page breaks the user set. Neither is
// ever written into the note: the choices are kept for this device, the breaks
// for this note on this device.

export const PAPERS = { a4: [210, 297], a5: [148, 210], letter: [215.9, 279.4], legal: [215.9, 355.6] } as const;
export type Paper = keyof typeof PAPERS;
export type PdfOptions = {
  paper: Paper;
  margins: "narrow" | "normal" | "wide";
  text: "small" | "normal" | "large";
  title: "none" | "top" | "cover";
  numbers: boolean;
};
const CHOICES: { [K in keyof PdfOptions]: readonly PdfOptions[K][] } = {
  paper: Object.keys(PAPERS) as Paper[], margins: ["narrow", "normal", "wide"], text: ["small", "normal", "large"], title: ["none", "top", "cover"], numbers: [true, false],
};
/** Letter where paper is sold in inches. */
export const defaults = (locale: string): PdfOptions => ({ paper: /-(US|CA|MX|PH)\b/i.test(locale) ? "letter" : "a4", margins: "normal", text: "normal", title: "top", numbers: true });

export function readOptions(saved: string | null, locale: string): PdfOptions {
  const out = defaults(locale) as Record<string, unknown>;
  try {
    const found = JSON.parse(saved ?? "{}") as Record<string, unknown> | null;
    for (const [name, allowed] of Object.entries(CHOICES)) if ((allowed as readonly unknown[]).includes(found?.[name])) out[name] = found![name];
  } catch { /* what cannot be read is as if it was never saved */ }
  return out as PdfOptions;
}

/** A break before a letter of a block. `key` names the block by what is in it, so a changed block loses its breaks, not others. */
export type Break = { key: string; offset: number; /** For places with the same letter: which of them. */ nth: number };
export type Breaks = {
  added: Break[];
  /** Breaks written in the note that this export goes over. */
  skipped: string[];
};
export const NO_BREAKS: Breaks = { added: [], skipped: [] };
export const sameBreak = (a: Break, b: Break) => a.key === b.key && a.offset === b.offset && a.nth === b.nth;

export function readBreaks(saved: string | null): Breaks {
  try {
    const found = JSON.parse(saved ?? "null") as Partial<Breaks> | null;
    return {
      added: (found?.added ?? []).filter((one) => typeof one?.key === "string" && Number.isInteger(one.offset) && Number.isInteger(one.nth)),
      skipped: (found?.skipped ?? []).filter((one) => typeof one === "string"),
    };
  } catch { return NO_BREAKS; }
}

/** Paper, margin and text in CSS pixels, 96 to the inch; a pixel is 0.75 pt. */
export function geometry({ paper, margins, text }: Pick<PdfOptions, "paper" | "margins" | "text">) {
  const px = (mm: number) => mm * 96 / 25.4;
  const [width, height] = PAPERS[paper].map(px);
  const base = paper === "a5" ? .72 : 1;
  const side = px({ narrow: 14, normal: 22, wide: 32 }[margins] * base), top = px({ narrow: 14, normal: 21, wide: 28 }[margins] * base), bottom = px({ narrow: 17, normal: 24, wide: 30 }[margins] * base);
  return { width, height, side, top, bottom, room: { width: width - 2 * side, height: height - top - bottom }, size: { small: 12, normal: 13.6, large: 16 }[text] };
}
export type Geometry = ReturnType<typeof geometry>;

/** Whether a piece of HTML asks for a new page, as many note apps write it. */
export const asksForPage = (html: string) => /^<(div|p|hr|br|span)\b[^>]*style\s*=\s*["'][^"']*\b(page-break-(after|before)\s*:\s*always|break-(after|before)\s*:\s*page)\b[^"']*["'][^>]*>\s*(<\/\1>)?\s*$/i.test(html.trim());

/** `Plan 2027.pdf`, without what a file name cannot hold. */
export const pdfName = (title: string) => `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 120) || "Note"}.pdf`;
