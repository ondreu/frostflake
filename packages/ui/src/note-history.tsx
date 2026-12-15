import { useEffect, useMemo, useState } from "react";
import { diffLines, foldUnchanged } from "./conflicts";
import { FullScreen } from "./fullscreen";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import { mergeTimeline, type TimelineRow } from "./timeline";
import { utf8Length } from "./units";

/** One note's timeline: local snapshots and retained sync versions merged. */
export function NoteHistory({ host, path, canWrite, onClose, onRestore }: {
  host: NoteHost;
  path: string;
  canWrite: boolean;
  onClose: () => void;
  onRestore: (saved: Snapshot) => void;
}) {
  const [rows, setRows] = useState<TimelineRow[] | null>(null);
  const [selected, setSelected] = useState<TimelineRow | null>(null);
  const [comparison, setComparison] = useState<{ current: Snapshot; previous: Snapshot } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadRetry, setLoadRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const sync = (host.listNoteVersions?.(path) ?? Promise.resolve([])).catch((failure) => {
      if ((failure as { code?: string } | null)?.code === "no_history") return [];
      throw failure;
    });
    const local = (host.listLocalVersions?.(path) ?? Promise.resolve([])).catch(() => []);
    void Promise.all([sync, local]).then(([syncVersions, localVersions]) => {
      if (active) setRows(mergeTimeline(localVersions, syncVersions));
    }, (failure) => {
      if (!active) return;
      setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host, path, loadRetry]);

  useEffect(() => {
    if (!selected || (!host.readNoteVersion && !host.readLocalVersion)) return;
    let active = true;
    const previous = selected.source === "local" && host.readLocalVersion
      ? host.readLocalVersion(path, selected.revision)
      : host.readNoteVersion?.(path, selected.revision);
    void Promise.all([host.readNote(path), previous]).then(([current, old]) => {
      if (active && old) setComparison({ current, previous: old });
    }, (failure) => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [host, path, selected, retry]);

  const lines = useMemo(
    () => comparison ? diffLines(comparison.current.source, comparison.previous.source) : null,
    [comparison],
  );
  const changed = lines !== null && lines.some((line) => line.side !== "same");

  async function restore() {
    if (!canWrite || !comparison || saving) return;
    const { current, previous } = comparison;
    setSaving(true);
    setError("");
    try {
      // A restore is an ordinary revision-checked write, so it is snapshotted
      // like any other write and this restore can itself be undone.
      const saved = await host.editNote({ path, revision: current.revision,
        patches: [{ startByte: 0, endByte: utf8Length(current.source), replacement: previous.source }] });
      onRestore(saved);
    } catch (failure) {
      if ((failure as { kind?: string } | null)?.kind === "conflict") {
        setComparison(null);
        setConfirming(false);
        setRetry((count) => count + 1);
        setError(t("history.changed", "The note changed. Review the updated comparison before restoring."));
      } else {
        setError(errorMessage(failure));
      }
    } finally {
      setSaving(false);
    }
  }

  const title = t("history.title", "Version history");
  const shownVersion = versions?.find((version) => version.revision === selected);
  return <FullScreen title={title} onClose={() => { if (!saving) onClose(); }}>
    <div className="note-history">
      <p className="instruction">{t("history.timelineIntro", "Local snapshots and versions kept by sync, newest first. Pick one to see what changed, then restore it as a new version — nothing is overwritten.")}</p>
      {error && <p role="alert">{error} <button type="button" className="secondary" disabled={saving}
        onClick={() => { setError(""); setLoadRetry((count) => count + 1); }}>{t("history.retry", "Try again")}</button></p>}
      {!rows && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      {rows?.length === 0 && <p>{t("history.empty", "This vault has no retained versions for this note yet. Versions appear here after the note syncs. Turning on sync keeps earlier versions of every note.")}</p>}
      {!!rows?.length && <ul aria-label={t("history.retained", "Retained versions")}>
        {rows.map((row) => <li key={row.revision}><button type="button" className="secondary"
          data-revision={row.revision} aria-pressed={row.revision === selected?.revision} disabled={saving}
          onClick={() => {
            if (row.revision === selected?.revision) return;
            setComparison(null);
            setConfirming(false);
            setError("");
            setSelected(row);
          }}>
          {row.time && <time dateTime={row.time}>{row.time}</time>}
          <span>{row.device || t("history.unknownDevice", "Unknown device")}</span>
          <small data-version-source={row.source}>{row.source === "local"
            ? t("history.localSource", "On this device") : t("history.syncSource", "Sync")} · {row.revision.slice(0, 8)} · {t("history.size", "{size} bytes", { size: row.size })}</small>
        </button></li>)}
      </ul>}
      {selected && !comparison && !error && <p role="status">{t("history.comparing", "Loading comparison…")}</p>}
      {comparison && <div className="history-comparison">
        {lines === null
          ? <div className="pending-comparison">
            <section aria-label={t("history.current", "Current note")}><h3>{t("history.current", "Current note")}</h3>
              <pre>{comparison.current.source}</pre></section>
            <section aria-label={t("history.selected", "Selected version")}><h3>{t("history.selected", "Selected version")}</h3>
              <pre>{comparison.previous.source}</pre></section>
          </div>
          : !changed
            ? <p className="instruction">{t("history.same", "This version has the same text as the note now.")}</p>
            : <ol className="compare" aria-label={t("history.differences", "Differences")}>
              {foldUnchanged(lines).map((row, index) => row.kind === "gap" ? (
                <li key={index} className="compare-gap">{row.count === 1 ? t("history.oneUnchanged", "1 unchanged line") : t("history.unchanged", "{count} unchanged lines", { count: row.count })}</li>
              ) : (
                <li key={index} className={`compare-${row.line.side}`}>
                  {row.line.side !== "same" && (
                    <span className="compare-side">{row.line.side === "note" ? t("history.currentShort", "Now") : t("history.selectedShort", "Then")}</span>
                  )}
                  <span className="compare-text">{row.line.text || " "}</span>
                </li>
              ))}
            </ol>}
        {canWrite && comparison.previous.source !== comparison.current.source && !confirming &&
          <button type="button" disabled={saving} onClick={() => setConfirming(true)}>{saving
            ? t("history.restoring", "Restoring…") : t("history.restore", "Restore as new version")}</button>}
        {canWrite && confirming && <div className="conflict-actions">
          <p className="instruction">{t("history.confirmRestore", "Replace the note now with this version? The current text stays in history, so this can be undone.")}</p>
          <button type="button" disabled={saving} onClick={() => void restore()}>{saving
            ? t("history.restoring", "Restoring…") : t("history.confirm", "Yes, restore this version")}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => setConfirming(false)}>{t("history.cancel", "Cancel")}</button>
        </div>}
        {!canWrite && <p className="instruction">{t("history.readOnly", "This app opened the vault read-only, so this version cannot be restored here.")}</p>}
      </div>}
    </div>
  </FullScreen>;
}
