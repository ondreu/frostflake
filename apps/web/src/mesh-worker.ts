// The device mesh in a dedicated worker: pkm-mesh-web over the vault's files,
// the device's private storage (mesh-state.ts) and a relay. The page starts it
// only while its tab may run the vault's device (mesh.ts). It writes no log.

import init, { check_relay, Join, Kit, kit_file_name, Mesh, read_code, relay_host, relay_text, type JoinStore, type MeshHost } from "./generated/pkm_mesh_web.js";
import { USE_PUBLIC_RELAY } from "../../../packages/ui/src/relay-setup.ts";
import { hideRelayTokens } from "./mesh-socket.ts";
import { Damaged, hasMesh, MeshState, NotOwner, readKey, readRelay, saveRelay, type SavedMesh } from "./mesh-state.ts";
import type { DeviceVersion, MeshEvent, MeshRequest, MeshStatus, MeshVault } from "./mesh-types.ts";
import { noCore } from "./no-core.ts";
import { openWebSnapshots, withSnapshots } from "./snapshots.ts";
import { IndexedDbStore, OpfsStore, sha256 } from "./storage.ts";
import { DEFAULT_MAX_FILE_BYTES, revisions } from "./vault-revisions.ts";

const STATUS_EVERY_MS = 2000;
const SETTINGS_FILE = ".frostflake/sync.json";
/** What is not wanted in this browser; it never leaves it. */
const DEVICE_FILE = ".frostflake/this-device.json";

const tell = (event: MeshEvent) => self.postMessage(event);

hideRelayTokens(self);
let loaded: Promise<unknown> | null = null;
const load = () => loaded ??= init();

const openFiles = (vault: MeshVault) => vault.kind === "opfs"
  ? OpfsStore.open(noCore, vault.name) : IndexedDbStore.open(noCore, vault.name);

/** Runs a save; losing the device to another tab ends this worker's part. */
async function saving(save: Promise<void>): Promise<void> {
  try {
    await save;
  } catch (error) {
    if (error instanceof NotOwner) tell({ failed: "not_owner" });
    throw error;
  }
}

const ANSWER_WITHIN_MS = 60_000;

/** One request to the user's own server. */
const askServer: MeshHost["askServer"] = async (method, url, token, contentType, body) => {
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (contentType) headers.set("Content-Type", contentType);
  const answer = await fetch(url, {
    method, headers, body: body as Uint8Array<ArrayBuffer> | undefined, cache: "no-store", credentials: "omit", redirect: "error",
    referrerPolicy: "no-referrer", signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
  });
  return [answer.status, new Uint8Array(await answer.arrayBuffer())];
};

/** Files that stay out, for the page to say so. */
let leftOut = (): Pick<MeshStatus, "tooLarge" | "refused"> => ({ tooLarge: [], refused: [] });

async function meshHost(vault: MeshVault, files: OpfsStore | IndexedDbStore, state: MeshState, generation: string,
  onChange: () => void): Promise<MeshHost> {
  // Whatever another device changes is kept in this browser's history first.
  const snapshots = await openWebSnapshots(vault.name, vault.kind);
  const store = snapshots ? withSnapshots(files, snapshots, undefined, "sync") : files;
  const listing = revisions(files, DEFAULT_MAX_FILE_BYTES);
  /** Names this browser's storage does not take. */
  const refused = new Set<string>();
  leftOut = () => ({ tooLarge: listing.oversized(), refused: [...refused] });
  return {
    async list() {
      const listed = await listing.list();
      // Asked last: files that went away with their vault are not deletions.
      if (await files.currentGeneration() !== generation) throw new Error("The vault is no longer in this browser.");
      return listed.map(([path, revision]) => [path, revision, listing.modified(path)]);
    },
    leftOut: async () => [...listing.oversized(), ...refused],
    settings: () => files.readBytes(SETTINGS_FILE),
    deviceSettings: () => files.readBytes(DEVICE_FILE),
    async read(path) {
      const bytes = await files.readBytes(path);
      if (bytes === null) throw new Error("The file was not found in this vault.");
      return bytes;
    },
    async write(path, bytes, expected) {
      try {
        await store.writeIf(path, bytes, expected);
      } catch (error) {
        if (error instanceof TypeError && expected === null) refused.add(path);
        throw error;
      }
    },
    rename: (from, to, expected) => store.renameIf(from, to, expected),
    remove: (path, expected) => store.removeIf(path, expected),
    // Past the history: it would be listed as deleted.
    async hide(path, expected) {
      // Noted first, for the sync through a server: it brings them back.
      const device = await files.readBytes(DEVICE_FILE);
      const marked = JSON.parse(device ? new TextDecoder().decode(device) : "{}") as { away?: boolean };
      if (!marked.away) {
        const text = `${JSON.stringify({ ...marked, away: true }, null, 2)}\n`;
        await files.writeIf(DEVICE_FILE, new TextEncoder().encode(text), device && await sha256(device));
      }
      await files.removeIf(path, expected);
    },
    append: (offset, bytes) => saving(state.append(offset, bytes)),
    rewrite: (bytes) => saving(state.rewrite(bytes)),
    saveApplied: (applied, unsettled) => saving(state.saveApplied(applied, unsettled)),
    saveContacts: (text) => saving(state.saveContacts(text)),
    saveGuests: (bytes) => saving(state.saveGuests(bytes)),
    async localVersions(path) {
      const rows = await snapshots?.list(path) ?? [];
      return JSON.stringify(rows.map(({ hash, time, size, kind, deleted }): DeviceVersion => ({ revision: hash, time, size, kind, deleted })));
    },
    async localVersion(path, revision) {
      const row = (await snapshots?.list(path))?.find((item) => item.hash === revision);
      return row ? await snapshots!.bytes(row) : null;
    },
    saveMailbox: (text) => saving(state.saveMailbox(text)),
    askServer,
    countTry: (tag, step) => state.countTry(tag, step),
    changed: onChange,
  };
}

