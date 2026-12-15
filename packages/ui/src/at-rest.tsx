// Settings → Vault: what protects the vault's bytes on this device.
// The state comes from the host; the browser has no device view at all.

import { useState } from "react";
import { t } from "./i18n";

export type AtRestState = "encrypted" | "not_encrypted" | "unknown";

export type AtRestStatus = { state: AtRestState; method: string; reason: string };

const title = t("atRest.title", "Encryption at rest");

const stateText: Record<AtRestState, string> = {
  encrypted: t("atRest.encrypted", "Encrypted by this device"),
  not_encrypted: t("atRest.notEncrypted", "Not encrypted on this device"),
  unknown: t("atRest.unknown", "Cannot be determined"),
};

/** The web host cannot inspect its disk or OS account; say so, never guess. */
export function webAtRest(): AtRestStatus {
  return {
    state: "unknown",
    method: "web_browser_profile",
    reason: t("atRest.webReason", "This browser keeps your notes in its own private storage. If this device is lost, someone who can sign in here may open them; a browser cannot check the disk underneath. Keep the screen locked and save a recovery kit."),
  };
}

/** Shown for the short while a native host is reading the mount table. */
export function checkingAtRest(): AtRestStatus {
  return {
    state: "unknown",
    method: "checking",
    reason: t("atRest.checking", "Checking how this device protects the vault…"),
  };
}

/** The line is permanent; the warning appears once per vault and can be dismissed. */
export function AtRestSection({ status, vaultKey }: { status: AtRestStatus; vaultKey?: string }) {
  const noticeKey = vaultKey ? `pkm-at-rest-notice:${vaultKey}` : "";
  const [dismissed, setDismissed] = useState(() => {
    try {
      return Boolean(noticeKey && localStorage.getItem(noticeKey) === "dismissed");
    } catch {
      return false;
    }
  });
  function dismiss() {
    setDismissed(true);
    try {
      if (noticeKey) localStorage.setItem(noticeKey, "dismissed");
    } catch { /* private mode: the notice simply returns next time */ }
  }
  return (
    <section className="at-rest-settings" aria-label={title}>
      <h3>{title}</h3>
      <p className="at-rest-state" role="status" data-at-rest-state={status.state} data-at-rest-method={status.method}>
        <b>{stateText[status.state]}</b> — {status.reason}
      </p>
      {status.state === "not_encrypted" && !dismissed && (
        <div className="at-rest-notice" role="note">
          <p>{t("atRest.notice", "Notes in this vault are plain files on a disk that is not encrypted. If the device is lost, anyone who gets the disk or logs in can read them. Use an encrypted disk, keep the screen locked, and shut down rather than suspend when away.")}</p>
          <button type="button" className="secondary" onClick={dismiss}>
            {t("atRest.dismiss", "Don't show again")}
          </button>
        </div>
      )}
    </section>
  );
}
