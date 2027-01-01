import { keepUpdated } from "./history";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FullScreen } from "./fullscreen";
import { asSentence } from "./history-changes.ts";
import { compareVersions, Comparison, kindOf, tooLong, WholeVersion, type Compared, type FileKind } from "./history-compare";
import { VersionDetail, VersionLayout, VersionList, versionFrom, type VersionItem } from "./history-view";
import { errorMessage, type LocalVersion, type NoteHost, type NoteVersion, type Snapshot } from "./host";
import { t } from "./i18n";
import { historyRows } from "./note-history-model";
import { propertiesOf } from "./note-parts";
import { Preview } from "./preview";
import { utf8Length } from "./units";

type Row = ReturnType<typeof historyRows>[number];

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

/** What a version says before it is read: only how long it is, next to the one before. */
function byLength(row: Row): string {
  if (row.change === null) return t("history.oldest", "Oldest kept version");
  return row.change > 0 ? t("history.longer", "Longer than the one before")
    : row.change < 0 ? t("history.shorter", "Shorter than the one before") : t("history.asLong", "As long as the one before");
}

const readVersion = (host: NoteHost, path: string, row: Row): Promise<Snapshot> | undefined =>
  row.source === "device" ? host.readDeviceVersion?.(row.at!, path, row.revision)
    : row.source === "local" && host.readLocalVersion ? host.readLocalVersion(path, row.revision)
      : host.readNoteVersion?.(path, row.revision);

/**
 * What changed in each version since the one before it, for the rows in sight.
 * One is worked out at a time, and one that only another device keeps is not
 * read for it.
 */
function useWords(host: NoteHost, path: string, rows: Row[] | null, current: Snapshot | null) {
  const [words, setWords] = useState<ReadonlyMap<string, string>>(new Map());
  const wanted = useRef<string[]>([]);
  const running = useRef(false);
  const latest = useRef({ rows, current });
  latest.current = { rows, current };
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  /** The texts read last: a row and the one before it are neighbours. */
  const texts = useRef(new Map<string, string>());
  const known = useRef(new Set<string>());

  const want = useCallback((revision: string) => {
    if (!known.current.has(revision) && !wanted.current.includes(revision)) wanted.current.push(revision);
    if (running.current) return;
    running.current = true;
    void (async () => {
      const text = async (row: Row) => {
        const kept = texts.current.get(row.revision);
        if (kept !== undefined) return kept;
        const { source } = (await readVersion(host, path, row))!;
        texts.current.set(row.revision, source);
        if (texts.current.size > 6) texts.current.delete(texts.current.keys().next().value!);
        return source;
      };
      while (wanted.current.length && alive.current) {
        const next = wanted.current.shift()!;
        const { rows, current } = latest.current;
        const at = rows?.findIndex((row) => row.revision === next) ?? -1;
        const isNow = next === NOW;
        const row = rows?.[at], older = isNow ? rows?.[0] : rows?.[at + 1];
        if (!isNow && !row) continue;
        let says = row ? byLength(row) : "";
        try {
          if (older && older.source !== "device" && row?.source !== "device") {
            const [then, now] = [await text(older), isNow ? current!.source : await text(row!)];
            if (then === now) says = t("history.sameAsBefore", "Same as the one before");
            else if (!tooLong(then, now)) says = asSentence((await compareVersions(host, path, then, now, false)).says);
          }
        } catch { /* its length still says something */ }
        known.current.add(next);
        if (alive.current) setWords((all) => new Map(all).set(next, says));
      }
      running.current = false;
    })();
  }, [host, path]);
  // Another device's answer can put a version between two that were compared.
  const order = rows?.map((row) => `${row.revision} ${row.source}`).join();
  const before = useRef(order);
  useEffect(() => {
    if (before.current === order) return;
    before.current = order;
    const again = [...known.current];
    known.current.clear();
    again.forEach(want);
  }, [order, want]);
  return { words, want };
}
const NOW = "now";