/** The running device. */
let mesh: Mesh | null = null;
let open: MeshVault | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

const status = (running: Mesh): MeshStatus => ({ ...JSON.parse(running.status()), ...leftOut() });

async function run(vault: MeshVault, onChange: () => void): Promise<Mesh> {
  const state = await MeshState.connect(vault.id);
  const saved: SavedMesh | null = await state.open().catch((error) => {
    throw new Error(error instanceof Damaged ? "broken" : String(error));
  });
  // Before the vault is opened, which would make one that was deleted.
  if (!saved) throw new Error("not_a_device");
  const files = await openFiles(vault);
  const generation = await files.currentGeneration();
  if (!generation) throw new Error("The vault is no longer in this browser.");
  if (generation !== saved.generation) {
    // Another vault under the same name: its files say nothing about what
    // was deleted. The notes come back from the records.
    await state.adopt(generation);
    saved.applied = null;
  }
  const key = await readKey(vault.id);
  if (!key) throw new Error("broken");
  try {
    const host = await meshHost(vault, files, state, generation, onChange);
    const relay = await readRelay(vault.id);
    try {
      return new Mesh(host, key, relay, saved.log, saved.applied, saved.unsettled, saved.contacts, saved.mailbox, saved.guests ?? undefined);
    } catch (error) {
      throw error instanceof WebAssembly.RuntimeError ? error : new Error("broken");
    }
  } finally {
    key.fill(0);
  }
}

async function start(vault: MeshVault) {
  let due = false;
  const report = () => {
    due = false;
    if (mesh) tell({ status: status(mesh) });
  };
  // Never from inside the call that says something changed.
  const soon = () => { if (!due) { due = true; setTimeout(report, 0); } };
  const running = await run(vault, soon);
  mesh = running;
  open = vault;
  running.start();
  timer = setInterval(report, STATUS_EVERY_MS);
}

/** An attempt to join, and what became of it afterwards. */
let joining: { join: Join; done: string | null } | null = null;

/** Keeps a new device of the vault. */
async function newDevice(vault: MeshVault): Promise<{ state: MeshState; store: JoinStore }> {
  // It would take the place of the one that is there, and its records with it.
  if (await hasMesh(vault.id)) throw new Error("already_set_up");
  const state = await MeshState.connect(vault.id);
  return { state, store: {
    countTry: (tag, step) => state.countTry(tag, step),
    async keep(secret, log, link, notebook) {
      const files = await openFiles(vault);
      const generation = await files.currentGeneration();
      if (!generation) throw new Error("This browser did not keep the new notebook. Try again.");
      try {
        await state.create(secret, link, generation, log);
      } finally {
        secret.fill(0);
      }
      tell({ kept: notebook });
    },
    append: (offset, bytes) => state.append(offset, bytes),
    saveContacts: (text) => state.saveContacts(text),
  } };
}

async function join(vault: MeshVault, begin: (store: JoinStore) => Join) {
  joining?.join.cancel();
  const { state, store } = await newDevice(vault);
  const attempt: NonNullable<typeof joining> = { join: begin(store), done: null };
  joining = attempt;
  void (async () => {
    await attempt.join.run();
    const end = attempt.join.status();
    state.close();
    // The notes are in the device's records; they are copied once they are
    // files in the notebook, too.
    if (JSON.parse(end).state === "joined") await firstCopy(vault).catch(() => undefined);
    attempt.done = end;
  })();
}

