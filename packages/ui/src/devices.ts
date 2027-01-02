import { t } from "./i18n.ts";
import type { MapGuest } from "./private-copy.ts";
import type { MapLink } from "./share-copy.ts";

// The device map's data and layout, apart from React so it can be tested
// alone. Mirrors `pkm_mesh_native::map::DeviceMap`.

export type MapDevice = {
  name: string;
  fingerprint: string;
  status: "this" | "member" | "removed";
  added_by: string | null;
  /** Fingerprints of the members it admitted, directly or through another; never this device. */
  added: string[];
  last_session_at: number | null;
  sessions: number;
  via: "lan" | "internet" | "relay" | null;
  active: boolean;
};

export type DeviceMap = {
  as_of: number;
  state: "starting" | "running" | "error";
  /** This device itself was removed from the group. */
  this_removed: boolean;
  /** A removal made on this device could not be saved yet. */
  removal_unsaved: boolean;
  devices: MapDevice[];
  /** Private sessions that may read the notes now; none of them is a device. */
  guests: MapGuest[];
  /** Links that let somebody in, with who came through each. */
  links: MapLink[];
  last_round_at: number | null;
  next_round_at: number | null;
  /** Files other devices' changes have written here since the app started sync. */
  writes: number;
};

/** The group's other devices, for the versions they keep; none for a device that was removed. */
export const otherMembers = (map: DeviceMap) => map.this_removed ? []
  : map.devices.filter((device) => device.status === "member").map(({ fingerprint, name }) => ({ id: fingerprint, name }));

export const viaLabel: Record<NonNullable<MapDevice["via"]>, string> = {
  lan: "local network",
  internet: "internet",
  relay: "your relay",
};

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function seenAgo(seconds: number): string {
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86400);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** How this device reaches another, in a few words. */
export function contactLine(device: MapDevice, now: number): string {
  if (device.last_session_at === null || device.via === null) {
    return device.status === "this" ? "This device" : "Not seen from this device yet";
  }
  // "Active" means a session ended within the last two rounds: seen
  // recently, not a promise that the device is reachable now.
  const over = `over the ${viaLabel[device.via]}`.replace("over the your relay", "through your relay");
  return `Synced ${seenAgo(Math.max(0, now - device.last_session_at))} ${over}`;
}

/** Who admitted a device, for the list (a thief's additions stand out). */
export function addedLine(device: MapDevice): string {
  if (device.status === "removed") return t("sync.mesh.removed", "Removed; this device no longer syncs with it");
  if (device.added_by) return `Added by ${device.added_by}`;
  return "First device, set up with the recovery kit";
}

export const ONLY_THIS = "Only this device";
export const WAITING = "Waiting for your other devices";

/**
 * Sync at a glance for the top bar: ok only when the last round worked and
 * another device synced recently (or there is no other device yet).
 */
export function meshSummary(map: DeviceMap, /** The user's own server takes changes for devices that are away. */ server = false): { tone: "ok" | "busy" | "trouble"; label: string } {
  if (map.this_removed) return { tone: "trouble", label: t("sync.glance.removed", "This device was removed") };
  if (map.removal_unsaved || map.state === "error") return { tone: "trouble", label: "Sync problem" };
  if (map.state === "starting") return { tone: "busy", label: "Connecting" };
  const members = map.devices.filter((device) => device.status === "member");
  if (!members.length) return { tone: "ok", label: ONLY_THIS };
  if (members.some((device) => device.active)) return { tone: "ok", label: "Synced" };
  if (server) return { tone: "ok", label: "Synced" };
  return { tone: "busy", label: WAITING };
}

/** The members that came in through `device`, for the removal question. */
export function addedDevices(map: DeviceMap, device: MapDevice): MapDevice[] {
  return map.devices.filter((other) => other.status === "member" && device.added.includes(other.fingerprint));
}

export type Placed = { device: MapDevice; x: number; y: number };

/**
 * This device in the middle of a `size` square, the other members evenly
 * on a circle around it, the first at the top. Removed devices are listed
 * apart and not placed.
 */
export function mapLayout(devices: MapDevice[], size: number): { center: Placed | null; members: Placed[] } {
  const middle = size / 2;
  const me = devices.find((device) => device.status === "this");
  const members = devices.filter((device) => device.status === "member");
  const radius = size * 0.34;
  return {
    center: me ? { device: me, x: middle, y: middle } : null,
    members: members.map((device, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / members.length;
      return {
        device,
        x: Math.round((middle + radius * Math.cos(angle)) * 10) / 10,
        y: Math.round((middle + radius * Math.sin(angle)) * 10) / 10,
      };
    }),
  };
}
