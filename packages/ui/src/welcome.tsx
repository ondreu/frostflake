import { AppContextMenu } from "./context-menu";
import { VaultRename } from "./vault-rename";
import { lazy, Suspense, useEffect, useRef, useState, useId, type CSSProperties, type FormEvent } from "react";
import { lastTime } from "./date-format.ts";
import { errorMessage } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { sampleNotebook, WELCOME_COPY } from "./welcome-copy.ts";
import { Cover, coverOf, OBJECTS_COVER, OWN_WAY_COVER, SNOWBOX_COVER, WelcomeScene, WelcomeSnow } from "./welcome-art";
import { isArrow, nearest } from "./welcome-keys.ts";
import { showMenuFor, thingMenus } from "./menu-targets";
import { getImportHost } from "./import-host";
import { ImportWizard } from "./import-wizard";
import { getRestoreHost } from "./restore-model.ts";
import { RestoreBackup } from "./restore-backup";
import type { JoinHost } from "./pairing";
import { ChoiceCards, type ChoiceCard } from "./choice-cards";
import { useSettings } from "./settings";
import { leaveShared } from "./settings-store.ts";
import hexafold from "../../../assets/brand/frostflake.svg?raw";
import "./welcome.css";

// The first screen when no vault is open: the notebooks on a snowy page, the
// one opened last first, and beside them the other ways in: a new notebook
// (where and its name), a folder from another app, to edit or only to read, a
// synced notebook, an import, the sample. Every platform implements `VaultHost`: a folder
// picker and paths on desktop, browser storage on web, the app's own
// storage on mobile (Android folder picking is not wired up yet). Shared
// by every app.

/** A vault the app knows; mirrors the desktop's `vaults.json` entry. */
export type KnownVault = {
  id: string;
  name: string;
  /** Who made it: the app, or another app (its notes may be changed only if the person said so). */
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
  /** Whether the system already lets the app into such folders. Where it does not, the screen says first what the system will ask. */
  folderAccess?(): Promise<boolean>;
  /** Where new vaults go when no folder was chosen; null when the host has no such setting. */
  defaultFolder?(): Promise<string | null>;
  /** Saves the chosen folder for future vaults; existing vaults stay put. */
  setDefaultFolder?(folder: string): Promise<void>;
  /** Creates a vault in `folder` (missing or empty; the name without a picker) and opens it. */
  createVault(folder: string, name: string,
    options?: { intent: VaultIntent; style?: NotebookStyle; /** Snowbox: with pages that show how the app works, and example files. */ guide?: boolean }): Promise<void>;
  /** Copies an explicitly selected Hearth card into another known app vault. */
  copyHearthArtifact?(cardId: string, targetId: string, fileName: string): Promise<void>;
  /** Opens a known vault as it was, or any other folder: to read, unless `edit` says its notes may be changed. */
  openFolder(location: string, options?: { edit?: boolean }): Promise<void>;
  /** What the person answered when this folder was first opened; null when never asked. Without it, a folder in the list was asked about. */
  folderAnswer?(location: string): Promise<boolean | null>;
  /** What to call a picked folder whose location is no path. */
  folderName?(location: string): string;
  /** Leaves the open vault for the welcome screen, where vaults are made, opened and removed. */
  showWelcome?(): void | Promise<void>;
  /** Removes a vault from the list; see `forgetDeletes`. */
  forgetVault(location: string): Promise<void>;
  /**
   * Whether removing a vault deletes its notes (web: they live only in the
   * app's storage), so the screen asks first; otherwise the folder stays.
   */
  forgetDeletes?(location: string): boolean;
  /** Gives a vault another name, and its folder too where it has one; returns where it is then. An open vault is closed for it. */
  renameVault?(location: string, name: string): Promise<string>;
  /** Moves a vault's folder to the trash of the computer and takes it off the list; missing where the system has none. */
  trashVault?(location: string): Promise<void>;
  canTrash?(): Promise<boolean>;
  /** Why this host cannot open a local folder, in words; null when it can. */
  folderUnavailableReason?(): string;
  /** Joins a notebook on another device; missing where devices cannot reach each other. */
  joining?: JoinHost;
  /** Opens the notes of another device for a while and keeps nothing (web). */
  privateSession?(): void;
  /** Joins a parent folder and a name the way the platform does. */
  join(parent: string, name: string): string;
  /** Optional host progress for a slow create; web shows it in the boot shell. */
  onProgress?(stage: "creating" | "error"): void;
}

