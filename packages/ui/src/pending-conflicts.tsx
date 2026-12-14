import { useEffect, useMemo, useState } from "react";
import { diffLines, foldUnchanged } from "./conflicts";
import type { NoteHost, PendingConflict } from "./host";
import { errorMessage } from "./host";
import { FullScreen } from "./fullscreen";
import { t } from "./i18n";

type Choice = "keep_shown" | "keep_other" | "keep_both";

export function usePendingConflicts(host: NoteHost, refresh: unknown) {
  const [records, setRecords] = useState<PendingConflict[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!host.listPendingConflicts) return;
    let active = true;
    void host.listPendingConflicts().then((items) => {
      if (active) { setRecords(items); setError(""); }
    }, (failure) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host, refresh]);
  return { records, setRecords, error };
}

function sameVersions(a: PendingConflict, b: PendingConflict) {
  return a.path === b.path && a.kind === b.kind && a.shown_revision === b.shown_revision &&
    a.other_revision === b.other_revision && a.shown === b.shown && a.other === b.other &&
    a.heads?.join() === b.heads?.join();
}

export function PendingConflictReview({ host, refresh, canWrite, open, onChanged }: {
  host: NoteHost; refresh: unknown; canWrite: boolean; open: (path: string) => void; onChanged: () => void;
}) {
  const { records, setRecords, error } = usePendingConflicts(host, refresh);
  const [selected, setSelected] = useState<string | null>(null);
  const [both, setBoth] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const record = records.find(({ path }) => path === selected);
  const [loaded, setLoaded] = useState<{ record: PendingConflict; shown: string; other: string } | null>(null);
  const [readError, setReadError] = useState<{ record: PendingConflict; message: string } | null>(null);
  useEffect(() => {
    if (!record || record.binary || (record.shown !== undefined && record.other !== undefined) ||
      !host.readNoteVersion || !record.shown_revision || !record.other_revision) return;
    let active = true;
    void Promise.all([
      host.readNoteVersion(record.path, record.shown_revision),
      host.readNoteVersion(record.path, record.other_revision),
    ]).then(([current, incoming]) => {
      if (active) setLoaded({ record, shown: current.source, other: incoming.source });
    }, (failure) => {
      if (active) setReadError({ record, message: errorMessage(failure) });
    });
    return () => { active = false; };
  }, [host, record]);
  const retained = record && loaded && sameVersions(record, loaded.record) ? loaded : null;
  const shownText = record?.shown ?? retained?.shown;
  const otherText = record?.other ?? retained?.other;
  const textReady = !!record && !record.binary && shownText !== undefined && otherText !== undefined;
  const canLoadText = !!record && !record.binary && !!host.readNoteVersion && !!record.shown_revision && !!record.other_revision;
  const versionError = record && readError && sameVersions(record, readError.record) ? readError.message : null;
  const shown = t("sync.conflictCurrent", "Current version");
  const incoming = t("sync.conflictIncoming", "Incoming version");
  const lines = useMemo(
    () => textReady ? diffLines(shownText ?? "", otherText ?? "") : null,
    [textReady, shownText, otherText],
  );
  const bothVersions = textReady && <div className="pending-comparison">
    <section aria-label={shown}><h4>{shown}</h4><pre>{shownText}</pre></section>
    <section aria-label={incoming}><h4>{incoming}</h4><pre>{otherText}</pre></section>
  </div>;
  const comparison = record && (textReady
    ? (lines === null ? bothVersions
      : !lines.some((line) => line.side !== "same")
        ? <><p className="instruction">{t("sync.conflictSame", "Both versions have the same text.")}</p>{bothVersions}</>
        : <ol className="compare" aria-label={t("sync.differences", "Differences")}>
          {foldUnchanged(lines).map((row, index) => row.kind === "gap" ? (
            <li key={index} className="compare-gap">{row.count === 1 ? t("sync.oneUnchanged", "1 unchanged line") : t("sync.unchangedLines", "{count} unchanged lines", { count: row.count })}</li>
          ) : (
            <li key={index} className={`compare-${row.line.side}`}>
              {row.line.side !== "same" && (
                <span className="compare-side">{row.line.side === "note" ? t("sync.currentShort", "Current") : t("sync.incomingShort", "Incoming")}</span>
              )}
              <span className="compare-text">{row.line.text || " "}</span>
            </li>
          ))}
        </ol>)
    : versionError ? <p role="alert">{versionError}</p>
      : canLoadText ? <p role="status">{t("sync.conflictLoading", "Loading both versions…")}</p>
      : <p className="instruction">{t("sync.binaryConflict", "A text comparison is unavailable for these versions.")}</p>);

  async function resolve(item: PendingConflict, choice: Choice) {
    if (!canWrite || working || !host.resolvePendingConflict || !host.listPendingConflicts) return;
    setWorking(true);
    setMessage("");
    try {
      const current = await host.listPendingConflicts();
      const matching = current.find((candidate) => sameVersions(candidate, item));
      if (!matching || !(await host.resolvePendingConflict(item.path, choice))) {
        setRecords(await host.listPendingConflicts());
        setMessage(t("sync.conflictChanged", "The versions changed. Compare them again before resolving the conflict."));
        return;
      }
      setRecords((items) => items.filter((candidate) => !sameVersions(candidate, item)));
      setSelected(null);
      setBoth(false);
      setMessage(t("sync.conflictResolved", "Conflict resolved."));
      onChanged();
    } catch (failure) {
      setMessage(errorMessage(failure));
    } finally {
      setWorking(false);
    }
  }
  if (!host.listPendingConflicts || (!records.length && !message && !error)) return null;
  const compareLabel = t("sync.compareVersions", "Compare versions");
  return <section className="pending-conflicts" aria-label={t("sync.pendingConflicts", "Changes to review")}>
    <h3>{t("sync.pendingConflicts", "Changes to review")}</h3>
    <p>Choose which version to keep. The other version is kept, so nothing is lost.</p>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    <ul className="sync-conflicts">
      {records.map((item) => <li key={item.path}>
        <button type="button" className="conflict-name" aria-expanded={item.path === selected}
          aria-label={t("sync.compareNote", "Compare {path}", { path: item.path })}
          onClick={() => { setSelected(item.path === selected ? null : item.path); setBoth(false); }}>
          <span>{item.path}</span><small>{compareLabel}</small>
        </button>
        {record?.path === item.path && <div className="conflict-review">
          {comparison}
          <div className="conflict-actions">
            {canWrite && host.resolvePendingConflict && <>
              <button type="button" disabled={working} onClick={() => void resolve(item, "keep_shown")}>{t("sync.keepCurrent", "Keep current version")}</button>
              <button type="button" className="secondary" disabled={working} onClick={() => void resolve(item, "keep_other")}>{t("sync.keepIncoming", "Restore incoming version")}</button>
              <button type="button" className="secondary" disabled={working} onClick={() => void resolve(item, "keep_both")}>
                {item.binary ? t("sync.keepBothFiles", "Keep both files") : t("sync.keepBoth", "Keep both in history")}
              </button>
            </>}
            <button type="button" className="secondary" onClick={() => open(item.path)}>{t("sync.openCurrent", "Open the note")}</button>
            <button type="button" className="secondary" disabled={!textReady}
              onClick={() => setBoth(true)}>{t("sync.openBoth", "Open both versions")}</button>
          </div>
          {both && <FullScreen title={compareLabel} onClose={() => setBoth(false)}>{bothVersions}</FullScreen>}
        </div>}
      </li>)}
    </ul>
  </section>;
}