const goesBack = (kind: FileKind, when: string): string => {
  switch (kind) {
    case "table": return t("history.goesBack.table", "The table goes back to this version from {when}. How it is now stays in this list, and you can undo it.", { when });
    case "canvas": return t("history.goesBack.canvas", "The canvas goes back to this version from {when}. How it is now stays in this list, and you can undo it.", { when });
    case "drawing": return t("history.goesBack.drawing", "The drawing goes back to this version from {when}. How it is now stays in this list, and you can undo it.", { when });
    case "text": return t("history.goesBack.file", "The file goes back to this version from {when}. How it is now stays in this list, and you can undo it.", { when });
    default: return t("history.goesBack.note", "The note goes back to this version from {when}. How it is now stays in this list, and you can undo it.", { when });
  }
};

/** One note's timeline: local snapshots, retained sync versions, and those kept on the group's other devices, merged. */
export default function NoteHistory({ host, path, canWrite, unfinished = false, onClose, onRestore }: {
  host: NoteHost;
  path: string;
  canWrite: boolean;
  /** Something typed into the note is not saved yet. */
  unfinished?: boolean;
  onClose: () => void;
  /** `before` is the text the version took the place of; `when` is what the version is called. */
  onRestore: (saved: Snapshot, before: Snapshot, when: string) => void;
}) {
  const [here, setHere] = useState<{ local: LocalVersion[]; sync: NoteVersion[] } | null>(null);
  const [current, setCurrent] = useState<Snapshot | null>(null);
  const [others, setOthers] = useState<{ id: string; name: string; versions: LocalVersion[] | "asking" | "off" }[]>([]);
  const rows = useMemo(() => here && historyRows(here.local, here.sync,
    others.flatMap((device) => Array.isArray(device.versions) ? [{ ...device, versions: device.versions }] : [])), [here, others]);
  const [selected, setSelected] = useState<Row | null>(null);
  /** A version was chosen by hand: on a phone it takes the list's place. */
  const [reading, setReading] = useState(false);
  const [comparison, setComparison] = useState<{ current: Snapshot; previous: Snapshot; compared: Compared | null } | null>(null);
  const [look, setLook] = useState<"changes" | "whole">("changes");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadRetry, setLoadRetry] = useState(0);
  const [askRetry, setAskRetry] = useState(0);
  const { words, want } = useWords(host, path, rows, current);
  useEffect(() => {
    let active = true;
    const sync = (host.listNoteVersions?.(path) ?? Promise.resolve([])).catch((failure) => {
      if ((failure as { code?: string } | null)?.code !== "no_history" && active) setError(errorMessage(failure));
      return [];
    });
    const local = (host.listLocalVersions?.(path) ?? Promise.resolve([])).catch(() => []);
    void Promise.all([sync, local, host.readNote(path)]).then(([syncVersions, localVersions, note]) => {
      if (!active) return;
      setCurrent(note);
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
    if (!rows || !current) return;
    const here = rows.filter((row) => row.source !== "device");
    setSelected((previous) => rows.find((row) => row.revision === previous?.revision)
      ?? here.find((row) => row.revision !== current.revision) ?? here[0] ?? null);
    if (rows.length && rows[0].revision !== current.revision) want(NOW);
  }, [rows, current, want]);

  useEffect(() => {
    if (!selected || (!host.readNoteVersion && !host.readLocalVersion)) return;
    let active = true;
    void Promise.all([host.readNote(path), readVersion(host, path, selected)]).then(async ([current, previous]) => {
      if (!previous) return;
      const compared = previous.source === current.source || tooLong(previous.source, current.source) ? null
        : await compareVersions(host, path, previous.source, current.source).catch(() => null);
      if (!active) return;
      setCurrent((known) => known?.revision === current.revision ? known : current);
      setComparison({ current, previous, compared });
    }).catch((failure) => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [host, path, selected?.revision, selected?.source, selected?.at, retry]);

  async function restore() {
    if (!canWrite || unfinished || !comparison || !selected || saving) return;
    const { current, previous } = comparison;
    setSaving(true);
    setError("");
    try {
      // A restore is an ordinary revision-checked write, so it is snapshotted
      // like any other write and this restore can itself be undone.
      const [now, then] = await Promise.all([current.source, previous.source].map((source) => propertiesOf(host, source)));
      const saved = await host.editNote({ path, revision: current.revision,
        patches: [{ startByte: 0, endByte: utf8Length(current.source), replacement: keepUpdated(previous.source, current.source, { version: then, current: now }) }] });
      onRestore(saved, current, versionFrom(selected.time));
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

  const item = (row: Row): VersionItem => ({
    revision: row.revision, time: row.time, source: row.source, kind: row.kind, now: row.revision === current?.revision,
    device: row.source === "local" ? t("history.thisDevice", "This device") : row.device || t("history.unknownDevice", "Unknown device"),
    words: words.get(row.revision),
  });
  const same = !!comparison && comparison.previous.source === comparison.current.source;
  const kind = comparison ? kindOf(path, comparison.current.source) : "note";
  const shown = same || (comparison && !comparison.compared) ? "whole" : look;
  const looks = [
    ...(comparison?.compared ? [{ id: "changes", label: t("history.compareNow", "Compared with now") }] : []),
    { id: "whole", label: t("history.whole", "Whole version") },
  ];
  const says = !canWrite ? t("history.readOnly", "This app opened the vault read-only, so this version cannot be restored here.")
    : unfinished ? t("history.unfinished", "Something you typed in this note is not saved yet. Finish that first, then restore.")
      : same ? t("history.sameNow", "This is how it is now. There is nothing to restore.")
        : selected ? goesBack(kind, versionFrom(selected.time)) : "";

  const title = t("history.title", "Version history");
  return <FullScreen pane title={title} onClose={() => { if (!saving) onClose(); }}>
    <div className="note-history">
      {error && <p role="alert" className="history-problem"><span>{error}</span> <button type="button" className="secondary" disabled={saving}
        onClick={() => { setError(""); if (rows) setRetry((count) => count + 1); else setLoadRetry((count) => count + 1); }}>{t("history.retry", "Try again")}</button></p>}
      {!rows && !error && <p role="status">{t("history.loading", "Loading versions…")}</p>}
      <OtherDevices devices={others} onRetry={() => setAskRetry((count) => count + 1)} />
      {rows?.length === 0 && !others.some((device) => device.versions === "asking") && <div className="history-none">
        <p>{t("history.noVersions", "No saved versions yet.")}</p>
        <p className="instruction">{t("history.noVersionsWhy", "As you write, Frostflake keeps earlier versions here, so you can always go back.")}</p></div>}
      {!!rows?.length && <VersionLayout reading={reading} list={
        <VersionList items={rows.map(item)} top={rows[0].revision === current?.revision ? undefined : { words: words.get(NOW) }}
          selected={selected?.revision ?? null} busy={saving} onSeen={want} onChoose={(revision) => {
            setReading(true);
            if (revision === selected?.revision) return;
            setComparison(null);
            setError("");
            setSelected(rows.find((row) => row.revision === revision)!);
          }} />}>
        {!selected && <p className="instruction">{t("history.choose", "Choose a version to read it.")}</p>}
        {selected && <VersionDetail item={item(selected)} looks={looks} look={shown} onLook={(id) => setLook(id as "changes" | "whole")} onBack={() => setReading(false)}
          restore={{ says: comparison ? says : "", busy: saving, run: canWrite && !unfinished && comparison && !same ? () => void restore() : undefined }}>
          {!comparison && !error && <p role="status">{t("history.loadingVersion", "Loading version…")}</p>}
          {comparison && <>
            {same && <p className="instruction">{t("history.same", "This version is the same as the text now.")}</p>}
            {!same && !comparison.compared && <p className="instruction">{t("history.diffTooLarge", "This version cannot be compared with the text now, so all of it is shown.")}</p>}
            {shown === "changes" ? <>
              <p className="history-since">{t("history.since", "Since this version: {changes}.", { changes: comparison.compared!.says })}</p>
              <Comparison key={comparison.previous.revision} host={host} path={path} compared={comparison.compared!} />
            </> : kind === "note"
              ? <Preview key={comparison.previous.revision} host={host} note={comparison.previous} canWrite={false}
                onNote={() => {}} onStatus={setError} onRecovery={() => {}} openPath={() => {}} />
              : <WholeVersion key={comparison.previous.revision} host={host} path={path} source={comparison.previous.source} />}
          </>}
        </VersionDetail>}
      </VersionLayout>}
    </div>
  </FullScreen>;
}
