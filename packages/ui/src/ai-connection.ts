// The provider, address and model as they sync with the vault, so that a new
// device need not be set up from nothing. A file that arrives is only a
// proposal: requests go where this device's own settings say
// (`ai-config.ts`), and those take an address from a file only after the user
// said yes to that very address here. The key is never in these files.
import {
  addressOf, agentConfig, agentKey, aiVaultId, announceAiConfig, keyFits, keyPlace, keyStuck, noteAiOrigin, readAgentLink, readAiConfig, SEARCH_ORIGIN, setAgentWaits, writeAgentLink, writeAiConfig, writeAiKey,
  type AiSearcher,
} from "./ai-config.ts";
import { CONNECTIONS_FOLDER } from "./ai-files.ts";
import type { NoteHost } from "./host.ts";

/** `own` false is an agent that uses the provider in Settings, with perhaps another model for that address. */
export type Connection = { own: boolean; provider: "openai" | "anthropic"; baseUrl: string; model: string };
/** The setup every agent shares, by its file's name. An agent's own is `agent-<id>`. */
export const MAIN = "main";
const nameOf = (agent: string | null) => agent === null ? MAIN : `agent-${agent}`;
const pathOf = (name: string) => `${CONNECTIONS_FOLDER}/${name}.json`;

/**
 * An address that can be shown and synced: http(s), written as a browser would
 * open it, so that a look-alike name shows its real letters. One with a name,
 * a password or a query may hold a secret, so it never goes into a file.
 */
export function plainAddress(address: string): string | null {
  let url: URL;
  try { url = new URL(address.trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) return null;
  return addressOf(url.href);
}

const clean = (model: unknown) => typeof model === "string" && model.length <= 200 && !/\p{C}/u.test(model) ? model.trim() : null;

export function parseConnection(text: string): Connection | null {
  let value: Record<string, unknown> | null;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== "object" || value.v !== 1 || (value.provider !== "openai" && value.provider !== "anthropic")) return null;
  const baseUrl = typeof value.baseUrl === "string" ? plainAddress(value.baseUrl) : null;
  const model = clean(value.model);
  return baseUrl === null || model === null ? null : { own: value.own !== false, provider: value.provider, baseUrl, model };
}

export const connectionText = ({ own, provider, baseUrl, model }: Connection) => `${JSON.stringify({ v: 1, ...(own ? {} : { own }), provider, baseUrl, model }, null, 2)}\n`;

/** What this device uses now, or null where nothing is set up or it cannot be written down. */
function mine(agent: string | null): Connection | null {
  if (agent === null) {
    const config = readAiConfig();
    if (config.provider === "mcp") return null;
    const baseUrl = plainAddress(config.baseUrl);
    return baseUrl && config.model ? { own: true, provider: config.provider, baseUrl, model: config.model } : null;
  }
  const link = readAgentLink(agent);
  const config = agentConfig(agent);
  if (config.provider === "mcp") return null;
  const baseUrl = plainAddress(config.baseUrl);
  if (!baseUrl) return null;
  return link.own ? link.model ? { own: true, provider: link.provider, baseUrl, model: link.model } : null
    : { own: false, provider: config.provider, baseUrl, model: link.baseUrl === addressOf(config.baseUrl) ? link.model : "" };
}

const same = (a: Connection | null, b: Connection | null) => !!a && !!b && connectionText(a) === connectionText(b);
const sameAddress = (a: Connection, b: Connection) => a.provider === b.provider && addressOf(a.baseUrl) === addressOf(b.baseUrl);

/** What a file said when this device last took it, wrote it or turned it down: only something new is asked about. */
const seenKey = (name: string) => `pkm-ai-synced:${aiVaultId()}:${name}`;
const readSeen = (name: string) => { try { return globalThis.localStorage?.getItem(seenKey(name)) ?? null; } catch { return null; } };
function see(name: string, connection: Connection) {
  try { globalThis.localStorage?.setItem(seenKey(name), connectionText(connection)); } catch { /* asked again next time: the careful side */ }
}

