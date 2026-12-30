import { useEffect, useState } from "react";
import { useAgents } from "./agent-lines";
import { rowsOf } from "./ai-connected-list";
import { refreshAgents } from "./ai-agents";
import type { LocalAgentList, NoteHost } from "./host";

/** Every connected agent, looked at again while the list is open. */
export function useConnected(host: NoteHost) {
  const { cards, devices, me } = useAgents(host);
  const [local, setLocal] = useState<LocalAgentList | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!host.localAgents) return;
    let active = true;
    const read = () => void host.localAgents!.read().then((next) => {
      if (active) setLocal((now) => JSON.stringify(now) === JSON.stringify(next) ? now : next);
    }, () => { /* this vault has none here */ });
    read();
    const timer = setInterval(read, 3_000);
    return () => { active = false; clearInterval(timer); };
  }, [host, reads]);
  // Someone looks at the list, often right after connecting: the vault's cards are read as often.
  useEffect(() => { const timer = setInterval(() => void refreshAgents(host), 3_000); return () => clearInterval(timer); }, [host]);
  return { rows: rowsOf(cards, local), local, cards, devices, me, reload: () => setReads((count) => count + 1) };
}
