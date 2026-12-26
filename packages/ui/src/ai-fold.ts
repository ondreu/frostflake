// What a finished turn shows: its answer, and one line for everything the AI
// said and did on the way. Whatever needs the user or went wrong stays out.
import type { Entry } from "./ai-chat-store.ts";
import type { AgentEvent } from "./ai-files.ts";
import { t } from "./i18n.ts";

export type Shown<T> = { one: T } | { id: string; fold: T[] };

/** Whether a step may go under the line. Charts and artifacts are results, so they stay like the answer does. */
function folds(entry: Entry): boolean {
  switch (entry.kind) {
    case "assistant": return !entry.streaming;
    case "activity": return true;
    case "search": return entry.status !== "pending";
    // A note on a change says that something did not work; so does what a test run found.
    case "change": return (entry.status === "applied" || entry.status === "declined" || entry.status === "undone") && !entry.note && !entry.problem;
    default: return false;
  }
}
/** A consent that was answered has no row of its own. */
const hidden = (entry: Entry) => entry.kind === "share" && entry.status !== "pending";

/** The rows of a chat. `running`: its last turn is still going on, so all of that is shown. */
export function foldTurns(entries: readonly Entry[], running: boolean): Shown<Entry>[] {
  const shown: Shown<Entry>[] = [];
  const starts = entries.flatMap((entry, index) => entry.kind === "user" ? [index] : []);
  const bounds = [...new Set([0, ...starts, entries.length])];
  for (let at = 0; at + 1 < bounds.length; at++) {
    const turn = entries.slice(bounds[at], bounds[at + 1]).filter((entry) => !hidden(entry));
    const last = bounds[at + 1] === entries.length;
    const answer = turn.filter((entry) => entry.kind === "assistant").at(-1);
    const under = last && running ? [] : turn.filter((entry) => entry !== answer && folds(entry));
    // One row that is a line already gains nothing from another line.
    if (!under.length || (under.length === 1 && under[0].kind !== "change" && under[0].kind !== "assistant")) { shown.push(...turn.map((one) => ({ one }))); continue; }
    for (const entry of turn) {
      if (entry === under[0]) shown.push({ id: `fold-${under[0].id}`, fold: under });
      if (!under.includes(entry)) shown.push({ one: entry });
    }
  }
  return shown;
}

const ENDED: readonly (string | undefined)[] = ["done", "failed", "stopped", "needs_you"];
/** The same for an outside agent's messages: what it wrote before its last word goes under the line once it is done. */
export function foldEvents(events: readonly AgentEvent[]): Shown<AgentEvent>[] {
  const ended = new Set(events.flatMap((event) => event.from === "agent" && event.re && ENDED.includes(event.state) ? [event.re] : []));
  const shown: Shown<AgentEvent>[] = [];
  const lines = new Map<string, AgentEvent[]>();
  for (const event of events) {
    const re = event.from === "agent" && event.re && ended.has(event.re) ? event.re : null;
    const last = re && events.filter((other) => other.from === "agent" && other.re === re && other.text).at(-1);
    if (!re || event === last || (event.state !== undefined && event.state !== "working" && event.state !== "waiting" && event.state !== "done")) { shown.push({ one: event }); continue; }
    const line = lines.get(re);
    if (line) line.push(event);
    else { const fold = [event]; lines.set(re, fold); shown.push({ id: `fold-${event.id}`, fold }); }
  }
  return shown;
}

/** What the line says: how much is under it, and how much of that changed the vault. */
export function foldText(entries: readonly (Entry | AgentEvent)[]): string {
  const steps = entries.length === 1 ? t("ai.fold.step", "1 step") : t("ai.fold.steps", "{count} steps", { count: String(entries.length) });
  const changes = entries.filter((entry) => "kind" in entry && entry.kind === "change" && entry.status === "applied").length;
  return !changes ? steps : `${steps}, ${changes === 1 ? t("ai.fold.change", "1 change") : t("ai.fold.changes", "{count} changes", { count: String(changes) })}`;
}
