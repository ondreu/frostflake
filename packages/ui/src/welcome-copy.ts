import { t } from "./i18n.ts";

export const WELCOME_COPY = {
  newNotebook: t("welcome.newNotebook", "New notebook"),
  newNotebookDescription: t("welcome.createShort", "Start fresh, with objects or your own folders."),
  openFolder: t("welcome.openFolder", "Open a folder"),
  openDescription: t("welcome.folderShort", "Open an existing Markdown folder."),
  guide: t("welcome.guide", "Guide"),
  guideDescription: t("welcome.guideShort", "A notebook that shows how the app works, to try things in."),
  objects: t("welcome.objects", "Objects"),
  objectsDescription: t("welcome.objectsDescription", "People, projects, books: each kind has its own details and its own list. Like Capacities."),
  ownWay: t("welcome.ownWay", "My own way"),
  ownWayDescription: t("welcome.ownWayDescription", "Your own folders and properties, with nothing set up for you. Like Obsidian."),
  join: t("welcome.join", "Join a synced notebook"),
  joinDescription: t("welcome.joinShort", "Your notes are on another device already. Bring them here."),
} as const;
