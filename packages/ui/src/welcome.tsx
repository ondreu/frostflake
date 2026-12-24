import { AppContextMenu } from "./context-menu";
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { errorMessage } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { WELCOME_COPY } from "./welcome-copy.ts";
import { getImportHost } from "./import-host";
import { ImportWizard } from "./import-wizard";
import type { JoinHost } from "./pairing";
import { ChoiceCards, type ChoiceCard } from "./choice-cards";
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

// Loaded when it is needed: the start screen itself stays small.
const JoinDevice = lazy(() => import("./pairing").then((module) => ({ default: module.JoinDevice })));
const JoinOtherWays = lazy(() => import("./pairing").then((module) => ({ default: module.JoinOtherWays })));

/** What happens next in the notebook: nothing, or Settings → Sync with a sync server's join link or a recovery kit. */
export type VaultIntent = "create" | "server-join" | "restore";
/** What a new notebook is: typed objects, or an empty folder the person arranges. */
export type NotebookStyle = "objects" | "folders";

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
    options?: { intent: VaultIntent; style?: NotebookStyle; /** With the pages of the guide and its example files. */ guide?: boolean }): Promise<void>;
  /** Copies an explicitly selected Hearth card into another known app vault. */
  copyHearthArtifact?(cardId: string, targetId: string, fileName: string): Promise<void>;
  /** Opens a known vault, or any other folder read-only. */
  openFolder(location: string): Promise<void>;
  /** Leaves the open vault for the welcome screen, where vaults are made, opened and removed. */
  showWelcome?(): void | Promise<void>;
  /** Removes a vault from the list; see `forgetDeletes`. */
  forgetVault(location: string): Promise<void>;
  /**
   * Whether removing a vault deletes its notes (web: they live only in the
   * app's storage), so the screen asks first; otherwise the folder stays.
   */
  forgetDeletes?: boolean;
  /** Why this host cannot open a local folder, in words; null when it can. */
  folderUnavailableReason?(): string;
  /** Joins a notebook on another device; missing where devices cannot reach each other (the browser). */
  joining?: JoinHost;
  /** Joins a parent folder and a name the way the platform does. */
  join(parent: string, name: string): string;
  /** Optional host progress for a slow create; web shows it in the boot shell. */
  onProgress?(stage: "creating" | "error"): void;
}

const createLabel = WELCOME_COPY.newNotebook;
const joinLabel = WELCOME_COPY.join;

const NOTEBOOK_STYLES: ChoiceCard<NotebookStyle>[] = [
  { value: "objects", icon: "objects", label: WELCOME_COPY.objects, detail: WELCOME_COPY.objectsDescription,
    recommended: true },
  { value: "folders", icon: "folder", label: WELCOME_COPY.ownWay, detail: WELCOME_COPY.ownWayDescription },
];

function CreateVault({ host, guide, onCancel, onDone }: {
  host: VaultHost; onCancel: () => void; onDone: () => void;
  /** The Guide could not be made by itself: where it goes and what it is called are asked, with the reason. */
  guide?: { problem: string };
}) {
  const [parent, setParent] = useState<string | null>(null);
  const [defaultFolder, setDefaultFolder] = useState<string | null>(null);
  const [name, setName] = useState(guide ? WELCOME_COPY.guide : t("welcome.defaultName", "Notes"));
  const [style, setStyle] = useState<NotebookStyle>("objects");
  const [message, setMessage] = useState(guide?.problem ?? "");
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
      await host.createVault(folder, name.trim(), guide ? { intent: "create", style: "objects", guide: true } : { intent: "create", style });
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
      <h2 id="create-heading">{guide ? WELCOME_COPY.guide : createLabel}</h2>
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
          {folder && <output className="welcome-location">{folder}</output>}
          {defaultFolder && !folder && <output className="welcome-default">{defaultFolder}</output>}
        </div>
      ) : null}
      {!guide && <ChoiceCards legend={t("welcome.style", "How do you want to keep your notes?")} name="notebook-style"
        value={style} onChange={setStyle} disabled={working} options={NOTEBOOK_STYLES} />}
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        <button type="submit" className="primary" disabled={!folder || working}>
          {guide ? t("welcome.createGuide", "Create the guide") : t("welcome.createSubmit", "Create notebook")}
        </button>
      </div>
    </form>
  );
}

