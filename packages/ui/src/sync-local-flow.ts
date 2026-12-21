import { phoneSetupHint } from "./display-copy.ts";

// Local device-to-device sync is a first-class choice on desktop. The copy
// lives here so the shared screens, the browser note and the tests use the
// same stable keys and English defaults; no secret is ever interpolated.

export type Translate = (
  key: string,
  english: string,
  values?: Record<string, string | number>,
) => string;

export type LocalPairingStatus =
  | { state: "waiting"; code: string; addresses: string[]; expires_at: number }
  | { state: "approve"; name: string; fingerprint: string }
  | { state: "syncing"; name: string }
  | { state: "added"; name: string }
  | { state: "failed"; reason: string }
  | { state: "ended" };

export const localSetupKey = "sync.localSetup";
export const localJoinKey = "sync.localJoin";
export const localExplainKey = "sync.localExplain";
export const localDesktopOnlyKey = "sync.localDesktopOnly";
export const localPairWaitingKey = "sync.localPairWaiting";
export const localPairApproveKey = "sync.localPairApprove";
export const localPairSyncingKey = "sync.localPairSyncing";
export const localPairDoneKey = "sync.localPairDone";
export const localPairExpiredKey = "sync.localPairExpired";

export function localSyncLabels(t: Translate, peerAvailable: boolean) {
  return {
    setup: peerAvailable ? t(localSetupKey, "Set up local network sync") : null,
    join: peerAvailable ? t(localJoinKey, "Join over the local network") : null,
    explain: t(
      localExplainKey,
      "Local sync sends your notes directly between your own devices over your network, encrypted end to end.",
    ),
    webNote: peerAvailable
      ? null
      : phoneSetupHint(t),
  };
}

/** One plain sentence per pairing state. Codes, addresses and fingerprints stay out of status text. */
export function pairingStatusText(status: LocalPairingStatus, t: Translate): string {
  switch (status.state) {
    case "waiting":
      return t(localPairWaitingKey, "On your other device, open Settings → Sync → Join my other device, choose Join over the local network and type this code:");
    case "approve":
      return t(localPairApproveKey, "Add {name} to your devices?", { name: status.name });
    case "syncing":
      return t(localPairSyncingKey, "Adding {name} and sending it your notes…", { name: status.name });
    case "added":
      return t(localPairDoneKey, "{name} was added. It now syncs with your devices.", { name: status.name });
    case "failed":
      return status.reason;
    case "ended":
      return t(localPairExpiredKey, "The pairing code expired. Request a new code.");
  }
}
