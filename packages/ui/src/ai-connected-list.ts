// The connected agents as one list: what the vault's cards say, and for those
// of this computer what the computer itself keeps.
import type { OutsideAgent } from "./ai-agents";
import type { LocalAgent, LocalAgentList } from "./host";

export type ConnectedRow = {
  name: string; label: string; place: string; seen: number; write: boolean;
  /** When it was last here, as its own computer knows it: the cards say it later. */
  fresh: number;
  card?: OutsideAgent; mine?: LocalAgent;
  /** Another device answers to this name: this one cannot be used. */
  taken: boolean;
};

export function rowsOf(cards: readonly OutsideAgent[], local: LocalAgentList | null): ConnectedRow[] {
  const mine = (local?.agents ?? []).map((agent): ConnectedRow => {
    const card = cards.find((item) => item.name === agent.name);
    const taken = !!card && card.runner !== local!.runner;
    return { name: agent.name, label: agent.label || agent.name, place: local!.place, seen: Math.max(agent.seen, taken ? 0 : card?.seen ?? 0), write: agent.write, fresh: agent.seen,
      mine: agent, taken, ...(card && !taken ? { card } : {}) };
  });
  const others = cards.filter((card) => card.runner !== local?.runner || !mine.some((row) => row.name === card.name))
    .map((card): ConnectedRow => ({ name: card.name, label: card.label || card.name, place: card.place, seen: card.seen, write: card.write, fresh: card.seen, card, taken: false }));
  return [...mine, ...others];
}
