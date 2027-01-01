// The device mesh as the page uses it. Any number of tabs may show a vault;
// one of them runs its device, the others ask that one. A Web Lock decides:
// the browser gives it to the next tab when the tab that has it is closed.
// mesh-state.ts makes sure that a former owner can save nothing more.

import { t } from "../../../packages/ui/src/i18n.ts";
import type { PendingConflict } from "../../../packages/ui/src/host.ts";
import type { GuestTerms, PairingStatus } from "../../../packages/ui/src/pairing.tsx";
import { PUBLIC_RELAY, USE_PUBLIC_RELAY, type RelayView } from "../../../packages/ui/src/relay-setup.ts";
import { mailboxProblem, type MailboxView } from "../../../packages/ui/src/mailbox-view.ts";
import { linkUrl, notMadeText, type ShareTerms } from "../../../packages/ui/src/share-copy.ts";
import { codeProblem, relayProblem } from "./mesh-words.ts";
import { MeshClient } from "./mesh-client.ts";
import { meshLock } from "./mesh-state.ts";
import type { OwnSyncHost } from "../../../packages/ui/src/own-sync.ts";
import type { DeviceVersion, MeshCall, MeshStatus, MeshVault } from "./mesh-types.ts";

export { forgetMesh, hasMesh } from "./mesh-state.ts";
export type { MeshStatus, MeshVault } from "./mesh-types.ts";

/** How long another tab may take to answer. */
const PATIENCE_MS = 20_000;
const RESTART_MS = 3000;
const LONGEST_RESTART_MS = 5 * 60_000;

/** Between the tabs of one vault. */
type Message =
  | { from: string; id: number; call: MeshCall }
  | { to: string; id: number; value: unknown }
  | { to: string; id: number; error: string }
  | { status: MeshStatus | null; broken: boolean }
  | { asks: "status" }
  | { left: true };

export class WebMesh {
  private readonly vault: MeshVault;
  private readonly me = crypto.randomUUID();
  private readonly channel: BroadcastChannel;
  private readonly over = new AbortController();
  private readonly listeners = new Set<() => void>();
  private client: MeshClient | null = null;
  private leads = false;
  private status: MeshStatus | null = null;
  private records: "whole" | "broken" = "whole";
  private failures = 0;
  private next = 0;
  private hiddenAt = 0;
  private asked = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  /** Lets go of the lock. */
  private release = () => {};
  private retry = 0;

  /** `hold` waits for the vault to go this way and for nothing else to sync it (sync-way.ts). */
  constructor(vault: MeshVault, private readonly hold: (signal: AbortSignal) => Promise<(() => void) | null>,
    private readonly onStopped: () => void = () => {}) {
    this.vault = vault;
    this.channel = new BroadcastChannel(meshLock(vault.id));
    this.channel.onmessage = (event: MessageEvent<Message>) => this.hear(event.data);
  }

  /** Syncs from this tab, or once the tab that does is closed. */
  start() {
    const { signal } = this.over;
    this.queue();
    addEventListener("online", () => this.send(["online"]), { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.hiddenAt = Date.now();
      // A phone cuts connections while the browser is not on the screen.
      else if (Date.now() - this.hiddenAt > 15_000) this.send(["online"]);
    }, { signal });
    this.say({ asks: "status" });
  }

  /**
   * Waits for the lock and runs the device for as long as this tab has it.
   * Only then may the device be opened: that takes it from whoever had it.
   */
  private queue() {
    const { signal } = this.over;
    if (signal.aborted) return;
    const mine = new AbortController();
    signal.addEventListener("abort", () => mine.abort(), { signal: mine.signal });
    let free: (() => void) | null = null;
    void navigator.locks.request(meshLock(this.vault.id), { signal }, async () => {
      free = await this.hold(mine.signal);
      if (!free) return;
      if (mine.signal.aborted) return free();
      await new Promise<void>((release) => {
        this.release = release;
        this.leads = true;
        void this.run();
      });
    }).catch(() => undefined).then(() => {
      // Let go of, or taken by a tab that deletes the vault.
      mine.abort();
      this.leads = false;
      this.end();
      free?.();
      // Behind every tab that waits.
      window.setTimeout(() => this.queue(), this.pause());
    });
  }

  /** Ends the worker, and any plan to start another. */
  private end() {
    window.clearTimeout(this.retry);
    this.client?.terminate();
    this.client = null;
  }

  private pause = () => Math.min(RESTART_MS * 2 ** this.failures++, LONGEST_RESTART_MS);

  current = () => this.status;

  /** The device's records or its key cannot be read any more: it has to join again. */
  broken = () => this.records === "broken";

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(status: MeshStatus | null, broken = false) {
    this.status = status;
    this.records = broken ? "broken" : "whole";
    for (const listener of this.listeners) listener();
    if (this.leads) this.say({ status, broken });
  }

