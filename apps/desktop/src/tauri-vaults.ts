import { Channel, invoke } from "@tauri-apps/api/core";
import { phoneJoin, tauriJoin } from "./tauri-sync-setup";
import { initializeHearthOnDevice } from "../../../packages/ui/src/hearth-history";
import type { AtRestStatus } from "../../../packages/ui/src/at-rest";
import { setImportHost, type ImportHost } from "../../../packages/ui/src/import-host";
import { phoneImport, type Preview, type RunResult, type Suggested } from "../../../packages/ui/src/import-model";
import { t } from "../../../packages/ui/src/i18n";
import type { FoundBackup, RestoredBackup, RestoreHost } from "../../../packages/ui/src/restore-model";
import type { ExportProgress } from "../../../packages/ui/src/vault-export-model";
import { choosePhoneImport, choosePhoneVault, endPhoneImport, keepAwake, phoneFilesAllowed, stopPhoneImport } from "./phone-shell";
import type { KnownVault, VaultHost } from "../../../packages/ui/src/welcome";

/** The open vault, as the desktop reports it; null on the welcome screen. */
export type VaultInfo = { id: string | null; name: string; path: string; kind: "app" | "external"; writable: boolean };

/** What the running build can do; mobile hides the folder picker.
 * `native_window_chrome` means the window manager refused borderless mode, so
 * the app must not draw its own title bar. */
export type PlatformInfo = { mobile: boolean; folder_picker: boolean; native_window_chrome: boolean;
  /** The locale the system writes dates in, as it names it (`cs_CZ.UTF-8`); null where the webview knows best. */
  date_locale: string | null;
  /** The app can show notifications here. */
  reminders: boolean };

export const setVaultWritable = (writable: boolean) => invoke<VaultInfo>("set_vault_writable", { writable });

export const currentVault = () => invoke<VaultInfo | null>("current_vault");

/** Read-only encryption-at-rest answer for the open vault. */
export const vaultAtRest = () => invoke<AtRestStatus>("vault_at_rest");

export const appPlatform = () => invoke<PlatformInfo>("platform_info");

/** Where new vaults go; the desktop keeps this in app config, outside vaults. */
export const defaultVaultFolder = () => invoke<string | null>("default_vault_folder");
export const setDefaultVaultFolder = (folder: string) => invoke<void>("set_default_vault_folder", { folder });

/** Closes the open vault (stopping its sync) for the welcome screen. */
export const closeVault = () => invoke<void>("close_vault");

/** Closes the open vault and starts over on the welcome screen. */
async function showWelcome(): Promise<void> {
  await closeVault();
  sessionStorage.setItem("pkm-welcome", "1");
  const next = new URL(location.href);
  next.searchParams.set("welcome", "1");
  location.assign(next);
}

/** Vaults on the desktop: folders, the system's picker, `vaults.json` in app config. */
export const tauriVaults: VaultHost = {
  joining: tauriJoin,
  listVaults: () => invoke<KnownVault[]>("known_vaults"),
  pickFolder: (title) => invoke<string | null>("pick_folder", { title }),
  defaultFolder: defaultVaultFolder,
  setDefaultFolder: setDefaultVaultFolder,
  async createVault(folder, name, options) {
    const vault = await invoke<VaultInfo>("create_vault", { folder, name, guide: options?.guide === true, folders: options?.style === "folders", joining: options !== undefined && options.intent !== "create" });
    if (!options || options.intent === "create") initializeHearthOnDevice(vault.id ?? vault.path, options?.style !== "folders");
  },
  copyHearthArtifact: (cardId, targetId, fileName) =>
    invoke<void>("hearth_export_to_vault", { cardId, targetId, fileName }),
  folderAnswer: (location) => invoke<boolean | null>("folder_answer", { folder: location }),
  async openFolder(location, options) {
    const { writable } = await invoke<VaultInfo>("open_vault", { folder: location });
    if (options?.edit && !writable) await setVaultWritable(true);
  },
  showWelcome,
  forgetVault: (location) => invoke("forget_vault", { folder: location }),
  trashVault: (location) => invoke("trash_vault", { folder: location }),
  renameVault: (location, name) => invoke<string>("rename_vault", { folder: location, name }),
  canTrash: () => invoke<boolean>("can_trash_vault"),
  join(parent, name) {
    const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
    return parent.endsWith(separator) ? `${parent}${name}` : `${parent}${separator}${name}`;
  },
};

