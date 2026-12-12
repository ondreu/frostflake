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
  return <FullScreen title={title} onClose={() => { if (!saving) onClose(); }}>
    <div className="note-history">
      {error && <p role="alert">{error}</p>}
      {!versions && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      {versions?.length === 0 && <p>{t("history.empty", "This vault has no retained versions for this note.")}</p>}
      {!!versions?.length && <ul aria-label={t("history.retained", "Retained versions")}>
        {versions.map((version) => <li key={version.revision}><button type="button" className="secondary"
          data-revision={version.revision} aria-pressed={version.revision === selected} disabled={saving}
          onClick={() => {
            if (version.revision === selected) return;
            setComparison(null);
            setError("");
            setSelected(version.revision);
          }}>
          {version.time && <time dateTime={version.time}>{version.time}</time>}
          <span>{version.device || t("history.unknownDevice", "Unknown device")}</span>
          <small>{version.revision.slice(0, 8)} · {t("history.size", "{size} bytes", { size: version.size })}</small>
        </button></li>)}
      </ul>}
      {selected && !comparison && !error && <p role="status">{t("history.comparing", "Loading comparison…")}</p>}
      {comparison && <div className="history-comparison">
        <div className="pending-comparison">
          <section aria-label={t("history.current", "Current note")}><h3>{t("history.current", "Current note")}</h3>
            <pre>{comparison.current.source}</pre></section>
          <section aria-label={t("history.selected", "Selected version")}><h3>{t("history.selected", "Selected version")}</h3>
            <pre>{comparison.previous.source}</pre></section>
        </div>
        {canWrite && comparison.previous.source !== comparison.current.source &&
          <button type="button" disabled={saving} onClick={() => void restore()}>{saving
            ? t("history.restoring", "Restoring…") : t("history.restore", "Restore as new version")}</button>}
      </div>}
    </div>
  </FullScreen>;
}
