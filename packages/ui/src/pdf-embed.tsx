import { useContext, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { annotatePdf, canAnnotate, markEntries } from "./annotate-open";
import { EmbedActionsContext, EmbedBar, useFileItems, FileRow } from "./embed-frame";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { MediaViewer } from "./media-viewer";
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

export default function PdfNoteEmbed({ host, path, url, name, startPage, open }: {
  host: NoteHost; path: string; url: string; name: string; startPage: number; open: (path: string) => void;
}) {
  const { document, error } = usePdf(url);
  const [asked, setPage] = useState(startPage);
  const [large, setLarge] = useState(false);
  const { items, problem, run } = useFileItems(host, path, open);
  const writable = useContext(EmbedActionsContext) !== null && canAnnotate(host);
  const stage = useRef<HTMLButtonElement>(null);
  useEffect(() => { setPage(startPage); }, [startPage]);
  if (error) return <FileRow host={host} path={path} open={open} note={t("attachments.pdfError", "This PDF could not be shown.")} />;
  const total = document?.numPages ?? 0;
  const page = total ? Math.min(asked, total) : asked;
  const step = (by: number) => { setPage(page + by); stage.current?.scrollTo({ top: 0 }); };
  const marks = writable && document ? markEntries(() => annotatePdf({ host, path, page }), run) : null;
  return <span className="pdf-embed" contentEditable={false} data-pdf-embed={path}>
    <span className="pdf-head">
      <button type="button" className="file-name" title={path} onClick={() => open(path)}>{name}</button>
      {total > 1 && <span className="pdf-steps">
        <button type="button" className="icobtn back" aria-label={t("attachments.previousPage", "Previous page")} disabled={page <= 1} onClick={() => step(-1)}><Icon name="chevron" /></button>
        <span data-pdf-count>{t("attachments.pageCount", "{page} of {total}", { page, total })}</span>
        <button type="button" className="icobtn" aria-label={t("attachments.nextPage", "Next page")} disabled={page >= total} onClick={() => step(1)}><Icon name="chevron" /></button>
      </span>}
      <EmbedBar name={name} className="inline" items={marks ? [marks.item, "-", ...items] : items}
        buttons={[{ label: t("embed.enlarge", "Enlarge"), icon: "expand", run: () => setLarge(true) }, ...(marks ? [marks.button] : [])]} />
    </span>
    {problem && <small role="alert">{problem}</small>}
    <button ref={stage} type="button" className="pdf-stage" aria-label={t("embed.enlargeNamed", "Enlarge {name}", { name })}
      disabled={!document} onClick={() => setLarge(true)}>
      {document ? <Page document={document} page={page} name={name} />
        : <span role="status">{t("attachments.pdfLoading", "Loading PDF…")}</span>}
    </button>
    {large && document && <MediaViewer name={name} index={page - 1} total={total} onStep={(index) => setPage(index + 1)} onClose={() => setLarge(false)} onAnnotate={marks?.button.run}>
      <Page document={document} page={page} name={name} />
    </MediaViewer>}
  </span>;
}
