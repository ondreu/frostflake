// What the web app opens when it starts: the vault its address names, else
// the one used last, else the welcome screen. Pure, so `node --test` runs it.

import type { ListStorage, VaultList } from "./vaults.ts";

/** The folder from this computer opened last. The browser keeps its handle; only the name is kept here. */
export type LastFolder = { id: string; name: string; opened: number };
const FOLDER_KEY = "rust-pkm.last-folder";

/** The address of the welcome screen; without it the app opens the last vault. */
export const WELCOME_URL = "?welcome=1";

const seconds = () => Math.floor(Date.now() / 1000);

export function rememberFolder(storage: ListStorage, folder: { id: string; name: string }, now = seconds()): void {
  try { storage.setItem(FOLDER_KEY, JSON.stringify({ id: folder.id, name: folder.name, opened: now })); }
  catch { /* storage refused: the next start opens the last vault it knows */ }
}

export function lastFolder(storage: ListStorage): LastFolder | null {
  try {
    const kept = JSON.parse(storage.getItem(FOLDER_KEY) ?? "null") as LastFolder | null;
    return typeof kept?.id === "string" && typeof kept.name === "string" && typeof kept.opened === "number" ? kept : null;
  } catch { return null; }
}

export type BootChoice =
  /** The address already names what to open. */
  | { open: "address" }
  | { open: "vault"; id: string }
  | { open: "folder"; folder: LastFolder }
  | { open: "welcome" };

export function bootChoice(params: URLSearchParams, vaults: Pick<VaultList, "list" | "get">, folder: LastFolder | null): BootChoice {
  const requested = params.get("vault");
  if ((requested !== null && vaults.get(requested)) || params.has("dir") || params.has("store")) return { open: "address" };
  // A vault that is not here is never swapped for another without a word.
  if (requested !== null || params.has("welcome")) return { open: "welcome" };
  const last = vaults.list()[0];
  if (folder && folder.opened > (last?.last_opened ?? -1)) return { open: "folder", folder };
  return last ? { open: "vault", id: last.id } : { open: "welcome" };
}
