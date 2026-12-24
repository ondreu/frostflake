import { lazy, Suspense, useEffect, useState } from "react";
import { fileChanged } from "./attachment-changes";
import { dateTime } from "./date-format.ts";
import type { FileTools } from "./file-opening";
import { FullScreen } from "./fullscreen";
import { errorMessage, type LocalVersion } from "./host";
import { t } from "./i18n";
import { isNotKept } from "./kept-versions";
import type { OpenFile } from "./open-files";

// The version history of a picture or a PDF: what this device kept before each
// save wrote over the file, the original among it, and the way back to it.

const PdfLeaves = lazy(() => import("./pdf-embed").then(({ PdfLeaves }) => ({ default: PdfLeaves })));

export default function FileVersions({ file, tools, canWrite, onClose }: { file: OpenFile; tools: FileTools; canWrite: boolean; onClose: () => void }) {
  const { host } = tools;
  const { path, unsaved } = file.state;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const [rows, setRows] = useState<LocalVersion[] | null>(null);
  /** The file as it was when the list was read: only over that is another version written. */
  const [current, setCurrent] = useState("");
  const [selected, setSelected] = useState<LocalVersion | null>(null);
  const [shown, setShown] = useState<{ revision: string; bytes: Uint8Array<ArrayBuffer>; url: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([host.attachmentVersions!(path), host.readAttachment!(path).then(({ revision }) => revision, () => "")]).then(([next, now]) => {
      if (!live) return;
      // The same bytes can have been kept twice; the row that says what they are stays.
      const rows = next.filter((row, at) => next.findIndex(({ revision }) => revision === row.revision) === at)
        .map((row) => next.find(({ revision, kind }) => revision === row.revision && kind === "original") ?? row);
      setRows(rows);
      setCurrent(now);
      setSelected((before) => rows.find(({ revision }) => revision === before?.revision) ?? rows[0] ?? null);
    }, (failed) => { if (live) setError(errorMessage(failed)); });
    return () => { live = false; };
  }, [host, path, again]);
  const revision = selected?.revision;
  useEffect(() => {
    if (!revision) return;
    let live = true;
    let url = "";
    setShown(null);
    host.readAttachmentVersion!(path, revision).then((bytes) => {
      if (!live) return;
      url = URL.createObjectURL(new Blob([bytes], { type: file.kind?.kind === "pdf" ? "application/pdf" : file.kind?.kind === "image" ? file.kind.mime : "" }));
      setShown({ revision, bytes, url });
    }, (failed) => { if (live) setError(errorMessage(failed)); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [host, path, revision, file]);

  async function restore() {
    if (!shown || busy) return;
    setBusy(true);
    setError("");
    try {
      // An ordinary write: what the file is now is kept first, so this can be undone as well.
      await host.replaceAttachment!({ path, bytes: shown.bytes, expectedRevision: current });
      file.stamp = null;
      fileChanged(path);
      tools.filesChanged();
      onClose();
    } catch (failed) {
      if ((failed as { kind?: string } | null)?.kind === "conflict") {
        setError(t("versions.changed", "{name} was changed meanwhile, so it was not written over. Look again before restoring.", { name }));
        setAgain((count) => count + 1);
      } else setError(isNotKept(failed) ? t("versions.notKept", "The file as it is now could not be stored first, so nothing was restored.") : errorMessage(failed));
      setConfirming(false);
    } finally { setBusy(false); }
  }

  const loading = <p role="status">{t("history.loadingVersion", "Loading version…")}</p>;
  return <FullScreen title={t("versions.title", "Version history of {name}", { name })} onClose={() => { if (!busy) onClose(); }}>
    <div className="note-history file-versions">
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      {rows?.length === 0 && <p>{t("versions.none", "No earlier versions on this device. One is kept each time marks are saved into this file.")}</p>}
      {!!rows?.length && <div className="history-layout">
        <div className="history-timeline">
          <ul aria-label={t("history.retained", "Retained versions")}>
            {rows.map((row) => <li key={row.revision}><button type="button" className="history-revision" data-revision={row.revision} data-version-kind={row.kind}
              aria-pressed={row.revision === revision} disabled={busy} onClick={() => { setSelected(row); setConfirming(false); setError(""); }}>
              {row.kind === "original" && <b>{t("versions.original", "Original")}</b>}
              <time dateTime={row.time}>{dateTime(Date.parse(row.time))}</time>
              <small>{row.revision === current ? t("versions.now", "Same as the file now") : t("versions.size", "{size} KB", { size: Math.max(1, Math.round(row.size / 1024)).toLocaleString("en") })}</small>
            </button></li>)}
          </ul>
        </div>
        <section className="history-preview" aria-label={t("history.selected", "Selected version")}>
          {/* The way back stands above the picture: a tall one would push it out of sight. */}
          {canWrite && shown && revision !== current && (unsaved
            ? <p className="instruction">{t("versions.unsaved", "There are unsaved marks on this file. Save or undo them before restoring.")}</p>
            : !confirming ? <button type="button" data-version="restore" onClick={() => setConfirming(true)}>{t("versions.restore", "Restore this version")}</button>
              : <div className="conflict-actions">
                <p className="instruction">{t("versions.confirm", "Replace the file now with this version? The file as it is stays in the version history, so this can be undone.")}</p>
                <button type="button" data-version="confirm" disabled={busy} onClick={() => void restore()}>{busy ? t("history.restoring", "Restoring…") : t("history.confirm", "Yes, restore this version")}</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>{t("history.cancel", "Cancel")}</button>
              </div>)}
          {!canWrite && <p className="instruction">{t("history.readOnly", "This app opened the vault read-only, so this version cannot be restored here.")}</p>}
          {!shown ? !error && loading : file.kind?.kind === "pdf"
            ? <Suspense fallback={loading}><PdfLeaves key={shown.url} url={shown.url} name={name} /></Suspense>
            : <img src={shown.url} alt={name} />}
        </section>
      </div>}
    </div>
  </FullScreen>;
}
