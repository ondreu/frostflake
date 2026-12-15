import { useEffect, useMemo, useState } from "react";
import { bannerText, siblingPath, type ConflictExit } from "./conflict-exits";
import { runConflictExit } from "./conflict-host";
import { diffLines, foldUnchanged } from "./conflicts";
import { errorMessage, type NoteHost, type PendingConflict } from "./host";
import { FullScreen } from "./fullscreen";
import { t } from "./i18n";

/** A clearly named sibling: probe the paths the plan would skip, so the
 * plan's numbered name matches what is actually free in the vault. */
async function freeSibling(host: NoteHost, path: string) {
  const taken: string[] = [];
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = siblingPath(path, taken);
    try {
      await host.readNote(candidate);
      taken.push(candidate);
    } catch {
      return { candidate, taken };
    }
  }
  return { candidate: siblingPath(path, taken), taken };
}

function ThreeWay({ record, mine, shown }: {
  record: PendingConflict; mine: string; shown: string;
}) {
  const [tab, setTab] = useState<"base" | "mine" | "theirs">("mine");
  const theirs = record.other ?? "";
  const base = record.base ?? "";
  const changes = useMemo(() => diffLines(mine, theirs), [mine, theirs]);
  const columns = [
    { id: "base" as const, label: t("conflict.base", "Base"), text: base },
    { id: "mine" as const, label: t("conflict.mine", "Mine (your working copy)"), text: mine },
    { id: "theirs" as const, label: t("conflict.theirs", "Theirs"), text: theirs },
  ];
  return (
    <div className="conflict-threeway">
      <div className="conflict-tabs" role="tablist" aria-label={t("conflict.compare", "Compare base, mine and theirs")}>
        {columns.map((column) => (
          <button type="button" role="tab" key={column.id} aria-selected={tab === column.id}
            onClick={() => setTab(column.id)}>{column.label}</button>
        ))}
      </div>
      <div className="conflict-columns">
        {columns.map((column) => (
          <section key={column.id} role="tabpanel" aria-label={column.label}
            className={`conflict-column conflict-column-${column.id}`} data-tab={column.id} data-active={tab === column.id}>
            <h4>{column.label}</h4>
            <pre>{column.text || " "}</pre>
          </section>
        ))}
      </div>
      {changes && changes.some((line) => line.side !== "same") && (
        <ol className="compare" aria-label={t("sync.differences", "Differences")}>
          {foldUnchanged(changes).map((row, index) => row.kind === "gap"
            ? <li key={index} className="compare-gap">
                {t("sync.unchangedLines", "{count} unchanged lines", { count: row.count })}
              </li>
            : <li key={index} className={`compare-${row.line.side}`}>
                <span className="compare-side">{row.line.side === "note"
                  ? t("sync.currentShort", "Current") : t("sync.incomingShort", "Incoming")}</span>
                <span className="compare-text">{row.line.text || " "}</span>
              </li>)}
        </ol>
      )}
      {shown !== mine && (
        <p className="instruction">{t("conflict.workingKept",
          "Your edits made while the conflict was pending are the Mine column.")}</p>
      )}
    </div>
  );
}

/** The banner above an open note with a pending conflict, and its review.
 * Shared by web, desktop and Android (desktop code). */
