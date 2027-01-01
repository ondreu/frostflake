import type { MapGuest } from "./private-copy.ts";
import { shortTime } from "./private-copy.ts";
import type { Translate } from "./sync-local-flow.ts";

// The words and the rules of links (docs/links.md), apart from React so they
// can be tested alone.

export type LinkProtection = "none" | "confirm" | "password";
/** How a link lets in, chosen when it is made. `lasts` is in seconds. */
export type ShareTerms = { lasts: number; read_only: boolean; protection: LinkProtection };

/** One link as `DeviceMap.links` tells it. Its address is a secret and is not in it. */
export type MapLink = {
  fingerprint: string; title: string;
  /** How many files it shares; null for the whole notebook. */
  files: number | null;
  /** Unix seconds. */
  issued: number; expires: number;
  read_only: boolean; protection: LinkProtection;
  /** Made on this device: only here it can be copied again. */
  mine: boolean;
  /** Too many wrong passwords: nobody new gets in. */
  locked: boolean;
  guests: MapGuest[];
  /** Who waits for an answer on this device. */
  asking: { fingerprint: string; name: string }[];
};

const HOUR = 3600, DAY = 24 * HOUR;
export const LINK_TIMES = [HOUR, DAY, 7 * DAY, 30 * DAY] as const;
export const LINK_USUAL = DAY;
/** As in link.rs. */
export const MIN_PASSWORD = 8;
/** As in link.rs. */
export const MOST_FILES = 200;

/** A note can be shared; a drawing, a table or a canvas only comes along with one. */
export const isPlainNote = (path: string) => /\.md$/i.test(path) && !/\.excalidraw\.md$/i.test(path);

/** What a link's address starts with for an app that has no address of its own. */
export const APP_ADDRESS = "https://app.frostflake.dev/";
/** The secret stands behind the `#`: a browser sends that part to no server. */
export const linkUrl = (address: string, app = APP_ADDRESS) => `${app}?mode=private#${address}`;

export function lastsText(seconds: number, t: Translate): string {
  if (seconds === HOUR) return t("private.hour", "1 hour");
  const days = Math.round(seconds / DAY);
  return days === 1 ? t("share.day", "1 day") : t("share.days", "{count} days", { count: days });
}

/** Under a day as a private session says it, else in days and hours. */
export function linkTime(seconds: number, t: Translate): string {
  if (seconds < DAY) return shortTime(seconds, t);
  const days = Math.floor(seconds / DAY), hours = Math.floor((seconds % DAY) / HOUR);
  return hours ? t("share.time.both", "{days} d {hours} h", { days, hours }) : t("share.time.days", "{days} d", { days });
}

/** Under a link's name on the list. */
export function linkLine(link: MapLink, now: number, t: Translate): string {
  const parts = [link.files === null ? t("share.line.vault", "Whole notebook")
    : link.files === 1 ? t("share.line.one", "This note only") : t("share.line.files", "{count} files", { count: link.files }),
  link.read_only ? t("private.guest.readOnly", "only reads") : t("share.line.writes", "reads and writes"),
  link.protection === "none" ? t("share.line.none", "anybody with the link") : link.protection === "confirm" ? t("share.line.confirm", "you allow each guest") : t("share.line.password", "password"),
  t("private.guest.left", "ends in {time}", { time: linkTime(Math.max(0, link.expires - now), t) })];
  return parts.join(" · ");
}

/** Why no link was made: the words of `NotMade` in link.rs, and of the apps. */
export function notMadeText(code: string, t: Translate): string {
  switch (code) {
    case "missing": return t("share.failed.missing", "One of these notes is not there any more, or cannot be shared.");
    case "too_many_files": return t("share.failed.files", "A link can share up to {count} files.", { count: MOST_FILES });
    case "too_many_links": return t("share.failed.links", "There are too many links already. End one first.");
    case "password": return t("share.failed.password", "The password needs at least {count} characters.", { count: MIN_PASSWORD });
    case "not_a_member": return t("share.failed.member", "This device was removed from the group, so it cannot share.");
    case "no_relay": return t("share.failed.relay", "Links work through the Frostflake relay, which is not used here. You can turn it on in Settings → Sync.");
    default: return t("share.failed.saved", "The link could not be saved, so it does not work. Check that this device has free space, and try again.");
  }
}
