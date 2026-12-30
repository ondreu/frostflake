import type { Translate } from "./sync-local-flow.ts";

// The words for a private session's time, apart from React so they can be
// tested alone.

/** How long a session may last, as the other device offers it. */
export const PRIVATE_HOURS = [1, 4, 8, 24] as const;
export const PRIVATE_USUAL = 8;

/** "7 h 58 min", "12 min", "less than a minute". */
export function shortTime(seconds: number, t: Translate): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return t("private.time.moment", "less than a minute");
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (!hours) return t("private.time.minutes", "{minutes} min", { minutes });
  return rest ? t("private.time.both", "{hours} h {minutes} min", { hours, minutes: rest }) : t("private.time.hours", "{hours} h", { hours });
}

/** One private session as `DeviceMap.guests` tells it. */
export type MapGuest = {
  name: string; fingerprint: string;
  /** Unix seconds. */
  issued: number; expires: number;
  read_only: boolean;
  /** It is connected to this device now. */
  here: boolean;
};

export function guestLine(guest: MapGuest, now: number, t: Translate): string {
  const left = shortTime(Math.max(0, guest.expires - now), t);
  const parts = [guest.here ? t("private.guest.here", "Open now") : t("private.guest.away", "Not connected to this device"),
    t("private.guest.left", "ends in {time}", { time: left })];
  if (guest.read_only) parts.push(t("private.guest.readOnly", "only reads"));
  return parts.join(" · ");
}
