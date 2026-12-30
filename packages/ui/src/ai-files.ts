// The AI workspace's files inside a vault, and what an agent conversation's
// files say. Mirrors `crates/pkm-core/src/ai_files.rs` exactly (the shared
// vectors in both test suites pin it); a copy, so no new WASM export is needed.
//
// - `.frostflake/skills/<name>.md`: one saved instruction.
// - `.frostflake/assistants/<id>.md`: an agent of the app's own chat: its name
//   and instructions.
// - `.frostflake/connections/main.json` and `agent-<id>.json`: the provider,
//   address and model, never a key. A device that gets one by sync asks its
//   user before it sends anything to that address.
// - `.frostflake/memory/<id>.md`: what that agent keeps between chats.
// - `.frostflake/agents/<name>.json`: an outside agent's public card. Never a program
//   or a folder: those stay on the computer that runs it.
// - `.frostflake/switches/<name>.json`: an outside agent switched off from any
//   device. It can only take away what the agent's own computer allows.
// - `.frostflake/live/<name>.json`: the answer such an agent is writing now.
// - `.frostflake/devices/<id>.json`: a device that wants to write to agents,
//   and which known device answered for it.
// - `.frostflake/chats/<chat>/<event>.json`: one file per event, only ever
//   created, so two devices writing at once cannot conflict.

export const SKILLS_FOLDER = ".frostflake/skills";
export const CHATS_FOLDER = ".frostflake/chats";
export const AGENTS_FOLDER = ".frostflake/agents";
export const ASSISTANTS_FOLDER = ".frostflake/assistants";
export const MEMORY_FOLDER = ".frostflake/memory";
export const CONNECTIONS_FOLDER = ".frostflake/connections";
export const SWITCHES_FOLDER = ".frostflake/switches";
export const LIVE_FOLDER = ".frostflake/live";
export const DEVICES_FOLDER = ".frostflake/devices";
/** Longest text one event keeps, in bytes. */
export const MAX_EVENT_TEXT = 256 * 1024;

export const isId = (id: string) => /^[a-z0-9-]{1,80}$/.test(id);
/** An agent's name as it is typed after a slash. */
export const isAgentName = (name: string) => /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name);

/** The first 16 hex digits of the SHA-256 of a device's public key. */
export const isDeviceId = (id: string) => /^[0-9a-f]{16}$/.test(id);