export type Proposal = { agent: string | null; connection: Connection;
  /** The address used here until now, when there is one. */
  now: string;
  /** The user's own device it was set up on, and whether that one sent its key along. */
  from?: string; withKey?: boolean };
/** From one of the user's own devices (`own-ai.ts`): with its key, which is never part of what the views get. */
export type OwnProposal = { agent: string | null; connection: Connection; now: string; from: string; key: string; refused(): void };

/** Another search service, set up on one of the user's own devices while one is in use here. */
export type SearchProposal = { searcher: AiSearcher; searchUrl: string; now: { searcher: AiSearcher; searchUrl: string }; from: string; withKey: boolean };
export type OwnSearch = { searcher: AiSearcher; searchUrl: string; from: string; key: string; refused(): void };

type File = { connection: Connection; revision: string };
type Store = { host: NoteHost | null; vault: string; files: Map<string, File>; loaded: boolean; reading?: Promise<void> };
let store: Store = { host: null, vault: "", files: new Map(), loaded: false };
let proposals: Proposal[] = [];
let fromFiles: Proposal[] = [];
let fromOwn: OwnProposal[] = [];
const ownFor = (agent: string | null) => fromOwn.find((item) => item.agent === agent);
let ownSearch: OwnSearch | null = null;
let search: SearchProposal | null = null;
/** What the user's own devices set up and this one does not use yet. */
export function setOwnProposals(next: OwnProposal[], nextSearch: OwnSearch | null = null) { fromOwn = next; ownSearch = nextSearch; show(); showSearch(); }

/** A search service's address: only its host when the rest may hold a secret. */
const shownUrl = (item: { searcher: AiSearcher; searchUrl: string }) => ({ searcher: item.searcher, searchUrl: item.searcher === "searxng" ? shown(item.searchUrl) : "" });
function showSearch() {
  const next = ownSearch && { ...shownUrl(ownSearch), now: shownUrl(readAiConfig()), from: ownSearch.from, withKey: !!ownSearch.key };
  if (JSON.stringify(next) === JSON.stringify(search)) return;
  search = next;
  announceAiConfig();
}
/** The search service that waits for a yes. Until then this device searches with its own, and keeps that one's key. */
export const searchProposal = () => search;

export async function acceptSearch(proposal: SearchProposal) {
  const from = ownSearch;
  if (proposal !== search || !from) return;
  const vault = aiVaultId();
  if (!await useSearch(from)) throw new Error(keyStuck());
  if (aiVaultId() !== vault) return;
  if (ownSearch === from) ownSearch = null;
  showSearch();
}
export function declineSearch(proposal: SearchProposal) {
  if (proposal !== search) return;
  ownSearch?.refused();
  ownSearch = null;
  showSearch();
}
/** The old service's key goes first and the new one comes last: neither is ever sent to the other's service. */
export async function useSearch({ searcher, searchUrl, from, key }: Omit<OwnSearch, "refused">): Promise<boolean> {
  const vault = aiVaultId();
  if (!await writeAiKey("", true, "search") || aiVaultId() !== vault) return false;
  // Never asking was agreed to for the service in use until now.
  writeAiConfig({ searcher, searchUrl, ...(readAiConfig().searchMode === "never" ? { searchMode: "ask" } : {}) });
  noteAiOrigin(SEARCH_ORIGIN, searcher === "searxng" ? addressOf(searchUrl) : "", from);
  return !key || writeAiKey(key, true, "search");
}

function show() {
  const next = [...fromOwn.map(({ agent, connection, now, from, key }): Proposal => ({ agent, connection, now: shown(now), from, withKey: !!key })),
    ...fromFiles.filter((item) => !ownFor(item.agent))];
  if (JSON.stringify(next) === JSON.stringify(proposals)) return;
  proposals = next;
  // Until the user answers, an agent with an address of its own sends nothing: also not to the address in Settings.
  setAgentWaits(new Set(next.flatMap((item) => item.agent === null ? [] : [item.agent])));
  announceAiConfig();
}

