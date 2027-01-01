import type { JoinProblem, RelayStanding } from "../../../packages/ui/src/pairing-copy.ts";
import type { LinkProblem } from "../../../packages/ui/src/private-session.tsx";
import type { Qr } from "../../../packages/ui/src/pairing.tsx";
import type { GuestNews, GuestReply } from "./guest-store.ts";

/** What `Guest.status()` in pkm-mesh-web says. */
export type GuestStatus =
  | { state: "preparing"; relays: RelayStanding[] }
  | { state: "waiting"; code: string; qr: Qr | null; expires_at: number; wrong: number; relays: RelayStanding[] }
  | { state: "confirm"; device: string; notebook: string; fingerprint: string }
  | { state: "failed"; problem: Exclude<JoinProblem["problem"], "not_found" | "wrong_code"> | LinkProblem }
  /** With a link: none of its devices let it in yet. `alone`: none was there at the last attempt. */
  | { state: "looking"; alone: boolean; relay: RelayStanding["state"] }
  | { state: "password"; /** The one that was given is wrong. */ wrong: boolean }
  | { state: "asking"; fingerprint: string }
  | {
    state: "open"; notebook: string; name: string; /** Seconds. */ left: number; read_only: boolean;
    /** The device that answers now. */
    device: string | null;
    /** None was reached at the last attempt. */
    alone: boolean;
    relay: RelayStanding["state"]; devices: string[];
    /** It came through a link. */
    link: boolean;
    /** It gets some notes and changes their text only. */
    notes: boolean;
  }
  | { state: "over"; why: "ended" | "expired" | "unknown" };

export type GuestRequest =
  | ["show", name: string]
  /** With what stands behind the `#` of a link's address. */
  | ["follow", name: string, address: string]
  | ["password", string]
  | ["online"]
  | ["read", path: string]
  | ["load", paths: string[]]
  | ["change", change: string, bytes: Uint8Array]
  | ["end"];

export type GuestEvent =
  | { id: number; value: unknown }
  | { id: number; error: string }
  | { status: GuestStatus }
  | { news: GuestNews }
  | { crashed: true };

export type { GuestReply };
