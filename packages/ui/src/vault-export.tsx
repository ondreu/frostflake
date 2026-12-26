// Settings → Vault → "Export my vault": the whole vault as one ZIP file.
import { useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { Row, Toggle } from "./settings";
import { exportName, progressText, reportText, type ExportProgress, type ExportReport } from "./vault-export-model.ts";

export function VaultExport({ host, vaultName }: { host: NoteHost; vaultName: string }) {
  const [trash, setTrash] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [said, setSaid] = useState<{ report: ExportReport; trash: boolean } | null>(null);
  const [error, setError] = useState("");
  const running = useRef<AbortController | null>(null);
  // Leaving the page must not leave an export running that nobody sees.
  useEffect(() => () => running.current?.abort(), []);
  if (!host.exportVault) return null;
  const busy = progress !== null;

  async function run() {
    if (running.current) return;
    const stop = running.current = new AbortController();
    setSaid(null);
    setError("");
    setProgress({ files: 0, totalFiles: 0, bytes: 0, totalBytes: 0, checking: false });
    try {
      const report = await host.exportVault!({ name: exportName(vaultName, new Date()), includeTrash: trash, onProgress: setProgress, signal: stop.signal });
      if (report) setSaid({ report, trash });
    } catch (problem) {
      if (!stop.signal.aborted) setError(errorMessage(problem));
    } finally {
      running.current = null;
      setProgress(null);
    }
  }

  return <section className="vault-export" aria-label={t("vaultExport.title", "Export my vault")}>
    <h3>{t("vaultExport.title", "Export my vault")}</h3>
    <div>
    <Row title={t("vaultExport.row", "One ZIP with every file")}
      hint={t("vaultExport.hint", "Notes, attachments, settings and hidden files, as they are. Only temporary files are left out. Your backups stay as they are.")}>
      {busy ? <button type="button" className="secondary" onClick={() => running.current?.abort()}>{t("common.cancel", "Cancel")}</button>
        : <button type="button" className="secondary" data-export-vault onClick={() => void run()}>{t("vaultExport.run", "Export…")}</button>}
    </Row>
    <Row title={t("vaultExport.trash", "Include the Trash")} hint={t("vaultExport.trashHint", "Also what you deleted and did not empty yet.")}>
      <Toggle label={t("vaultExport.trash", "Include the Trash")} on={trash} onChange={(on) => { if (!busy) setTrash(on); }} />
    </Row>
    </div>
    {busy && <div className="vault-export-progress">
      <progress max={(progress.checking ? progress.totalBytes : progress.totalFiles) || 1} value={progress.totalFiles ? progress.checking ? progress.bytes : progress.files : undefined} aria-label={t("vaultExport.title", "Export my vault")} />
      <span>{progress.totalFiles ? progressText(progress) : t("vaultExport.starting", "Reading the vault…")}</span>
    </div>}
    {said && <p role="status" className="instruction" data-export-done>{reportText(said.report, !said.trash)}</p>}
    {error && <p role="alert" className="instruction">{error}</p>}
  </section>;
}
