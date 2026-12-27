// The AI setup as the user's own devices tell it each other: the provider,
// an agent's own provider, and the web search, each with its key. Each is one
// record, and the later one counts as a whole, so a key never comes apart from
// the address it was saved for. An address this device does not use yet is
// asked about where another one is in use, and so is another search service. What the user allowed (sending,
// writing, searching) is said on each device and is in none of these.
import {
  addressOf, agentLinkIds, aiEditing, aiKeyGone, aiKeyRemembered, aiShared, aiVaultId, dropAiKey, forgetAgentLink, hasAgentLink, keyPlace, loadAiKey, noteAiOrigin,
  readAgentLink, readAiConfig, readAiKey, SEARCH_ORIGIN, searchKeyMoved, searchPlace, secretPlace, shareAi, writeAgentLink, writeAiConfig, writeAiKey, type AiKeyName, type AiSearcher, type KeyVault,
} from "./ai-config.ts";
import { plainAddress, setOwnProposals, useSearch, type OwnProposal, type OwnSearch } from "./ai-connection.ts";
import { canonical } from "./ai-chat-merge.ts";

type Main = { vault: boolean; provider: "openai" | "anthropic"; baseUrl: string; model: string; key: string };
type Agent = { own: boolean; provider: "openai" | "anthropic"; baseUrl: string; model: string; key: string };
type Search = { searcher: AiSearcher; searchUrl: string; key: string };
/** `gone`: the user removed the key. Without it, no key only means that this device has none to give. */
type Value = ((Main | Agent | Search) & { gone?: true }) | null;
/** `at`: when it was set, one more than any before it. `from`: the device it was set on. */
type Rec = { v: Value; at: number; from: string };
type State = {
  recs: Record<string, Rec>;
  /** What was in use here when it was last looked at. */
  base: Record<string, string>;
  /** The address the user turned down here, by record. */
  no: Record<string, string>;
  /** Which record is in use here already. */
  used: Record<string, string>;
};

const MAIN = "ai:main", SEARCH = "ai:search", AGENT = "ai:agent:";
const nothing = "null";
const text = (value: unknown, most = 2000): value is string => typeof value === "string" && value.length <= most;

/** SearXNG is nothing yet until its address is typed. */
const searchSet = ({ searcher, searchUrl }: Pick<Search, "searcher" | "searchUrl">) => {
  if (searcher !== "searxng") return true;
  try { return /^https?:$/.test(new URL(searchUrl.trim()).protocol); } catch { return false; }
};

export function readAiRecord(name: string, raw: string): Rec | null {
  let rec: Rec;
  try { rec = JSON.parse(raw); } catch { return null; }
  if (!rec || typeof rec !== "object" || !Number.isSafeInteger(rec.at) || rec.at < 1 || !text(rec.from, 16)) return null;
  const v = rec.v as Record<string, unknown> | null;
  if (v === null) return name.startsWith(AGENT) ? { v: null, at: rec.at, from: rec.from } : null;
  if (typeof v !== "object" || !text(v.key, 10_000)) return null;
  const gone = v.gone === true && !v.key ? { gone: true as const } : {};
  if (name === SEARCH) {
    if (!["basic", "tavily", "exa", "searxng", "anthropic"].includes(v.searcher as string) || !text(v.searchUrl) || !searchSet(v as Search)) return null;
    return { v: { searcher: v.searcher as AiSearcher, searchUrl: v.searchUrl, key: v.key, ...gone }, at: rec.at, from: rec.from };
  }
  if ((v.provider !== "openai" && v.provider !== "anthropic") || !text(v.baseUrl) || plainAddress(v.baseUrl) === null || !text(v.model, 200) || /\p{C}/u.test(v.model)) return null;
  const common = { provider: v.provider, baseUrl: v.baseUrl, model: v.model, key: v.key, ...gone } as const;
  if (name === MAIN) return { v: { vault: v.vault === true, ...common }, at: rec.at, from: rec.from };
  return name.startsWith(AGENT) ? { v: { own: v.own === true, ...common }, at: rec.at, from: rec.from } : null;
}

const keyName = (name: string): AiKeyName => name === MAIN ? "provider" : name === SEARCH ? "search" : `agent:${name.slice(AGENT.length)}`;
/** Whom a value's key belongs to. */
function placeOf(name: string, v: NonNullable<Value>): string {
  if ("searcher" in v) return searchPlace(v);
  return `${"own" in v && !v.own ? "main " : ""}${keyPlace(v)}`;
}

