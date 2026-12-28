// Joining a notebook on another device, in the browser: the counterpart of
// `mesh_join_*` in the desktop app. The page keeps the code only until the
// worker has it.

import { t } from "../../../packages/ui/src/i18n.ts";
import type { JoinHost, JoinStatus } from "../../../packages/ui/src/pairing.tsx";
import { NeedsRelay } from "../../../packages/ui/src/pairing-copy.ts";
import { MeshClient } from "./mesh-client.ts";
import { relayProblem, type MeshVault } from "./mesh.ts";
import { meshLock } from "./mesh-state.ts";
import type { MeshEvent } from "./mesh-types.ts";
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

/** An attempt of this tab that was just ended lets go of the lock a moment later. */
const PATIENCE_MS = 3000;

/** Holds the vault's lock for as long as this device is being made. */
async function hold(vault: string): Promise<() => void> {
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), PATIENCE_MS);
  return new Promise((resolve, reject) => {
    void navigator.locks.request(meshLock(vault), { signal: patience.signal }, () => {
      clearTimeout(timer);
      return new Promise<void>((release) => resolve(release));
    }).catch((error) => reject(patience.signal.aborted
      ? new Error(t("pair.otherTab", "Another tab is adding this vault. Finish it there, or close that tab.")) : error));
  });
}

function startProblem(code: string): Error {
  switch (code) {
    case "code_mistyped": return new Error(t("pair.code.mistyped", "One character of the code is not right. Compare it with your other device."));
    case "code_invalid": return new Error(t("pair.code.invalid", "The code has nine letters and digits. Your other device shows it under Settings → Sync → Add a device."));
    case "needs_relay": return new NeedsRelay(t("pair.code.needsRelay",
      "This code does not lead a browser to your other device, because that device does not use the Frostflake relay. There, open Settings → Sync → Mesh sync, choose Frostflake relay under Outside your home network, and show a new code. With your own relay, scan the QR code instead, or paste its link below."));
    default: return new Error(relayProblem(code));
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
  return {
    deviceName: async () => t("sync.browserName", "Browser"),
    // Some megabytes: they come while the code is typed.
    async prepare() {
      const ready = worker();
      await ready.call(["joinStatus"]).catch(() => { if (ready === client && !used) end(); });
    },
    async start(code, name, into, relay) {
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
        if (!intoHere) location = list.create(freeName(list, event.kept), vault.kind, undefined, id).location;
      };
      try {
        await worker().call(["join", vault, code, name, relay ?? null]);
        begun = true;
      } catch (error) {
        // Not when another attempt runs by now: it would be ended with this one.
        if (mine === turn) end();
        throw startProblem(error instanceof Error ? error.message : "");
      }
    },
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
