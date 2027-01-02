import type { IconName } from "./icons";
import { ONLY_THIS, WAITING } from "./devices.ts";
import { meshSummary, seenAgo, type DeviceMap } from "./devices.ts";
import { PUBLIC_RELAY, type RelayStanding } from "./pairing-copy.ts";
import { t } from "./i18n.ts";
import { mailboxWorks, type MailboxView } from "./mailbox-view.ts";

// Settings → Sync at a glance: what the top card says for each sync state.
// Apart from React so node --test covers every state.

/** The parts of the native and web `SyncStatus` the card reads. */
export type ServerSyncView = {
  state: "starting" | "syncing" | "idle" | "retrying" | "stopped";
  pending: boolean;
  last_success_seconds_ago: number | null;
  last_error: string | null;
  removed?: boolean;
  retry_in_seconds: number | null;
  rewound: boolean;
  other_tab?: boolean;
};

/** `lines` explain the title; `problem` is the reason in the sync engine's words. */
export type SyncGlance = { tone: "ok" | "busy" | "trouble" | "off"; title: string; lines: string[]; problem?: string };

/** No sync: the notes are on this device only. `problem`: it is set up, but did not start. */
export function offGlance(problem?: string | null): SyncGlance {
  return problem ? { tone: "trouble", title: t("sync.glance.notStarted", "Sync did not start for this vault"), lines: [t("sync.glance.saved", "Your changes are saved on this device.")], problem }
    : { tone: "off", title: t("sync.glance.off", "Sync is off for this vault"), lines: [t("sync.glance.offHint", "Choose how its notes get to your other devices. They are encrypted before they leave this one.")] };
}

const lastSynced = (seconds: number) => t("sync.glance.last", "Last synced {ago}", { ago: seenAgo(seconds) });

/** `server` is the host name to show, when the app knows it. */
export function serverGlance(status: ServerSyncView, server?: string | null): SyncGlance {
  const through = server ? t("sync.glance.throughHost", "Through {server}", { server }) : t("sync.glance.through", "Through your sync server");
  const last = status.last_success_seconds_ago;
  const where = last === null ? [through] : [`${lastSynced(last)} · ${through.replace(/^./, (c) => c.toLowerCase())}`];
  const problem = status.last_error ?? undefined;
  const saved = t("sync.glance.saved", "Your changes are saved on this device.");
  if (status.removed) return {
    tone: "trouble", title: t("sync.glance.removed", "This device was removed"), problem,
    lines: [t("sync.glance.removedHint", "It keeps the notes it already downloaded, but it gets no new changes. To sync again, add it from one of your other devices.")],
  };
  if (status.other_tab) return {
    tone: "busy", title: t("sync.glance.otherTab", "Another tab is syncing this vault"),
    lines: [t("sync.glance.otherTabHint", "This tab takes over when you close the other one.")],
  };
  const rewound = status.rewound
    ? [t("sync.glance.rewound", "The sync server was restored from an older backup. This device sent back what it had.")] : [];
  switch (status.state) {
    case "stopped": return {
      tone: "trouble", title: t("sync.glance.stopped", "Sync stopped"), problem,
      lines: [problem ? `${saved} ${t("sync.glance.stoppedHint", "Fix the problem below, then restart the app.")}` : saved, ...rewound],
    };
    case "retrying": return {
      tone: "trouble", problem,
      title: status.retry_in_seconds ? t("sync.glance.retryIn", "Offline, trying again in {seconds} s", { seconds: status.retry_in_seconds })
        : t("sync.glance.retry", "Offline, trying again"),
      lines: [saved, ...where, ...rewound],
    };
    case "starting": return { tone: "busy", title: t("sync.glance.starting", "Connecting…"), lines: [through], problem };
    case "syncing": return { tone: "busy", title: t("sync.glance.syncing", "Syncing…"), lines: [...where, ...rewound], problem };
    case "idle": return status.pending
      ? { tone: "busy", title: t("sync.glance.pending", "Changes waiting to sync"), lines: [...where, ...rewound], problem }
      : { tone: "ok", title: t("sync.glance.ok", "Everything is synced"), lines: [...where, ...rewound], problem };
  }
}

/** No other device is on, and the user's own server keeps the changes for them. */
function throughMailbox(map: DeviceMap, mailbox: MailboxView): SyncGlance {
  const through = t("sync.glance.throughHost", "Through {server}", { server: mailbox.address });
  return { tone: "ok", title: t("sync.glance.mailbox", "Synced with your server"), lines: [
    mailbox.last === null ? through : `${lastSynced(Math.max(0, map.as_of - mailbox.last))} · ${through.replace(/^./, (c) => c.toLowerCase())}`,
    t("sync.glance.mailboxHint", "Your other devices get the changes from it when they are on."),
  ] };
}

