// Settings → Vault, its first part: the name and the icon of the open vault.
import { useEffect, useState } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { IconPicker } from "./icon-picker";
import { mayLeave } from "./open-files";
import type { VaultLook } from "./vault-look.ts";
import { VaultRename } from "./vault-rename";
import type { KnownVault, VaultHost } from "./welcome";

export default function VaultIdentity({ name, current, host, look, onLook, canWrite, onOpened }: {
  name: string; current?: string; host: VaultHost; look: VaultLook; onLook: (look: VaultLook) => Promise<void>; canWrite: boolean; onOpened?: () => void;
}) {
  const [vaults, setVaults] = useState<KnownVault[] | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let live = true;
    host.listVaults().then((items) => { if (live) setVaults(items); }, (error) => { if (live) setProblem(errorMessage(error)); });
    return () => { live = false; };
  }, [host]);
  const here = vaults?.find((vault) => vault.location === current);
  /** The app closes the vault for it, so the page starts over with it, also when the name was refused. */
  async function rename(next: string) {
    if (!here || !await mayLeave()) { setRenaming(false); return; }
    let now = here.location;
    let refused: unknown;
    try { now = await host.renameVault!(here.location, next); } catch (error) { refused = error; }
    await host.openFolder(now);
    if (refused) throw refused;
    onOpened?.();
  }
  const change = (next: VaultLook) => { setProblem(""); void onLook(next).catch((error) => setProblem(errorMessage(error))); };
  return <section className="set-card vault-identity" aria-label={t("vault.nameAndIcon", "Name and icon")}>
    <div className="vault-identity-row">
      <IconPicker value={look.icon ?? "folder"} color={look.color} auto="blue" disabled={!canWrite}
        onPick={(icon) => change({ ...look, icon })} onColor={(color) => change({ icon: look.icon ?? "folder", ...(color ? { color } : {}) })} />
      <h3>{name}</h3>
      {look.icon && canWrite && <button type="button" className="ghost" data-vault-letter onClick={() => change({})}>{t("vault.useLetter", "Use its first letter")}</button>}
      {here && host.renameVault && !renaming && <button type="button" className="secondary" data-vault-rename onClick={() => setRenaming(true)}>{t("vault.renameEllipsis", "Rename…")}</button>}
    </div>
    {renaming && here && <VaultRename vault={here} vaults={vaults!} host={host} rename={rename} onClose={() => setRenaming(false)} />}
    {problem && <p role="alert" className="notice">{problem}</p>}
  </section>;
}