/** How a picked folder opens without asking; null for one that is new here. */
export async function knownFolder(host: VaultHost, location: string): Promise<{ edit?: boolean } | null> {
  if (host.folderAnswer) {
    const edit = await host.folderAnswer(location);
    return edit === null ? null : { edit };
  }
  // The list keeps the permission itself.
  return (await host.listVaults()).some((vault) => vault.location === location) ? {} : null;
}

/** Before a phone's own screen for it, which only says "all files". */
function AccessNotice({ onContinue, onCancel }: { onContinue: () => void; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="vault-permission" aria-labelledby="files-notice" onCancel={(event) => { event.preventDefault(); onCancel(); }}>
    <h3 id="files-notice">{t("welcome.filesTitle", "Android will ask about your files")}</h3>
    <p>{t("welcome.filesWhy", "To open a folder where it is, such as an Obsidian vault, Frostflake needs access to the phone's files. It works only in the folder you choose. Turn the switch on, then come back here.")}</p>
    <div className="vault-settings-actions">
      <button type="button" className="ghost" onClick={onCancel}>{t("common.cancel", "Cancel")}</button>
      <button type="button" className="primary" autoFocus onClick={onContinue}>{t("common.continue", "Continue")}</button>
    </div>
  </dialog>;
}

/**
 * Asked once, the first time a folder is opened: nothing in it is changed before the
 * person says so, and "only read" is not decided for them either.
 */
export function FolderQuestion({ folder, busy, onAnswer, onCancel }: {
  folder: string; busy: boolean; onAnswer: (edit: boolean) => void; onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  return <dialog ref={dialog} className="vault-permission folder-question" aria-labelledby="folder-question"
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h3 id="folder-question">{t("welcome.folderQuestion", "How do you want to open {folder}?", { folder: name })}</h3>
    <button type="button" className="welcome-choice" autoFocus disabled={busy} onClick={() => onAnswer(true)}>
      <Icon name="drawing" /><span><b>{t("welcome.folderEdit", "Read and edit")}</b><small>{t("welcome.folderEditWhat", "Your changes go into the same files. Other apps go on using them.")}</small></span></button>
    <button type="button" className="welcome-choice" disabled={busy} onClick={() => onAnswer(false)}>
      <Icon name="eye" /><span><b>{t("welcome.folderRead", "Only read")}</b><small>{t("welcome.folderReadWhat", "Nothing in the folder is changed. You can allow editing later in Settings.")}</small></span></button>
    <div className="vault-settings-actions"><button type="button" className="ghost" disabled={busy} onClick={onCancel}>{t("common.cancel", "Cancel")}</button></div>
  </dialog>;
}

/** So many notebooks before the rest is asked for. */
const SHOWN = 4;

const createLabel = WELCOME_COPY.newNotebook;
const joinLabel = WELCOME_COPY.join;

const NOTEBOOK_STYLES: ChoiceCard<NotebookStyle>[] = [
  { value: "objects", icon: "objects", label: WELCOME_COPY.objects, detail: WELCOME_COPY.objectsDescription,
    recommended: true },
  { value: "folders", icon: "folder", label: WELCOME_COPY.ownWay, detail: WELCOME_COPY.ownWayDescription },
];

function CreateVault({ host, start = "objects", sample, onCancel, onDone }: {
  host: VaultHost; onCancel: () => void; onDone: () => void;
  /** How notes are kept, when the person has said so already. */
  start?: NotebookStyle;
  /** Snowbox could not be made by itself: where it goes and what it is called are asked, with the reason. */
  sample?: { problem: string };
}) {
  const [parent, setParent] = useState<string | null>(null);
  const [defaultFolder, setDefaultFolder] = useState<string | null>(null);
  const [name, setName] = useState(sample ? WELCOME_COPY.snowbox : t("welcome.defaultName", "Notes"));
  const [style, setStyle] = useState<NotebookStyle>(start);
  const [message, setMessage] = useState(sample?.problem ?? "");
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
      await host.createVault(folder, name.trim(), sample ? { intent: "create", style: "objects", guide: true } : { intent: "create", style });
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
      <h2 id="create-heading">{sample ? WELCOME_COPY.snowbox : createLabel}</h2>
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
      {!sample && <ChoiceCards legend={t("welcome.style", "How do you want to keep your notes?")} name="notebook-style"
        value={style} onChange={setStyle} disabled={working} options={NOTEBOOK_STYLES} />}
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        <button type="submit" className="primary" disabled={!folder || working}>
          {sample ? t("welcome.createSnowbox", "Create Snowbox") : t("welcome.createSubmit", "Create notebook")}
        </button>
      </div>
    </form>
  );
}

/** One of the other ways in: a row beside the notebooks, below them on a phone. */
function WelcomeChoice({ icon, label, description, order, onClick, disabled }: {
  icon: IconName; label: string; description: string; order: number; onClick: () => void; disabled?: boolean;
}) {
  const id = useId();
  return <button type="button" className="welcome-choice" style={turn(order)} aria-label={label} aria-describedby={id} disabled={disabled} onClick={onClick}>
    <Icon name={icon} /><span><b>{label}</b><small id={id}>{description}</small></span>
  </button>;
}

/** A way to begin the first notebook, as a cover it could have. */
function FirstChoice({ cover, label, name, description, order, primary, quiet, onClick, disabled }: {
  cover: number; label: string; description: string; order: number; onClick: () => void; disabled: boolean;
  /** What it does, where the label alone does not say it. */
  name?: string;
  /** What most people want. */
  primary?: boolean;
  /** Possible, but not what is suggested: it is drawn smaller. */
  quiet?: boolean;
}) {
  const id = useId();
  return <button type="button" className="welcome-choice welcome-first" data-primary={primary || undefined} data-quiet={quiet || undefined}
    style={turn(order)} aria-label={name ?? label} aria-describedby={id} disabled={disabled} onClick={onClick}>
    <Cover view={cover} /><span><b>{label}</b><small id={id}>{description}</small></span>
  </button>;
}

/** Things come in one after another. */
const turn = (order: number) => ({ "--turn": order }) as CSSProperties;

export function Welcome({ host, onOpened }: { host: VaultHost; onOpened: (intent?: VaultIntent) => void }) {
  const { settings, update } = useSettings();
  const [vaults, setVaults] = useState<KnownVault[] | null>(null);
  const [step, setStep] = useState<NotebookStyle | "join" | "import" | "backup" | null>(null);
  /** Notes are being copied from the other device. */
  const [settled, setSettled] = useState(false);
  /** Why Snowbox could not be made without asking. */
  const [sampleAsks, setSampleAsks] = useState<{ problem: string } | null>(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  /** Every notebook is listed, not only the last few. */
  const [all, setAll] = useState(false);
  /** A folder picked for the first time. */
  const [asked, setAsked] = useState<string | null>(null);
  /** What the system will ask before a folder can be opened. */
  const [explains, setExplains] = useState(false);
  const [deleting, setDeleting] = useState<KnownVault | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [trashes, setTrashes] = useState(false);
  useEffect(() => {
    let live = true;
    if (host.trashVault) void host.canTrash?.().then((can) => { if (live) setTrashes(can); }, () => undefined);
    return () => { live = false; };
  }, [host]);
  const content = useRef<HTMLElement>(null);
  const safeDelete = useRef<HTMLButtonElement>(null);

  /** The notebooks could not be listed: the ways in are offered all the same. */
  const [unlisted, setUnlisted] = useState(false);
  const refresh = () => host.listVaults().then(setVaults, (error) => { setUnlisted(true); setMessage(errorMessage(error)); });
  useEffect(() => { void refresh(); }, [host]);
  useEffect(() => { if (deleting) safeDelete.current?.focus(); }, [deleting]);

  async function open(location: string, options?: { edit?: boolean }) {
    setWorking(true);
    setMessage("");
    try {
      await host.openFolder(location, options);
      onOpened();
    } catch (error) {
      setAsked(null);
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  /** Opens Snowbox, or makes it first; it needs no form while there is a place for it. */
  async function openSample() {
    const there = sampleNotebook(vaults ?? []);
    if (there) { await open(there.location); return; }
    setWorking(true);
    setMessage("");
    try {
      const folder = host.pickFolder ? await host.defaultFolder?.() ?? null : "";
      if (folder === null) { setSampleAsks({ problem: "" }); setWorking(false); return; }
      host.onProgress?.("creating");
      await host.createVault(folder ? host.join(folder, WELCOME_COPY.snowbox) : WELCOME_COPY.snowbox, WELCOME_COPY.snowbox, { intent: "create", style: "objects", guide: true });
      onOpened("create");
    } catch (error) {
      host.onProgress?.("error");
      setSampleAsks({ problem: errorMessage(error) });
      setWorking(false);
    }
  }

  /** The step that is open now goes back to the button that opened it. */
  const came = useRef<string | null>(null);
  function go(next: typeof step) {
    came.current = document.activeElement?.getAttribute("aria-label") ?? null;
    setMessage("");
    setStep(next);
  }
  function back() {
    setStep(null);
    setSettled(false);
    setSampleAsks(null);
    setMessage("");
    requestAnimationFrame(() => {
      const choices = Array.from(content.current?.querySelectorAll<HTMLButtonElement>(".welcome-choice") ?? []);
      (choices.find((choice) => choice.getAttribute("aria-label") === came.current) ?? choices[0])?.focus();
    });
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

  async function openOther(told = false) {
    setExplains(false);
    try {
      if (!told && host.folderAccess && !await host.folderAccess()) { setExplains(true); return; }
      const picked = host.openExternalFolder
        ? await host.openExternalFolder()
        : await host.pickFolder?.(t("welcome.pickExisting", "Open a folder of notes"));
      if (!picked) return;
      const known = await knownFolder(host, picked);
      if (known) await open(picked, known); else setAsked(picked);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  /** Off the list; the notes go too where the screen asked about them first. */
  async function forget(vault: KnownVault, trash = false) {
    setWorking(true);
    setMessage("");
    try {
      await (trash ? host.trashVault! : host.forgetVault)(vault.location);
      leaveShared(vault.id);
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
    requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(`[data-more="${deleting?.id}"]`)?.focus());
  }

  function endRename(id: string) {
    setRenaming(null);
    requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(`[data-more="${id}"]`)?.focus());
  }

  const home = step === null && !sampleAsks;
  // The arrow keys walk the screen, from wherever the focus is; Escape leaves the form of a new notebook.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || document.querySelector("dialog:modal, .app-context-menu, .phone-sheet-layer")) return;
      if (event.key === "Escape" && (step === "objects" || step === "folders" || step === "join" && !settled || sampleAsks) && !working) { event.preventDefault(); back(); return; }
      if (!home || !isArrow(event.key) || !content.current) return;
      const buttons = Array.from(content.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")).filter((button) => button.offsetParent);
      const active = document.activeElement;
      if (active !== document.body && !buttons.includes(active as HTMLButtonElement)) return;
      const at = nearest(event.key, active!.getBoundingClientRect(), buttons.map((button) => button.getBoundingClientRect()));
      const next = active === document.body ? buttons[0] : buttons[at];
      if (!next) return;
      event.preventDefault();
      next.focus();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const picks = !!(host.openExternalFolder || host.pickFolder);
  const first = vaults?.length === 0;
  /** Not before: a way in that gives way to the first-run ones, or moves down for another, spoils a press. */
  const known = vaults !== null || unlisted;
  const shown = all ? vaults ?? [] : (vaults ?? []).slice(0, SHOWN);

  const notebook = (vault: KnownVault, index: number) => {
    const sample = sampleNotebook([vault]) !== undefined;
    const { view, mirrored } = sample ? { view: SNOWBOX_COVER, mirrored: false } : coverOf(vault.id);
    const confirming = deleting?.id === vault.id;
    const naming = renaming === vault.id;
    const deletes = host.forgetDeletes?.(vault.location) ?? false;
    const forgetLabel = deletes ? t("welcome.deleteNamed", "Delete {vault}", { vault: vault.name }) : t("welcome.removeNamed", "Remove {vault} from this list", { vault: vault.name });
    const more = <button type="button" className="icobtn welcome-more" data-more={vault.id} aria-haspopup="menu" disabled={working}
      aria-label={t("welcome.moreNamed", "More for {vault}", { vault: vault.name })} onClick={showMenuFor}><Icon name="dots" /></button>;
    const badge = !vault.writable && <span className="welcome-badge">{t("vault.readOnly", "Read-only")}</span>;
    const place = (host.pickFolder || host.forgetDeletes && !deletes) && <small className="welcome-vault-place">{vault.location.replace(/^\/storage\/(emulated\/\d+|[^/]+)\//, "")}</small>;
    const when = vault.last_opened > 0 && <small className="welcome-when">{lastTime(vault.last_opened * 1000)}</small>;
    const press = { type: "button" as const, className: "welcome-vault", "aria-labelledby": `vault-${vault.id}`, "aria-describedby": `vault-${vault.id}-more`,
      disabled: working, title: host.pickFolder && vault.location, onClick: () => void open(vault.location) };
    return <li key={vault.id} className={index ? undefined : "welcome-last"} style={turn(index + 1)} data-confirming={confirming || naming || undefined}
      ref={(row) => { if (row && !confirming && !naming) thingMenus.set(row, () => ({ title: vault.name, items: [
        { id: "open", icon: "book", label: t("common.open", "Open"), run: () => void open(vault.location) },
        ...(host.renameVault ? [{ id: "rename", icon: "type" as const, label: t("vault.renameEllipsis", "Rename…"), run: () => { setDeleting(null); setRenaming(vault.id); } }] : []),
        { id: "forget", icon: "trash", danger: deletes, label: deletes ? t("welcome.deleteEllipsis", "Delete…") : t("welcome.removeFromList", "Remove from this list"),
          run: () => { if (deletes) setDeleting(vault); else void forget(vault); } },
        ...(trashes ? [{ id: "trash", icon: "trash" as const, danger: true, label: t("welcome.trashEllipsis", "Move to trash…"), run: () => setDeleting(vault) }] : []),
      ] })); else if (row) thingMenus.delete(row); }}>
      {confirming ? <>
        <Cover view={view} mirrored={mirrored} />
        <div className="welcome-confirm" role="group" aria-label={trashes ? t("welcome.trashNamed", "Move {vault} to the trash", { vault: vault.name }) : forgetLabel}>
          <span>{trashes ? <>{t("welcome.trashConsequence", "Move {vault} to the trash of this computer? The whole folder goes, with everything in it. Other devices keep their copies.", { vault: vault.name })}<small className="welcome-vault-place">{vault.location}</small></>
            : t("welcome.deleteConsequence", "Delete {vault} and all its notes from this app? This cannot be undone.", { vault: vault.name })}</span>
          <button type="button" className="danger" disabled={working} onClick={() => void forget(vault, trashes)}>{trashes ? t("welcome.trash", "Move to trash") : t("welcome.delete", "Delete")}</button>
          <button type="button" className="ghost" disabled={working} ref={safeDelete} onClick={cancelDelete}>{t("welcome.keep", "Keep")}</button>
        </div>
      </> : naming ? <>
        <Cover view={view} mirrored={mirrored} />
        <VaultRename vault={vault} vaults={vaults ?? []} host={host} onClose={() => endRename(vault.id)}
          rename={async (name) => { await host.renameVault!(vault.location, name); await refresh(); endRename(vault.id); }} />
      </> : index === 0 ? <>
        <Cover view={view} mirrored={mirrored} />
        <div className="welcome-last-text">
          {/* The whole of it opens the notebook: the button reaches over the cover and "Open". */}
          <button {...press}><span className="welcome-vault-name" id={`vault-${vault.id}`}>{vault.name}</span></button>
          <span className="welcome-last-about" id={`vault-${vault.id}-more`}>{when}{badge}{place}</span>
          <div className="welcome-last-do"><span className="welcome-open" aria-hidden="true">{t("common.open", "Open")}</span>{more}</div>
        </div>
      </> : <>
        <button {...press}>
          <Cover view={view} mirrored={mirrored} />
          <span className="welcome-vault-text"><span className="welcome-vault-name" id={`vault-${vault.id}`}>{vault.name}</span>{place}</span>
          <span className="welcome-row-about" id={`vault-${vault.id}-more`}>{badge}{when}</span>
        </button>{more}
      </>}
    </li>;
  };

  return (
    <main className="welcome quiet-welcome" data-snow={settings.welcomeSnow} data-first={first} data-home={home} ref={content}>
      <WelcomeScene />
      <WelcomeSnow />
      <header className="welcome-head">
        <span className="welcome-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hexafold }} />
        <h1>{t("app.name", "Frostflake")}</h1>
      </header>
      <div className="welcome-page">
        {step === "import" ? <ImportWizard host={getImportHost()} onClose={back} onDone={() => onOpened()} />
          : step === "backup" ? <RestoreBackup host={getRestoreHost()!} onClose={back} onDone={() => onOpened()} />
          : step === "join" && host.joining ? <div className="welcome-card">
            {!settled && <button type="button" className="ghost welcome-back" onClick={back} disabled={working}><Icon name="chevron" />{t("common.back", "Back")}</button>}
            <Suspense fallback={null}><JoinDevice host={host.joining} here={false} onJoined={() => onOpened()} onSettled={setSettled}>
              <JoinOtherWays disabled={working} onServer={() => void openEmpty("server-join")} onRestore={() => void openEmpty("restore")} />
              {host.privateSession && <div className="pair-private"><WelcomeChoice icon="shield" label={WELCOME_COPY.privateSession} description={WELCOME_COPY.privateDescription} order={0} disabled={working} onClick={() => host.privateSession!()} /></div>}
            </JoinDevice></Suspense>
            {message && <p role="alert">{message}</p>}
          </div> : !home ? <CreateVault host={host} start={step === "folders" ? "folders" : "objects"} sample={sampleAsks ?? undefined} onCancel={back} onDone={() => onOpened("create")} /> : <div className="welcome-home">
            {/* Coming back is what this screen is for most of the time, so it stands first. */}
            {!!vaults?.length && <section aria-label={t("welcome.vaults", "Vaults")} className="quiet-recent">
              <h2>{t("welcome.yourNotebooks", "Your notebooks")}</h2>
              <ul className="welcome-vaults">{shown.map(notebook)}</ul>
              {shown.length < vaults.length && <button type="button" className="ghost welcome-all" onClick={() => setAll(true)}>{t("welcome.allNotebooks", "Show all {count}", { count: vaults.length })}</button>}
            </section>}
            {first && <section aria-labelledby="welcome-start">
              <h2 id="welcome-start">{t("welcome.startFirst", "Start your first notebook")}</h2>
              <div className="welcome-kinds">
                <FirstChoice cover={OBJECTS_COVER} label={WELCOME_COPY.objects} name={t("welcome.newObjects", "New notebook with objects")} description={WELCOME_COPY.objectsShort}
                  primary order={1} disabled={working} onClick={() => go("objects")} />
                <FirstChoice cover={SNOWBOX_COVER} label={WELCOME_COPY.snowbox} description={WELCOME_COPY.snowboxDescription}
                  order={2} disabled={working} onClick={() => void openSample()} />
                <FirstChoice cover={OWN_WAY_COVER} label={WELCOME_COPY.ownWay} description={WELCOME_COPY.ownWayShort}
                  quiet order={3} disabled={working} onClick={() => go("folders")} />
              </div>
            </section>}
            {message && <p role="alert" className="notice">{message}</p>}
          </div>}
      </div>
      {home && known && <div className="welcome-choices" role="group" aria-label={t("welcome.otherWays", "Other ways to start")}>
        {!first && <WelcomeChoice icon="plus" label={createLabel} description={WELCOME_COPY.newNotebookDescription} order={2} disabled={working} onClick={() => go("objects")} />}
        <WelcomeChoice icon="folder" label={picks ? WELCOME_COPY.openFolder : t("welcome.externalPlanned", "Open a folder · Planned")}
          description={picks ? WELCOME_COPY.openDescription : t("welcome.folderUnavailable", host.folderUnavailableReason?.() ?? "Local folders are unavailable in this app")}
          order={3} disabled={working || !picks} onClick={() => void openOther()} />
        <WelcomeChoice icon="devices" label={joinLabel} description={WELCOME_COPY.joinDescription} order={4}
          disabled={working || vaults === null} onClick={() => { if (host.joining) go("join"); else void openEmpty("server-join"); }} />
        <WelcomeChoice icon="download" label={WELCOME_COPY.importNotes} description={WELCOME_COPY.importDescription} order={5} disabled={working} onClick={() => go("import")} />
        {getRestoreHost() && <WelcomeChoice icon="history" label={WELCOME_COPY.restore} description={WELCOME_COPY.restoreDescription} order={6} disabled={working} onClick={() => go("backup")} />}
        {!first && <WelcomeChoice icon="spark" label={WELCOME_COPY.snowbox} description={WELCOME_COPY.snowboxDescription} order={7}
          disabled={working || vaults === null} onClick={() => void openSample()} />}
      </div>}
      {explains && <AccessNotice onContinue={() => void openOther(true)} onCancel={() => setExplains(false)} />}
      {asked !== null && <FolderQuestion folder={host.folderName?.(asked) ?? asked} busy={working} onAnswer={(edit) => void open(asked, { edit })} onCancel={() => setAsked(null)} />}
      <AppContextMenu />
    </main>
  );
}
