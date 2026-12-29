// Joining a notebook on another device, in the browser: the counterpart of
// `mesh_join_*` in the desktop app. The page keeps the code only until the
// worker has it.

import { t } from "../../../packages/ui/src/i18n.ts";
import type { JoinHost, JoinStatus } from "../../../packages/ui/src/pairing.tsx";
import { MeshClient } from "./mesh-client.ts";
import { codeError } from "./mesh-words.ts";
import { meshLock } from "./mesh-state.ts";
import type { MeshEvent, MeshRequest, MeshVault } from "./mesh-types.ts";
import { holdWay, saveWay } from "./sync-way.ts";
import { opfsUnavailableReason } from "./storage.ts";
import { newId, type VaultList } from "./vaults.ts";

/** A name no other notebook of this browser has. */
export function freeName(list: Pick<VaultList, "list">, wanted: string): string {
  const base = wanted.trim() || t("pair.notebook", "Notes");
  const taken = new Set(list.list().map((vault) => vault.name));
  let name = base;
  for (let count = 2; taken.has(name); count++) name = `${base} ${count}`;
  return name;
}

/** An attempt that was just ended, or a way of sync that was just turned off, lets go a moment later. */
const PATIENCE_MS = 10_000;

/** Holds the vault for as long as this device is being made: no tab syncs it or makes another one. */
export async function hold(vault: string): Promise<() => void> {
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), PATIENCE_MS);
  const { signal } = patience;
  try {
    return await new Promise((resolve, reject) => {
      void navigator.locks.request(meshLock(vault), { signal }, async () => {
        const free = await holdWay(`${vault}-`, null, signal);
        if (!free) throw new Error();
        await new Promise<void>((release) => resolve(() => { free(); release(); }));
      }).catch((error) => reject(signal.aborted
        ? new Error(t("pair.otherTab", "Another tab is adding this vault. Finish it there, or close that tab.")) : error));
    });
  } finally {
    clearTimeout(timer);
  }
}

/** `here` is the open vault, which can join too; without it a new notebook is made. */
export function webJoinHost(list: VaultList, go: (location: string) => void, here: MeshVault | null = null,
  /** The open vault is a device of the group now. */
  onHere: () => void = () => {}): JoinHost {
  let client: MeshClient | null = null;
  let release = () => {};
  let intoHere = false;
  let location: string | null = null;
  let kept = false;
  let crashed = false;
  /** The worker runs an attempt; until then it only got ready and any attempt can use it. */
  let used = false;
  /** The attempt began: from here on it may have been let in, and has something to finish. */
  let begun = false;
  /** Counts the attempts: one that was replaced while it waited for the lock gives it back. */
  let turn = 0;
  /** How the attempt ended, for whoever asks after that. */
  let last: JoinStatus | null = null;
  const end = () => {
    client?.terminate();
    client = null;
    used = begun = false;
    release();
    release = () => {};
    if (kept && intoHere) onHere();
    kept = false;
  };
  let onEvent: (event: Exclude<MeshEvent, { id: number }>) => void = () => {};
  const worker = () => client ??= new MeshClient((event) => {
    if ("failed" in event) crashed = true;
    onEvent(event);
  });
  const begin = async (into: boolean, ask: (vault: MeshVault) => MeshRequest) => {
    if (used || crashed) end();
    const mine = ++turn;
    [crashed, kept, location, last] = [false, false, null, null];
    intoHere = into && here !== null;
    const id = intoHere ? here!.id : newId();
    const vault: MeshVault = intoHere ? here!
      : { id, kind: opfsUnavailableReason() ? "indexeddb" : "opfs", name: `notes-${id}` };
    const held = await hold(id);
    if (mine !== turn) {
      held();
      throw new Error(t("pair.replaced", "This attempt was ended. Try again."));
    }
    release = held;
    used = true;
    onEvent = (event) => {
      // On the list as soon as the device is kept, so a tab that is closed
      // now leaves a notebook that goes on by itself.
      if (!("kept" in event)) return;
      kept = true;
      // Also when this tab ends now: the device is there and goes on.
      if (intoHere) saveWay(`${id}-`, "mesh");
      if (!intoHere) location = list.create(freeName(list, event.kept), vault.kind, undefined, id).location;
    };
    try {
      await worker().call(ask(vault));
      begun = true;
    } catch (error) {
      // Not when another attempt runs by now: it would be ended with this one.
      if (mine === turn) end();
      throw codeError(error instanceof Error ? error.message : "");
    }
  };
  return {
    deviceName: async () => t("sync.browserName", "Browser"),
    // Some megabytes: they come while the code is typed.
    async prepare() {
      const ready = worker();
      await ready.call(["joinStatus"]).catch(() => { if (ready === client && !used) end(); });
    },
    start: (code, name, into, relay) => begin(into, (vault) => ["join", vault, code, name, relay ?? null]),
    show: (name, into) => begin(into, (vault) => ["joinShow", vault, name]),
    async status() {
      if (!client) return last;
      if (crashed) {
        last = kept ? { state: "joined", location, synced: false, relay: null }
          : { state: "not_saved", message: t("pair.crashed", "Something went wrong in this tab. Reload the page and try again.") };
        end();
        return last;
      }
      const status = await client.call<JoinStatus | null>(["joinStatus"]);
      if (status?.state === "confirm") return { ...status, folder: null };
      if (status?.state !== "joined") return status;
      last = { ...status, location };
      end();
      return last;
    },
    answer: async (join) => client?.call(["joinAnswer", join]),
    async cancel() {
      turn++;
      const leaving = client;
      if (!leaving) return;
      // Still loading: nothing was asked or kept, and the lock is not held for it.
      if (!begun) return end();
      const state = () => leaving.call<JoinStatus | null>(["joinStatus"]).then((status) => status?.state, () => undefined);
      await leaving.call(["joinCancel"]).catch(() => undefined);
      // A device that was let in already keeps copying, and then lets go of
      // the vault.
      while (leaving === client && !crashed && await state() === "copying") await new Promise((next) => setTimeout(next, 500));
      if (leaving === client) end();
    },
    ...(navigator.mediaDevices ? {
      async readCode(width: number, grey: Uint8Array) {
        const text = await worker().call<string | null>(["readCode", width, grey]);
        return text === null ? { seen: "nothing" as const } : text ? { seen: "code" as const, text } : { seen: "other" as const };
      },
    } : {}),
    open: async (joined) => go(joined),
  };
}
