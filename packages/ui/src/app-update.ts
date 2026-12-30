// New versions of the app, the same for every app: what an app knows about
// them, the words for it, and the restart that starts one. Each app sets its
// host: apps/web/src/service-worker.ts, apps/desktop/src/tauri-updates.ts.
import { t } from "./i18n.ts";
import { readyToLeave } from "./leave-safely.ts";

export type UpdateWay =
  /** It replaces itself. */
  | "itself"
  /** It downloads the new version; the phone's installer puts it in place. */
  | "system"
  /** A page: every reload gets the newest one. */
  | "web"
  /** Flatpak installs the new version, from where the app came. */
  | "flatpak"
  | "deb" | "store" | "by_hand" | "own";
export type UpdateChannel = "nightly" | "beta" | "stable";
export type UpdateTrouble = "unreachable" | "nothing" | "interrupted" | "signature" | "disk_full" | "no_access" | "busy" | "pairing" | "other_window" | "flatpak" | "failed";
export type NewVersion = { version: string; notes: string };

export type UpdateView = {
  way: UpdateWay;
  version: string;
  channel: UpdateChannel;
  automatic: boolean;
  phase: "idle" | "looking" | "downloading" | "restarting";
  /** Downloaded, checked and waiting. */
  ready: NewVersion | null;
  coming: string | null;
  percent: number | null;
  /** What the channel has, when the last look found nothing newer. */
  newest: string | null;
  trouble: UpdateTrouble | null;
  /** What changed in the version that runs. */
  changes: string | null;
};

export type UpdateHost = {
  view(): UpdateView;
  watch(changed: () => void): () => void;
  look(): Promise<void>;
  choose?(choice: { channel?: UpdateChannel; automatic?: boolean }): Promise<void>;
  /** Everything is saved. Returns when the restart did not happen, or the phone's installer has taken over. */
  restart(): Promise<void>;
};

let host: UpdateHost | null = null;
export function setUpdateHost(next: UpdateHost | null): void { host = next; }
export const updateHost = (): UpdateHost | null => host;

export const RELEASES = "https://github.com/ondreu/frostflake/releases";
export const CHANNELS: readonly { value: UpdateChannel; label: string }[] = [
  { value: "nightly", label: t("update.channel.nightly", "Nightly") },
  { value: "beta", label: t("update.channel.beta", "Beta") },
];
/** The stable channel has no version yet: only an app that follows it already shows it. */
export const channelsFor = (chosen: UpdateChannel) => chosen === "stable" ? [...CHANNELS, { value: chosen, label: t("update.channel.stable", "Stable") }] : CHANNELS;

/** Whether the app itself looks for new versions here. */
export const looksItself = (way: UpdateWay): boolean => way === "itself" || way === "system" || way === "web" || way === "flatpak";

/** `0.1.12` before `0.1.9`? No: numbers, not letters. */
export function older(one: string, other: string): boolean {
  const parts = (text: string) => text.split(/[-+ ]/)[0].split(".").map(Number);
  const a = parts(one), b = parts(other);
  for (let i = 0; i < 3; i += 1) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
  return false;
}

/** What went wrong. Each ends with what to do, or that nothing has to be done. */
export function troubleText(trouble: UpdateTrouble): string {
  return {
    unreachable: t("update.trouble.unreachable", "Could not look for a new version. Check your connection and try again."),
    nothing: t("update.trouble.nothing", "This channel has no version for this device yet."),
    interrupted: t("update.trouble.interrupted", "The download stopped before it was whole, so nothing was changed. Frostflake tries again later, or you can check now."),
    signature: t("update.trouble.signature", "The download is not a genuine Frostflake version, so it was thrown away and nothing was changed."),
    disk_full: t("update.trouble.diskFull", "There is not enough space for the new version, so nothing was changed. Free some space, then check again."),
    no_access: t("update.trouble.noAccess", "Frostflake may not write to the folder it is in, so it cannot replace itself. Move the app to a folder of your own, then check again."),
    busy: t("update.trouble.busy", "Frostflake is still writing files, so it did not restart. Try again in a moment."),
    pairing: t("update.trouble.pairing", "A device is being added right now, so Frostflake did not restart. Finish or cancel that first, then restart."),
    other_window: t("update.trouble.otherWindow", "Frostflake is open in another window, or an AI app is using it. Close that first, then restart."),
    flatpak: t("update.trouble.flatpak", "Flatpak did not install the new version, or was not allowed to. Your software centre or \"flatpak update\" can do it too."),
    failed: t("update.trouble.failed", "The new version could not be put in place. The one you have goes on working."),
  }[trouble];
}