function WelcomeChoice({ icon, label, description, onClick, disabled, primary }: {
  icon: IconName; label: string; description: string; onClick?: () => void;
  disabled?: boolean; primary?: boolean;
}) {
  // The shared card has no primary variant yet; semantic Glacier tokens give
  // the recommended way in a distinct, theme-aware weight without new CSS.
  return <button type="button" className="welcome-choice" data-primary={primary ? "true" : undefined}
    style={primary ? { background: "var(--color-accent-soft)", borderColor: "var(--color-accent-ink)" } : undefined}
    aria-label={label} disabled={disabled} onClick={onClick}>
    <Icon name={icon} /><span><b>{label}</b><small>{description}</small></span><Icon name="chevron" />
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
  const [step, setStep] = useState<"create" | "join" | null>(null);
  const [importing, setImporting] = useState(false);
  /** Why the Guide could not be made without asking. */
  const [guideAsks, setGuideAsks] = useState<{ problem: string } | null>(null);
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

  /** Opens the Guide, or makes it first; it needs no form while there is a place for it. */
  async function openGuide() {
    const there = vaults?.find((vault) => vault.name === WELCOME_COPY.guide && vault.writable);
    if (there) { await open(there.location); return; }
    setWorking(true);
    setMessage("");
    try {
      const folder = host.pickFolder ? await host.defaultFolder?.() ?? null : "";
      if (folder === null) { setGuideAsks({ problem: "" }); setWorking(false); return; }
      host.onProgress?.("creating");
      await host.createVault(folder ? host.join(folder, WELCOME_COPY.guide) : WELCOME_COPY.guide, WELCOME_COPY.guide, { intent: "create", style: "objects", guide: true });
      onOpened("create");
    } catch (error) {
      host.onProgress?.("error");
      setGuideAsks({ problem: errorMessage(error) });
      setWorking(false);
    }
  }

  function back() {
    setStep(null);
    setGuideAsks(null);
    setMessage("");
    requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(".welcome-choice")?.focus());
  }

  /** An empty notebook for notes that come from a sync server: its name and place are not worth a question. */
  async function openEmpty(intent: VaultIntent) {
    setWorking(true);
    setMessage("");
    try {
      const folder = host.pickFolder ? await host.defaultFolder?.() ?? null : "";
      if (folder === null) throw new Error(t("welcome.noPlace", "Create a notebook first, then join from Settings → Sync."));
      const taken = new Set(vaults?.map((vault) => vault.name));
      for (let number = 1; ; number++) {
        const name = number === 1 ? t("welcome.defaultName", "Notes") : `${t("welcome.defaultName", "Notes")} ${number}`;
        if (taken.has(name)) continue;
        host.onProgress?.("creating");
        try {
          await host.createVault(folder ? host.join(folder, name) : name, name, { intent });
          break;
        } catch (error) {
          // The folder is there with something else in it.
          if (number >= 20) throw error;
        }
      }
      onOpened(intent);
    } catch (error) {
      host.onProgress?.("error");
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
    <main className="welcome quiet-welcome" data-snow={settings.welcomeSnow}>
      <div className="welcome-snow" aria-hidden="true">{snow.map((style, index) => <i key={index} style={style} />)}</div>
      <div className="quiet-welcome-content" ref={content}>
        <header className="welcome-head">
          <span className="welcome-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hexafold }} />
          <h1>{t("app.name", "Frostflake")}</h1>
        </header>
        {importing ? <ImportWizard host={getImportHost()} onClose={() => {
          setImporting(false);
          requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(".welcome-choice")?.focus());
        }} onDone={() => onOpened()} /> : step === "join" && host.joining ? <div className="welcome-card">
          <Suspense fallback={null}><JoinDevice host={host.joining} here={false} onJoined={() => onOpened()} onBack={back}>
            <JoinOtherWays disabled={working} onServer={() => void openEmpty("server-join")} onRestore={() => void openEmpty("restore")} />
          </JoinDevice></Suspense>
          {message && <p role="alert">{message}</p>}
        </div> : step || guideAsks ? <CreateVault host={host} guide={guideAsks ?? undefined} onCancel={back} onDone={() => onOpened("create")} /> : <div className="welcome-home">
          <div className="welcome-choices">
            <WelcomeChoice icon="plus" label={createLabel} description={WELCOME_COPY.newNotebookDescription}
              primary disabled={working} onClick={() => setStep("create")} />
            <WelcomeChoice icon="devices" label={joinLabel} description={WELCOME_COPY.joinDescription}
              disabled={working || vaults === null} onClick={() => { if (host.joining) setStep("join"); else void openEmpty("server-join"); }} />
            <WelcomeChoice icon="folder" label={host.openExternalFolder || host.pickFolder ? WELCOME_COPY.openFolder : t("welcome.externalPlanned", "Open a folder · Planned")}
              description={host.openExternalFolder || host.pickFolder ? WELCOME_COPY.openDescription
                : t("welcome.folderUnavailable", host.folderUnavailableReason?.() ?? "Local folders are unavailable in this app")}
              disabled={working || !(host.openExternalFolder || host.pickFolder)} onClick={() => void openOther()} />
            <WelcomeChoice icon="book" label={WELCOME_COPY.guide} description={WELCOME_COPY.guideDescription}
              disabled={working || vaults === null} onClick={() => void openGuide()} />
          </div>
          <div className="welcome-tools">
            <button type="button" className="ghost" disabled={working} onClick={() => setImporting(true)}>{t("welcome.import", "Import notes…")}</button>
          </div>
          <section aria-label={t("welcome.vaults", "Vaults")} className="quiet-recent">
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
        </div>}
      </div>
      <AppContextMenu />
      <button type="button" className="secondary welcome-motion" aria-pressed={settings.welcomeSnow}
        onClick={() => update({ welcomeSnow: !settings.welcomeSnow })}>{t("welcome.snowfall", "Snowfall")}</button>
    </main>
  );
}