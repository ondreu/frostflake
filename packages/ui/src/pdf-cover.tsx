import { useEffect, useRef } from "react";
import { usePdf, usePdfPage } from "./pdf-view";

/** The first page of a PDF as the picture of a card. */
export function PdfCover({ url, onError }: { url: string; onError: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { document, error } = usePdf(url);
  const page = usePdfPage(document, 1, canvas);
  const failed = error || page.error;
  useEffect(() => { if (failed) onError(); }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={canvas} className="bv-cover bv-pdf" aria-hidden="true" data-pdf-cover={page.rendering ? undefined : ""} />;
}