async function firstCopy(vault: MeshVault) {
  const first = await run(vault, () => {});
  first.start();
  while (status(first).map.state === "starting") await new Promise((next) => setTimeout(next, 50));
  await first.stop();
}

function joinStatus(): unknown {
  if (!joining) return null;
  if (joining.done !== null) return JSON.parse(joining.done);
  const now = JSON.parse(joining.join.status());
  return now.state === "joined" ? { state: "copying" } : now;
}

/** The kit of a group that is not made yet. Its words leave this worker only for the screen and the file. */
let kit: Kit | null = null;

function newKit() {
  kit?.free();
  kit = new Kit();
  return { words: kit.words(), challenge: [...kit.challenge()].map((at) => at + 1) };
}

const drafted = () => {
  if (!kit) throw new Error("no_kit");
  return kit;
};

async function createGroup(vault: MeshVault, name: string, notebook: string, answers: string[] | null) {
  const group = drafted();
  if (answers && !group.confirms(answers)) throw new Error("wrong_words");
  const { state, store } = await newDevice(vault);
  try {
    await group.create(store, name, relay_text(USE_PUBLIC_RELAY)!, notebook);
  } finally {
    state.close();
  }
  group.free();
  kit = null;
}

const running = () => {
  if (!mesh || !open) throw new Error("Sync is not running. Try again in a moment.");
  return mesh;
};

async function setRelay(link: string) {
  const text = relay_text(link);
  if (!text) throw new Error("relay_link_invalid");
  const answer = await check_relay(text);
  if (answer !== "connected") throw new Error(`relay_${answer}:${relay_host(text) ?? ""}`);
  const current = running();
  await saveRelay(open!.id, text);
  await current.set_relay(text);
}

async function answer(request: MeshRequest): Promise<unknown> {
  await load();
  switch (request[0]) {
    case "open": return start(request[1]);
    case "stop":
      clearInterval(timer);
      await mesh?.stop();
      mesh = null;
      return;
    case "wrote": return running().round_soon(false);
    case "online": return running().round_soon(true);
    case "conflicts": return JSON.parse(await running().conflicts());
    case "resolve": return running().resolve(request[1], request[2]);
    case "versions": return JSON.parse(await running().versions(request[1]));
    case "readVersion": return await running().read_version(request[1], request[2]) ?? null;
    case "deviceVersions": return JSON.parse(await running().device_versions(request[1], request[2]) || "[]");
    case "deviceVersion": return await running().device_version(request[1], request[2], request[3]) ?? null;
    case "setPrivate": return running().set_private(request[1], request[2].flat());
    case "takePrivate": return JSON.parse(running().take_private());
    case "removeDevices": return running().remove_devices(request[1]);
    case "endGuest": return running().end_guest(request[1]);
    case "makeLink": return await running().make_link(request[1], request[2] ?? undefined, JSON.stringify(request[3]), request[4]);
    case "linkAddress": return await running().link_address(request[1]) ?? null;
    case "answerKnock": return running().answer_knock(request[1], request[2]);
    case "setRelay": return setRelay(request[1]);
    case "setMailbox": return running().set_mailbox(request[1], request[2]);
    case "leaveMailbox": return running().leave_mailbox();
    case "addDevice": return running().add_device(request[1]);
    case "callDevice": return running().call_device(request[1], request[2]);
    case "pairing": return JSON.parse(running().pairing() ?? "null");
    case "answerPairing": return running().answer_pairing(request[1], request[2]?.lasts, request[2]?.readOnly);
    case "cancelPairing": return mesh?.cancel_pairing();
    case "newKit": return newKit();
    case "kitFile": return { name: kit_file_name(), bytes: drafted().file() };
    case "createGroup": return createGroup(request[1], request[2], request[3], request[4]);
    case "join": return join(request[1], (store) => new Join(store, request[2], request[3], request[4] ?? undefined));
    case "joinShow": return join(request[1], (store) => Join.show(store, request[2]));
    case "joinStatus": return joinStatus();
    case "joinAnswer": return joining?.join.answer(request[1]);
    case "joinCancel": return joining?.join.cancel();
    case "readCode": return read_code(request[1], request[2]) ?? null;
  }
}

self.onmessage = async (event: MessageEvent<{ id: number; request: MeshRequest }>) => {
  const { id, request } = event.data;
  try {
    tell({ id, value: await answer(request) });
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) tell({ failed: "crashed" });
    tell({ id, error: error instanceof Error ? error.message : String(error) });
  }
};

// The module cannot go on after a panic. What is saved is whole, so a new
// worker carries on from there.
const crashed = (event: Event) => {
  event.preventDefault();
  tell({ failed: "crashed" });
};
self.addEventListener("error", crashed);
self.addEventListener("unhandledrejection", crashed);
