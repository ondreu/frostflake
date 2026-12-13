// The restore-from-kit contract shared by the desktop and web hosts. Kept in
// a plain .ts module so its handling of words and a passphrase can be tested
// without a browser or React.

import { t } from "./i18n.ts";
import type { KitRestore, SyncSetupHost } from "./sync-setup.tsx";

export type RestoreKitFields = {
  name: string; address: string; code: string; words: string; passphrase: string;
};

/** The one refusal shown for a kit that does not unlock the vault: it never
 *  says whether the words or the passphrase were the part that was wrong. */
export const kitRestoreError = t(
  "sync.restore.wrong",
  "The words or passphrase do not match. Check both and try again.",
);

/** The exact request the restore screen sends to a host. Words are
 *  normalized to one line; the passphrase is passed through untouched.
 *  Neither is written to a log, status or a page URL. */
export function submitRestoreKit(host: SyncSetupHost, fields: RestoreKitFields): Promise<void> {
  const restore: KitRestore = {
    words: fields.words.trim().replace(/\s+/g, " "),
    passphrase: fields.passphrase,
  };
  return host.serverSetup(fields.address.trim(), fields.code.trim(), fields.name.trim(), null, restore);
}
