/** Plain primary words on welcome and setup, with the precise term in hints. */
import { t } from "./i18n.ts";

export const WELCOME_COPY = {
  create: t("welcome.create", "Create a notebook"),
  createHint: t("welcome.createHint", "A notebook is a vault: a folder of notes kept together on your device."),
  createDescription: t("welcome.createDescription", "Start a new notebook for your notes"),
  heading: t("welcome.createHeading", "Make space for your thoughts."),
  intro: t("welcome.localMarkdown", "Plain notes. Local by default."),
  openFolder: t("welcome.openFolder", "Open a folder of notes…"),
  openHint: t("welcome.openHint", "A folder of notes is a vault opened read-only until you allow changes."),
  openDescription: t("welcome.openDescription", "Open existing notes read-only"),
  join: t("welcome.join", "Join a synced notebook"),
  joinHint: t("welcome.joinHint", "A synced notebook is a vault shared with your other devices."),
  joinDescription: t("welcome.joinDescription", "Connect a notebook already synced with your devices"),
  footer: t("welcome.footer", "Plain notes · Private on your device · Free and open source"),
  customize: t("welcome.customize", "Choose how notes are arranged"),
  startFrom: t("welcome.startFrom", "Begin with"),
} as const;

const PRESET_DESCRIPTIONS: Record<string, string> = {
  kepano: t("welcome.preset.kepano", "Notes in one flat notebook, with links between them."),
  folders: t("welcome.preset.folders", "A few simple folders inside your notebook."),
  para: t("welcome.preset.para", "Projects, Areas, Resources and Archives folders."),
  johnny_decimal: t("welcome.preset.johnnyDecimal", "Numbered folders, like 10–19 Projects."),
};

export function presetDescription(preset: string): string {
  return PRESET_DESCRIPTIONS[preset] ?? "A simple way to arrange your notes.";
}

export function welcomeHint(kind: "create" | "open" | "join", translate: typeof t): string {
  if (kind === "create") return translate("welcome.createHint", WELCOME_COPY.createHint);
  if (kind === "open") return translate("welcome.openHint", WELCOME_COPY.openHint);
  return translate("welcome.joinHint", WELCOME_COPY.joinHint);
}