// The restore-from-kit contract shared by the desktop and web hosts. Kept in
// a plain .ts module with no imports, so its handling of words and a
// passphrase can be tested in Node without a browser or React, and so both
// app type-checkers accept it.

export type KitRestore = { words: string; passphrase?: string };

/** The stable i18n key and English default of the one refusal shown for a
 *  kit that does not unlock the vault. It never says whether the words or
 *  the passphrase were the part that was wrong. */
export const KIT_RESTORE_WRONG_KEY = "sync.restore.wrong";
export const kitRestoreError = "The words or passphrase do not match. Check both and try again.";

export type RestoreKitFields = {
  name: string; address: string; code: string; words: string; passphrase: string;
};

type RestoreHost = {
  serverSetup(
    address: string,
    setupCode: string,
    name: string,
    answers: string[] | null,
    restore?: KitRestore,
  ): Promise<void>;
};

/** The exact request the restore screen sends to a host. Words are
 *  normalized to one line; the passphrase is passed through untouched.
 *  Neither is written to a log, status or a page URL. */
export function submitRestoreKit(host: RestoreHost, fields: RestoreKitFields): Promise<void> {
  const restore: KitRestore = {
    words: fields.words.trim().replace(/\s+/g, " "),
    passphrase: fields.passphrase,
  };
  return host.serverSetup(fields.address.trim(), fields.code.trim(), fields.name.trim(), null, restore);
}