/** An address for the card: only its host when the rest may hold a secret. */
function shown(address: string): string {
  try { return plainAddress(address) ?? new URL(address.trim()).host; } catch { return ""; }
}

/** Compares the files with this device. Only a model for an address already in use here is taken without asking. */
function settle() {
  const next: Proposal[] = [];
  for (const [name, { connection }] of store.files) {
    const agent = name === MAIN ? null : name.slice("agent-".length);
    // Only an agent can follow the provider in Settings.
    if (agent === null && !connection.own) continue;
    const seen = readSeen(name);
    if (seen === connectionText(connection)) continue;
    const here = mine(agent);
    if (same(here, connection)) { see(name, connection); continue; }
    // The user's own AI app was chosen on this device: there is nothing to replace.
    if (agent === null && readAiConfig().provider === "mcp") continue;
    if (agent !== null && !connection.own && !readAgentLink(agent).own) {
      // The provider stays the one in Settings, which this device has agreed to itself; the model counts for its address only.
      writeAgentLink(agent, { model: connection.model, baseUrl: connection.baseUrl });
      see(name, connection);
      continue;
    }
    if (here && here.own === connection.own && sameAddress(here, connection)) {
      if (seen !== null && connection.model) {
        if (agent === null) writeAiConfig({ model: connection.model }); else writeAgentLink(agent, { model: connection.model });
      }
      see(name, connection);
      continue;
    }
    if (connection.own && !connection.model) continue;
    // Only an address is asked about: one turned down here stays so when just its model changes.
    const before = seen === null ? null : parseConnection(seen);
    if (before && before.own === connection.own && sameAddress(before, connection)) { see(name, connection); continue; }
    const config = agent === null ? readAiConfig() : agentConfig(agent);
    next.push({ agent, connection, now: shown(config.baseUrl) });
  }
  fromFiles = next;
  show();
}

/** The vault whose files are read; a proposal of another vault is gone at once. */
export function setConnectionHost(host: NoteHost | null) {
  if (store.host === host && store.vault === aiVaultId()) return;
  store = { host, vault: aiVaultId(), files: new Map(), loaded: false };
  proposals = []; fromFiles = []; fromOwn = []; ownSearch = null; search = null;
  setAgentWaits(new Set());
}

/** Reads the files now. */
export function refreshConnections(): Promise<void> {
  const at = store, files = at.host?.aiFiles;
  if (!files) return Promise.resolve();
  return at.reading ??= (async () => {
    try {
      const paths = await files.list(CONNECTIONS_FOLDER);
      const texts = await files.read(paths);
      if (store !== at) return;
      at.files = new Map(paths.flatMap((path, index) => {
        const file = texts[index];
        const connection = file && parseConnection(file.text);
        return connection ? [[path.slice(CONNECTIONS_FOLDER.length + 1, -".json".length), { connection, revision: file.revision }] as const] : [];
      }));
      at.loaded = true;
      settle();
    } finally { at.reading = undefined; }
  })();
}

/** What waits for a yes: null for the setup in Settings, or an agent. */
export const proposalFor = (agent: string | null): Proposal | null => proposals.find((item) => item.agent === agent) ?? null;
export const proposalsNow = (): readonly Proposal[] => proposals;

