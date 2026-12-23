import { useEffect, useRef, useState, type RefObject } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { annotateLabel } from "./annotate-open";
import type { PdfPlace } from "./attachments";
import { errorMessage } from "./host";
import { t } from "./i18n";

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

export default function PdfView({ url, name, at, annotate }: {
  url: string; name: string; at?: PdfPlace;
  /** Opens the page shown for marks. */
  annotate?: (page: number) => Promise<void>;
}) {
  const { document, error: unreadable } = usePdf(url);
  const [asked, setPage] = useState(at?.page ?? 1);
  const [problem, setProblem] = useState("");
  useEffect(() => { if (at) setPage(at.page); }, [at]);
  const page = document ? Math.min(asked, document.numPages) : asked;
  const canvas = useRef<HTMLCanvasElement>(null);
  const { rendering, error: undrawn } = usePdfPage(document, page, canvas);
  const error = unreadable || undrawn;

  return <section className="attachment-pdf-pages" aria-label={name}>
    {document && (document.numPages > 1 || annotate) && <div className="actions">
      {document.numPages > 1 && <><button type="button" className="secondary" disabled={page === 1}
        onClick={() => setPage(page - 1)}>{t("attachments.previousPage", "Previous page")}</button>
      <span>{t("attachments.pageCount", "{page} of {total}", { page, total: document.numPages })}</span>
      <button type="button" className="secondary" disabled={page === document.numPages}
        onClick={() => setPage(page + 1)}>{t("attachments.nextPage", "Next page")}</button></>}
      {annotate && <button type="button" className="secondary" data-annotate-open onClick={() => {
        setProblem("");
        annotate(page).catch((failed) => setProblem(errorMessage(failed)));
      }}>{annotateLabel()}</button>}
    </div>}
    {problem && <p className="notice" role="alert">{problem}</p>}
    {error ? <p role="alert">{t("attachments.pdfError", "This PDF could not be shown.")}</p>
      : rendering && <p role="status">{t("attachments.pdfLoading", "Loading PDF…")}</p>}
    <canvas ref={canvas} hidden={rendering || error} role="img"
      aria-label={t("attachments.pdfPage", "{name}, page {page}", { name, page })} />
  </section>;
}
