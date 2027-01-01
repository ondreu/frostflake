import type { Translate } from "./sync-local-flow.ts";

// What the two screens that add a device say (`pairing.tsx`). Every failure
// names the step that did not work and what to do about it. No text here
// holds a code, an address or a key.

export type Way = "network" | "relay";
export type RelayStanding = { host: string; state: "connecting" | "connected" | "refused" | "unreachable" };

/** Mirrors `pkm_mesh_native::pair::JoinProblem`, and what the app adds.
 *  `network` is `none` in a browser, which meets other devices only through a relay. */
export type JoinProblem =
  | { problem: "not_found"; network: "answered" | "silent" | "blocked" | "none"; vpn: boolean; relay: RelayStanding | null }
  | { problem: "expired" | "wrong_code" | "too_many_wrong" | "declined" | "cancelled" | "left" };

/** The code alone does not say where the other device is: the link of the user's own relay does. */
export class NeedsRelay extends Error {}

/** Mirrors `pkm_mesh_native::pair::HostProblem`. */
export type HostProblem = "expired" | "too_many_wrong" | "wrong_code" | "declined" | "declined_there" | "not_a_member" | "not_saved" | "left";

/** The device with the notes looked for the new one's code. `kept_off`: the
 *  new device waits on the Frostflake relay, and this one has relays off or its own. */
export type NotFound = Omit<Extract<JoinProblem, { problem: "not_found" }>, "problem"> & { kept_off: "off" | "own" | null };

export const PUBLIC_RELAY = "relay.frostflake.dev";

export type Failure = { title: string; steps: string[] };

export const joinSteps = (t: Translate) => [
  t("pair.step.find", "Find it"), t("pair.step.confirm", "Confirm"), t("pair.step.copy", "Copy notes"),
];

const freshCode = (t: Translate) => t("pair.do.freshCode", "On your other device, choose New code. Then scan or type that one.");

export function relayName(relay: RelayStanding, t: Translate): string {
  return relay.host === PUBLIC_RELAY ? t("pair.relay.public", "the Frostflake relay")
    : t("pair.relay.own", "your relay {host}", { host: relay.host });
}

/** The new device's code was looked for in vain. */
export function hostNotFound({ kept_off, ...missed }: NotFound, t: Translate): Failure {
  const { steps } = joinFailure({ problem: "not_found", ...missed }, t);
  return {
    title: t("pair.host.notFound", "The new device was not found."),
    steps: kept_off ? [
      kept_off === "off"
        ? t("pair.do.keptOff", "The new device waits on the Frostflake relay, and relays are off here. Turn it on, or show the code on this device instead.")
        : t("pair.do.keptOwn", "The new device waits on the Frostflake relay, but this device uses your own. Show a code here instead, and scan it on the new device."),
      ...missed.network === "none" ? [] : [t("pair.do.sameNetwork", "Without a relay, both devices need to be on the same Wi-Fi.")],
    ] : missed.network === "none" && missed.relay?.state === "connected"
      ? [steps[0], t("pair.do.newOnline", "Check that the new device is online.")] : steps,
  };
}

/** The same for the code of a private session, which always waits on the Frostflake relay. */
export function guestNotFound(missed: NotFound, t: Translate): Failure {
  const title = t("private.host.notFound", "The private session was not found.");
  if (missed.kept_off === "own") return { title, steps: [t("private.host.ownRelay", "It waits on the Frostflake relay, but this device uses your own relay. Private sessions work only with the Frostflake relay for now.")] };
  if (missed.kept_off) return { title, steps: [t("private.host.relayOff", "It waits on the Frostflake relay, and relays are off here. Turn it on to use a private session.")] };
  const steps = [t("private.host.keep", "Keep the page with the code open on the other computer, and check the code.")];
  if (missed.relay?.state !== "connected") steps.push(t("private.host.offline", "Check that this device has a connection to the internet."));
  return { title, steps };
}

