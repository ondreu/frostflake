import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { errorMessage } from "./vault-panel";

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

const statusLabel = { prepared: "Prepared", applied: "Applied", needs_review: "Needs review" };

function VersionView({ label, version }: { label: string; version: Version | null }) {
  return (
    <details>
      <summary>{label}</summary>
      {version?.status === "available" ? (
        <><code>{version.revision}</code><pre className="selection">{version.source}</pre></>
      ) : <p>{version?.status === "unreadable" ? "Unavailable to read." : "No file available."}</p>}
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
      if (current) setStatus(errorMessage(error));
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
      if (!current.acknowledged) setStatus("The versions changed. Review them again.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="vault-panel" id="recovery">
      <h2>Recovery records</h2>
      <button type="button" className="secondary" disabled={pending}
        onClick={() => setRefresh((value) => value + 1)}>Refresh recovery records</button>
      {status && <p role="status">{status}</p>}
      {records.length > 0 && (
        <ul className="batch-items">
          {records.map((record) => (
            <li key={record.id}>
              <button type="button" className="secondary" disabled={pending} onClick={() => select(record.id)}>
                {record.path} · {statusLabel[record.status]}{record.acknowledged ? " · Acknowledged" : ""} · {record.id}
              </button>
            </li>
          ))}
        </ul>
      )}
      {report?.id === selected && (
        <>
          <VersionView label="Live version" version={report.live} />
          <VersionView label="Proposed version" version={{ ...report.proposed, status: "available" }} />
          <VersionView label="Displaced version" version={report.displaced} />
          {report.acknowledged ? <p>Acknowledged.</p> : (
            <button type="button" disabled={pending} onClick={() => void acknowledge(report)}>
              Acknowledge reviewed versions
            </button>
          )}
        </>
      )}
    </section>
  );
}