/** A skill's name is its file name on every platform. */
export function isSkillName(name: string): boolean {
  const stem = name.split(".")[0].toUpperCase();
  return name !== "" && [...name].length <= 80 && name.trim() === name && !name.startsWith(".") && !name.endsWith(".")
    && !/[\p{Cc}/\\:*?"<>|]/u.test(name) && !/^(CON|PRN|AUX|NUL|(COM|LPT)[0-9])$/.test(stem);
}

/** `main`, or `agent-` and the ID of an agent of the app's own chat. */
export const isConnectionName = (name: string) => name === "main" || (name.startsWith("agent-") && isAgentName(name.slice(6)));

const inside = (path: string, folder: string) => path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null;
const without = (name: string, end: string) => name.endsWith(end) ? name.slice(0, -end.length) : null;

export const isAiFolder = (folder: string) => [SKILLS_FOLDER, CHATS_FOLDER, AGENTS_FOLDER, ASSISTANTS_FOLDER, MEMORY_FOLDER, CONNECTIONS_FOLDER,
  SWITCHES_FOLDER, LIVE_FOLDER, DEVICES_FOLDER].includes(folder);

export function isAiPath(path: string): boolean {
  const skill = inside(path, SKILLS_FOLDER);
  if (skill !== null) return isSkillName(without(skill, ".md") ?? "");
  const agent = inside(path, AGENTS_FOLDER) ?? inside(path, SWITCHES_FOLDER) ?? inside(path, LIVE_FOLDER);
  if (agent !== null) return isAgentName(without(agent, ".json") ?? "");
  const device = inside(path, DEVICES_FOLDER);
  if (device !== null) return isDeviceId(without(device, ".json") ?? "");
  const connection = inside(path, CONNECTIONS_FOLDER);
  if (connection !== null) return isConnectionName(without(connection, ".json") ?? "");
  const own = inside(path, ASSISTANTS_FOLDER) ?? inside(path, MEMORY_FOLDER);
  if (own !== null) return isAgentName(without(own, ".md") ?? "");
  return splitEventPath(path) !== null;
}

export function splitEventPath(path: string): { chat: string; id: string } | null {
  const [chat, file, ...rest] = (inside(path, CHATS_FOLDER) ?? "").split("/");
  const id = without(file ?? "", ".json");
  return !rest.length && isId(chat) && id !== null && isId(id) ? { chat, id } : null;
}

export type AgentState = "waiting" | "working" | "needs_you" | "done" | "failed" | "stopped";
const STATES: readonly string[] = ["waiting", "working", "needs_you", "done", "failed", "stopped"];

/** One file of a conversation, with its ID (the file name without `.json`). */
export type AgentEvent = {
  id: string; v: 1; at: number; from: "user" | "agent"; agent: string; text: string;
  /** Agent events: the user message they answer. A stop: the one to stop. */
  re?: string;
  state?: AgentState;
  stop?: boolean;
  /** The note a request was written in, as it was when the user sent it. */
  note?: { path: string; source: string };
  /** User messages: the installation asked, and who sent it (`agent-device.ts`). Only a signed message starts an agent. */
  to?: string; key?: string; sig?: string;
};

/** Joins fields so that no two lists of fields give the same bytes. */
function joined(kind: string, fields: readonly (string | undefined)[]): Uint8Array {
  const size = (text: string) => new TextEncoder().encode(text).length;
  return new TextEncoder().encode(`${kind}\n${fields.map((field) => field === undefined ? "-\n" : `${size(field)}:${field}\n`).join("")}`);
}

/** What a device signs when its user sends a message. It names the message's place, so it cannot be sent again as another one. */
export const signedMessage = (chat: string, event: AgentEvent): Uint8Array => joined("frostflake-agent-message-1",
  [chat, event.id, String(event.at), event.agent, event.to, event.text, event.note?.path, event.note?.source]);
/** What a known device signs to answer for another one. */
export const signedVouch = (key: string, name: string, at: number): Uint8Array => joined("frostflake-agent-device-1", [key, name, String(at)]);

/** `<milliseconds, 13 digits>-<random>`: sorted names are in time order. */
export const eventId = (at: number, random: string) => `${String(Math.max(0, Math.floor(at))).padStart(13, "0")}-${random}`;
export const eventPath = (chat: string, id: string) => `${CHATS_FOLDER}/${chat}/${id}.json`;

/** Reads one event; null for a file that is not one (a damaged or newer file is skipped, never guessed at). */
export function parseEvent(id: string, text: string): AgentEvent | null {
  let value: any;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== "object" || value.v !== 1 || !Number.isInteger(value.at) || !["user", "agent"].includes(value.from)
    || typeof value.agent !== "string" || !isAgentName(value.agent)
    || (value.text !== undefined && typeof value.text !== "string") || (value.re != null && typeof value.re !== "string")
    || (value.state != null && !STATES.includes(value.state)) || (value.stop !== undefined && typeof value.stop !== "boolean")
    || (value.note != null && (typeof value.note.path !== "string" || typeof value.note.source !== "string"))
    || ["to", "key", "sig"].some((field) => value[field] != null && typeof value[field] !== "string")) return null;
  return { id, v: 1, at: value.at, from: value.from, agent: value.agent, text: value.text ?? "",
    ...(value.re != null ? { re: value.re } : {}), ...(value.state != null ? { state: value.state } : {}),
    ...(value.stop ? { stop: true } : {}), ...(value.note != null ? { note: { path: value.note.path, source: value.note.source } } : {}),
    ...(value.to != null ? { to: value.to } : {}), ...(value.key != null ? { key: value.key } : {}), ...(value.sig != null ? { sig: value.sig } : {}) };
}

export const eventText = ({ id: _id, ...event }: AgentEvent) => `${JSON.stringify({ ...event, text: event.text || undefined })}\n`;

