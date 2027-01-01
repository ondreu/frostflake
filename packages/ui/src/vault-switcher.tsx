import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { mayLeave } from "./open-files";
import { PhoneSheet } from "./phone-sheet";
import { useSettings } from "./settings";
import { VaultRename } from "./vault-rename";
import { FolderQuestion, knownFolder, type KnownVault, type VaultHost } from "./welcome";

export function VaultSwitcher({ name, kind, current, host, onOpened, canOfferEditing }: {
  name: string; kind: string; current?: string; host?: VaultHost; onOpened?: () => void; canOfferEditing?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = t("vault.switch", "Switch vault");
  const badge = <>
    <span className="vault-mark" aria-hidden="true">{(name.trim()[0] ?? "F").toUpperCase()}</span>
    <span className="who"><b className="subtitle" title={name}>{name}</b><small>{kind}</small></span>
  </>;

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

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
      {open && <div className="vault-choices panel" id={id} role="group" aria-label={label}>
        <VaultChoices current={current} host={host} onOpened={onOpened} canOfferEditing={canOfferEditing} onClose={() => setOpen(false)} />
      </div>}
    </div>
  );
}

/** The same choice on the phone, from the More menu. */
export function VaultSheet({ current, host, onOpened, canOfferEditing, onClose }: ChoicesProps) {
  return <PhoneSheet title={t("vault.switch", "Switch vault")} onClose={onClose}>
    <div className="vault-sheet" role="group" aria-label={t("vault.switch", "Switch vault")}>
      <VaultChoices current={current} host={host} onOpened={onOpened} canOfferEditing={canOfferEditing} onClose={onClose} /></div>
  </PhoneSheet>;
}

type ChoicesProps = { current?: string; host: VaultHost; onOpened?: () => void; canOfferEditing?: boolean; onClose: () => void };

/** The known vaults, and the ways to another one. */
function VaultChoices({ current, host, onOpened, canOfferEditing, onClose }: ChoicesProps) {
  const { open: openSettings } = useSettings();
  const [vaults, setVaults] = useState<KnownVault[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** A folder picked for the first time. */
  const [asked, setAsked] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  useEffect(() => {
    let live = true;
    host.listVaults().then((items) => { if (live) setVaults(items); }, (problem) => { if (live) setError(errorMessage(problem)); });
    return () => { live = false; };
  }, [host]);

  async function choose(location?: string, options?: { edit?: boolean }) {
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
    try { await host.showWelcome?.(); } catch (problem) { setError(errorMessage(problem)); setBusy(false); }
  }

  const here = vaults?.find((vault) => vault.location === current);
  /** The app closes the vault for it, so the page starts over with it, also when the name was refused. */
  async function rename(name: string) {
    if (!here || !await mayLeave()) { onClose(); return; }
    let now = here.location;
    let refused: unknown;
    try { now = await host.renameVault!(here.location, name); } catch (problem) { refused = problem; }
    await host.openFolder(now);
    if (refused) throw refused;
    onOpened?.();
  }

  if (renaming && here) return <VaultRename vault={here} vaults={vaults!} host={host} rename={rename} onClose={() => setRenaming(false)} />;
  return <>
    {asked !== null && <FolderQuestion folder={asked} busy={busy} onAnswer={(edit) => void choose(asked, { edit }).finally(() => setAsked(null))} onCancel={() => setAsked(null)} />}
    {!vaults && !error && <p role="status">{t("vault.loading", "Loading vaults…")}</p>}
    {vaults?.map((vault) => <button key={vault.location} type="button" className="row" disabled={busy || vault.location === current}
      aria-current={vault.location === current} onClick={() => void choose(vault.location)}><Icon name="folder" /><span>{vault.name}</span></button>)}
    {here && host.renameVault && <button type="button" className="row" disabled={busy} onClick={() => setRenaming(true)}>
      <Icon name="type" /><span>{t("vault.renameThis", "Rename this vault…")}</span>
    </button>}
    {host.pickFolder && <button type="button" className="row" disabled={busy} onClick={() => void choose()}>
      <Icon name="plus" /><span>{t("vault.openAnother", "Open another vault…")}</span>
    </button>}
    {host.showWelcome && <button type="button" className="row" disabled={busy} onClick={() => void leave()}>
      <Icon name="home" /><span>{t("vault.welcome", "Welcome screen")}</span>
    </button>}
    {canOfferEditing && <button type="button" className="row" onClick={() => { onClose(); openSettings("vault"); }}>
      <Icon name="gear" /><span>{t("vault.editingPermission", "Editing permission")}</span>
    </button>}
    {error && <p role="alert" className="notice">{error}</p>}
  </>;
}