/** What is in use here now; null where nothing is set up. */
async function look(name: string): Promise<Value> {
  await loadAiKey(keyName(name));
  // A key the user keeps for one tab only is theirs to type elsewhere, too.
  const held = aiKeyRemembered(keyName(name)) ? readAiKey(keyName(name)) : "";
  const key = { key: held, ...(!held && aiKeyGone(keyName(name)) ? { gone: true as const } : {}) };
  const config = readAiConfig();
  if (name === SEARCH) return config.searcher === "basic" ? null : { searcher: config.searcher, searchUrl: config.searchUrl, ...key };
  if (name === MAIN) {
    const baseUrl = plainAddress(config.baseUrl);
    return config.provider === "mcp" || !baseUrl || !config.model ? null : { vault: !aiShared(), provider: config.provider, baseUrl, model: config.model, ...key };
  }
  const id = name.slice(AGENT.length);
  const link = readAgentLink(id);
  const baseUrl = plainAddress(link.baseUrl);
  return hasAgentLink(id) && baseUrl && link.model ? { own: link.own, provider: link.provider, baseUrl, model: link.model, ...(link.own ? key : { key: "" }) } : null;
}

/** For comparing: whether a vault has its own setup is each device's matter. */
const same = (a: Value, b: Value) => textOf(a) === textOf(b);
const textOf = (v: Value) => canonical(v && { ...v, vault: undefined });
const markOf = (rec: Rec) => `${rec.at} ${rec.from}`;
const later = (a: Rec, b: Rec) => a.at !== b.at ? a.at > b.at : canonical(a) > canonical(b);
const NO_SEARCH: Search = { searcher: "basic", searchUrl: "", key: "" };
const agentOf = (name: string) => name === MAIN ? null : name.slice(AGENT.length);

export class OwnAi {
  private state: State = { recs: {}, base: {}, no: {}, used: {} };
  private place: KeyVault | null = null;
  private readonly vault = aiVaultId();
  private readonly me: string;
  private readonly named: (device: string) => string;
  private asked: OwnSearch | null = null;
  /** `me`: this device's fingerprint; `named`: another's name. */
  constructor(me: string, named: (device: string) => string) { this.me = me; this.named = named; }

  /** Whether the vault is still open, and nobody is typing an address. */
  private free = () => aiVaultId() === this.vault && !aiEditing();

  /** Reads what is kept. The keys in it are encrypted on the disk like every other key. */
  async open() {
    this.place = await secretPlace(`own-sync@${this.vault}`);
    try {
      const saved = JSON.parse(await this.place?.load() ?? "null");
      if (saved?.recs && saved.base && saved.no && saved.used) this.state = saved;
    } catch { /* unreadable: begins again with what is in use here */ }
  }

  /** Looks at what is set up here, takes what came, and returns what the others should know now. */
  async round(inbox: readonly (readonly [name: string, text: string])[]): Promise<Map<string, string>> {
    const { recs } = this.state;
    const before = canonical(this.state);
    // While an address is typed it is none yet.
    for (const name of new Set([MAIN, SEARCH, ...agentLinkIds().map((id) => AGENT + id), ...Object.keys(recs)])) if (this.free()) await this.mine(name);
    for (const [name, raw] of inbox) {
      const rec = readAiRecord(name, raw);
      if (rec && (!recs[name] || later(rec, recs[name]))) recs[name] = rec;
    }
    const ask: OwnProposal[] = [];
    this.asked = null;
    for (const name of Object.keys(recs).sort()) if (this.free()) await this.use(name, ask);
    if (this.free()) setOwnProposals(ask, this.asked);
    if (canonical(this.state) !== before) await this.place?.save(JSON.stringify(this.state)).catch(() => { /* kept for this session; the next change tries again */ });
    return new Map(Object.entries(recs).map(([name, rec]) => [name, canonical(rec)]));
  }

  /** Notes what the user changed here since the last look. */
  private async mine(name: string) {
    const { recs, base, no } = this.state;
    // Chosen, but its address is still missing: the others hear of it when it can work.
    if (name === SEARCH && !searchSet(readAiConfig())) return;
    let v = await look(name);
    if (!this.free()) return;
    const rec = recs[name], before = base[name];
    if (v === null) {
      // Nothing is in use and nothing was; or the user's own AI app is chosen for now.
      if (before === undefined || (name === MAIN && readAiConfig().provider === "mcp")) return;
      if (name === MAIN) {
        // Cleared here: that address does not come back by itself.
        if (rec?.v && before !== nothing) no[name] = placeOf(name, rec.v);
        base[name] = nothing;
        return;
      }
      if (name === SEARCH) v = NO_SEARCH;
    } else if (rec?.v?.key && !v.key && !v.gone && placeOf(name, v) === placeOf(name, rec.v)) {
      // This device cannot give the key, but it takes none away.
      v = { ...v, key: rec.v.key };
    }
    const now = textOf(v);
    base[name] = now;
    if (now === before || (rec && now === textOf(rec.v))) return;
    // A setup from before this device knew the others gives way to a later choice.
    recs[name] = { v, at: rec || before !== undefined ? Math.max(Date.now(), (rec?.at ?? 0) + 1) : 1, from: this.me };
    delete no[name];
    noteAiOrigin(name === SEARCH ? SEARCH_ORIGIN : agentOf(name), "", "");
  }

