import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { extractPdfText } from "./ai-pdf.ts";

export function pdfText(bytes: Uint8Array, from: number, to: number) {
  GlobalWorkerOptions.workerSrc = workerUrl;
  return extractPdfText({ getDocument }, bytes, from, to);
}
