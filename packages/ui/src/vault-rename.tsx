// The one form that gives a vault another name: in its row on the welcome
// screen, and for the open vault in the vault switcher.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { vaultNameProblem } from "./vault-name";
import type { KnownVault, VaultHost } from "./welcome";

/** Whether `host` keeps the vault in a folder people know, which then gets the name too. */
const hasFolder = (host: VaultHost, vault: KnownVault) => !!host.pickFolder || !!host.forgetDeletes && !host.forgetDeletes(vault.location);

export function VaultRename({ vault, vaults, host, rename, onClose }: {
  vault: KnownVault; vaults: readonly KnownVault[]; host: VaultHost;
  /** Gives it the name; what it throws is said here. */
  rename: (name: string) => Promise<void>; onClose: () => void;
}) {
  const [name, setName] = useState(vault.name);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const wanted = name.trim();
    if (wanted === vault.name) { onClose(); return; }
    const wrong = vaultNameProblem(wanted, vaults.filter((other) => other.id !== vault.id).map((other) => other.name));
    if (wrong) { setProblem(wrong); field.current?.focus(); return; }
    setBusy(true);
    setProblem("");
    try { await rename(wanted); } catch (error) { setProblem(errorMessage(error)); setBusy(false); }
  }
  return <form className="vault-rename" aria-label={t("vault.renameNamed", "Rename {vault}", { vault: vault.name })} onSubmit={(event) => void submit(event)}
    onKeyDown={(event) => { if (event.key === "Escape" && !busy) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    <input ref={field} type="text" value={name} disabled={busy} autoComplete="off" spellCheck={false} aria-label={t("vault.newName", "New name")}
      aria-invalid={!!problem || undefined} onChange={(event) => { setName(event.target.value); setProblem(""); }} />
    {problem ? <p role="alert">{problem}</p>
      : hasFolder(host, vault) && <p>{t("vault.renameFolder", "Its folder gets the same name.")}{host.pickFolder && ` ${t("vault.renamePrograms", "Connect the programs that use this vault, such as Claude Code, once more afterwards.")}`}</p>}
    <div className="vault-rename-do">
      <button type="submit" className="primary" disabled={busy || !name.trim()}>{t("vault.rename", "Rename")}</button>
      <button type="button" className="ghost" disabled={busy} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
    </div>
  </form>;
}
