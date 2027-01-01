import { lazy, Suspense, useEffect, useState } from "react";
import { fileChanged } from "./attachment-changes";
import type { FileTools } from "./file-opening";
import { FullScreen } from "./fullscreen";
import { restoreUndoProblem } from "./history-undo.ts";
import { BesideNow, VersionDetail, VersionLayout, VersionList, versionFrom, type VersionItem } from "./history-view";
import { errorMessage, type LocalVersion } from "./host";
import { t } from "./i18n";
import { isNotKept } from "./kept-versions";
import type { OpenFile } from "./open-files";
import type { Said } from "./said";

// The version history of a picture or a PDF: what this device kept before each
// save wrote over the file, the original among it, and the way back to it.

const PdfLeaves = lazy(() => import("./pdf-embed").then(({ PdfLeaves }) => ({ default: PdfLeaves })));

const megabytes = (size: number) => size >= 1_048_576 ? t("versions.sizeMb", "{size} MB", { size: (size / 1_048_576).toFixed(1) })
  : t("versions.size", "{size} KB", { size: Math.max(1, Math.round(size / 1024)).toLocaleString("en") });

export default function FileVersions({ file, tools, canWrite, onClose, onRestored }: { file: OpenFile; tools: FileTools; canWrite: boolean; onClose: () => void;
  /** What was done, with the way back. */
  onRestored: (said: Said) => void }) {
  const { host } = tools;
  const { path, unsaved } = file.state;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const image = file.kind?.kind === "image";
  const [rows, setRows] = useState<LocalVersion[] | null>(null);
  /** The file as it was when the list was read: only over that is another version written. */
  const [current, setCurrent] = useState("");
  const [now, setNow] = useState("");
  const [selected, setSelected] = useState<LocalVersion | null>(null);
  const [reading, setReading] = useState(false);
  const [look, setLook] = useState("changes");
  const [shown, setShown] = useState<{ revision: string; bytes: Uint8Array<ArrayBuffer>; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  const mime = file.kind?.kind === "pdf" ? "application/pdf" : file.kind?.kind === "image" ? file.kind.mime : "";
  useEffect(() => {
    let live = true;
    let url = "";
    Promise.all([host.attachmentVersions!(path), host.readAttachment!(path).catch(() => null)]).then(([next, file]) => {
      if (!live) return;
      // The same bytes can have been kept twice; the row that says what they are stays.
      const rows = next.filter((row, at) => next.findIndex(({ revision }) => revision === row.revision) === at)
        .map((row) => next.find(({ revision, kind }) => revision === row.revision && kind === "original") ?? row);
      const now = file?.revision ?? "";
      if (file && image) { url = URL.createObjectURL(new Blob([file.bytes], { type: mime })); setNow(url); }
      setRows(rows);
      setCurrent(now);
      setSelected((before) => rows.find(({ revision }) => revision === before?.revision) ?? rows.find(({ revision }) => revision !== now) ?? rows[0] ?? null);
    }, (failed) => { if (live) setError(errorMessage(failed)); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [host, path, again, image, mime]);
  const revision = selected?.revision;
  useEffect(() => {
    if (!revision) return;
    let live = true;
    let url = "";
    setShown(null);
    host.readAttachmentVersion!(path, revision).then((bytes) => {
      if (!live) return;
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setShown({ revision, bytes, url });
    }, (failed) => { if (live) setError(errorMessage(failed)); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [host, path, revision, mime]);

  async function restore() {
    if (!shown || !selected || busy) return;
    setBusy(true);
    setError("");
    const written = () => {
      file.stamp = null;
      fileChanged(path);
      tools.filesChanged();
    };
    try {
      // An ordinary write: what the file is now is kept first, so this can be undone as well.
      const saved = await host.replaceAttachment!({ path, bytes: shown.bytes, expectedRevision: current });
      written();
      onRestored({
        text: t("history.restoredFrom", "Restored the version from {when}.", { when: versionFrom(selected.time) }),
        undo: async () => {
          await host.replaceAttachment!({ path, bytes: await host.readAttachmentVersion!(path, current), expectedRevision: saved });
          written();
        },
        failed: restoreUndoProblem,
      });
      onClose();
    } catch (failed) {
      if ((failed as { kind?: string } | null)?.kind === "conflict") {
        setError(t("versions.changed", "{name} was changed meanwhile, so it was not written over. Look again before restoring.", { name }));
        setAgain((count) => count + 1);
      } else setError(isNotKept(failed) ? t("versions.notKept", "The file as it is now could not be stored first, so nothing was restored.") : errorMessage(failed));
    } finally { setBusy(false); }
  }

  const loading = <p role="status">{t("history.loadingVersion", "Loading version…")}</p>;
  const item = (row: LocalVersion): VersionItem => ({ revision: row.revision, time: row.time, kind: row.kind, now: row.revision === current,
    words: row.kind === "original" ? t("versions.originalWords", "Original, before any marks") : t("versions.earlier", "Earlier version"), device: megabytes(row.size) });
  const same = revision === current;
  const compares = image && !same && !!now;
  const says = !canWrite ? t("history.readOnly", "This app opened the vault read-only, so this version cannot be restored here.")
    : unsaved ? t("versions.unsaved", "There are unsaved marks on this file. Save or undo them before restoring.")
      : same ? t("history.sameNow", "This is how it is now. There is nothing to restore.")
        : selected ? t("versions.goesBack", "The file goes back to this version from {when}. How it is now stays in this list, and you can undo it.", { when: versionFrom(selected.time) }) : "";
  const picture = shown && <img src={shown.url} alt={name} />;
  return <FullScreen title={t("versions.title", "Version history of {name}", { name })} pane onClose={() => { if (!busy) onClose(); }}>
    <div className="note-history file-versions">
      {error && <p role="alert" className="history-problem">{error}</p>}
      {!rows && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      {rows?.length === 0 && <div className="history-none"><p>{t("history.noVersions", "No saved versions yet.")}</p>
        <p className="instruction">{t("versions.none", "No earlier versions on this device. One is kept each time marks are saved into this file.")}</p></div>}
      {!!rows?.length && selected && <VersionLayout reading={reading} list={
        <VersionList items={rows.map(item)} top={rows.some((row) => row.revision === current) ? undefined : {}} selected={revision ?? null} busy={busy}
          onChoose={(revision) => { setSelected(rows.find((row) => row.revision === revision)!); setReading(true); setError(""); }} />}>
        <VersionDetail item={item(selected)} look={compares ? look : "whole"} onLook={setLook} onBack={() => setReading(false)}
          looks={[...(compares ? [{ id: "changes", label: t("history.compareNow", "Compared with now") }] : []), { id: "whole", label: t("history.whole", "Whole version") }]}
          restore={{ says, busy, run: canWrite && !unsaved && shown && !same ? () => void restore() : undefined }}>
          {!shown ? !error && loading : file.kind?.kind === "pdf"
            ? <Suspense fallback={loading}><PdfLeaves key={shown.url} url={shown.url} name={name} /></Suspense>
            : compares && look === "changes" ? <BesideNow then={picture} now={<img src={now} alt={t("versions.nowAlt", "{name} as it is now", { name })} />} /> : picture}
        </VersionDetail>
      </VersionLayout>}
    </div>
  </FullScreen>;
}
