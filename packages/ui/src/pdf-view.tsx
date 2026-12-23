import { useEffect, useRef, useState, type RefObject } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

/** The PDF at `url`, closed again when the view leaves. */
export function usePdf(url: string): { document: PDFDocumentProxy | null; error: boolean } {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    const loading = getDocument({ url, useWasm: false, enableXfa: false });
    void loading.promise.then((loaded) => {
      if (live) setDocument(loaded);
    }, () => { if (live) setError(true); });
    return () => {
      live = false;
      void loading.destroy().catch(() => undefined);
    };
  }, [url]);
  return { document, error };
}

/** Draws one page on `canvas`. */
export function usePdfPage(document: PDFDocumentProxy | null, page: number, canvas: RefObject<HTMLCanvasElement | null>) {
  const [error, setError] = useState(false);
  const [rendering, setRendering] = useState(true);
  useEffect(() => {
    if (!document || !canvas.current) return;
    let live = true;
    const surface = canvas.current;
    let cancel: (() => void) | undefined;
    setRendering(true);
    setError(false);
    void document.getPage(page).then(async (pdfPage) => {
      if (!live) return;
      const original = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(2, 1600 / Math.max(original.width, original.height));
      const viewport = pdfPage.getViewport({ scale });
      surface.width = Math.ceil(viewport.width);
      surface.height = Math.ceil(viewport.height);
      const render = pdfPage.render({ canvas: surface, viewport });
      cancel = () => render.cancel();
      await render.promise;
      if (live) setRendering(false);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; cancel?.(); };
  }, [document, page, canvas]);
  return { rendering, error };
}
