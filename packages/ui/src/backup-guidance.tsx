import { t } from "./i18n";
import { lostPhoneGuidance } from "./display-copy";

// Settings → Vault: what to do if a device is lost, in plain words, and a
// direct way to make the kit that makes recovery possible.

export function BackupGuidance({ onOpenKit }: { onOpenKit: () => void }) {
  return (
    <section className="backup-guidance" aria-label={t("settings.backupHeading", "If your phone is lost")}>
      <h3>{t("settings.backupHeading", "If your phone is lost")}</h3>
      <p className="instruction">{lostPhoneGuidance(t)}</p>
      <button type="button" className="secondary" onClick={onOpenKit}>
        {t("settings.createKit", "Create a recovery kit")}
      </button>
    </section>
  );
}
