import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { errorMessage } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { WELCOME_COPY } from "./welcome-copy.ts";
import { getImportHost } from "./import-host";
import { ImportWizard } from "./import-wizard";
import { useSettings } from "./settings";
import hexafold from "../../../assets/brand/frostflake.svg?raw";

// The first screen when no vault is open: recent vaults, create a vault
// (where and its name), or open a folder from
// another app read-only. Every platform implements `VaultHost`: a folder
// picker and paths on desktop, browser storage on web, the app's own
// storage on mobile (Android folder picking is not wired up yet). Shared
// by every app.

/** A vault the app knows; mirrors the desktop's `vaults.json` entry. */
export type KnownVault = {
  id: string;
  name: string;
  /** Who made it: the app, or another app (opened read-only). */
  kind: "app" | "external";
  writable: boolean;
  last_opened: number;
  /** Where it is: a folder path on desktop. */
  location: string;
};

export type VaultIntent = "create" | "join";

export interface VaultHost {
  listVaults(): Promise<KnownVault[]>;
  /**
   * The system's folder picker; null when cancelled. Without one (web and
   * mobile), vaults live in the app's own storage, named by the vault's
   * name, and folders from other apps cannot be opened.
   */
  pickFolder?(title: string): Promise<string | null>;
  /** Picks an existing folder outside the app, returning a location `openFolder` accepts. */
  openExternalFolder?(): Promise<string | null>;
  /** Where new vaults go when no folder was chosen; null when the host has no such setting. */
  defaultFolder?(): Promise<string | null>;
  /** Saves the chosen folder for future vaults; existing vaults stay put. */
  setDefaultFolder?(folder: string): Promise<void>;
  /** Creates a vault in `folder` (missing or empty; the name without a picker) and opens it. */
  createVault(folder: string, name: string,
    options?: { intent: VaultIntent; starterContent: boolean }): Promise<void>;
  /** Copies an explicitly selected Hearth card into another known app vault. */
  copyHearthArtifact?(cardId: string, targetId: string, fileName: string): Promise<void>;
  /** Opens a known vault, or any other folder read-only. */
  openFolder(location: string): Promise<void>;
  /** Removes a vault from the list; see `forgetDeletes`. */
  forgetVault(location: string): Promise<void>;
  /**
   * Whether removing a vault deletes its notes (web: they live only in the
   * app's storage), so the screen asks first; otherwise the folder stays.
   */
  forgetDeletes?: boolean;
  /** Why this host cannot open a local folder, in words; null when it can. */
  folderUnavailableReason?(): string;
  /** Joins a parent folder and a name the way the platform does. */
  join(parent: string, name: string): string;
  /** Optional host progress for a slow create; web shows it in the boot shell. */
  onProgress?(stage: "creating" | "error"): void;
}

const createLabel = WELCOME_COPY.newNotebook;
const joinLabel = WELCOME_COPY.join;