  private say(message: Message) {
    if (!this.over.signal.aborted) this.channel.postMessage(message);
  }

  private async run() {
    if (this.over.signal.aborted || !this.leads) return;
    const client = new MeshClient((event) => {
      if (client !== this.client) return;
      if ("status" in event) {
        this.failures = 0;
        this.set(event.status);
      } else if ("failed" in event && event.failed === "not_owner") {
        // Another tab runs the device. Starting again would take it back
        // while that one goes on.
        this.end();
        this.release();
      } else if ("failed" in event) this.again();
    });
    this.client = client;
    try {
      await client.call(["open", this.vault]);
    } catch (error) {
      if (client !== this.client) return;
      const reason = error instanceof Error ? error.message : "";
      // Removed from this browser, in another tab.
      if (reason === "not_a_device") this.left();
      else if (reason === "broken") {
        client.terminate();
        this.client = null;
        this.set(null, true);
      } else this.again();
    }
  }

  /** What the worker saved is whole: a new one carries on from there. */
  private again() {
    this.end();
    if (this.status) {
      this.set({ ...this.status, map: { ...this.status.map, state: "error" } });
    }
    this.retry = window.setTimeout(() => void this.run(), this.pause());
  }

  private hear(message: Message) {
    if ("left" in message) {
      this.stop();
    } else if ("asks" in message) {
      if (this.leads) this.say({ status: this.status, broken: this.broken() });
    } else if ("status" in message) {
      if (!this.leads) this.set(message.status, message.broken);
    } else if ("call" in message) {
      if (!this.leads) return;
      const { from: to, id } = message;
      this.ask(message.call).then((value) => this.say({ to, id, value }),
        (error: Error) => this.say({ to, id, error: error.message }));
    } else if (message.to === this.me) {
      const call = this.asked.get(message.id);
      this.asked.delete(message.id);
      if ("error" in message) call?.reject(new Error(message.error));
      else call?.resolve(message.value as never);
    }
  }