/** Sync straight between the user's devices. */
export function meshGlance(map: DeviceMap, mailbox: MailboxView | null = null): SyncGlance {
  const others = map.devices.filter((device) => device.status === "member");
  const active = others.filter((device) => device.active);
  const direct = active.length && active.every((device) => device.via === "relay")
    ? t("sync.glance.relay", "Through your relay") : t("sync.glance.direct", "Directly between your devices");
  if (map.this_removed) return {
    tone: "trouble", title: t("sync.glance.removed", "This device was removed"),
    lines: [t("sync.glance.meshRemovedHint", "It keeps the notes it already has. Each of your other devices stops syncing with it once it hears of the removal; until then it can still send new changes here.")],
  };
  if (map.removal_unsaved) return {
    tone: "trouble", title: t("sync.glance.removalUnsaved", "The removal is not saved yet"),
    lines: [t("sync.glance.removalUnsavedHint", "If the app closes now, the removed device may come back. Keep it open and check that this computer has free space; it tries again by itself.")],
  };
  if (map.state === "error") return {
    tone: "trouble", title: t("sync.glance.meshProblem", "Sync could not read or write the vault folder"),
    lines: [t("sync.glance.meshProblemHint", "Changes stay on this device until it works again.")],
  };
  if (map.state === "starting") return { tone: "busy", title: t("sync.glance.starting", "Connecting…"), lines: [direct] };
  if (!others.length) return {
    tone: "busy", title: t("sync.glance.alone", "Only this device so far"),
    lines: [t("sync.glance.aloneHint", "Add your other device below to start syncing.")],
  };
  if (!active.length && mailboxWorks(mailbox)) return throughMailbox(map, mailbox!);
  const met = Math.max(...others.map((device) => device.last_session_at ?? -1));
  const lines = met < 0 ? [direct] : [`${lastSynced(Math.max(0, map.as_of - met))} · ${direct.replace(/^./, (c) => c.toLowerCase())}`];
  return active.length
    ? { tone: "ok", title: active.length === others.length ? t("sync.glance.synced", "Synced with your devices")
        : t("sync.glance.syncedSome", "Synced with {active} of {all} devices", { active: active.length, all: others.length }), lines }
    : { tone: "busy", title: t("sync.glance.waiting", "Waiting for your other devices"), lines: [...lines, t("sync.glance.waitingHint", "They sync when they are on and the app is open.")] };
}

/** The same for a browser, which has only the relay and only while its tab is open. */
export function browserGlance(map: DeviceMap, relay: RelayStanding | null, mailbox: MailboxView | null = null): SyncGlance {
  const glance = meshGlance(map, mailbox);
  const others = map.devices.filter((device) => device.status === "member");
  if (glance.tone === "trouble") return map.state === "error" && !map.this_removed && !map.removal_unsaved
    ? { ...glance, title: t("sync.glance.browserProblem", "Sync could not read or write this browser's storage") } : glance;
  if (map.state !== "starting" && !others.length) return map.devices.length === 1 ? glance : { ...glance,
    lines: [t("sync.glance.browserAlone", "Your other devices were removed from the group.")] };
  // The relay's troubles hold nothing up then; its own line below tells them.
  if (map.state !== "starting" && mailboxWorks(mailbox)) return others.some((device) => device.active) ? glance : throughMailbox(map, mailbox!);
  const open = t("sync.glance.browserOpen", "Changes travel only while this tab and another device with the app open are online at the same time. Until then they wait here.");
  if (relay?.state === "unreachable") return { tone: "trouble",
    title: t("sync.glance.browserNoRelay", "The relay cannot be reached"), lines: [open] };
  if (relay?.state === "refused") return { tone: "trouble",
    title: t("sync.glance.browserRefused", "The relay does not let this browser in"),
    lines: [relay.host === PUBLIC_RELAY ? t("sync.glance.browserRefusedPublic", "The Frostflake relay may be full right now. This browser keeps trying.")
      : t("sync.glance.browserRefusedOwn", "It answers, but does not accept the saved link. Print a new one on the server and paste it below."), open] };
  // A browser has no other way to the devices.
  if (!relay && map.state !== "starting") return { tone: "trouble",
    title: t("sync.glance.browserWithoutRelay", "No relay is set in this browser"),
    lines: [t("sync.glance.browserWithoutRelayHint", "A browser reaches your other devices only through a relay. Choose one below; until then nothing syncs here.")] };
  const met = Math.max(...others.map((device) => device.last_session_at ?? -1));
  return { ...glance, lines: [...(met < 0 ? [] : [lastSynced(Math.max(0, map.as_of - met))]), open] };
}

/** The same in the corner: never "Synced" while nothing can sync. */
export function browserSummary(map: DeviceMap, relay: RelayStanding | null, mailbox: MailboxView | null = null): ReturnType<typeof meshSummary> {
  const server = mailboxWorks(mailbox);
  const summary = meshSummary(map, server);
  if (server || summary.tone === "trouble" || map.state === "starting") return summary;
  if (!relay) return { tone: "trouble", label: t("sync.pill.withoutRelay", "No relay") };
  if (relay.state === "refused") return { tone: "trouble", label: t("sync.pill.refused", "Relay refused") };
  return relay.state === "unreachable" ? { tone: "trouble", label: t("sync.pill.noRelay", "Relay not reached") } : summary;
}

/** The host name of a server address, or null when it is not an address. */
export function serverHost(address: string | null | undefined): string | null {
  try { return address ? new URL(address).host || null : null; } catch { return null; }
}

/** What the small sign beside the settings shows of `label`, which says all of it. */
export function syncMark({ tone, state, review, label }: { tone: "ok" | "busy" | "trouble"; state?: string; review?: boolean; label: string }): { icon: IconName; word: string } {
  if (review) return { icon: "eye", word: t("sync.mark.review", "Review") };
  if (tone === "ok") return label === ONLY_THIS ? { icon: "device", word: "" } : { icon: "check", word: t("sync.mark.ok", "Synced") };
  if (tone === "busy") return label === WAITING ? { icon: "clock", word: t("sync.mark.waiting", "Waiting") } : { icon: "sync", word: t("sync.mark.busy", "Syncing") };
  return state === "retrying" ? { icon: "alert", word: t("sync.mark.offline", "Offline") } : { icon: "alert", word: t("sync.mark.problem", "Problem") };
}