  /** Uses what another device set up, or lets the user be asked. */
  private async use(name: string, ask: OwnProposal[]) {
    const { recs, base, no, used } = this.state;
    const rec = recs[name];
    if (rec.from === this.me || used[name] === markOf(rec)) return;
    const now = await look(name);
    if (!this.free()) return;
    const v = rec.v;
    if (!same(now, v)) {
      const done = v === null ? await this.forget(name) : "searcher" in v ? await this.search(v, rec.from) : await this.connect(name, v, rec.from, ask);
      if (!done) return;
    }
    if (v && !("searcher" in v)) noteAiOrigin(agentOf(name), addressOf(v.baseUrl), this.named(rec.from));
    used[name] = markOf(rec);
    delete no[name];
    const after = await look(name);
    if (aiVaultId() !== this.vault) return;
    if (v && after?.key && !v.key && !v.gone && placeOf(name, after) === placeOf(name, v)) {
      // The other device had no key and this one has: now both do.
      recs[name] = { v: { ...v, key: after.key }, at: rec.at + 1, from: this.me };
    }
    // What this device could not keep is no change by the user.
    base[name] = textOf(after === null && name === SEARCH ? NO_SEARCH : v && after && !after.key && v.key ? { ...after, key: v.key } : after);
  }

  private async forget(name: string): Promise<boolean> {
    await forgetAgentLink(name.slice(AGENT.length));
    return true;
  }

  private async search(v: Search & { gone?: true }, from: string): Promise<boolean> {
    const { no, base } = this.state;
    const config = readAiConfig(), place = searchPlace(v);
    if (searchPlace(config) === place) return this.key("search", v);
    if (no[SEARCH] === place) return false;
    // Nothing is set up here: it simply goes on. A service chosen here, also
    // going back to the one without a key, and a key kept for one stay until the user says yes.
    const other = { searcher: v.searcher, searchUrl: v.searchUrl, from: this.named(from), key: v.key };
    if (config.searcher === "basic" && base[SEARCH] === undefined && !searchKeyMoved()) return useSearch(other);
    this.asked = { ...other, refused: () => { no[SEARCH] = place; void this.place?.save(JSON.stringify(this.state)).catch(() => {}); } };
    return false;
  }

  /** The key goes where the address in use is the one it was saved for. */
  private async key(name: AiKeyName, v: { key: string; gone?: true }): Promise<boolean> {
    if (v.gone) return !readAiKey(name) || dropAiKey(name);
    return !v.key || v.key === readAiKey(name) || writeAiKey(v.key, true, name);
  }

  private async connect(name: string, v: Main | Agent, from: string, ask: OwnProposal[]): Promise<boolean> {
    const { no } = this.state;
    const place = placeOf(name, v), agent = agentOf(name);
    const question = (now: string) => {
      if (no[name] !== place) ask.push({ agent, connection: { own: "own" in v ? v.own : true, provider: v.provider, baseUrl: addressOf(v.baseUrl), model: v.model },
        now, from: this.named(from), key: v.key, refused: () => { no[name] = place; void this.place?.save(JSON.stringify(this.state)).catch(() => {}); } });
      return false;
    };
    if (agent === null) {
      const config = readAiConfig();
      // The user's own AI app was chosen here: there is nothing to replace.
      if (config.provider === "mcp") return false;
      if (config.baseUrl && keyPlace(config) !== place) return question(config.baseUrl);
      if (!config.baseUrl) {
        if (no[name] === place) return false;
        // Nothing is set up here: it simply goes on.
        if ("vault" in v && v.vault && aiShared()) await shareAi(false);
        if (!await writeAiKey("", true, "provider") || !this.free()) return false;
        writeAiConfig({ provider: v.provider, lastProvider: v.provider, baseUrl: v.baseUrl });
      }
      writeAiConfig({ model: v.model });
      return this.key("provider", v);
    }
    const link = readAgentLink(agent), own = "own" in v && v.own;
    if (hasAgentLink(agent) && (link.own !== own || (link.own && keyPlace(link) !== place))) return question(link.own ? link.baseUrl : readAiConfig().baseUrl);
    writeAgentLink(agent, { own, provider: v.provider, baseUrl: v.baseUrl, model: v.model });
    return !own || this.key(`agent:${agent}`, v);
  }
}