function CreateVault({ host, intent, onCancel, onDone }: { host: VaultHost; intent: VaultIntent; onCancel: () => void; onDone: () => void }) {
  const joining = intent === "join";
  const [parent, setParent] = useState<string | null>(null);
  const [defaultFolder, setDefaultFolder] = useState<string | null>(null);
  const [name, setName] = useState(t("welcome.defaultName", "Notes"));
  const [starterContent, setStarterContent] = useState(true);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!host.defaultFolder) return;
    let live = true;
    void host.defaultFolder().then((folder) => { if (live) setDefaultFolder(folder); },
      () => { if (live) setDefaultFolder(null); });
    return () => { live = false; };
  }, [host]);

  const picker = host.pickFolder?.bind(host);
  const chosen = parent ?? defaultFolder;
  const folder = !picker ? (name.trim() || null) : chosen && name.trim() ? host.join(chosen, name.trim()) : null;

  async function choose() {
    try {
      const picked = await picker?.(t("welcome.chooseVaultLocation", "Where should the new vault go?"));
      if (picked) setParent(picked);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!folder) return;
    setWorking(true);
    setMessage("");
    host.onProgress?.("creating");
    try {
      await host.createVault(folder, name.trim(), { intent, starterContent: !joining && starterContent });
      onDone();
    } catch (error) {
      host.onProgress?.("error");
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  return (
    <form className="welcome-card" onSubmit={(event) => void submit(event)} aria-labelledby="create-heading">
      <button type="button" className="ghost welcome-back" onClick={onCancel} disabled={working}>
        <Icon name="chevron" />{t("common.back", "Back")}
      </button>
      <h1 id="create-heading">{joining ? joinLabel : createLabel}</h1>
      <p className="instruction">{joining ? t("welcome.joinLocal", "Create a local copy for your notes, then pair it in Sync.")
        : WELCOME_COPY.newNotebookDescription}</p>
      <label>
        {t("welcome.vaultName", "Name")}
        <input value={name} autoFocus onChange={(event) => setName(event.target.value)} required />
      </label>
      {picker ? (
        <div className="welcome-where">
          <span className="welcome-label">{t("welcome.where", "Where")}</span>
          <button type="button" className="secondary" onClick={() => void choose()}>
            {parent ? t("welcome.chooseDifferentFolder", "Choose another folder…") : t("welcome.chooseFolder", "Choose a folder…")}
          </button>
          {folder && <p className="instruction welcome-location">{t("welcome.newPath", "The vault will be the new folder {path}.", { path: folder })}</p>}
          {defaultFolder && <p className="instruction welcome-default">{t("welcome.usesDefaultFolder", "New vaults go in {folder}.", { folder: defaultFolder })}</p>}
        </div>
      ) : (
        <p className="instruction">{t("welcome.privateStorage", "Your notebook stays in this app’s private storage, on this device only until you set up sync.")}</p>
      )}
      {!joining && <label className="welcome-starter">
        <input type="checkbox" checked={starterContent} disabled={working} onChange={(event) => setStarterContent(event.currentTarget.checked)} />
        {t("welcome.includeStarterContent", "Include starter notes for your notebook")}
      </label>}
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        <button type="submit" disabled={!folder || working}>
          {joining ? t("welcome.createLocalCopy", "Create local copy") : t("welcome.createSubmit", "Create notebook")}
        </button>
      </div>
    </form>
  );
}

function WelcomeChoice({ icon, label, description, hint, onClick, disabled, primary }: {
  icon: IconName; label: string; description: string; hint?: string; onClick?: () => void;
  disabled?: boolean; primary?: boolean;
}) {
  // The shared card has no primary variant yet; semantic Glacier tokens give
  // the recommended way in a distinct, theme-aware weight without new CSS.
  return <button type="button" className="welcome-choice" data-primary={primary ? "true" : undefined}
    style={primary ? { background: "var(--color-accent-soft)", borderColor: "var(--color-accent-ink)" } : undefined}
    aria-label={label} title={hint} disabled={disabled} onClick={onClick}>
    <Icon name={icon} /><span><b>{label}</b><small>{description}</small>{hint && <small className="welcome-hint">{hint}</small>}</span><Icon name="chevron" />
  </button>;
}

const snow = Array.from({ length: 48 }, (_, index) => ({
  left: `${(index * 37 + 13) % 100}%`, top: `${(index * 61 + 17) % 100}%`,
  animationDelay: `${-(index * 17 % 36)}s`, animationDuration: `${21 + index * 13 % 18}s`,
  opacity: 0.045 + (index * 7 % 10) / 100,
} satisfies CSSProperties));

export function Welcome({ host, onOpened }: { host: VaultHost; onOpened: (intent?: VaultIntent) => void }) {
  const { settings, update } = useSettings();
  const [vaults, setVaults] = useState<KnownVault[] | null>(null);
  const [intent, setIntent] = useState<VaultIntent | null>(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const [deleting, setDeleting] = useState<KnownVault | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const safeDelete = useRef<HTMLButtonElement>(null);

  const refresh = () => host.listVaults().then(setVaults, (error) => setMessage(errorMessage(error)));
  useEffect(() => { void refresh(); }, [host]);
  useEffect(() => { if (deleting) safeDelete.current?.focus(); }, [deleting]);

  async function open(location: string) {
    setWorking(true);
    setMessage("");
    try {
      await host.openFolder(location);
      onOpened();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  async function openOther() {
    try {
      const picked = host.openExternalFolder
        ? await host.openExternalFolder()
        : await host.pickFolder?.(t("welcome.pickExisting", "Open a folder of notes"));
      if (picked) await open(picked);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function forget(vault: KnownVault) {
    setWorking(true);
    setMessage("");
    try {
      await host.forgetVault(vault.location);
      setDeleting(null);
      await refresh();
      requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(".welcome-vault, .welcome-choice")?.focus());
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  }

  function cancelDelete() {
    setDeleting(null);
    requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(`[data-forget="${deleting?.id}"]`)?.focus());
  }

  return (
    <main className={`welcome quiet-welcome${intent ? " onboarding-welcome" : ""}`} data-snow={settings.welcomeSnow}>
      <div className="welcome-snow" aria-hidden="true">{snow.map((style, index) => <i key={index} style={style} />)}</div>
      <div className="quiet-welcome-content" ref={content}>
        {!intent && <header className="welcome-head">
          <span className="welcome-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hexafold }} />
          <h1>{t("app.name", "Frostflake")}</h1>
          <p>{t("welcome.slogan.first", "Preserve your thoughts.")}<br />{t("welcome.slogan.second", "Crystallize your knowledge.")}</p>
        </header>}
        {importing ? <ImportWizard host={getImportHost()} onClose={() => {
          setImporting(false);
          requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(".welcome-choice")?.focus());
        }} onDone={() => onOpened()} /> : intent ? <div className="welcome-onboarding">
          <aside className="welcome-art">
            <span className="welcome-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hexafold }} />
            <div>
              <h2>{intent === "join" ? t("welcome.pairHeading", "Your knowledge, on your devices.")
                : WELCOME_COPY.heading}</h2>
              <p>{WELCOME_COPY.intro}</p>
            </div>
          </aside>
          <CreateVault host={host} intent={intent} onCancel={() => {
          setIntent(null);
          requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(".welcome-choice")?.focus());
        }} onDone={() => onOpened(intent)} />
        </div> : <>
          <div className="welcome-choices">
            <WelcomeChoice icon="plus" label={createLabel} description={WELCOME_COPY.newNotebookDescription}
              hint={WELCOME_COPY.newNotebookHint} primary disabled={working} onClick={() => setIntent("create")} />
            <WelcomeChoice icon="folder" label={host.openExternalFolder || host.pickFolder ? WELCOME_COPY.openFolder : t("welcome.externalPlanned", "Open a folder · Planned")}
              hint={WELCOME_COPY.openHint}
              description={host.openExternalFolder || host.pickFolder ? WELCOME_COPY.openDescription
                : t("welcome.folderUnavailable", host.folderUnavailableReason?.() ?? "Local folders are unavailable in this app")}
              disabled={working || !(host.openExternalFolder || host.pickFolder)} onClick={() => void openOther()} />
            <WelcomeChoice icon="sync" label={joinLabel} description={WELCOME_COPY.joinDescription}
              hint={WELCOME_COPY.joinHint} disabled={working} onClick={() => setIntent("join")} />
            <WelcomeChoice icon="folder" label={t("welcome.import", "Import notes…")}
              description={t("welcome.importDescription", "Preview a folder or Notion export, then write into one new folder")}
              disabled={working} onClick={() => setImporting(true)} />
          </div>
          <section aria-label={t("welcome.vaults", "Vaults")} className="quiet-recent">
            {!vaults && !message && <p role="status">{t("vault.loading", "Loading vaults…")}</p>}
            {vaults && vaults.length > 0 && <>
              <h2>{t("welcome.recentVaults", "Recent vaults")}</h2>
              <ul className="welcome-vaults">
                {vaults.map((vault) => deleting?.id === vault.id ? (
                  <li key={vault.id} className="welcome-confirm" role="group"
                    aria-label={t("welcome.deleteNamed", "Delete {vault}", { vault: vault.name })}>
                    <span>{t("welcome.deleteConsequence", "Delete {vault} and all its notes from this app? This cannot be undone.", { vault: vault.name })}</span>
                    <button type="button" className="danger" disabled={working} onClick={() => void forget(vault)}>{t("welcome.delete", "Delete")}</button>
                    <button type="button" className="ghost" disabled={working} ref={safeDelete} onClick={cancelDelete}>{t("welcome.keep", "Keep")}</button>
                  </li>
                ) : (
                  <li key={vault.id}>
                    <button type="button" className="welcome-vault" disabled={working} onClick={() => void open(vault.location)}>
                      <span className="welcome-vault-name">{vault.name}{!vault.writable && <span className="welcome-badge">{t("vault.readOnly", "Read-only")}</span>}</span>
                      {host.pickFolder && <small>{vault.location}</small>}
                    </button>
                    {host.forgetDeletes ? <button type="button" className="ghost" data-forget={vault.id}
                      aria-label={t("welcome.deleteNamed", "Delete {vault}", { vault: vault.name })} disabled={working}
                      onClick={() => setDeleting(vault)}>{t("welcome.delete", "Delete")}</button>
                      : <button type="button" className="ghost" aria-label={t("welcome.removeNamed", "Remove {vault} from this list", { vault: vault.name })}
                        disabled={working} onClick={() => void forget(vault)}>{t("welcome.remove", "Remove")}</button>}
                  </li>
                ))}
              </ul>
            </>}
            {message && <p role="alert" className="notice">{message}</p>}
          </section>
          <footer>{WELCOME_COPY.footer}</footer>
        </>}
      </div>
      {!intent && <button type="button" className="secondary welcome-motion" aria-pressed={settings.welcomeSnow}
        onClick={() => update({ welcomeSnow: !settings.welcomeSnow })}>{t("welcome.snowfall", "Snowfall")}</button>}
    </main>
  );
}