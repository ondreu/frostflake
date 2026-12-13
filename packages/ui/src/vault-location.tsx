// Where new vaults go. Chosen in Welcome and here in Settings; changing it
// never moves an existing vault. Hosts without a folder picker say so plainly.

import { useEffect, useState } from "react";
import { errorMessage } from "./host.ts";
import { t } from "./i18n.ts";

/** Only the folder methods are needed, so a host without the rest still works. */
export type DefaultFolderHost = {
  defaultFolder?(): Promise<string | null>;
  setDefaultFolder?(folder: string): Promise<void>;
  pickFolder?(title: string): Promise<string | null>;
};

export function DefaultFolderSection({ host }: { host: DefaultFolderHost }) {
  const [folder, setFolder] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const supported = typeof host.defaultFolder === "function" && typeof host.setDefaultFolder === "function";

  useEffect(() => {
    if (!supported) return;
    let live = true;
    void host.defaultFolder?.().then(
      (value) => { if (live) setFolder(value); },
      (error) => { if (live) setMessage(errorMessage(error)); },
    );
    return () => { live = false; };
  }, [host, supported]);

  async function choose() {
    if (!host.pickFolder || !host.setDefaultFolder) return;
    setBusy(true);
    setMessage("");
    try {
      const picked = await host.pickFolder(t("welcome.chooseNewVaultsFolder", "Where should new vaults go?"));
      if (picked) {
        await host.setDefaultFolder(picked);
        setFolder(picked);
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="vault-location-settings" aria-label={t("welcome.newVaultFolder", "Folder for new vaults")}>
      <h3>{t("welcome.newVaultFolder", "Folder for new vaults")}</h3>
      {supported ? <>
        <p className="instruction">{folder ? <code>{folder}</code> : t("welcome.loadingFolder", "Loading folder…")}</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => void choose()}>
          {t("welcome.changeDefaultFolder", "Change folder…")}</button>
        <p className="instruction">{t("welcome.locationConsequence", "Existing vaults stay where they are.")}</p>
      </> : <p className="instruction">{t("welcome.defaultLocationUnavailable",
        "This browser keeps new vaults in its own storage. The folder setting is available in the desktop app.")}</p>}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
