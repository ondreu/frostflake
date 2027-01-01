import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../packages/ui/src/i18n";
import type { ScanResult } from "../../../packages/ui/src/code-scanner";
import type { JoinHost, JoinStatus, PairingStatus } from "../../../packages/ui/src/pairing";
import { allowNetwork, keepAwake } from "./phone-shell";
import { linkUrl, notMadeText } from "../../../packages/ui/src/share-copy";
import type { ShareHost } from "../../../packages/ui/src/share-host";
import { PUBLIC_RELAY, USE_PUBLIC_RELAY, type RelayHost, type RelayView } from "../../../packages/ui/src/relay-setup";
import { mailboxProblem, type MailboxHost, type MailboxView } from "../../../packages/ui/src/mailbox-view";
import type {
  KitView, ServerDevice, ServerPairingStatus, SetupState, SyncSetupHost,
} from "../../../packages/ui/src/sync-setup";

const open = (location: string) => invoke<void>("open_vault", { folder: location });

/** Joining another device, on a computer: the code is typed, the notebook's place can be changed. */
export const tauriJoin: JoinHost = {
  deviceName: () => invoke<string>("mesh_device_name"),
  async start(code, name, here) {
    await allowNetwork();
    await invoke("mesh_join_start", { code, name, here });
  },
  async show(name, here) {
    await allowNetwork();
    await invoke("mesh_join_show", { name, here });
  },
  status: () => invoke<JoinStatus | null>("mesh_join_status"),
  answer: (join) => invoke("mesh_join_answer", { join }),
  cancel: () => invoke("mesh_join_cancel"),
  async pickPlace() {
    const parent = await invoke<string | null>("pick_folder", { title: t("pair.placePick", "Choose where the notebook goes") });
    if (parent) await invoke("mesh_join_place", { parent });
    return parent !== null;
  },
  awake: keepAwake,
  open,
};

/** On a phone: the camera reads the code, the notebook goes into the app's own storage. */
export const phoneJoin: JoinHost = {
  ...tauriJoin,
  pickPlace: undefined,
  // An old WebView has no camera for pages; the code is typed then.
  readCode: navigator.mediaDevices ? async (width, grey) => {
    let bytes = "";
    for (let at = 0; at < grey.length; at += 8192) bytes += String.fromCharCode(...grey.subarray(at, at + 8192));
    return invoke<ScanResult>("mesh_read_code", { width, grey: btoa(bytes) });
  } : undefined,
};

/** Sync setup on the desktop: settings and device state in app config, the system's save dialog. */
/** Ends a private session now. */
export const endGuest = (fingerprint: string) => invoke<void>("mesh_end_guest", { fingerprint });

/** Links (docs/links.md). `map` and `subscribe` are the window's own (sync-panel.tsx). */
export const tauriLinks: Pick<ShareHost, "make" | "address" | "answer"> = {
  async make(title, notes, terms, password) {
    // The way in of a link's guest is the same as a private session's.
    if ((await tauriRelay.relay())?.host !== PUBLIC_RELAY) throw new Error(notMadeText("no_relay", t));
    const made = await invoke<string>("mesh_make_link", { title, notes, terms, password }).catch((error: { code?: string }) => {
      throw error?.code === "sync_off" ? error : new Error(notMadeText(error?.code ?? "", t));
    });
    const address = await tauriLinks.address(made);
    if (!address) throw new Error(t("share.over", "This link has ended already."));
    return address;
  },
  address: async (fingerprint) => {
    const address = await invoke<string | null>("mesh_link_address", { fingerprint });
    return address && linkUrl(address);
  },
  answer: (fingerprint, yes) => invoke<boolean>("mesh_answer_knock", { fingerprint, yes }),
};

export const tauriSyncSetup: SyncSetupHost = {
  state: () => invoke<SetupState>("sync_setup_state"),
  use: (way) => invoke("sync_use", { way }),
  newKit: () => invoke<KitView>("mesh_new_kit"),
  saveKit: () => invoke<boolean>("mesh_save_kit"),
  discardKit: () => invoke("mesh_discard_kit"),
  createGroup: (name, answers) => invoke("mesh_create_group", { name, answers }),
  addDevice: async () => {
    await allowNetwork();
    return invoke<PairingStatus>("mesh_add_device");
  },
  findDevice: async (code) => {
    await allowNetwork();
    await invoke("mesh_scan_device", { code });
  },
  useSharedRelay: () => tauriRelay.setRelay(USE_PUBLIC_RELAY),
  pairing: () => invoke<PairingStatus | null>("mesh_pairing"),
  answerPairing: (approve, terms) => invoke("mesh_pairing_answer", { approve, terms: terms ?? null }),
  cancelPairing: () => invoke("mesh_pairing_cancel"),
  awake: keepAwake,
  joining: tauriJoin,
  removeDevices: (fingerprints) => invoke("mesh_remove_devices", { fingerprints }),
  serverNeedsKit: () => invoke<boolean>("server_needs_kit"),
  serverNewKit: (passphrase = "") => invoke<KitView>("server_new_kit", { passphrase }),
  serverSetup: (address, setupCode, name, answers, restore) => invoke("server_setup", { server: address, setupCode, name, answers, restore }),
  serverJoin: (address, code, name) => invoke("server_join", { address, code, name }),
  serverConfigured: () => invoke<boolean>("server_is_configured"),
  serverAddDevice: () => invoke<ServerPairingStatus>("server_add_device"),
  serverPairing: () => invoke<ServerPairingStatus | null>("server_pairing"),
  serverAnswer: (approve) => invoke("server_pairing_answer", { approve }),
  serverCancelPairing: () => invoke("server_pairing_cancel"),
  serverDevices: () => invoke<ServerDevice[]>("server_devices"),
  serverRemoveDevice: (device) => invoke("server_remove_device", { device }),
};

/** The same on a phone, which can scan a code. */
export const phoneSyncSetup: SyncSetupHost = { ...tauriSyncSetup, joining: phoneJoin, readCode: phoneJoin.readCode };

/** The user's own server beside sync between the devices. */
export const tauriMailbox: MailboxHost = {
  mailbox: () => invoke<MailboxView | null>("mesh_mailbox"),
  setMailbox: async (address, code) => {
    await allowNetwork();
    await invoke("mesh_set_mailbox", { address, code }).catch((error: { code?: string }) => {
      throw error.code?.startsWith("mailbox_") ? new Error(mailboxProblem(error.code.slice("mailbox_".length))) : error;
    });
  },
  leaveMailbox: () => invoke("mesh_leave_mailbox"),
};

/** The path beyond the local network. The link holds the relay's token: it goes in, never out. */
export const tauriRelay: RelayHost = {
  relay: () => invoke<RelayView | null>("mesh_relay"),
  setRelay: (link) => invoke("mesh_set_relay", { link }),
};
