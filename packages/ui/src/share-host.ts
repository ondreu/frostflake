import type { DeviceMap } from "./devices.ts";
import type { ShareTerms } from "./share-copy.ts";

/** Links to the notebook and to notes (docs/links.md), as an app gives them to the shared UI. */
export type ShareHost = {
  /** The devices and the links; null while this notebook does not sync through the user's devices. */
  map(): DeviceMap | null;
  subscribe(listener: () => void): () => void;
  /** The whole address of a new link. Without `notes` it is for the whole notebook. Fails with words to show. */
  make(title: string, notes: string[] | null, terms: ShareTerms, password: string): Promise<string>;
  /** The address of a link that was made here; null when it is over. */
  address(fingerprint: string): Promise<string | null>;
  /** Lets somebody in who waits, or not. False when nobody waits any more. */
  answer(fingerprint: string, yes: boolean): Promise<boolean>;
};
