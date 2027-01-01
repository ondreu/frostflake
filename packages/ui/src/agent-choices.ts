// Who a line of a note can be given to: the app's own agents that can answer on
// this device, and the programs connected to the vault.
import { agentsView, refreshAgents, type AgentsView } from "./ai-agents.ts";
import { assistantsOf, loadAssistants, type Assistant } from "./ai-assistants.ts";
import { agentKey, agentReady, loadAiKey } from "./ai-config.ts";
import type { NoteHost } from "./host.ts";

export type OwnAgent = { handle: string; id: string; name: string };

/** The word after the slash for each: its name, or its ID where the name is no word or is taken. */
export function ownAgents(list: readonly Pick<Assistant, "id" | "name">[], taken: readonly string[]): OwnAgent[] {
  const used = new Set(taken);
  return list.flatMap(({ id, name }) => {
    const word = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const handle = word && !used.has(word) ? word : id;
    if (used.has(handle)) return [];
    used.add(handle);
    return [{ handle, id, name }];
  });
}

/** What is known now, without asking. */
export function choicesNow(host: NoteHost): { cards: AgentsView["cards"]; own: OwnAgent[] } {
  const { cards } = agentsView(host);
  return { cards, own: ownAgents(assistantsOf(host).filter(({ id, unreadable }) => !unreadable && agentReady(id)), cards.map(({ name }) => name)) };
}

export async function agentChoices(host: NoteHost): Promise<{ cards: AgentsView["cards"]; own: OwnAgent[] }> {
  const [, list] = await Promise.all([refreshAgents(host).catch(() => undefined), loadAssistants(host).catch(() => [] as Assistant[]), loadAiKey()]);
  await Promise.all(list.map(({ id }) => loadAiKey(agentKey(id))));
  return choicesNow(host);
}