/** The one line under "Updates" in Settings. */
export function updateText(view: UpdateView): string {
  switch (view.way) {
    case "deb": return t("update.way.deb", "This app was installed from a .deb file, which cannot update itself. Download the newer .deb from the releases page and install it over this one.");
    case "store": return t("update.way.store", "New versions come from the store you installed the app from.");
    case "by_hand": return t("update.way.byHand", "This version cannot update itself. Download a newer one from the releases page.");
    case "own": return t("update.way.own", "You built this app yourself, so it does not look for new versions.");
  }
  if (view.phase === "looking") return t("update.looking", "Looking for a new version…");
  if (view.phase === "downloading") return view.percent === null
    ? t("update.downloading", "Downloading version {version}…", { version: view.coming ?? "" })
    : t("update.downloadingPercent", "Downloading version {version}… {percent}%", { version: view.coming ?? "", percent: view.percent });
  if (view.phase === "restarting") return t("update.restarting", "Saving everything and restarting…");
  if (view.trouble) return troubleText(view.trouble);
  if (view.ready) {
    if (view.way === "system") return t("update.readyInstall", "Version {version} is ready. Install starts your phone's installer.", { version: view.ready.version });
    return view.ready.version ? t("update.readyVersion", "Version {version} is ready. Restart to use it.", { version: view.ready.version })
      : t("update.readyPlain", "A new version is ready. Restart to use it.");
  }
  if (view.newest && older(view.newest, view.version)) return t("update.ahead", "This channel is still at version {version}, which is older than yours. You keep yours until it has a newer one.", { version: view.newest });
  if (view.newest) return t("update.current", "You have the newest version.");
  return view.automatic ? t("update.hint", "New versions come by themselves. You can also look for one now.")
    : t("update.hintManual", "Frostflake does not look for new versions by itself. You can look for one now.");
}

/** The button that starts the new version. */
export const startText = (way: UpdateWay): string => way === "system" ? t("update.install", "Install") : t("update.restart", "Restart");

/** The lines of "what changed", without the marks and numbers they carry in the release notes. */
export function changeLines(notes: string): string[] {
  return notes.split("\n").map((line) => line.replace(/^\s*[-*]\s+/, "").replace(/\s*\(#\d+\)\s*$/, "").trim()).filter(Boolean);
}

/** Troubles worth a notice: the person can do something, or should know. The rest is only in Settings. */
export const tellsOfTrouble = (trouble: UpdateTrouble | null): boolean => trouble === "no_access" || trouble === "disk_full" || trouble === "signature";

const INPUTS = ["keydown", "keypress", "beforeinput", "paste", "cut", "drop"] as const;
/** Stops what an inert page still hears: shortcuts of the whole window, which make notes and change the open one. */
function deaf(page: Document): () => void {
  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const place = page.defaultView ?? page;
  for (const name of INPUTS) place.addEventListener(name, stop, true);
  return () => { for (const name of INPUTS) place.removeEventListener(name, stop, true); };
}

/**
 * Saves everything, then starts the new version. Returns why it did not; ""
 * when there is nothing to say. Nothing can be typed from the save on.
 */
export async function startUpdate(on: UpdateHost, page: Document = document, ready = readyToLeave): Promise<string> {
  const root = page.documentElement;
  const waiting = await ready(page);
  if (waiting !== null) return waiting;
  root.inert = true;
  const hear = deaf(page);
  try {
    // What was typed while the first save ran.
    const late = await ready(page);
    if (late !== null) return late;
    await on.restart();
    const { trouble } = on.view();
    return trouble ? troubleText(trouble) : "";
  } finally {
    hear();
    root.inert = false;
  }
}