  private ask<T>(call: MeshCall): Promise<T> {
    if (this.leads) {
      return this.client ? this.client.call<T>(call)
        : Promise.reject(new Error(t("sync.mesh.restarting", "Sync is starting again. Try again in a moment.")));
    }
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.asked.set(id, { resolve: resolve as (value: never) => void, reject });
      window.setTimeout(() => {
        if (this.asked.delete(id)) reject(new Error(t("sync.mesh.otherTab", "The tab that syncs this vault did not answer. Try again in a moment.")));
      }, PATIENCE_MS);
      this.say({ from: this.me, id, call });
    });
  }

  private send(call: MeshCall) {
    void this.ask(call).catch(() => undefined);
  }

  /** A file changed: the other devices hear of it now. */
  notifyWrite = () => this.send(["wrote"]);

  pendingConflicts = () => this.status?.conflicts === 0 ? Promise.resolve([]) : this.ask<PendingConflict[]>(["conflicts"]);
  resolvePending = (path: string, choice: string) => this.ask<boolean>(["resolve", path, choice]);
  noteVersions = (path: string) => this.ask<{ revision: string; time: string; device: string; size: number }[]>(["versions", path]);

  async readNoteVersion(path: string, revision: string) {
    const bytes = await this.ask<Uint8Array | null>(["readVersion", path, revision]);
    if (!bytes) throw { kind: "failed", code: "version_not_found", message: t("sync.mesh.versionGone", "That version is no longer kept on this device.") };
    return { path, revision, source: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
  }

  /** What another device of the group keeps of a note's history. */
  deviceVersions = (device: string, path: string) => this.ask<DeviceVersion[]>(["deviceVersions", device, path]).catch(notAsked);

  async deviceVersion(device: string, path: string, revision: string) {
    const bytes = await this.ask<Uint8Array | null>(["deviceVersion", device, path, revision]).catch(notAsked);
    if (!bytes) throw { kind: "failed", code: "version_not_found", message: t("sync.mesh.versionGoneThere", "That version is no longer kept on the other device.") };
    try { return { path, revision, source: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }; } catch {
      throw { kind: "failed", code: "not_text", message: t("sync.mesh.versionNotText", "This version is not text.") };
    }
  }

  /** Straight to the worker of this tab: what goes here holds AI keys, and the channel between the tabs is no place for them. */
  readonly ownSync: OwnSyncHost = {
    devices: async () => this.leads && this.client ? this.status?.map ?? null : null,
    put: async (own, changed) => { await this.client?.call(["setPrivate", own, changed]); },
    take: async () => await this.client?.call<Awaited<ReturnType<OwnSyncHost["take"]>>>(["takePrivate"]) ?? null,
  };

  async removeDevices(fingerprints: string[]) {
    await this.ask(["removeDevices", fingerprints]).catch((error: Error) => {
      throw new Error(removeProblem(error.message));
    });
  }

  /** The whole address of a new link. It is a secret: it goes to nobody but the person who asked. */
  async makeLink(title: string, notes: string[] | null, terms: ShareTerms, password: string): Promise<string> {
    // The way in of a link's guest is the same as a private session's.
    if (this.status?.relay?.host !== PUBLIC_RELAY) throw new Error(notMadeText("no_relay", t));
    const made = await this.ask<string>(["makeLink", title, notes, terms, password]).catch((error: Error) => {
      throw new Error(notMadeText(error.message, t));
    });
    const address = await this.linkAddress(made);
    if (!address) throw new Error(t("share.over", "This link has ended already."));
    return address;
  }

  async linkAddress(fingerprint: string): Promise<string | null> {
    const address = await this.ask<string | null>(["linkAddress", fingerprint]);
    return address && linkUrl(address, `${location.origin}${location.pathname}`);
  }

  answerKnock = (fingerprint: string, yes: boolean) => this.ask<boolean>(["answerKnock", fingerprint, yes]);

  async endGuest(fingerprint: string) {
    await this.ask(["endGuest", fingerprint]).catch((error: Error) => {
      throw new Error(endProblem(error.message));
    });
  }

  addDevice = (notebook: string) => this.ask<void>(["addDevice", notebook]).catch(codeProblem);
  callDevice = (notebook: string, code: string) => this.ask<void>(["callDevice", notebook, code]).catch(codeProblem);
  /** Null when no tab has a pairing, also when the one that had it was closed. */
  pairing = () => this.ask<PairingStatus | null>(["pairing"]);
  answerPairing = (approve: boolean, terms?: GuestTerms) => this.ask<void>(["answerPairing", approve, terms]);
  cancelPairing = () => this.ask<void>(["cancelPairing"]);

  relay = async (): Promise<RelayView | null> => this.status?.relay ?? { host: null, state: "failed" };

  async setRelay(link: string | null) {
    await this.ask(["setRelay", link ?? USE_PUBLIC_RELAY]).catch((error: Error) => {
      throw new Error(relayProblem(error.message));
    });
  }

  mailbox = async (): Promise<MailboxView | null> => this.status?.mailbox ?? null;

  async setMailbox(address: string, code: string) {
    await this.ask(["setMailbox", address, code]).catch((error: Error) => {
      throw new Error(mailboxProblem(error.message, true));
    });
  }

  async leaveMailbox() {
    await this.ask(["leaveMailbox"]).catch((error: Error) => {
      throw new Error(mailboxProblem(error.message, true));
    });
  }

  /** Stops in every tab: this browser is no longer a device of the group. */
  left() {
    this.say({ left: true });
    this.stop();
  }

  /** Stops syncing in this tab; what is not sent yet is sent when it starts again. */
  stop() {
    if (this.over.signal.aborted) return;
    this.over.abort();
    this.end();
    for (const call of this.asked.values()) call.reject(new Error(t("sync.mesh.stopped", "Sync stopped.")));
    this.asked.clear();
    this.set(null);
    this.release();
    this.channel.close();
    this.onStopped();
  }
}

/** Codes of `Mesh.device_versions`. */
function notAsked(error: Error): never {
  throw error.message === "not_a_member"
    ? { kind: "failed", code: "not_a_member", message: t("sync.mesh.askNotAMember", "That device is not in the group any more, or this one is not.") }
    : { kind: "failed", code: "device_not_reached", message: t("sync.mesh.askNotReached", "The other device is off or cannot be reached now.") };
}

/** Codes of `Mesh.end_guest`. */
function endProblem(code: string): string {
  switch (code) {
    case "unknown": return t("private.end.gone", "This session has ended already.");
    case "not_a_member": return t("private.end.notAMember", "This device was removed from the group, so it cannot end sessions.");
    case "not_saved": return t("private.end.notSaved", "The session has ended, but this could not be saved yet. Keep the app open and check that this device has free space.");
    default: return code;
  }
}

/** Codes of `Mesh.remove_devices`. */
function removeProblem(code: string): string {
  switch (code) {
    case "unknown": return t("sync.mesh.remove.changed", "The device list has changed. Check it and try again.");
    case "not_a_member": return t("sync.mesh.remove.notAMember", "This device was removed from the group, so it cannot remove others.");
    case "this_device": return t("sync.mesh.remove.itself", "This device cannot remove itself. Remove it from another device.");
    case "busy": return t("sync.mesh.remove.busy", "Sync is busy right now, so nothing was removed. Try again in a moment.");
    case "not_saved": return t("sync.mesh.remove.notSaved", "The removal could not be saved. Check that this device has free space, then try again.");
    default: return code;
  }
}
