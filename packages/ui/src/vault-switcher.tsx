import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { mayLeave } from "./open-files";
import { useSettings } from "./settings";
import { FolderQuestion, knownFolder, type KnownVault, type VaultHost } from "./welcome";

export function VaultSwitcher({ name, kind, current, host, onOpened, canOfferEditing }: {
  name: string; kind: string; current?: string; host?: VaultHost; onOpened?: () => void; canOfferEditing?: boolean;
}) {
  const { open: openSettings } = useSettings();
  const [open, setOpen] = useState(false);
  const [vaults, setVaults] = useState<KnownVault[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** A folder picked for the first time. */
  const [asked, setAsked] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = t("vault.switch", "Switch vault");
  const badge = <>
    <span className="vault-mark" aria-hidden="true">{(name.trim()[0] ?? "F").toUpperCase()}</span>
    <span className="who"><b className="subtitle" title={name}>{name}</b><small>{kind}</small></span>
  </>;

  useEffect(() => {
    if (!open || !host) return;
    let live = true;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    host.listVaults().then((items) => { if (live) setVaults(items); }, (problem) => { if (live) setError(errorMessage(problem)); });
    return () => { live = false; document.removeEventListener("pointerdown", dismiss); };
  }, [open, host]);

  async function choose(location?: string, options?: { edit?: boolean }) {
    if (!host) return;
    setBusy(true);
    setError("");
    try {
      const folder = location ?? await host.pickFolder?.(t("vault.openAnother", "Open another vault…"));
      const known = folder && !location ? await knownFolder(host, folder) : {};
      if (folder && !known) { setAsked(folder); return; }
      // Asked before the other vault is opened: after that nothing can be saved in this one.
      if (!folder || !await mayLeave()) return;
      await host.openFolder(folder, options ?? known ?? undefined);
      onOpened?.();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    if (!await mayLeave()) return;
    setBusy(true);
    setError("");
    try { await host?.showWelcome?.(); } catch (problem) { setError(errorMessage(problem)); setBusy(false); }
  }

  if (!host) return <div className="brand">{badge}</div>;
  return (
    <div className="vault-switcher" ref={box} onKeyDown={(event) => {
      if (event.key !== "Escape" || !open) return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }}>
      <button type="button" className="brand vault-trigger" ref={trigger} title={label} aria-label={t("vault.switchNamed", "Switch vault {name}", { name })}
        aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {badge}<Icon name="chevron" />
      </button>
      {asked !== null && <FolderQuestion folder={asked} busy={busy} onAnswer={(edit) => void choose(asked, { edit }).finally(() => setAsked(null))} onCancel={() => setAsked(null)} />}
      {open && <div className="vault-choices panel" id={id} role="group" aria-label={label}>
        {!vaults && !error && <p role="status">{t("vault.loading", "Loading vaults…")}</p>}
        {vaults?.map((vault) => <button key={vault.location} type="button" className="row" disabled={busy || vault.location === current}
          aria-current={vault.location === current} onClick={() => void choose(vault.location)}><Icon name="folder" /><span>{vault.name}</span></button>)}
        {host.pickFolder && <button type="button" className="row" disabled={busy} onClick={() => void choose()}>
          <Icon name="plus" /><span>{t("vault.openAnother", "Open another vault…")}</span>
        </button>}
        {host.showWelcome && <button type="button" className="row" disabled={busy} onClick={() => void leave()}>
          <Icon name="home" /><span>{t("vault.welcome", "Welcome screen")}</span>
        </button>}
        {canOfferEditing && <button type="button" className="row" onClick={() => { setOpen(false); openSettings("vault"); }}>
          <Icon name="gear" /><span>{t("vault.editingPermission", "Editing permission")}</span>
        </button>}
        {error && <p role="alert" className="notice">{error}</p>}
      </div>}
    </div>
  );
}
