import { t } from "./i18n.ts";

export const WELCOME_COPY = {
  newNotebook: t("welcome.newNotebook", "New notebook"),
  newNotebookDescription: t("welcome.createShort", "Start fresh, with objects or your own folders."),
  openFolder: t("welcome.openFolder", "Open a folder"),
  openDescription: t("welcome.folderShort", "Open an existing Markdown folder."),
  importNotes: t("welcome.import", "Import notes…"),
  importDescription: t("welcome.importShort", "See a preview before anything is copied."),
  restore: t("restore.title", "Restore a backup"),
  restoreDescription: t("welcome.restoreShort", "A daily backup or an export becomes a notebook again."),
  snowbox: t("welcome.snowbox", "Snowbox"),
  snowboxDescription: t("welcome.snowboxShort", "A notebook that shows how the app works, to try things in."),
  objects: t("welcome.objects", "Objects"),
  objectsShort: t("welcome.objectsShort", "People, projects, books, each with its own list."),
  objectsDescription: t("welcome.objectsDescription", "People, projects, books: each kind has its own details and its own list. Like Capacities."),
  ownWay: t("welcome.ownWay", "My own way"),
  ownWayShort: t("welcome.ownWayShort", "Your own folders, with nothing set up for you."),
  ownWayDescription: t("welcome.ownWayDescription", "Your own folders and properties, with nothing set up for you. Like Obsidian."),
  join: t("welcome.join", "Join a synced notebook"),
  joinDescription: t("welcome.joinShort", "Your notes are on another device already. Bring them here."),
  privateSession: t("welcome.private", "Private session"),
  privateDescription: t("welcome.privateShort", "Your notes on a computer that is not yours. Nothing stays on it."),
} as const;

/** What the sample notebook was called before; one that is there still opens. */
const EARLIER_SAMPLE = "Guide";

/** The sample notebook that is already in the list, under its name now or the one before. */
export function sampleNotebook<Vault extends { name: string; kind: string; writable: boolean }>(vaults: readonly Vault[]): Vault | undefined {
  const own = vaults.filter((vault) => vault.kind === "app" && vault.writable);
  return own.find((vault) => vault.name === WELCOME_COPY.snowbox) ?? own.find((vault) => vault.name === EARLIER_SAMPLE);
}
