import { t } from "./i18n.ts";

export const WELCOME_COPY = {
  newNotebook: t("welcome.newNotebook", "New notebook"),
  newNotebookDescription: t("welcome.createShort", "Start a notebook with typed notes."),
  openFolder: t("welcome.openFolder", "Open a folder"),
  openDescription: t("welcome.folderShort", "Open an existing Markdown folder."),
  join: t("welcome.join", "Join a synced notebook"),
} as const;
