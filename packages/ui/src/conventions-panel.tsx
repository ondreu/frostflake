// Detected conventions become settings for *new* notes only. The preview
// is shown first and the write goes through the host's shared-core config
// path; no existing note is opened for writing.

import { useEffect, useRef, useState } from "react";
import {
  APPLIED_CONVENTIONS_PATH, appliedDailySettings, appliedText, changePreview,
  fromDetected, parseApplied, type AppliedConventions,
} from "./conventions-model";
import { errorMessage, type Conventions, type NoteHost } from "./host";
import { t } from "./i18n";
import { useSettings } from "./settings";

export function ConventionsPanel({ host, canWrite, onApplied }: {
  host: NoteHost; canWrite: boolean; onApplied?: () => void;
}) {
  const { update } = useSettings();
  const [found, setFound] = useState<Conventions | null>(null);
  const [applied, setApplied] = useState<AppliedConventions | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let live = true;
    setMessage("");
    void host.detectConventions().then((result) => { if (live) setFound(result); },
      (error) => { if (live) setMessage(errorMessage(error)); });
    void host.readText(APPLIED_CONVENTIONS_PATH).then(
      (text) => { if (live) setApplied(parseApplied(text)); },
      () => { if (live) setApplied(null); },
    );
    return () => { live = false; };
  }, [host]);

  useEffect(() => { if (confirming) dialog.current?.showModal(); }, [confirming]);

  const preview = found ? changePreview(found, applied) : [];

  async function apply() {
    if (!found) return;
    setBusy(true);
    setMessage("");
    const next = fromDetected(found);
    try {
      // The only write: a config file under .frostflake, through the core.
      await host.writeConfig(APPLIED_CONVENTIONS_PATH, appliedText(next));
      const daily = appliedDailySettings(next);
      if (daily) update({ dailyFolder: daily.folder, dailyFormat: daily.format, dailyTemplate: daily.template ?? "" });
      setApplied(next);
      setConfirming(false);
      onApplied?.();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="vault-conventions" aria-label={t("vault.detectedConventions", "Detected in this vault")}>
      <h3>{t("vault.detectedConventions", "Detected in this vault")}</h3>
      {message && <p role="alert">{message}</p>}
      {found ? <>
        <dl>
          <dt>{t("vault.detectedDaily", "Daily notes")}</dt>
          <dd>{found.daily ? `${found.daily.folder || t("vault.root", "vault root")} · ${found.daily.date_format}`
            : t("vault.noDaily", "None detected")}</dd>
          <dt>{t("vault.detectedTasks", "Tasks")}</dt>
          <dd>{t("vault.detectedCheckboxes", "{count} checkboxes", { count: found.tasks.checkboxes })}</dd>
          <dt>{t("vault.detectedObjects", "Object types")}</dt>
          <dd>{found.object_candidates.map((candidate) => candidate.name).join(", ")
            || t("vault.noObjects", "None detected")}</dd>
        </dl>
        {!canWrite && <p className="instruction">{t("vault.conventionsNeedEditing", "Confirm editing to apply these conventions. This folder stays read-only until then.")}</p>}
        {canWrite && !applied && preview.length > 0 && <button type="button" className="secondary"
          onClick={() => setConfirming(true)}>{t("vault.applyConventions", "Apply detected conventions")}</button>}
        {applied && <p role="status" className="status">{t("vault.conventionsApplied", "Applied. New notes follow this vault's conventions.")}</p>}
      </> : <p role="status">{t("vault.detecting", "Reading vault conventions…")}</p>}
      {confirming && <dialog ref={dialog} className="vault-permission" aria-label={t("vault.applyConventions", "Apply detected conventions")}
        onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={() => setConfirming(false)}>
        <h3>{t("vault.applyConventions", "Apply detected conventions")}</h3>
        <ul className="convention-preview">{preview.map((line) => <li key={line.key}>{t(line.key, line.english, line.values)}</li>)}</ul>
        <p>{t("vault.conventionsConsequence", "Only settings for new notes are saved in this vault. Existing notes are not changed.")}</p>
        <div className="vault-settings-actions">
          <button type="button" autoFocus className="secondary" disabled={busy}
            onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
          <button type="button" disabled={busy} onClick={() => void apply()}>
            {t("vault.applyConventions", "Apply detected conventions")}</button>
        </div>
      </dialog>}
    </section>
  );
}
