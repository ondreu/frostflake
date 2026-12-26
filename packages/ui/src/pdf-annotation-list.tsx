import { useEffect, useState, useSyncExternalStore } from "react";
import "./pdf-annotation-list.css";
import { useFileOpening } from "./file-opening";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { filesVersion, findFile, watchFiles } from "./open-files";
import { annotationLink, readAnnotations, type PdfAnnotation, type PdfDocument } from "./pdf-annotations";

// A PDF's annotations under the file in its File object. They are read from the
// PDF each time it is shown; the note's own text is never touched.

/** How many are drawn before the person asks for the rest. */
const FIRST = 50;

export function kindName(kind: string): string {
  switch (kind) {
    case "Highlight": return t("annotate.highlighter", "Highlight");
    case "Underline": case "Squiggly": return t("annotate.underline", "Underline");
    case "StrikeOut": return t("annotate.strikeout", "Strikethrough");
    case "Text": case "Caret": return t("annotate.note", "Note");
    case "Ink": return t("annotate.drawing", "Drawing");
    case "FreeText": return t("annotate.text", "Text");
    case "Stamp": return t("annotate.stamp", "Stamp");
    default: return t("annotate.shape", "Shape");
  }
}
const iconOf = (kind: string): IconName => /^(Highlight|Underline|Squiggly|StrikeOut)$/.test(kind) ? "highlighter" : /^(Text|Caret)$/.test(kind) ? "comment" : kind === "FreeText" ? "type" : kind === "Ink" ? "drawing" : "box";

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** Puts the link to an annotation on the clipboard. */
export const copyAnnotationLink = (path: string, one: PdfAnnotation) => navigator.clipboard.writeText(
  annotationLink(path, one, t("annotate.linkName", "{name}, page {page}", { name: nameOf(path).replace(/\.pdf$/i, ""), page: one.page })));

/** `panel`: in the side panel of the open PDF, where it also says that there are none. `onOpened`: one was chosen. */
export function PdfAnnotationList({ document, path, panel, onOpened }: { document: PdfDocument | null; path: string; panel?: boolean; onOpened?: () => void }) {
  const openFile = useFileOpening();
  const [found, setFound] = useState<PdfAnnotation[] | null>(null);
  const [all, setAll] = useState(false);
  const [said, setSaid] = useState<{ key: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (!document) return;
    let live = true;
    // The list of the file as it was stays until the new one is read.
    void readAnnotations(document, () => live).then((next) => { if (live) setFound(next); }, () => {
      // The file was let go while it was read.
    });
    return () => { live = false; };
  }, [document]);
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), 2500);
    return () => window.clearTimeout(timer);
  }, [said]);
  if (!found || (!found.length && !panel)) return null;
  const keyOf = (one: PdfAnnotation) => `${one.id} ${one.mark}`;
  const heading = <>{t("annotate.listTitle", "Annotations")} {found.length > 0 && <span>{found.length}</span>}</>;
  return <section className={panel ? "pdf-annotations panel-section ctx-section" : "pdf-annotations"} aria-label={t("annotate.list", "Annotations in this PDF")}>
    {panel ? <header><h3 className="panel-section-heading">{heading}</h3></header> : <h2>{heading}</h2>}
    {!found.length && <p className="ctx-empty">{t("annotate.listEmpty", "No annotations yet.")}</p>}
    <ul>
      {found.slice(0, all ? undefined : FIRST).map((one) => {
        const label = t("annotate.listPlace", "Page {page} · {kind}", { page: one.page, kind: kindName(one.kind) });
        const copied = said?.key === keyOf(one) ? said : null;
        return <li key={keyOf(one)}>
          <button type="button" className="pdf-annotation" data-annotation={one.id} onClick={() => { openFile({ path, page: one.page, annotation: one }); onOpened?.(); }}>
            <Icon name={iconOf(one.kind)} />
            <span><small>{label}</small>
              {one.words && <q>{one.words}</q>}
              {one.comment && <span>{one.comment}</span>}</span>
          </button>
          <button type="button" className="icobtn" data-copy-link aria-label={t("annotate.copyLinkOf", "Copy link to {what}", { what: label })} title={t("annotate.copyLink", "Copy link")}
            onClick={() => { copyAnnotationLink(path, one).then(() => setSaid({ key: keyOf(one), failed: false }), () => setSaid({ key: keyOf(one), failed: true })); }}><Icon name={copied && !copied.failed ? "check" : "link"} /></button>
          {copied && <small className="pdf-annotation-said" role={copied.failed ? "alert" : "status"}>{copied.failed
            ? t("annotate.linkFailed", "The link could not be copied.") : t("annotate.linkCopied", "Link copied. Paste it into any note.")}</small>}
        </li>;
      })}
    </ul>
    {!all && found.length > FIRST && <button type="button" className="secondary" onClick={() => setAll(true)}>{t("annotate.showAll", "Show all {count}", { count: found.length })}</button>}
  </section>;
}

/** The same list beside the open PDF, from the file its page has read; a save there brings the new marks here. */
export default function OpenPdfAnnotations({ path, onOpened }: { path: string; onOpened?: () => void }) {
  useSyncExternalStore(watchFiles, filesVersion);
  return <PdfAnnotationList key={path} panel document={findFile(path)?.state.pdf ?? null} path={path} onOpened={onOpened} />;
}
