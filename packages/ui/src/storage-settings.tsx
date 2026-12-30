// Settings → Safety: how many old versions stay, and what takes the room.

import { useEffect, useState } from "react";
import { fileSize } from "./attachment-info";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { snapshotRetentionText } from "./safety-backup-model";
import { Choice, Row, SetCard } from "./settings";
import { keepVersions, RETENTIONS, setKeepVersions, storageRows, tidyDue, type KeepVersions, type StorageUse } from "./storage-use";

/** Once a day, a while after the vault opened, lets go of the versions the person chose not to keep. */
export function useTidyVersions(host: NoteHost, vaultKey: string | undefined): void {
  useEffect(() => {
    if (!host.trimSnapshots || !vaultKey) return;
    const key = `frostflake.versions-tidied.${vaultKey}`;
    const tidy = () => {
      const retention = RETENTIONS[keepVersions()];
      try {
        if (!retention || !tidyDue(localStorage.getItem(key), Date.now())) return;
        localStorage.setItem(key, String(Date.now()));
      } catch { return; }
      void host.trimSnapshots?.(retention).catch(() => undefined);
    };
    const first = window.setTimeout(tidy, 60_000);
    const later = window.setInterval(tidy, 3_600_000);
    return () => { window.clearTimeout(first); window.clearInterval(later); };
  }, [host, vaultKey]);
}

export function StorageSettings({ host }: { host: NoteHost }) {
  const [keep, setKeep] = useState(keepVersions);
  const [use, setUse] = useState<StorageUse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    host.storageUse?.().then((value) => { if (live) { setUse(value); setFailed(false); } }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [host, round]);
  const retention = RETENTIONS[keep];
  const trim = async () => {
    if (!host.trimSnapshots || !retention) return;
    setBusy(true);
    try {
      const { removed } = await host.trimSnapshots(retention);
      setMessage(removed === 0 ? t("storage.nothingToTrim", "There is nothing to remove yet.")
        : t("safety.trimmed", "Removed {count} old local versions.", { count: String(removed) }));
      setRound((value) => value + 1);
    } catch { setMessage(t("safety.trimFailed", "Local versions could not be trimmed.")); }
    finally { setBusy(false); }
  };
  const rows = use ? storageRows(use) : [];
  const total = rows.reduce((sum, { bytes }) => sum + bytes, 0);
  return <>
    {host.trimSnapshots && <SetCard title={t("safety.snapshotRetention", "Older versions")}>
      <Row title={t("storage.keep", "Keep older versions")} hint={snapshotRetentionText(retention)}>
        <Choice<KeepVersions> label={t("storage.keep", "Keep older versions")} value={keep}
          options={[
            { value: "all", label: t("storage.keepAll", "All") },
            { value: "balanced", label: t("storage.keepBalanced", "Fewer over time") },
            { value: "less", label: t("storage.keepLess", "Save space") },
          ]}
          onChange={(choice) => { setKeepVersions(choice); setKeep(choice); setMessage(""); }} />
      </Row>
      {retention && <Row title={t("storage.trimNow", "Remove older ones now")}
        hint={message || t("storage.trimHint", "It also happens by itself once a day.")}>
        <button type="button" className="secondary" disabled={busy} onClick={() => void trim()}>{t("storage.trim", "Remove")}</button>
      </Row>}
    </SetCard>}
    {host.storageUse && <SetCard title={t("storage.title", "Storage on this device")}>
      <div className="storage-use" aria-busy={!use && !failed}>
        {failed ? <p role="alert">{t("storage.failed", "The sizes could not be read.")}</p>
          : !use ? <p role="status">{t("storage.measuring", "Measuring…")}</p>
            : <>
              <p className="storage-total"><b>{fileSize(total)}</b></p>
              <div className="storage-bar" aria-hidden="true">
                {rows.map(({ id, bytes }) => <span key={id} data-kind={id} style={{ flexGrow: bytes / total }} />)}
              </div>
              <dl>{rows.map(({ id, label, bytes, files }) => <div key={id}>
                <dt><i data-kind={id} aria-hidden="true" />{label}{files !== null && <small>{files === 1
                  ? t("storage.file", "1 file") : t("storage.files", "{count} files", { count: files.toLocaleString() })}</small>}</dt>
                <dd>{fileSize(bytes)}</dd>
              </div>)}</dl>
            </>}
      </div>
    </SetCard>}
  </>;
}
