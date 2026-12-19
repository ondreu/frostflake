import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { errorMessage } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { WELCOME_COPY, presetDescription } from "./welcome-copy.ts";
import { getImportHost } from "./import-host";
import { ImportWizard } from "./import-wizard";
import { useSettings } from "./settings";
import hexafold from "../../../assets/brand/frostflake.svg?raw";

// The first screen when no vault is open: recent vaults, create a vault
// (where, its name, and how notes are organized), or open a folder from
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

export type Preset = "kepano" | "folders" | "para" | "johnny_decimal";
export type PresetChoice = { preset: Preset; label: string; nesting: number; structure: number };
export type VaultIntent = "create" | "join";
export type ProfileChoice = { preset: Preset; nesting: number; structure: number };

export interface VaultHost {
  listVaults(): Promise<KnownVault[]>;
  presets(): Promise<{ presets: PresetChoice[]; max: number }>;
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
  createVault(folder: string, name: string, profile: ProfileChoice,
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

const NESTING = [
  t("profile.nesting.flat", "Flat"), t("profile.nesting.few", "A few folders"),
  t("profile.nesting.type", "Folders by type"), t("profile.nesting.deep", "Deep folders by type and date"),
];
const STRUCTURE = [
  t("profile.structure.plain", "Plain notes"), t("profile.structure.light", "Light templates"),
  t("profile.structure.properties", "Templates with properties"), t("profile.structure.required", "Required properties"),
];

function Slider({ label, value, max, names, onChange }: {
  label: string; value: number; max: number; names: string[]; onChange: (value: number) => void;
}) {
  return (
    <label className="welcome-slider">
      <span>{label}: <strong>{names[value] ?? value}</strong></span>
      <input type="range" min={0} max={max} step={1} value={value} aria-valuetext={names[value]}
        onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

const createLabel = WELCOME_COPY.create;
const joinLabel = WELCOME_COPY.join;

function CreateVault({ host, intent, onCancel, onDone }: { host: VaultHost; intent: VaultIntent; onCancel: () => void; onDone: () => void }) {
  const joining = intent === "join";
  const [parent, setParent] = useState<string | null>(null);
  const [defaultFolder, setDefaultFolder] = useState<string | null>(null);
  const [name, setName] = useState(t("welcome.defaultName", "Notes"));
  const [choices, setChoices] = useState<{ presets: PresetChoice[]; max: number } | null>(null);
  const [profile, setProfile] = useState<ProfileChoice | null>(null);
  const [starterContent, setStarterContent] = useState(true);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    void host.presets().then((loaded) => {
      setChoices(loaded);
      const preset = loaded.presets.find((choice) => choice.preset === "folders") ?? loaded.presets[0];
      if (preset) setProfile({ preset: preset.preset, nesting: Math.min(1, loaded.max), structure: Math.min(2, loaded.max) });
    }, (error) => setMessage(errorMessage(error)));
  }, [host]);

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
    if (!folder || !profile) return;
    setWorking(true);
    setMessage("");
    host.onProgress?.("creating");
    try {
      await host.createVault(folder, name.trim(), profile, { intent, starterContent: !joining && starterContent });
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
        : t("welcome.createIntro", "Start a new notebook for your notes.")}</p>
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
      {choices && profile && !joining && (
        <details className="welcome-options">
          <summary>{WELCOME_COPY.customize}</summary>
          <fieldset className="welcome-profile">
          <legend>{t("welcome.organization", "How do you organize notes?")}</legend>
          <label>
            {WELCOME_COPY.startFrom}
            <select value={profile.preset} onChange={(event) => {
              const chosen = choices.presets.find((choice) => choice.preset === event.target.value);
              if (chosen) setProfile({ preset: chosen.preset, nesting: chosen.nesting, structure: chosen.structure });
            }}>
              {choices.presets.map((choice) => <option key={choice.preset} value={choice.preset}>{choice.label}</option>)}
            </select>
            <small className="welcome-preset-description">{presetDescription(profile.preset)}</small>
          </label>
          <Slider label={t("profile.folders", "Folders")} value={profile.nesting} max={choices.max} names={NESTING}
            onChange={(nesting) => setProfile({ ...profile, nesting })} />
          <Slider label={t("profile.structure", "Structure")} value={profile.structure} max={choices.max} names={STRUCTURE}
            onChange={(structure) => setProfile({ ...profile, structure })} />
          <p className="instruction">{t("welcome.changeOrganization", "You can change this later in Settings. Changing it never moves your notes.")}</p>
          </fieldset>
        </details>
      )}
      {!joining && <label className="welcome-starter">
        <input type="checkbox" checked={starterContent} disabled={working} onChange={(event) => setStarterContent(event.currentTarget.checked)} />
        {t("welcome.includeStarterContent", "Include starter notes for your notebook")}
      </label>}
      {!choices && !message && <p role="status">{t("welcome.loadingProfiles", "Loading vault profiles…")}</p>}
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        <button type="submit" disabled={!folder || !profile || working}>
          {joining ? t("welcome.createLocalCopy", "Create local copy") : t("welcome.createSubmit", "Create notebook")}
        </button>
      </div>
    </form>
  );
}

function WelcomeChoice({ icon, label, description, hint, onClick, disabled }: {
  icon: IconName; label: string; description: string; hint?: string; onClick?: () => void; disabled?: boolean;
}) {
  return <button type="button" className="welcome-choice" aria-label={label} title={hint} disabled={disabled} onClick={onClick}>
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
            <WelcomeChoice icon="plus" label={createLabel} description={WELCOME_COPY.createDescription}
              hint={WELCOME_COPY.createHint} disabled={working} onClick={() => setIntent("create")} />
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