// What the mesh worker's codes mean, in words.

import { t } from "../../../packages/ui/src/i18n.ts";
import { NeedsRelay, PUBLIC_RELAY } from "../../../packages/ui/src/pairing-copy.ts";

/** Codes of joining and of adding a device. */
export function codeError(code: string): Error {
  switch (code) {
    case "code_mistyped": return new Error(t("pair.code.mistyped", "One character of the code is not right. Compare it with your other device."));
    case "code_invalid": return new Error(t("pair.code.invalid", "The code has nine letters and digits. Your other device shows it."));
    case "code_of_new_device": return new Error(t("pair.code.ofNew", "This code is from another new device. Use the code of the device that has your notes: there, open Settings → Sync and choose Add a device."));
    case "code_of_member": return new Error(t("pair.code.ofMember", "This code is from a device that syncs already. On the new device, choose Join a synced notebook and type it there, or show a code there and enter that one here."));
    case "no_relay": return new Error(t("pair.code.noRelay", "This browser has no relay to meet the new device. Choose the Frostflake relay under Relay first."));
    case "needs_relay": return new NeedsRelay(t("pair.code.needsRelay",
      "This code does not lead a browser to your other device, because no Frostflake relay is on there. Under the code there, choose Use the Frostflake relay, and use the new code it shows. With your own relay, scan the QR code instead, or paste its link below."));
    case "already_set_up": return new Error(t("sync.mesh.already", "Mesh sync is set up for this vault already. Reload the page to see it."));
    case "wrong_words": return new Error(t("sync.kit.wrongWords", "Those words do not match the recovery kit. Check them and try again."));
    case "no_kit": return new Error(t("sync.kit.gone", "Start again: there is no recovery kit any more."));
    default: return new Error(relayProblem(code));
  }
}

export function codeProblem(error: unknown): never {
  throw codeError(error instanceof Error ? error.message : "");
}

/** What the worker found out about a relay: `relay_STATE:HOST`. */
export function relayProblem(code: string): string {
  // The host can have a port.
  const [state, ...rest] = code.split(":");
  const host = rest.join(":");
  switch (state) {
    case "relay_link_invalid":
    case "relay_invalid":
      return t("sync.relay.invalid", "This is not a whole relay link. For your own relay, copy the full line it printed, from https:// to the end. The Frostflake relay needs no link.");
    case "relay_refused":
      if (host !== PUBLIC_RELAY) return t("sync.relay.notAccepted", "The relay answered but did not accept the link. Print a new one on the server and paste it here.");
    // falls through
    case "relay_unreachable":
      return host === PUBLIC_RELAY
        ? t("sync.relay.publicDown", "The Frostflake relay does not answer or is full right now. Check the connection, or try again later.")
        : t("sync.relay.noAnswer", "No relay answered at {host}. Check that it is running, that the domain points to your server, and that ports 80 and 443 reach it.", { host });
    default: return code;
  }
}