export const isMessage = (event: AgentEvent) => event.from === "user" && !event.stop;

/**
 * Where the request `message` stands (default: the last one). Agent events
 * count only when they answer it by ID, so a clock that runs behind cannot
 * hide a reply. `events` are in name order.
 */
export function stateOf(events: readonly AgentEvent[], message?: string): { message: AgentEvent; state: AgentState } | null {
  const last = events.filter((event) => isMessage(event) && (message === undefined || event.id === message)).at(-1);
  if (!last) return null;
  const answers = events.filter((event) => event.re === last.id);
  const ended = answers.filter((event) => event.from === "agent" && event.state && event.state !== "working" && event.state !== "waiting").at(-1)?.state;
  const state = ended ?? (answers.some((event) => event.state === "working") ? "working"
    : answers.some((event) => event.from === "user" && event.stop) ? "stopped" : "waiting");
  return { message: last, state };
}

/** An agent's public card, written by the computer it lives on. */
export type AgentCard = {
  name: string; label: string; place: string; seen: number; runner: string;
  /** Whether that computer starts it when a message comes. `never`: it has no program for it, or cannot start one. */
  starts: "never" | "off" | "on";
  /** Whether it may change the vault through Frostflake. */
  write: boolean;
  /** Cut off on its own computer: only there it comes back. */
  off: boolean;
  /** Frostflake was closed there, so nothing can start it now. */
  closed: boolean;
  /** The IDs of the devices whose messages start it. */
  knows: string[];
};

const json = (text: string): any => { try { const value = JSON.parse(text); return value && typeof value === "object" ? value : null; } catch { return null; } };
const word = (field: unknown, length = 80) => typeof field === "string" ? field.slice(0, length) : "";

export function parseCard(path: string, text: string): AgentCard | null {
  const name = without(inside(path, AGENTS_FOLDER) ?? "", ".json");
  const value = json(text);
  if (!name || !isAgentName(name) || value?.v !== 1) return null;
  return { name, label: word(value.label), place: word(value.place), seen: Number.isFinite(value.seen) ? value.seen : 0, runner: word(value.runner),
    starts: ["on", "off"].includes(value.starts) ? value.starts : "never", write: value.write === true, off: value.off === true, closed: value.closed === true,
    knows: Array.isArray(value.knows) ? value.knows.filter((id: unknown) => typeof id === "string" && isDeviceId(id)) : [] };
}

/** What any device may take away from an agent. */
export type AgentSwitch = { off: boolean; manual: boolean; gone: boolean };
/** A file that cannot be read was meant to take something away. */
export function parseSwitch(text: string): AgentSwitch {
  const value = json(text);
  return value ? { off: value.off === true, manual: value.manual === true, gone: value.gone === true } : { off: true, manual: false, gone: false };
}

/** The answer an agent is writing; `text` is empty when it writes none. */
export type AgentLive = { chat: string; re: string; text: string };
export function parseLive(text: string): AgentLive | null {
  const value = json(text);
  return value?.v === 1 && word(value.text, 65536) ? { chat: word(value.chat), re: word(value.re), text: word(value.text, 65536) } : null;
}

/** A device that wants its messages to start agents, and the known one that said it is the user's, too. */
export type DeviceFile = { key: string; name: string; by?: { key: string; at: number; sig: string }; off: boolean };
export function parseDevice(text: string): DeviceFile | null {
  const value = json(text);
  if (value?.v !== 1 || typeof value.key !== "string") return null;
  const by = value.by;
  return { key: value.key, name: word(value.name, 60), off: value.off === true,
    ...(by && typeof by.key === "string" && typeof by.sig === "string" && Number.isInteger(by.at) ? { by: { key: by.key, at: by.at, sig: by.sig } } : {}) };
}

/** `/claude do this` at the start of a line: the agent and its job. */
export function agentLine(text: string, names: readonly string[]): { name: string; job: string } | null {
  const match = /^\s*\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(text);
  return match && names.includes(match[1]) ? { name: match[1], job: (match[2] ?? "").trim() } : null;
}