export function ConflictBanner({ host, path, vaultKey, canWrite, revision, onChanged }: {
  host: NoteHost; path: string; vaultKey: string; canWrite: boolean; revision: string;
  onChanged?: () => void;
}) {
  const [record, setRecord] = useState<PendingConflict | null>(null);
  const [mine, setMine] = useState("");
  const [merged, setMerged] = useState<{ clean: boolean; text?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      const records = await host.listPendingConflicts?.() ?? [];
      const raw = records.find((item) => item.path === path) ?? null;
      // Server sync records carry revisions, not texts: load both sides and
      // the base the same way the settings review does.
      let found = raw;
      if (raw && (raw.shown === undefined || raw.other === undefined) && host.readNoteVersion) {
        try {
          const [shown, other, base] = await Promise.all([
            raw.shown_revision ? host.readNoteVersion(path, raw.shown_revision) : Promise.resolve(null),
            raw.other_revision ? host.readNoteVersion(path, raw.other_revision) : Promise.resolve(null),
            raw.base_revision ? host.readNoteVersion(path, raw.base_revision).catch(() => null) : Promise.resolve(null),
          ]);
          found = { ...raw, shown: shown?.source, other: other?.source, base: base?.source ?? raw.base };
        } catch { found = raw; }
      }
      const working = await host.conflictWorking?.(vaultKey, path).catch(() => null);
      if (!active) return;
      setRecord(found);
      setMine(working?.source ?? found?.shown ?? "");
      if (found && host.mergeConflict && found.base && found.shown !== undefined && found.other !== undefined) {
        try {
          const result = await host.mergeConflict(found.base, working?.source ?? found.shown, found.other);
          if (active) setMerged(result);
        } catch { if (active) setMerged(null); }
      } else if (active) setMerged(null);
    })().catch(() => undefined);
    return () => { active = false; };
  }, [host, path, vaultKey, revision]);

  async function resolve(exit: ConflictExit) {
    if (!record || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const sibling = exit === "keep_both" ? await freeSibling(host, record.path) : { candidate: "", taken: [] };
      const receipt = await runConflictExit(host, record, exit,
        merged?.clean ? merged.text ?? null : null, vaultKey, sibling.taken);
      setOpen(false);
      setRecord(receipt.cleared ? null : record);
      setMessage(exit === "later"
        ? t("conflict.later", "Still pending. Your edits stay safe.")
        : t("conflict.resolved", "Conflict resolved."));
      onChanged?.();
    } catch (failure) {
      setMessage(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  if (!record) return message ? <p className="banner" role="status">{message}</p> : null;
  const reviewLabel = t("conflict.review", "Review");
  return (
    <section className="banner conflict-banner" aria-label={t("conflict.pending", "Pending conflict")}>
      <p>{bannerText()}</p>
      <div className="actions">
        <button type="button" onClick={() => setOpen(true)}>{reviewLabel}</button>
        {!canWrite && <span className="instruction">{t("conflict.readOnly",
          "This app opened the vault read-only, so nothing can be changed here.")}</span>}
      </div>
      {message && <p role="status">{message}</p>}
      {open && <FullScreen title={t("conflict.compare", "Compare base, mine and theirs")} onClose={() => setOpen(false)}>
        <ThreeWay record={record} mine={mine} shown={record.shown ?? ""} />
        <div className="conflict-actions">
          <button type="button" disabled={busy || !canWrite} onClick={() => void resolve("adopt_mine")}>
            {t("conflict.adoptMine", "Adopt mine")}
          </button>
          <button type="button" disabled={busy || !canWrite} onClick={() => void resolve("adopt_theirs")}>
            {t("conflict.adoptTheirs", "Adopt theirs")}
          </button>
          <button type="button" disabled={busy || !canWrite || !merged?.clean} onClick={() => void resolve("adopt_merged")}>
            {t("conflict.adoptMerged", "Adopt merged result")}
          </button>
          <button type="button" disabled={busy || !canWrite} onClick={() => void resolve("keep_both")}>
            {t("conflict.keepBoth", "Keep both")}
          </button>
          <button type="button" className="secondary" disabled={busy || !canWrite} onClick={() => void resolve("discard")}>
            {t("conflict.discard", "Discard theirs")}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void resolve("later")}>
            {t("conflict.laterExit", "Later")}
          </button>
        </div>
        {!merged?.clean && <p className="instruction">{t("conflict.noCleanMerge",
          "The shared merge leaves overlapping text; adopt one side or keep both.")}</p>}
      </FullScreen>}
    </section>
  );
}
