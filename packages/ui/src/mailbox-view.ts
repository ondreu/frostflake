import { seenAgo } from "./devices.ts";
import { t } from "./i18n.ts";

// The user's own sync server beside sync between devices (docs/p2p.md, "The
// user's own server as a mailbox"): its state in one line, and what the codes
// of the apps mean.

/** Mirrors `MailboxStatus` in pkm-mesh-native and `Side::status` in pkm-mesh-web. */
export type MailboxView = {
  /** Without https://; empty when the saved one cannot be read. */
  address: string;
  /** `connecting`, `on`, `unreadable`, or why the last visit failed. */
  state: string;
  /** When everything was last taken and left there (Unix seconds). */
  last: number | null;
  went_back: boolean;
  trouble: boolean;
  other_version: boolean;
};

export interface MailboxHost {
  mailbox(): Promise<MailboxView | null>;
  /** Rejects with an Error in the user's words; then nothing changed. */
  setMailbox(address: string, code: string): Promise<void>;
  leaveMailbox(): Promise<void>;
}

/** Prints the code, on a server that runs from deploy/sync-server/. */
export const mailboxCommand = "docker compose exec -T sync pkm-sync-server /data mailbox-code";

/** Whether the server takes changes for devices that are away now. */
export const mailboxWorks = (view: MailboxView | null | undefined) => view?.state === "on" && !view.other_version;

/** The states a new code puts right. */
export const needsCode = (view: MailboxView) => ["unreadable", "gone", "refused"].includes(view.state);

/** `now` in Unix seconds. */
export function mailboxLine(view: MailboxView, now: number): { tone: "ok" | "busy" | "trouble"; text: string } {
  const { address } = view;
  switch (view.state) {
    case "on": break;
    case "connecting": return { tone: "busy", text: t("sync.mailbox.connecting", "Connecting to {address}…", { address }) };
    case "unreadable": return { tone: "trouble", text: t("sync.mailbox.unreadable", "The saved server cannot be read. Connect it again with a new code.") };
    case "gone": return { tone: "trouble", text: t("sync.mailbox.gone", "{address} no longer knows this notebook. Connect it again with a new code, and your devices fill it again.", { address }) };
    case "refused": return { tone: "trouble", text: t("sync.mailbox.refused", "{address} does not let this device in. Open Frostflake on another device that uses the server, or connect again with a new code.", { address }) };
    case "full": return { tone: "trouble", text: t("sync.mailbox.full", "{address} has no room left. Changes wait on this device.", { address }) };
    case "not_a_member": return { tone: "trouble", text: t("sync.glance.removed", "This device was removed") };
    case "save": return { tone: "trouble", text: t("sync.mailbox.notKept", "This device could not save what came from {address}. Check that it has free space.", { address }) };
    case "too_long": return { tone: "trouble", text: t("sync.mailbox.tooLong", "This group has had too many devices to use {address}. Your devices still sync with each other directly.", { address }) };
    case "not_a_server":
    case "server_error": return { tone: "trouble", text: t("sync.mailbox.error", "{address} answers with an error. This device keeps trying.", { address }) };
    default: return { tone: "trouble", text: t("sync.mailbox.offline", "{address} does not answer. Your devices still sync with each other, and this one keeps trying.", { address }) };
  }
  if (view.trouble) return { tone: "trouble", text: t("sync.mailbox.trouble", "A change on {address} does not fit this device's history and was left out. Your notes here are safe.", { address }) };
  if (view.other_version) return { tone: "trouble", text: t("sync.mailbox.otherVersion", "Another device has a different version of Frostflake. Update all of them, so that they can use {address} together.", { address }) };
  if (view.went_back) return { tone: "ok", text: t("sync.mailbox.wentBack", "{address} had lost something. Your devices fill it again.", { address }) };
  return { tone: "ok", text: view.last === null ? t("sync.mailbox.on", "On, through {address}", { address })
    : t("sync.mailbox.onSince", "On, through {address}. Last synced {ago}.", { address, ago: seenAgo(Math.max(0, now - view.last)) }) };
}

/** Why the server could not be set. A `browser` hears no more than "no answer" when the server does not allow the page. */
export function mailboxProblem(code: string, browser = false): string {
  switch (code) {
    case "address": return t("sync.mailbox.badAddress", "Enter the address of your server, such as https://sync.example.com.");
    case "offline": return browser
      ? t("sync.mailbox.noAnswerBrowser", "No answer from there. Check the address, and that the server allows this page's address (SYNC_WEB_ORIGINS).")
      : t("sync.mailbox.noAnswer", "No answer from there. Check the address and that the server is on.");
    case "not_a_server": return t("sync.mailbox.notAServer", "No Frostflake sync server that can do this answers there. Check the address, or update the server.");
    case "gone":
    case "refused": return t("sync.mailbox.needsCode", "The server does not know this device yet. Enter a code from the server.");
    case "wrong_code": return t("sync.mailbox.wrongCode", "This code is not right, was used already, or is more than an hour old. Print a new one on the server.");
    case "too_many": return t("sync.mailbox.tooMany", "Too many tries. Wait a minute, then try again.");
    case "full": return t("sync.mailbox.noRoom", "The server has no room left.");
    case "not_a_member": return t("sync.glance.removed", "This device was removed");
    case "save": return t("sync.mailbox.notSaved", "This could not be saved. Check that this device has free space, then try again.");
    case "busy": return t("sync.mailbox.busy", "Your devices are changing right now. Try again in a moment.");
    case "server_error": return t("sync.mailbox.serverError", "The server answered with an error. Look at its log, then try again.");
    default: return code;
  }
}
