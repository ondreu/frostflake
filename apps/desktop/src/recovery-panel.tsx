import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { errorMessage } from "../../../packages/ui/src/host";
import { t } from "../../../packages/ui/src/i18n";

type Summary = {
  id: string;
  path: string;
  status: "prepared" | "applied" | "needs_review";
  acknowledged: boolean;
};

type Version =
  | { status: "available"; revision: string; source: string }
  | { status: "missing" | "unreadable" };

type Report = Summary & {
  proposed: { source: string; revision: string };
  live: Version;
  displaced: Version | null;
  review_revision: string;
};

type Prune = {
  dry_run: boolean;
  candidates: (Summary & { writable: boolean; last_modified_ms: number })[];
  pruned: string[];
  changed: string[];
  held: string[];
};

/** Records older than this many days, beyond the newest three of each note. */
const QUIET_DAYS = 7;
const KEEP_PER_NOTE = 3;

const statusLabel = () => ({
  prepared: t("desktop.recovery.status.prepared"), applied: t("desktop.recovery.status.applied"),
  needs_review: t("desktop.recovery.status.needs_review"),
});

function VersionView({ label, version }: { label: string; version: Version | null }) {
  return (
    <details>
      <summary>{label}</summary>
      {version?.status === "available" ? (
        <><code>{version.revision}</code><pre className="selection">{version.source}</pre></>
      ) : <p>{version?.status === "unreadable" ? t("desktop.recovery.unreadable") : t("desktop.recovery.noFile")}</p>}
    </details>
  );
}

export function RecoveryPanel({ selected, select }: {
  selected: string | null;
  select: (id: string) => void;
}) {
  const [records, setRecords] = useState<Summary[]>([]);
  const [report, setReport] = useState<Report>();
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [cleanup, setCleanup] = useState<Prune>();

  useEffect(() => {
    let current = true;
    setReport(undefined);
    setPending(true);
    setStatus("");
    void Promise.all([
      invoke<Summary[]>("list_recoveries"),
      selected ? invoke<Report>("read_recovery", { id: selected }) : Promise.resolve(undefined),
    ]).then(([list, detail]) => {
      if (!current) return;
      setRecords(list);
      setReport(detail);
    }, (error) => {
      if (!current) return;
      // Show no list from before a failed refresh: it may be stale.
      setRecords([]);
      setStatus(errorMessage(error));
    }).finally(() => {
      if (current) setPending(false);
    });
    return () => { current = false; };
  }, [selected, refresh]);

  async function acknowledge(detail: Report) {
    setPending(true);
    setStatus("");
    try {
      const current = await invoke<Report>("acknowledge_recovery", {
        id: detail.id,
        reviewRevision: detail.review_revision,
      });
      setReport(current);
      setRecords((list) => list.map((entry) => entry.id === current.id ? current : entry));
      if (!current.acknowledged) setStatus(t("desktop.recovery.changedAgain"));
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  async function prune(dryRun: boolean, ids?: string[]) {
    setPending(true);
    setStatus("");
    try {
      const result = await invoke<Prune>("prune_recovery", {
        dryRun, quietDays: QUIET_DAYS, keepPerPath: KEEP_PER_NOTE, ids: ids ?? null,
      });
      if (dryRun) {
        setCleanup(result);
        if (result.candidates.length === 0) setStatus(t("desktop.recovery.noneToRemove"));
      } else {
        setCleanup(undefined);
        setStatus(t("desktop.recovery.removed", { count: result.pruned.length })
          + (result.changed.length ? t("desktop.recovery.keptChanged", { count: result.changed.length }) : "")
          + (result.held.length ? t("desktop.recovery.keptHeld", { count: result.held.length }) : ""));
        setRefresh((value) => value + 1);
      }
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  const removable = cleanup?.candidates.filter((candidate) => candidate.writable) ?? [];

  return (
    <section className="vault-panel" id="recovery">
      <h2>{t("desktop.recovery.heading")}</h2>
      <button type="button" className="secondary" disabled={pending}
        onClick={() => setRefresh((value) => value + 1)}>{t("desktop.recovery.refresh")}</button>
      <button type="button" className="secondary" disabled={pending} onClick={() => void prune(true)}>
        {t("desktop.recovery.findOld")}
      </button>
      {removable.length > 0 && (
        <div className="cleanup">
          <p>
            {t("desktop.recovery.candidatesIntro", { count: removable.length, days: QUIET_DAYS, keep: KEEP_PER_NOTE })}
          </p>
          <ul className="batch-items">
            {removable.map((candidate) => (
              <li key={candidate.id}>
                {candidate.path} · {statusLabel()[candidate.status]}
                {candidate.acknowledged ? t("desktop.recovery.acknowledgedSuffix") : ""} · {candidate.id}
              </li>
            ))}
          </ul>
          <button type="button" disabled={pending} onClick={() => void prune(false, removable.map((candidate) => candidate.id))}>
            {t("desktop.recovery.removeOld", { count: removable.length })}
          </button>
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {records.length > 0 && (
        <ul className="batch-items">
          {records.map((record) => (
            <li key={record.id}>
              <button type="button" className="secondary" disabled={pending} onClick={() => select(record.id)}>
                {record.path} · {statusLabel()[record.status]}{record.acknowledged ? t("desktop.recovery.acknowledgedSuffix") : ""} · {record.id}
              </button>
            </li>
          ))}
        </ul>
      )}
      {report?.id === selected && (
        <>
          <VersionView label={t("desktop.recovery.liveVersion")} version={report.live} />
          <VersionView label={t("desktop.recovery.proposedVersion")} version={{ ...report.proposed, status: "available" }} />
          <VersionView label={t("desktop.recovery.displacedVersion")} version={report.displaced} />
          {report.acknowledged ? <p>{t("desktop.recovery.acknowledged")}</p> : (
            <button type="button" disabled={pending} onClick={() => void acknowledge(report)}>
              {t("desktop.recovery.acknowledgeAction")}
            </button>
          )}
        </>
      )}
    </section>
  );
}
