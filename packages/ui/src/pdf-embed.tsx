import { useContext, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { canAnnotate, markEntries, useFileOpening } from "./file-opening";
import { EmbedActionsContext, EmbedBar, useFileItems, FileRow } from "./embed-frame";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { PdfAnnotationList } from "./pdf-annotation-list";
import { usePdf, usePdfPage } from "./pdf-view";

// A PDF in a note, drawn by the app's own reader on every platform: its name,
// one page, and the way to the others.

function Page({ document, page, name, onReady }: { document: PDFDocumentProxy; page: number; name: string; onReady?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { rendering, error } = usePdfPage(document, page, canvas);
  useEffect(() => { if (!rendering) onReady?.(); }, [rendering, onReady]);
  return <>
    {error && <p role="alert">{t("attachments.pdfError", "This PDF could not be shown.")}</p>}
    <canvas ref={canvas} hidden={error} role="img" aria-label={t("attachments.pdfPage", "{name}, page {page}", { name, page })}
      data-pdf-page={rendering ? undefined : page} />
  </>;
}

export default function PdfNoteEmbed({ host, path, url, name, startPage, open, canWrite, list }: {
  host: NoteHost; path: string; url: string; name: string; startPage: number; open: (path: string) => void;
  /** Marks may be saved, where no note around it says so. */
  canWrite?: boolean;
  /** Its annotations are listed below it. */
  list?: boolean;
}) {
  const { document, error } = usePdf(url);
  const [asked, setPage] = useState(startPage);
  const openFile = useFileOpening();
  const { items, problem } = useFileItems(host, path, open);
  const writable = (useContext(EmbedActionsContext) !== null || canWrite) && canAnnotate(host);
  const stage = useRef<HTMLButtonElement>(null);
  useEffect(() => { setPage(startPage); }, [startPage]);
  if (error) return <FileRow host={host} path={path} open={open} note={t("attachments.pdfError", "This PDF could not be shown.")} />;
  const total = document?.numPages ?? 0;
  const page = total ? Math.min(asked, total) : asked;
  const step = (by: number) => { setPage(page + by); stage.current?.scrollTo({ top: 0 }); };
  const marks = writable && document ? markEntries(() => openFile({ path, page, annotate: true })) : null;
  const enlarge = () => openFile({ path, page });
  return <><span className="pdf-embed" contentEditable={false} data-pdf-embed={path}>
    <span className="pdf-head">
      <button type="button" className="file-name" title={path} onClick={() => open(path)}>{name}</button>
      {total > 1 && <Steps page={page} total={total} step={step} />}
      <EmbedBar name={name} className="inline" items={marks ? [marks.item, "-", ...items] : items}
        buttons={[{ label: t("viewer.open", "View larger"), icon: "expand", run: enlarge }, ...(marks ? [marks.button] : [])]} />
    </span>
    {problem && <small role="alert">{problem}</small>}
    <button ref={stage} type="button" className="pdf-stage" aria-label={t("viewer.openNamed", "View {name} larger", { name })}
      disabled={!document} onClick={enlarge}>
      {document ? <Page document={document} page={page} name={name} />
        : <span role="status">{t("attachments.pdfLoading", "Loading PDF…")}</span>}
    </button>
  </span>{list && <PdfAnnotationList document={document} path={path} />}</>;
}

/** The pages of a PDF, one at a time, to look at. */
export function PdfLeaves({ url, name }: { url: string; name: string }) {
  const { document, error } = usePdf(url);
  const [page, setPage] = useState(1);
  if (error) return <p role="alert">{t("attachments.pdfError", "This PDF could not be shown.")}</p>;
  if (!document) return <p role="status">{t("attachments.pdfLoading", "Loading PDF…")}</p>;
  return <span className="pdf-embed">
    {document.numPages > 1 && <span className="pdf-head"><Steps page={page} total={document.numPages} step={(by) => setPage(page + by)} /></span>}
    <span className="pdf-stage"><Page document={document} page={page} name={name} /></span>
  </span>;
}

function Steps({ page, total, step }: { page: number; total: number; step: (by: 1 | -1) => void }) {
  return <span className="pdf-steps">
    <button type="button" className="icobtn back" aria-label={t("attachments.previousPage", "Previous page")} disabled={page <= 1} onClick={() => step(-1)}><Icon name="chevron" /></button>
    <span data-pdf-count>{t("attachments.pageCount", "{page} of {total}", { page, total })}</span>
    <button type="button" className="icobtn" aria-label={t("attachments.nextPage", "Next page")} disabled={page >= total} onClick={() => step(1)}><Icon name="chevron" /></button>
  </span>;
}
