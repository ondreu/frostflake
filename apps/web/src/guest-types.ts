import type { JoinProblem, RelayStanding } from "../../../packages/ui/src/pairing-copy.ts";
import type { Qr } from "../../../packages/ui/src/pairing.tsx";
import type { GuestNews, GuestReply } from "./guest-store.ts";

/** What `Guest.status()` in pkm-mesh-web says. */
export type GuestStatus =
  | { state: "preparing"; relays: RelayStanding[] }
  | { state: "waiting"; code: string; qr: Qr | null; expires_at: number; wrong: number; relays: RelayStanding[] }
  | { state: "confirm"; device: string; notebook: string; fingerprint: string }
  | { state: "failed"; problem: Exclude<JoinProblem["problem"], "not_found" | "wrong_code"> }
  | {
    state: "open"; notebook: string; name: string; /** Seconds. */ left: number; read_only: boolean;
    /** The device that answers now. */
    device: string | null;
    /** None was reached at the last attempt. */
    alone: boolean;
    relay: RelayStanding["state"]; devices: string[];
  }
  | { state: "over"; why: "ended" | "expired" | "unknown" };

export type GuestRequest =
  | ["show", name: string]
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
