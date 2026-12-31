import { keepUpdated } from "./history";
import { useEffect, useMemo, useState } from "react";
import { diffLines, foldUnchanged } from "./conflicts";
import { FullScreen } from "./fullscreen";
import { dateTime } from "./date-format.ts";
import { errorMessage, type LocalVersion, type NoteHost, type NoteVersion, type Snapshot } from "./host";
import { t } from "./i18n";
import { historyRows } from "./note-history-model";
import { propertiesOf } from "./note-parts";
import { Preview } from "./preview";
import type { TimelineRow } from "./timeline";
import { utf8Length } from "./units";

/** Which of the group's devices could not say what they keep. */
function OtherDevices({ devices, onRetry }: { devices: { name: string; versions: unknown }[]; onRetry: () => void }) {
  const named = (state: string) => devices.filter((device) => device.versions === state).map((device) => device.name).join(", ");
  const asking = named("asking"), off = named("off");
  return <>
    {asking && <p className="history-devices" role="status">{t("history.asking", "Asking {names} for the versions kept there…", { names: asking })}</p>}
    {off && <p className="history-devices" role="status"><span>{t("history.deviceOff", "Off or not reachable: {names}. Versions kept only there are not shown now.", { names: off })}</span>{" "}
      <button type="button" className="secondary" onClick={onRetry}>{t("history.askAgain", "Ask again")}</button></p>}
  </>;
}

/** One note's timeline: local snapshots, retained sync versions, and those kept on the group's other devices, merged. */
export function NoteHistory({ host, path, canWrite, onClose, onRestore }: {
  host: NoteHost;
  path: string;
  canWrite: boolean;
  onClose: () => void;
  onRestore: (saved: Snapshot) => void;
}) {
  const [here, setHere] = useState<{ local: LocalVersion[]; sync: NoteVersion[] } | null>(null);
  const [others, setOthers] = useState<{ id: string; name: string; versions: LocalVersion[] | "asking" | "off" }[]>([]);
  const rows = useMemo(() => here && historyRows(here.local, here.sync,
    others.flatMap((device) => Array.isArray(device.versions) ? [{ ...device, versions: device.versions }] : [])), [here, others]);
  const [selected, setSelected] = useState<TimelineRow | null>(null);
  const [comparison, setComparison] = useState<{ current: Snapshot; previous: Snapshot } | null>(null);
  const [diff, setDiff] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadRetry, setLoadRetry] = useState(0);
  const [askRetry, setAskRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const sync = (host.listNoteVersions?.(path) ?? Promise.resolve([])).catch((failure) => {
      if ((failure as { code?: string } | null)?.code !== "no_history" && active) setError(errorMessage(failure));
      return [];
    });
    const local = (host.listLocalVersions?.(path) ?? Promise.resolve([])).catch(() => []);
    void Promise.all([sync, local]).then(([syncVersions, localVersions]) => {
      if (!active) return;
      setHere({ local: localVersions, sync: syncVersions });
    }, (failure) => {
      if (!active) return;
      setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host, path, loadRetry]);

  // The list above does not wait for the other devices: each adds its versions when it answers.
  useEffect(() => {
    if (!host.historyDevices || !host.listDeviceVersions) return;
    let active = true;
    void host.historyDevices().then((devices) => {
      if (!active) return;
      setOthers(devices.map((device) => ({ ...device, versions: "asking" })));
      for (const device of devices) {
        void host.listDeviceVersions!(device.id, path).catch(() => "off" as const).then((versions) => {
          if (active) setOthers((all) => all.map((one) => one.id === device.id ? { ...one, versions } : one));
        });
      }
    }, () => undefined);
    return () => { active = false; };
  }, [host, path, askRetry]);

  // The chosen version stays chosen while others come in. One that is only on
  // another device waits for a click: its text is fetched when it is chosen.
  useEffect(() => {
    if (rows) setSelected((previous) => rows.find((row) => row.revision === previous?.revision) ?? rows.find((row) => row.source !== "device") ?? null);
  }, [rows]);

  useEffect(() => {
    if (!selected || (!host.readNoteVersion && !host.readLocalVersion)) return;
    let active = true;
    const previous = selected.source === "device" ? host.readDeviceVersion?.(selected.at!, path, selected.revision)
      : selected.source === "local" && host.readLocalVersion
      ? host.readLocalVersion(path, selected.revision)
      : host.readNoteVersion?.(path, selected.revision);
    void Promise.all([host.readNote(path), previous]).then(([current, old]) => {
      if (active && old) setComparison({ current, previous: old });
    }, (failure) => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [host, path, selected?.revision, selected?.source, selected?.at, retry]);

  const lines = useMemo(
    () => diff && comparison ? diffLines(comparison.current.source, comparison.previous.source) : null,
    [diff, comparison],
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
      const [now, then] = await Promise.all([current.source, previous.source].map((source) => propertiesOf(host, source)));
      const saved = await host.editNote({ path, revision: current.revision,
        patches: [{ startByte: 0, endByte: utf8Length(current.source), replacement: keepUpdated(previous.source, current.source, { version: then, current: now }) }] });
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
  return <FullScreen title={title} onClose={() => { if (!saving) onClose(); }}>
    <div className="note-history">
      {error && <p role="alert">{error} <button type="button" className="secondary" disabled={saving}
        onClick={() => { setError(""); if (rows) setRetry((count) => count + 1); else setLoadRetry((count) => count + 1); }}>{t("history.retry", "Try again")}</button></p>}
      {!rows && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      <OtherDevices devices={others} onRetry={() => setAskRetry((count) => count + 1)} />
      {rows?.length === 0 && !others.some((device) => device.versions === "asking") && <p>{t("history.noVersions", "No saved versions yet.")}</p>}
      {!!rows?.length && <div className="history-layout">
        <div className="history-timeline">
          <ul aria-label={t("history.retained", "Retained versions")}>
            {rows.map((row) => <li key={row.revision}><button type="button" className="history-revision"
              data-revision={row.revision} aria-pressed={row.revision === selected?.revision} disabled={saving}
              onClick={() => {
                if (row.revision === selected?.revision) return;
                setComparison(null);
                setConfirming(false);
                setError("");
                setSelected(row);
              }}>
              {row.time && <time dateTime={row.time}>{dateTime(Date.parse(row.time))}</time>}
              <span>{row.source === "local" ? t("history.thisDevice", "This device") : row.device || t("history.unknownDevice", "Unknown device")}</span>
              <small data-version-source={row.source}>{t("history.size", "{size} bytes", {
                size: row.change === null ? row.size : `${row.change > 0 ? "+" : ""}${row.change}`,
              })}</small>
            </button></li>)}
          </ul>
        </div>
        <section className="history-preview" aria-label={t("history.selected", "Selected version")}>
          {!selected && <p>{t("history.choose", "Choose a version to read it.")}</p>}
          {selected && !comparison && !error && <p role="status">{t("history.loadingVersion", "Loading version…")}</p>}
          {comparison && <>
            <button type="button" className="secondary history-diff" aria-pressed={diff}
              onClick={() => setDiff((value) => !value)}>{t("history.diff", "Show differences")}</button>
            {!diff
              ? <Preview key={comparison.previous.revision} host={host} note={comparison.previous} canWrite={false}
                onNote={() => {}} onStatus={setError} onRecovery={() => {}} openPath={() => {}} />
              : lines === null
                ? <p>{t("history.diffTooLarge", "This version is too large to compare.")}</p>
                : !changed
                  ? <p>{t("history.same", "This version has the same text as the note now.")}</p>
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
          </>}
        </section>
      </div>}
    </div>
  </FullScreen>;
}
