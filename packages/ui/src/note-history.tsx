import { useEffect, useMemo, useState } from "react";
import { diffLines, foldUnchanged } from "./conflicts";
import { FullScreen } from "./fullscreen";
import { errorMessage, type NoteHost, type NoteVersion, type Snapshot } from "./host";
import { t } from "./i18n";
import { utf8Length } from "./units";

export function NoteHistory({ host, path, canWrite, onClose, onRestore }: {
  host: NoteHost;
  path: string;
  canWrite: boolean;
  onClose: () => void;
  onRestore: (saved: Snapshot) => void;
}) {
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [comparison, setComparison] = useState<{ current: Snapshot; previous: Snapshot } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadRetry, setLoadRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void host.listNoteVersions?.(path).then((value) => {
      if (active) setVersions(value);
    }, (failure) => {
      if (!active) return;
      if ((failure as { code?: string } | null)?.code === "no_history") setVersions([]);
      else setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host, path, loadRetry]);

  useEffect(() => {
    if (!selected || !host.readNoteVersion) return;
    let active = true;
    void Promise.all([host.readNote(path), host.readNoteVersion(path, selected)]).then(([current, previous]) => {
      if (active) setComparison({ current, previous });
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
      <p className="instruction">{t("history.intro", "Earlier versions saved by sync. Pick one to see what changed, then restore it as a new version — nothing is overwritten.")}</p>
      {error && <p role="alert" className="banner">{error} <button type="button" className="secondary" disabled={saving}
        onClick={() => { setError(""); setLoadRetry((count) => count + 1); }}>{t("history.retry", "Try again")}</button></p>}
      {versions?.length === 0 && <p>{t("history.empty", "This vault has no retained versions for this note yet. Versions appear here after the note syncs. Turning on sync keeps earlier versions of every note.")}</p>}
      {!versions && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      {!!versions?.length && <div className="history-layout">
        <aside className="history-timeline" aria-label={t("history.retained", "Retained versions")}>
          <p className="history-caption">{t("history.retained", "Retained versions")}</p>
          <ul>
            {versions.map((version) => <li key={version.revision}>
              <button type="button" className="history-revision"
                data-revision={version.revision} aria-pressed={version.revision === selected} disabled={saving}
                onClick={() => {
                  if (version.revision === selected) return;
                  setComparison(null);
                  setError("");
                  setSelected(version.revision);
                }}>
                <span className="history-dot" aria-hidden="true" />
                <span>
                  <b>{version.time ? new Date(version.time).toLocaleString() : version.revision.slice(0, 8)}</b>
                  <small>{version.device || t("history.unknownDevice", "Unknown device")} · {version.size} B</small>
                </span>
              </button>
            </li>)}
          </ul>
        </aside>
        <div className="history-preview">
          {!selected && <div className="history-placeholder">
            <h3>{t("history.current", "Current note")}</h3>
            <p className="instruction">{t("history.pick", "Pick a version to preview it. Restoring keeps the note's history.")}</p>
          </div>}
          {selected && !comparison && !error && <p role="status">{t("history.comparing", "Loading comparison…")}</p>}
          {comparison && <>
            <header className="history-preview-head">
              <div>
                <h3>{t("history.selected", "Selected version")}</h3>
                <small>{shownVersion?.time ? new Date(shownVersion.time).toLocaleString() : ""}{shownVersion?.device ? ` · ${shownVersion.device}` : ""}</small>
              </div>
              {canWrite && comparison.previous.source !== comparison.current.source && !confirming &&
                <button type="button" disabled={saving} onClick={() => setConfirming(true)}>{saving
                  ? t("history.restoring", "Restoring…") : t("history.restore", "Restore this version")}</button>}
              {canWrite && confirming && <div className="conflict-actions">
                <p className="instruction">{t("history.confirmRestore", "Replace the note now with this version? The current text stays in history, so this can be undone.")}</p>
                <button type="button" disabled={saving} onClick={() => void restore()}>{saving
                  ? t("history.restoring", "Restoring…") : t("history.confirm", "Yes, restore this version")}</button>
                <button type="button" className="secondary" disabled={saving} onClick={() => setConfirming(false)}>{t("history.cancel", "Cancel")}</button>
              </div>}
              {!canWrite && <p className="instruction">{t("history.readOnly", "This app opened the vault read-only, so this version cannot be restored here.")}</p>}
            </header>
            <pre className="history-source">{comparison.previous.source}</pre>
            <details className="history-compare">
              <summary>{t("history.compare", "Compare with the current note")}</summary>
              {lines === null
                ? <div className="history-comparison">
                    <section aria-label={t("history.current", "Current note")}><h4>{t("history.current", "Current note")}</h4>
                      <pre>{comparison.current.source}</pre></section>
                    <section aria-label={t("history.selected", "Selected version")}><h4>{t("history.selected", "Selected version")}</h4>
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
            </details>
          </>}
        </div>
      </div>}
    </div>
  </FullScreen>;
}