/** Yes: this device uses the address on the card from now on. A key saved for another address does not go along. */
export async function acceptConnection(proposal: Proposal, key = "", remember = true) {
  const { agent, connection } = proposal;
  const vault = aiVaultId();
  if (!proposals.includes(proposal)) return;
  if (proposal.from) key ||= ownFor(agent)?.key ?? "";
  if (agent === null) {
    // The old key goes first and the new one comes last: in between, neither may be sent to the other's address.
    if ((key || !keyFits(connection)) && !await writeAiKey("", remember, "provider")) throw new Error(keyStuck());
    if (aiVaultId() !== vault) return;
    writeAiConfig({ provider: connection.provider, lastProvider: connection.provider, baseUrl: connection.baseUrl, model: connection.model,
      shareMode: "each", shareAddress: connection.baseUrl });
    if (key) await writeAiKey(key, remember, "provider");
    if (aiVaultId() !== vault) return;
  } else {
    const link = readAgentLink(agent);
    if (key || !link.own || !connection.own || keyPlace(link) !== keyPlace(connection)) {
      if (!await writeAiKey(connection.own ? key : "", remember, `agent:${agent}`)) throw new Error(keyStuck());
    }
    if (aiVaultId() !== vault) return;
    writeAgentLink(agent, { own: connection.own, provider: connection.provider, baseUrl: connection.baseUrl, model: connection.model,
      shareMode: "each", shareAddress: connection.own ? connection.baseUrl : "" });
  }
  answered(proposal);
}

function answered({ agent, connection, from }: Proposal) {
  // An answer to another own device is the newer one: the file here still holds the address from before.
  const file = store.files.get(nameOf(agent));
  see(nameOf(agent), from && file ? file.connection : connection);
  fromOwn = fromOwn.filter((item) => item.agent !== agent);
  settle();
  show();
}

/** No: this device stays as it is, and the same address is not asked about again. */
export function declineConnection(proposal: Proposal) {
  if (!proposals.includes(proposal)) return;
  if (proposal.from) ownFor(proposal.agent)?.refused();
  answered(proposal);
}

/** `kept`: the other devices can read it; `secret`: the address holds more than an address; `none`: there is nothing to write yet. */
export type Published = "kept" | "secret" | "none";

/**
 * Writes what this device uses into the vault for the other devices. After the
 * user changed it here it replaces the file; `onlyNew`, after a check or an
 * answer, writes only where there is none, so a device that kept its own setup
 * does not push it onto the others.
 */
export async function publishConnection(agent: string | null, onlyNew = false): Promise<Published> {
  const at = store, files = at.host?.aiFiles;
  if (!files) return "none";
  const config = agent === null ? readAiConfig() : agentConfig(agent);
  const connection = mine(agent);
  if (!connection) return config.provider !== "mcp" && config.baseUrl && config.model && /^https?:\/\/[^/]/i.test(config.baseUrl.trim()) ? "secret" : "none";
  const name = nameOf(agent), path = pathOf(name);
  const [file] = await files.read([path]);
  if (store !== at) return "none";
  const known = file && parseConnection(file.text);
  if (file && onlyNew) return "kept";
  if (same(known ?? null, connection)) { see(name, connection); return "kept"; }
  // An agent that follows Settings needs no file of its own.
  if (!file && !connection.own && !connection.model) return "none";
  const text = connectionText(connection);
  const revision = await files.write(path, text, file?.revision ?? null);
  if (store !== at) return "none";
  at.files.set(name, { connection, revision });
  see(name, connection);
  settle();
  return "kept";
}

/** After an agent went to the Trash: its connection goes there too. */
export async function trashConnection(agent: string) {
  const files = store.host?.aiFiles;
  const name = nameOf(agent);
  try { globalThis.localStorage?.removeItem(seenKey(name)); } catch { /* blocked */ }
  if (!files) return;
  const [file] = await files.read([pathOf(name)]);
  if (file) await files.trash(pathOf(name), file.revision);
  store.files.delete(name);
  settle();
}

/** Looks for a connection from another device while the app is open: at once, and now and then. */
export function watchConnections(): () => void {
  const look = () => { if (globalThis.document?.visibilityState !== "hidden") void refreshConnections().catch(() => { /* the next look tries again */ }); };
  look();
  const timer = setInterval(look, 20_000);
  globalThis.document?.addEventListener("visibilitychange", look);
  return () => { clearInterval(timer); globalThis.document?.removeEventListener("visibilitychange", look); };
}
