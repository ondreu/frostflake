// One agent turn: stream the model's answer, run the tools it asks for, feed
// the results back, and repeat until it answers without tools.
import type { AiWriteMode } from "./ai-config.ts";
import type { ChatTurn, StreamEvent, ToolCall, ToolSpec } from "./ai-providers.ts";

export type AgentStep = (turns: ChatTurn[], signal?: AbortSignal) => AsyncIterable<StreamEvent>;

export type AgentRun = {
  step: AgentStep;
  turns: ChatTurn[];
  runTool: (call: ToolCall) => Promise<string>;
  /** Text as it arrives; `fresh` is true for the first delta of a new assistant message. */
  onText?: (delta: string, fresh: boolean) => void;
  onTurn?: (turn: ChatTurn) => void;
  signal?: AbortSignal;
  maxSteps?: number;
};

/** Runs until the model stops calling tools (or the step limit), and returns the turns it added. */
export async function runAgent(run: AgentRun): Promise<ChatTurn[]> {
  const added: ChatTurn[] = [];
  const turns = [...run.turns];
  const limit = run.maxSteps ?? 12;
  for (let step = 0; step < limit; step++) {
    let text = "";
    const calls: ToolCall[] = [];
    let fresh = true;
    for await (const event of run.step(turns, run.signal)) {
      if (event.type === "text") {
        text += event.delta;
        run.onText?.(event.delta, fresh);
        fresh = false;
      } else if (event.type === "tool") calls.push(event.call);
    }
    const assistant: ChatTurn = { role: "assistant", text, ...(calls.length ? { toolCalls: calls } : {}) };
    turns.push(assistant); added.push(assistant); run.onTurn?.(assistant);
    if (!calls.length) return added;
    for (const call of calls) {
      if (run.signal?.aborted) throw new DOMException("Stopped", "AbortError");
      const result = await run.runTool(call);
      const turn: ChatTurn = { role: "tool", callId: call.id, name: call.name, result };
      turns.push(turn); added.push(turn); run.onTurn?.(turn);
    }
  }
  const stop: ChatTurn = { role: "assistant", text: "I stopped after many steps. Tell me how to continue." };
  added.push(stop); run.onTurn?.(stop);
  return added;
}

export function systemPrompt(mode: AiWriteMode, today: string, tools: ToolSpec[]): string {
  const writes = mode === "read"
    ? "Writing is turned off: you can read and search, and you describe changes for the user to make."
    : mode === "confirm"
      ? "You can change the vault with the write tools. The user sees and approves each change before it is written; if they decline, accept it and do not retry the same change."
      : "You can change the vault with the write tools. Changes are written at once and the user can undo each one.";
  return [
    "You are the assistant inside Frostflake, a local-first Markdown notes app (an Obsidian-compatible vault).",
    "You help the user think with their notes, find things, write, and organise the vault.",
    "Look things up with the tools instead of guessing. Mention notes as [[Note name]] wikilinks so the user can open them.",
    writes,
    "Keep edits small and keep the user's formatting, frontmatter and links intact. Read a note before you edit it, and quote the passage to replace exactly.",
    "Never claim a change you did not make. Answer in the user's language, briefly, in Markdown.",
    `Today is ${today}. Tools available: ${tools.map((tool) => tool.name).join(", ") || "none"}.`,
  ].join("\n");
}

/** The user's message as the model receives it, with the open note when attached. */
export function withNote(text: string, note: { path: string; source: string } | null, limit = 12_000): string {
  if (!note) return text;
  const body = note.source.length > limit ? `${note.source.slice(0, limit)}\n[…cut]` : note.source;
  return `The note open in the editor is ${note.path}:\n<note path="${note.path}">\n${body}\n</note>\n\n${text}`;
}

/** A conversation's title from its first message. */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || "New chat";
}
