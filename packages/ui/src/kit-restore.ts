// The restore-from-kit contract shared by the desktop and web hosts. Kept in
// a plain .ts module with no imports, so its handling of words and a
// passphrase can be tested in Node without a browser or React, and so both
// app type-checkers accept it.

export type KitRestore = { words: string; passphrase?: string };

/** The shortest passphrase a new vault may have; mirrors `pkm_mesh::MIN_PASSPHRASE`. */
export const MIN_PASSPHRASE = 16;

/** Empty is fine: then only the 24 words open the vault. */
export const passphraseFits = (passphrase: string) =>
  passphrase.trim() === "" || [...passphrase.trim()].length >= MIN_PASSPHRASE;

/** The words, the passphrase, or both. */
export const canRestore = (fields: RestoreKitFields) =>
  Boolean(fields.name.trim() && fields.address.trim() && (fields.words.trim() || fields.passphrase.trim()));

export type RestoreKitFields = {
  name: string; address: string; words: string; passphrase: string;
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
  return host.serverSetup(fields.address.trim(), "", fields.name.trim(), null, restore);
}
