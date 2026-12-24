// The words of a PDF, read with the PDF.js the viewer uses. It is handed the
// library, so tests run it without a browser.
type PdfText = { items: unknown[] };
type PdfDocument = { numPages: number; getPage(number: number): Promise<{ getTextContent(): Promise<PdfText> }> };
export type PdfLibrary = { getDocument(source: { data: Uint8Array; isEvalSupported: boolean }): { promise: Promise<unknown>; destroy(): Promise<void> } };

const MOST_PAGES = 100;

export async function extractPdfText(library: PdfLibrary, bytes: Uint8Array, from: number, to: number): Promise<{ pages: number; text: string }> {
  // PDF.js takes the buffer over, so it gets its own copy; scripts in the file never run.
  const task = library.getDocument({ data: bytes.slice(), isEvalSupported: false });
  try {
    const document = await task.promise as PdfDocument;
    const parts: string[] = [];
    let length = 0;
    for (let number = from; number <= Math.min(to, document.numPages, from + MOST_PAGES - 1); number++) {
      const content = await (await document.getPage(number)).getTextContent();
      const words = content.items.map((item) => {
        const { str, hasEOL } = item as { str?: string; hasEOL?: boolean };
        return `${str ?? ""}${hasEOL ? "\n" : ""}`;
      }).join("");
      parts.push(`[page ${number}]\n${words.trim()}`);
      length += words.length;
      if (length > 40_000) break;
    }
    return { pages: document.numPages, text: parts.join("\n\n") };
  } finally {
    await task.destroy();
  }
}
