import { phoneSetupHint } from "./display-copy.ts";

// Local device-to-device sync is a first-class choice on desktop. The copy
// lives here so the shared screens, the browser note and the tests use the
// same stable keys and English defaults; no secret is ever interpolated.

export type Translate = (
  key: string,
  english: string,
  values?: Record<string, string | number>,
) => string;

export const localSetupKey = "sync.localSetup";
export const localExplainKey = "sync.localExplain";
export const localDesktopOnlyKey = "sync.localDesktopOnly";

export function localSyncLabels(t: Translate, peerAvailable: boolean) {
  return {
    setup: peerAvailable ? t(localSetupKey, "Between my devices") : null,
    explain: t(
      localExplainKey,
      "No server needed. Your notes go straight from one device to the other, encrypted end to end.",
    ),
    webNote: peerAvailable
      ? null
      : phoneSetupHint(t),
  };
}
