// The dictionaries on this device: fetched once when a language is chosen,
// checked against the bytes that were tried, and kept in IndexedDB.
import { spellLanguage, type SpellLanguage } from "./spell-languages.ts";

const STORE = "books";
export type Book = { aff: Uint8Array; dic: Uint8Array };

let opened: Promise<IDBDatabase> | null = null;
const open = () => opened ??= new Promise((done, failed) => {
  const request = indexedDB.open("pkm-dictionaries", 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  request.onsuccess = () => done(request.result);
  request.onerror = () => { opened = null; failed(request.error ?? new Error("The dictionaries cannot be kept on this device.")); };
});
const ask = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const db = await open();
  return new Promise((done, failed) => {
    const transaction = db.transaction(STORE, mode);
    const request = run(transaction.objectStore(STORE));
    transaction.oncomplete = () => done(request.result);
    transaction.onerror = transaction.onabort = () => failed(transaction.error ?? request.error);
  });
};
const keyOf = ({ id, version }: SpellLanguage) => `${id}@${version}`;

async function hex(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchBook(language: SpellLanguage): Promise<Book> {
  const part = async (name: "aff" | "dic") => {
    const answer = await fetch(`https://cdn.jsdelivr.net/npm/dictionary-${language.id}@${language.version}/index.${name}`, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!answer.ok) throw new Error(`The dictionary could not be downloaded (${answer.status}).`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (await hex(bytes) !== language[name]) throw new Error("The dictionary that came is not the one that was asked for.");
    return bytes;
  };
  const [aff, dic] = await Promise.all([part("aff"), part("dic")]);
  return { aff, dic };
}

/** The dictionary of a language, from this device or else from the internet. */
export async function bookOf(id: string): Promise<Book> {
  const language = spellLanguage(id);
  if (!language) throw new Error("This version of the app has no dictionary for this language.");
  const kept = await ask<Book | undefined>("readonly", (store) => store.get(keyOf(language)) as IDBRequest<Book | undefined>).catch(() => undefined);
  if (kept) return kept;
  const book = await fetchBook(language);
  // Without room for it, it is fetched again the next time.
  await ask("readwrite", (store) => store.put(book, keyOf(language))).catch(() => undefined);
  return book;
}
/** Deletes a dictionary nobody needs here any more. */
export async function dropBook(id: string): Promise<void> {
  const language = spellLanguage(id);
  if (language) await ask("readwrite", (store) => store.delete(keyOf(language))).catch(() => undefined);
}
