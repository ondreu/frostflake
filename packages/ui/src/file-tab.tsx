import { lazy, Suspense, useRef, useSyncExternalStore } from "react";
import type { FileTools } from "./file-opening";
import { GridDialog } from "./grid-dialog";
import { t } from "./i18n";
import { watchFiles, type OpenFile } from "./open-files";

// A picture's or a PDF's tab, and the question before unsaved marks go. The
// pages themselves are files of their own, loaded when one is opened.

const PicturePage = lazy(() => import("./picture-page"));
const PdfPage = lazy(() => import("./pdf-page"));

export function FilePage({ file, canWrite, tools }: { file: OpenFile; canWrite: boolean; tools: FileTools }) {
  useSyncExternalStore(watchFiles, () => file.state);
  const Page = file.kind?.kind === "pdf" ? PdfPage : PicturePage;
  return <Suspense fallback={<p className="file-loading" role="status">{t("attachments.loading", "Loading file…")}</p>}>
    <Page key={file.id} file={file} canWrite={canWrite} tools={tools} />
  </Suspense>;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Save, discard or stay. `onStay` hears of the file whose saving still needs the person. */
export function UnsavedMarks({ files, answer, onStay }: { files: OpenFile[]; answer: (leave: boolean) => void; onStay: (file: OpenFile) => void }) {
  const chosen = useRef(false);
  async function saveAll() {
    for (const file of files) {
      while (file.state.busy) await new Promise((done) => setTimeout(done, 100));
      if (file.state.unsaved && !await file.work?.save(false)) { onStay(file); answer(false); return; }
    }
    answer(true);
  }
  const [{ state: { path } }] = files;
  const title = files.length === 1 ? t("annotate.unsavedOne", "Save the marks on {name}?", { name: nameOf(path) }) : t("annotate.unsavedMany", "Save the marks on {count} files?", { count: files.length });
  return <GridDialog label={title} title={title}
    // It closes before it says which of the others was chosen.
    onClose={() => queueMicrotask(() => { if (!chosen.current) answer(false); })}
    cancel={t("annotate.stay", "Keep editing")}
    choices={[{ id: "discard", label: t("annotate.discard", "Discard"), run: () => { chosen.current = true; files.forEach((file) => file.discard()); answer(true); } }]}
    primary={{ id: "save-marks", label: t("common.save", "Save"), run: () => { chosen.current = true; void saveAll(); } }}>
    {files.length > 1 && <ul>{files.map((file) => <li key={file.id}>{nameOf(file.state.path)}</li>)}</ul>}
  </GridDialog>;
}