/** Whether a vault is in a folder the phone's apps share, not in the app's own storage. */
const shared = (location: string) => /^\/(storage|sdcard|mnt)\//.test(location);

/**
 * New vaults of a phone live in the app's own storage. Removing one of them
 * deletes its folder, because the user cannot reach it any other way. A folder
 * of the phone the user opened stays where it is and only leaves the list.
 */
export const mobileVaults: VaultHost = {
  joining: phoneJoin,
  listVaults: tauriVaults.listVaults,
  createVault: tauriVaults.createVault,
  copyHearthArtifact: tauriVaults.copyHearthArtifact,
  openFolder: tauriVaults.openFolder,
  showWelcome,
  openExternalFolder: choosePhoneVault,
  folderAccess: phoneFilesAllowed,
  folderAnswer: tauriVaults.folderAnswer,
  // Deletes for good: a phone has no trash for folders.
  forgetVault: (location) => shared(location) ? tauriVaults.forgetVault(location) : tauriVaults.trashVault!(location),
  forgetDeletes: (location) => !shared(location),
  renameVault: tauriVaults.renameVault,
  join: tauriVaults.join,
};

/** Import preview and run on desktop. Preview never writes; the run goes
 *  through pkm-import into the one destination the user previewed. */
export const tauriImportHost: ImportHost = {
  pickSource: (title) => invoke<string | null>("pick_folder", { title }),
  async suggestDestination(source) {
    const parent = await defaultVaultFolder();
    if (!parent) return null;
    const name = source.split(/[\\/]/).filter(Boolean).pop()?.replace(/\.zip$/i, "") || "Notes";
    const taken = new Set((await tauriVaults.listVaults()).map((vault) => vault.location));
    for (let number = 1; ; number++) {
      const place = tauriVaults.join(parent, number === 1 ? name : `${name} ${number}`);
      if (!taken.has(place)) return place;
    }
  },
  suggest: (source, destination) => invoke<Suggested>("suggest_import", { source, destination }),
  preview: (source, destination, choices) =>
    invoke<Preview>("preview_import", { source, destination, choices: choices ?? null }),
  run: (source, destination) =>
    invoke<RunResult>("run_import", { source, destination }),
  open: (destination) => invoke<void>("open_imported", { folder: destination }),
  startOver: () => location.reload(),
};

/** On a phone. */
export const phoneImportHost = (): ImportHost => phoneImport(tauriImportHost, {
  pick: choosePhoneImport, stop: stopPhoneImport, done: endPhoneImport,
  async place(name) {
    const parent = await defaultVaultFolder();
    if (!parent) throw new Error(t("import.noPlace", "This phone has no place for a new notebook."));
    return tauriVaults.join(parent, name);
  },
});

// Register once at module load so Welcome and Settings share one host.
setImportHost(tauriImportHost);

/** Runs a check or a restore that tells how far it is and can be stopped. */
async function watched<Result>(command: string, values: Record<string, string>, watch: { onProgress: (progress: ExportProgress) => void; signal: AbortSignal }): Promise<Result> {
  const progress = new Channel<ExportProgress>();
  progress.onmessage = watch.onProgress;
  const stop = () => void invoke("stop_restore");
  watch.signal.addEventListener("abort", stop);
  // A phone that turns its screen off would pause it.
  keepAwake(true);
  try {
    return await invoke<Result>(command, { ...values, progress });
  } finally {
    watch.signal.removeEventListener("abort", stop);
    keepAwake(false);
  }
}

/** "Restore a backup". On a phone the app itself keeps the notebooks. */
export const tauriRestore = (mobile: boolean): RestoreHost => ({
  pick: () => invoke<string | null>("pick_backup"),
  check: (source, watch) => watched<FoundBackup>("check_backup", { source }, watch),
  restore: (source, folder, watch) => watched<RestoredBackup>("restore_backup", { source, folder }, watch),
  open: (path) => invoke<void>("open_imported", { folder: path }),
  startOver: () => location.reload(),
  ...(mobile ? {} : { folders: { usual: defaultVaultFolder, pick: tauriVaults.pickFolder!, join: tauriVaults.join } }),
});