/** Where a join stopped (an index of `joinSteps`) and what to do. */
export function joinFailure(problem: JoinProblem, t: Translate): Failure & { step: number } {
  switch (problem.problem) {
    case "not_found": {
      const steps = [
        t("pair.do.awake", "Keep the other device on, with its code on the screen."),
      ];
      if (problem.network === "none") {
        const relay = problem.relay && relayName(problem.relay, t);
        if (problem.relay?.state === "connected") {
          steps.push(t("pair.do.browserAlone", "This browser reached {relay}, but the other device is not there. Check that it is online and that the relay is on there, under Settings → Sync → Outside your home network.", { relay: relay! }));
        } else if (problem.relay?.state === "refused") {
          steps.push(t("pair.do.relayRefused", "{relay} does not accept its link any more. Set the relay again on the other device, then show a new code.", { relay: capital(relay!) }));
        } else if (relay) {
          steps.push(t("pair.do.browserRelayDown", "This browser could not reach {relay}. Check its internet connection.", { relay }));
        }
        return { step: 0, title: t("pair.failed.notFound", "Your other device was not found."), steps };
      }
      if (problem.network === "blocked") {
        steps.push(t("pair.do.allowNetwork", "This device does not let Frostflake use the local network. Allow it in the system's settings, under the app's permissions (Nearby devices)."));
      }
      if (problem.vpn) {
        steps.push(t("pair.do.vpnHere", "A VPN is on here, which can hide this device from your own network. Pause it, or allow local network access in it."));
      }
      steps.push(problem.vpn ? t("pair.do.vpnThereToo", "Check the same on the other device.")
        : t("pair.do.vpnThere", "If the other device uses a VPN, pause it, or allow local network access in it."));
      const { relay } = problem;
      if (relay?.state === "connected") {
        steps.push(t("pair.do.relayAlone", "This device reached {relay}, but the other one is not there. Check that it is online.", { relay: relayName(relay, t) }));
      } else if (relay?.state === "refused") {
        steps.push(t("pair.do.relayRefused", "{relay} does not accept its link any more. Set the relay again on the other device, then show a new code.", { relay: capital(relayName(relay, t)) }));
      } else if (relay) {
        steps.push(t("pair.do.relayDown", "This device could not reach {relay}. Check its internet connection, or put both devices on the same Wi-Fi.", { relay: relayName(relay, t) }));
      } else {
        steps.push(t("pair.do.sameWifi", "Put both devices on the same Wi-Fi. A guest network often keeps devices apart. If you use your own relay, scanning the QR code also works from elsewhere."));
      }
      return { step: 0, title: t("pair.failed.notFound", "Your other device was not found."), steps };
    }
    case "expired":
      return { step: 0, title: t("pair.failed.expired", "This code has expired."), steps: [freshCode(t)] };
    case "wrong_code":
      return { step: 0, title: t("pair.failed.wrongCode", "Your other device was found, but the code does not match."),
        steps: [t("pair.do.compare", "Compare the code with the one on its screen, and try again.")] };
    case "too_many_wrong":
      return { step: 0, title: t("pair.failed.tooMany", "Too many wrong codes were tried, so this one does not work any more."), steps: [freshCode(t)] };
    case "declined":
      return { step: 1, title: t("pair.failed.declined", "This was declined on your other device."),
        steps: [t("pair.do.declined", "If that was a mistake, try again with a new code.")] };
    case "left":
      return { step: 1, title: t("pair.failed.left", "Your other device stopped answering."),
        steps: [t("pair.do.left", "Wake it up and keep it on. If its code is still there, you can use it again.")] };
    case "cancelled":
      return { step: 0, title: t("pair.failed.cancelled", "Stopped. Nothing was changed."), steps: [] };
  }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Why the code on this device ended, and what to do. */
export function hostFailure(problem: HostProblem, t: Translate): Failure {
  switch (problem) {
    case "expired":
      return { title: t("pair.host.expired", "The code expired before a device used it."), steps: [t("pair.host.do.new", "Show a new code when the other device is at hand.")] };
    case "too_many_wrong":
      return { title: t("pair.host.tooMany", "The code was typed wrong five times, so it does not work any more."),
        steps: [t("pair.host.do.wasThatYou", "If that was not you, someone near you may be trying to get in. Nothing was shared.")] };
    case "declined":
      return { title: t("pair.host.declined", "The device was not added."), steps: [] };
    case "declined_there":
      return { title: t("pair.host.declinedThere", "This was declined on the new device."), steps: [] };
    case "wrong_code":
      return { title: t("pair.host.wrongCode", "The new device was found, but the code does not match."),
        steps: [t("pair.host.do.compare", "Compare the code with the one on the new device, and try again.")] };
    case "left":
      return { title: t("pair.host.left", "The new device stopped answering."),
        steps: [t("pair.host.do.left", "Wake it up and keep it on. If its code is still there, you can use it again.")] };
    case "not_a_member":
      return { title: t("pair.host.notAMember", "This device was removed from your devices, so it cannot add another one."),
        steps: [t("pair.host.do.otherDevice", "Add the new device from one that still syncs.")] };
    case "not_saved":
      return { title: t("pair.host.notSaved", "The new device could not be saved, so it was not added."),
        steps: [t("pair.host.do.storage", "Check that this device has free space, then try again.")] };
  }
}

/** How a waiting code can be used from outside this network, in one line. */
export function reachText(relays: RelayStanding[], t: Translate): string {
  const reached = relays.filter((relay) => relay.state === "connected");
  if (reached.some((relay) => relay.host !== PUBLIC_RELAY)) {
    return t("pair.reach.own", "Works on this network. The QR code also works from anywhere, through your relay; the typed code does not.");
  }
  if (reached.length) {
    return t("pair.reach.public", "Works on this network. From another one, the two devices meet through the Frostflake relay, which cannot read your notes.");
  }
  const down = relays.find((relay) => relay.state === "refused" || relay.state === "unreachable");
  return down ? t("pair.reach.down", "Works on this network only: {relay} does not answer.", { relay: relayName(down, t) })
    : t("pair.reach.network", "Both devices need to be on the same network.");
}

/** A code needs its relay first. What is said until the relay answers. */
export function preparingText(relays: RelayStanding[], t: Translate): string {
  const relay = relays[0];
  if (relay?.state === "refused") return t("pair.prepare.refused", "{relay} does not accept its link any more, so no code can be shown. Set the relay again under Settings → Sync.", { relay: capital(relayName(relay, t)) });
  if (relay?.state === "unreachable") return t("pair.prepare.down", "{relay} does not answer. Check the internet connection. The code appears here by itself as soon as it does.", { relay: capital(relayName(relay, t)) });
  return t("pair.prepare.connecting", "Getting a code ready…");
}

/** Whole minutes left, never "0 minutes" while it still works. */
export function timeLeft(expiresAt: number, now: number, t: Translate): string {
  const minutes = Math.max(1, Math.ceil((expiresAt - now) / 60));
  return minutes === 1 ? t("pair.leftOne", "Works for one more minute.") : t("pair.leftMany", "Works for {minutes} more minutes.", { minutes });
}

/** What was typed, as the code is written: capitals in groups of three. */
export function typedCode(text: string): string {
  const plain = text.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 9);
  return plain.match(/.{1,3}/g)?.join("-") ?? "";
}

/** The number two screens show, in groups that can be read aloud. */
export const groupedFingerprint = (fingerprint: string) => fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;
