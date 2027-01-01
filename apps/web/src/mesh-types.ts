import type { DeviceMap } from "../../../packages/ui/src/devices.ts";
import type { MailboxView } from "../../../packages/ui/src/mailbox-view.ts";
import type { RelayStanding } from "../../../packages/ui/src/pairing-copy.ts";
import type { GuestTerms, PairingStatus } from "../../../packages/ui/src/pairing.tsx";
import type { ShareTerms } from "../../../packages/ui/src/share-copy.ts";
import type { StoreKind } from "./vaults.ts";

/** Which vault's device: its id in this browser's list, and its files. */
export type MeshVault = { id: string; kind: StoreKind; name: string };

/** What `Mesh.status()` in pkm-mesh-web says. */
export type MeshStatus = {
  map: DeviceMap;
  /** Null when the group uses no relay. */
  relay: RelayStanding | null;
  /** Null when the user's own server is not used beside it. */
  mailbox: MailboxView | null;
  conflicts: number;
  problem: string | null;
  /** Files too large to sync, and those this browser cannot store. */
  tooLarge: string[];
  refused: string[];
};

export type DeviceVersion = { revision: string; time: string; size: number; kind: string; deleted: boolean };

/** What the page asks of the worker, or of the tab that has the worker. */
export type MeshCalls = {
  wrote(): void;
  online(): void;
  conflicts(): unknown[];
  resolve(path: string, choice: string): boolean;
  versions(path: string): { revision: string; time: string; device: string; size: number }[];
  readVersion(path: string, revision: string): Uint8Array | null;
  /** What another device keeps, asked of it now. */
  deviceVersions(device: string, path: string): DeviceVersion[];
  deviceVersion(device: string, path: string, revision: string): Uint8Array | null;
  removeDevices(fingerprints: string[]): void;
  /** Ends a private session now. */
  endGuest(fingerprint: string): void;
  /** A new link (docs/links.md): its fingerprint. */
  makeLink(title: string, notes: string[] | null, terms: ShareTerms, password: string): string;
  /** What goes behind the `#` of its address; null when it was not made here, or is over. */
  linkAddress(fingerprint: string): string | null;
  /** Lets somebody in who waits with a link, or not. */
  answerKnock(fingerprint: string, yes: boolean): boolean;
  setRelay(link: string): void;
  setMailbox(address: string, code: string): void;
  leaveMailbox(): void;
  /** Adding a device: with a code shown here, or the one that device shows. */
  addDevice(notebook: string): void;
  callDevice(notebook: string, code: string): void;
  pairing(): PairingStatus | null;
  answerPairing(approve: boolean, terms?: GuestTerms): void;
  cancelPairing(): void;
};
export type MeshCall = { [Name in keyof MeshCalls]: [name: Name, ...args: Parameters<MeshCalls[Name]>] }[keyof MeshCalls];

/** What only the tab with the worker asks. */
export type MeshRequest = MeshCall
  | ["open", MeshVault]
  | ["stop"]
  /** For and from the user's own devices. The texts hold AI keys, so no other tab gets them. */
  | ["setPrivate", own: string[], changed: [name: string, text: string][]]
  | ["takePrivate"]
  | ["join", MeshVault, code: string, name: string, relay: string | null]
  | ["joinShow", MeshVault, name: string]
  | ["joinStatus"]
  | ["joinAnswer", boolean]
  | ["joinCancel"]
  | ["readCode", width: number, grey: Uint8Array]
  /** A new group: its recovery kit, and this browser as its first device. */
  | ["newKit"]
  | ["kitFile"]
  | ["createGroup", MeshVault, name: string, notebook: string, answers: string[] | null];

export type MeshEvent =
  | { id: number; value: unknown }
  | { id: number; error: string }
  | { status: MeshStatus }
  /** The device is saved: the notebook belongs on the list now. */
  | { kept: string }
  /** The worker cannot go on. `not_owner`: another tab runs the device, so
   *  this one starts no other worker before it has the lock again. */
  | { failed: "crashed" | "not_owner" };
