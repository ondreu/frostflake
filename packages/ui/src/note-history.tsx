import { useEffect, useState } from "react";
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
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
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
  }, [host, path]);

  useEffect(() => {
    if (!selected || !host.readNoteVersion) return;
    let active = true;
    void Promise.all([host.readNote(path), host.readNoteVersion(path, selected)]).then(([current, previous]) => {
      if (active) setComparison({ current, previous });
    }, (failure) => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [host, path, selected, retry]);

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
      {error && <p role="alert" className="banner">{error}</p>}
      {!versions && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      {versions?.length === 0 && <p>{t("history.empty", "This vault has no retained versions for this note.")}</p>}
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
              {canWrite && comparison.previous.source !== comparison.current.source &&
                <button type="button" disabled={saving} onClick={() => void restore()}>{saving
                  ? t("history.restoring", "Restoring…") : t("history.restore", "Restore this version")}</button>}
            </header>
            <pre className="history-source">{comparison.previous.source}</pre>
            <details className="history-compare">
              <summary>{t("history.compare", "Compare with the current note")}</summary>
              <div className="history-comparison">
                <section aria-label={t("history.current", "Current note")}><h4>{t("history.current", "Current note")}</h4>
                  <pre>{comparison.current.source}</pre></section>
                <section aria-label={t("history.selected", "Selected version")}><h4>{t("history.selected", "Selected version")}</h4>
                  <pre>{comparison.previous.source}</pre></section>
              </div>
            </details>
          </>}
        </div>
      </div>}
    </div>
  </FullScreen>;
}
