/** Plain primary words on welcome and setup, with the precise term in hints. */
import { t } from "./i18n.ts";

export const WELCOME_COPY = {
  newNotebook: t("welcome.newNotebook", "New notebook"),
  newNotebookDescription: t("welcome.newNotebookDescription", "Typed notes, kept in order. Every note is an object."),
  newNotebookHint: t("welcome.newNotebookHint", "Frostflake keeps the folders and templates in order for you."),
  heading: t("welcome.createHeading", "Make space for your thoughts."),
  intro: t("welcome.localMarkdown", "Plain notes. Local by default."),
  openFolder: t("welcome.openFolder", "Open a folder"),
  openHint: t("welcome.openHint", "Your files stay where they are. Frostflake changes nothing when it opens a folder."),
  openDescription: t("welcome.openDescription", "Open your Markdown files where they are, like in Obsidian."),
  join: t("welcome.join", "Join a synced notebook"),
  joinHint: t("welcome.joinHint", "A synced notebook is a vault shared with your other devices."),
  joinDescription: t("welcome.joinDescription", "Connect a notebook already synced with your devices"),
  footer: t("welcome.footer", "Plain notes · Private on your device · Free and open source"),
} as const;
